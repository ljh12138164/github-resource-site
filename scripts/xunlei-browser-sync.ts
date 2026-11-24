import path from "node:path";
import { pathToFileURL } from "node:url";
import { runXunleiBrowserCli } from "@openpick/worker-core/xunlei-browser-sync";

export * from "@openpick/worker-core/xunlei-browser-sync";

const pmExecPath = process.env.pm_exec_path;
const isEntrypoint =
  (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1]!)).href) ||
  (Boolean(pmExecPath) && import.meta.url === pathToFileURL(path.resolve(pmExecPath!)).href);
if (isEntrypoint) {
  void runXunleiBrowserCli();
}
