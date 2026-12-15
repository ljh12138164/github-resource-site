mod protocol;

use protocol::{wait, PendingReplies};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::Receiver,
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, State, WindowEvent,
};

type ReplyRouter = Arc<Mutex<PendingReplies<Value>>>;

struct WorkerProcess {
    child: Child,
    input: Option<ChildStdin>,
    replies: ReplyRouter,
}

impl WorkerProcess {
    fn spawn(executable: PathBuf, data_dir: PathBuf, app_version: &str) -> Result<Self, String> {
        let mut child = Command::new(executable)
            .arg(data_dir)
            .arg(if cfg!(debug_assertions) { "development" } else { "packaged" })
            .arg(app_version)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Cannot start packaged OpenPick sidecar: {e}"))?;
        let input = child.stdin.take();
        let output = child.stdout.take().ok_or("Worker output unavailable")?;
        let replies = ReplyRouter::default();
        let read_replies = Arc::clone(&replies);
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                let Some(frame) = line.strip_prefix("OPENPICK1 ") else { continue };
                let Ok(value) = serde_json::from_str::<Value>(frame) else { continue };
                let Some(id) = value.get("id").and_then(Value::as_u64) else { continue };
                let Ok(mut pending) = read_replies.lock() else { break };
                pending.complete(id, value);
            }
            if let Ok(mut pending) = read_replies.lock() {
                pending.disconnect();
            };
        });
        Ok(Self { child, input, replies })
    }

    fn send(&mut self, method: &str, args: Vec<Value>) -> Result<(u64, Receiver<Value>), String> {
        let input = self.input.as_mut().ok_or("Worker input unavailable")?;
        let (id, receiver) = self.replies.lock().map_err(|_| "Worker transport unavailable")?.reserve()?;
        let mut payload = json!({ "id": id, "method": method, "args": args }).to_string().into_bytes();
        payload.push(b'\n');
        if input.write_all(&payload).is_err() {
            if let Ok(mut pending) = self.replies.lock() {
                pending.cancel(id);
            }
            return Err("Worker sidecar connection closed; verify any catalog change before retrying.".into());
        }
        Ok((id, receiver))
    }
}

impl Drop for WorkerProcess {
    fn drop(&mut self) {
        // EOF cancels the running worker; give it a bounded opportunity to flush SQLite.
        self.input.take();
        for _ in 0..80 {
            if matches!(self.child.try_wait(), Ok(Some(_))) { return; }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Clone)]
struct Runtime {
    process: Arc<Mutex<Option<WorkerProcess>>>,
    minimize: Arc<AtomicBool>,
}

impl Runtime {
    fn request(&self, app: &AppHandle, method: &str, args: Vec<Value>) -> Result<Value, String> {
        let (id, response, replies) = {
            let mut worker = self.process.lock().map_err(|_| "Worker state unavailable")?;
            if worker.as_mut().is_some_and(|p| matches!(p.child.try_wait(), Ok(Some(_)))) {
                worker.take();
            }
            if worker.is_none() {
                // Tauri externalBin installs the sidecar next to the app executable.
                let exe = std::env::current_exe().map_err(|_| "App executable unavailable")?;
                let executable = exe.with_file_name("openpick-worker-sidecar");
                let data_dir = app.path().app_data_dir().map_err(|_| "App data directory unavailable")?;
                *worker = Some(WorkerProcess::spawn(executable, data_dir, &app.package_info().version.to_string())?);
            }
            let process = worker.as_mut().ok_or("Worker unavailable")?;
            let (id, response) = process.send(method, args)?;
            (id, response, Arc::clone(&process.replies))
        };
        // Only the write is serialized. Slow catalog I/O never holds the process lock.
        let upload = matches!(method, "createCatalogSoftware" | "updateCatalogSoftware");
        let mutation = upload || matches!(method, "deleteCatalogSoftware" | "deleteCatalogSoftwarePackage");
        let timeout = if upload {
            std::env::var("OPENPICK_CATALOG_UPLOAD_TIMEOUT_SECS").ok()
                .and_then(|value| value.parse::<u64>().ok()).unwrap_or(600).clamp(60, 1_800)
        } else {
            60
        };
        let response = wait(response, Duration::from_secs(timeout), mutation);
        if response.is_err() {
            if let Ok(mut pending) = replies.lock() {
                pending.cancel(id);
            }
        }
        // Timeouts never restart the sidecar or replay a partially completed mutation.
        let response = response?;
        if let Some(error) = response.get("error").and_then(Value::as_str) {
            return Err(error.to_owned());
        }
        let value = response.get("result").cloned().ok_or("Invalid worker response")?;
        let minimize = match method {
            "getState" => value.pointer("/settings/minimizeToTray").and_then(Value::as_bool),
            "updateSettings" => value.get("minimizeToTray").and_then(Value::as_bool),
            _ => None,
        };
        if let Some(enabled) = minimize {
            self.minimize.store(enabled, Ordering::Relaxed);
        }
        Ok(value)
    }
}

#[tauri::command]
async fn worker_request(
    runtime: State<'_, Runtime>,
    app: AppHandle,
    webview: tauri::Webview,
    method: String,
    args: Vec<Value>,
) -> Result<Value, String> {
    let url = webview.url().map_err(|_| "Cannot verify desktop window origin")?;
    let bundled = url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none();
    let development = cfg!(debug_assertions) && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1") && url.port() == Some(1420);
    if webview.label() != "main" || !(bundled || development) || !matches!(method.as_str(),
        "getState" | "startWorker" | "stopWorker" | "runWorkerOnce" | "updateSettings" |
        "clearLogs" | "openExternal" | "openPath" | "listCatalogSoftware" | "getCatalogSoftware" |
        "createCatalogSoftware" | "updateCatalogSoftware" | "deleteCatalogSoftware" |
        "deleteCatalogSoftwarePackage" | "inspectGithubRepository"
    ) {
        return Err("Unknown desktop operation".into());
    }
    let runtime = runtime.inner().clone();
    tauri::async_runtime::spawn_blocking(move || runtime.request(&app, &method, args))
        .await.map_err(|_| "Worker operation interrupted")?
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn main() {
    let runtime = Runtime {
        process: Arc::new(Mutex::new(None)),
        minimize: Arc::new(AtomicBool::new(false)),
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)))
        .manage(runtime.clone())
        .invoke_handler(tauri::generate_handler![worker_request])
        .setup(|app| {
            let show = MenuItem::with_id(app, "show", "打开 OpenPick", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出 OpenPick", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let mut tray = TrayIconBuilder::new().menu(&menu).on_menu_event(|app, event| match event.id().as_ref() {
                "show" => show_main(app),
                "quit" => app.exit(0),
                _ => {}
            });
            if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
            tray.build(app)?;
            Ok(())
        })
        .on_window_event(move |window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if runtime.minimize.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("OpenPick desktop startup failed")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let state = app.state::<Runtime>();
                if let Ok(mut worker) = state.process.try_lock() {
                    worker.take();
                };
            }
        });
}
