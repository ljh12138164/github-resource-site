import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bot,
  Check,
  History,
  Pencil,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
  User,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { Link } from "react-router-dom";
import { ImagePreviewGallery } from "../components/ImagePreviewGallery.tsx";
import { createParser, type EventSourceMessage } from "eventsource-parser";
import {
  deleteChatSession,
  deriveSessionTitle,
  loadChatState,
  saveActiveSessionId,
  saveChatSession,
  type ChatMessage,
  type ChatSession,
  type ChatSourceItem,
} from "../lib/chat-db.ts";

const MAX_CONTEXT_MESSAGES = 5;
const MAX_MESSAGE_CHARS = 500;

const EXAMPLE_PROMPTS = [
  "推荐几款好用的 Windows 免费截图和录屏开源软件",
  "有没有类似 Everything 的跨平台文件搜索工具？",
  "想找支持本地优先、Markdown 的开源笔记软件",
];

function createId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function formatSessionTime(ts: number): string {
  try {
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    }
    return d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  } catch {
    return "";
  }
}

type HastNode = {
  type?: string;
  tagName?: string;
  properties?: { href?: unknown };
  children?: HastNode[];
};

function collectAllowedItemsFromHast(
  node: HastNode | undefined,
  allowedByHref: Map<string, ChatSourceItem>,
  result: ChatSourceItem[] = [],
): ChatSourceItem[] {
  if (!node) return result;
  if (node.type === "element" && node.tagName === "a") {
    const href = typeof node.properties?.href === "string" ? node.properties.href : "";
    const item = allowedByHref.get(href);
    if (item) result.push(item);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectAllowedItemsFromHast(child, allowedByHref, result);
    }
  }
  return result;
}

function getPreviewSources(item: ChatSourceItem): {
  thumbSrc?: string;
  fallbackSrc?: string;
} {
  const proxySrc = item.previewProxyUrl?.startsWith("/api/img") ? item.previewProxyUrl : undefined;
  const directSrc = item.previewImageUrl?.startsWith("https://") ? item.previewImageUrl : undefined;
  return {
    thumbSrc: proxySrc ?? directSrc,
    fallbackSrc: proxySrc && directSrc ? directSrc : undefined,
  };
}

function InlineScreenshot({ item }: { item: ChatSourceItem }) {
  const { thumbSrc, fallbackSrc } = getPreviewSources(item);
  const [src, setSrc] = useState<string | undefined>(thumbSrc);

  useEffect(() => {
    setSrc(thumbSrc);
  }, [thumbSrc]);

  if (!src) return null;

  return (
    <button
      type="button"
      data-image-preview
      aria-label={`查看大图：${item.name} 预览`}
      className="mt-2 block w-full max-w-[360px] overflow-hidden rounded-xl border border-ink-faint bg-well hover:border-border-hover transition-colors cursor-zoom-in text-left"
    >
      <img
        src={src}
        alt={`${item.name} 预览`}
        loading="lazy"
        onError={() => {
          if (src !== fallbackSrc && fallbackSrc) {
            setSrc(fallbackSrc);
          } else {
            setSrc(undefined);
          }
        }}
        className="w-full aspect-video object-cover block"
      />
    </button>
  );
}

const AssistantMarkdown = memo(function AssistantMarkdown({
  content,
  sources,
}: {
  content: string;
  sources?: ChatSourceItem[];
}) {
  const allowedByHref = useMemo(() => {
    const map = new Map<string, ChatSourceItem>();
    for (const item of sources ?? []) {
      map.set(`/software/${encodeURIComponent(item.slug)}`, item);
    }
    return map;
  }, [sources]);

  const previewByNode = new WeakMap<object, ChatSourceItem>();

  const rehypeAssignPreviews = () => (tree: HastNode) => {
    if (allowedByHref.size === 0) return;
    const shownSlugs = new Set<string>();

    const walk = (node: HastNode, insideLi: boolean) => {
      if (shownSlugs.size >= 3) return;
      if (node.type === "element" && (node.tagName === "li" || (node.tagName === "p" && !insideLi))) {
        const matched = collectAllowedItemsFromHast(node, allowedByHref);
        for (const item of matched) {
          if (shownSlugs.has(item.slug)) continue;
          const { thumbSrc } = getPreviewSources(item);
          if (!thumbSrc) continue;
          shownSlugs.add(item.slug);
          previewByNode.set(node, item);
          break;
        }
      }
      if (Array.isArray(node.children)) {
        const nextInsideLi = insideLi || (node.type === "element" && node.tagName === "li");
        for (const child of node.children) {
          if (shownSlugs.size >= 3) break;
          walk(child, nextInsideLi);
        }
      }
    };

    walk(tree, false);
  };

  return (
    <ImagePreviewGallery className="text-sm leading-relaxed break-words space-y-2 [&>p]:m-0 [&>ul]:my-1.5 [&>ul]:pl-5 [&>ul]:list-disc [&>ol]:my-1.5 [&>ol]:pl-5 [&>ol]:list-decimal [&>li]:my-0.5 [&_strong]:font-semibold [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_code]:bg-well [&_code]:font-mono [&_code]:text-xs">
      <ReactMarkdown
        rehypePlugins={[rehypeAssignPreviews]}
        urlTransform={(url) => (allowedByHref.has(url) ? url : "")}
        components={{
          a: ({ href, children }) => {
            if (href && allowedByHref.has(href)) {
              return (
                <Link
                  to={href}
                  className="font-semibold text-signal hover:text-signal-hover underline underline-offset-4 decoration-signal/60"
                >
                  {children}
                </Link>
              );
            }
            return <span>{children}</span>;
          },
          p: ({ node, children }) => {
            const previewItem = node ? previewByNode.get(node) : undefined;
            if (!previewItem) return <p>{children}</p>;
            return (
              <div>
                <p className="m-0">{children}</p>
                <InlineScreenshot item={previewItem} />
              </div>
            );
          },
          li: ({ node, children }) => {
            const previewItem = node ? previewByNode.get(node) : undefined;
            return (
              <li>
                {children}
                {previewItem && <InlineScreenshot item={previewItem} />}
              </li>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </ImagePreviewGallery>
  );
});

export default function Chat() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const activeStreamSessionIdRef = useRef<string | null>(null);
  const sessionsRef = useRef<ChatSession[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const commitSessions = useCallback((updater: (prev: ChatSession[]) => ChatSession[]) => {
    const next = updater(sessionsRef.current);
    sessionsRef.current = next;
    setSessions(next);
    return next;
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );
  const messages = activeSession?.messages ?? [];

  useEffect(() => {
    const controller = new AbortController();
    const checkAvailability = async () => {
      if (abortRef.current) return;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        const response = await fetch("/api/software-chat", { signal });
        const data = response.ok ? await response.json() as { available?: boolean } : null;
        if (!controller.signal.aborted && !abortRef.current) setAvailable(data?.available === true);
      } catch {
        if (!controller.signal.aborted && !abortRef.current) setAvailable(false);
      }
    };
    void checkAvailability();
    const timer = window.setInterval(() => void checkAvailability(), 30_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let active = true;
    loadChatState().then(({ sessions: loaded, activeSessionId: loadedActiveId, storageError }) => {
      if (!active) return;
      sessionsRef.current = loaded;
      setSessions(loaded);
      setActiveSessionId(loadedActiveId);
      if (storageError) {
        setStorageWarning("本地存储读取异常，当前对话仅在内存中保留");
      }
      setHydrated(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, streaming, activeSessionId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const persistSession = useCallback(async (session: ChatSession) => {
    const ok = await saveChatSession(session);
    if (!ok) {
      setStorageWarning("本地存储写入失败，当前对话仅在内存中保留");
    }
  }, []);

  const persistActiveId = useCallback(async (id: string | null) => {
    const ok = await saveActiveSessionId(id);
    if (!ok) {
      setStorageWarning("本地存储写入失败，当前对话仅在内存中保留");
    }
  }, []);

  const abortActiveStream = useCallback(() => {
    const streamSessionId = activeStreamSessionIdRef.current;
    activeStreamSessionIdRef.current = null;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setStreaming(false);
    if (streamSessionId && hydrated) {
      const partialSession = sessionsRef.current.find((s) => s.id === streamSessionId);
      if (partialSession) {
        void persistSession(partialSession);
      }
    }
  }, [hydrated, persistSession]);

  const handleNewChat = useCallback(() => {
    abortActiveStream();
    setActiveSessionId(null);
    setInput("");
    setConfirmDeleteId(null);
    setEditingId(null);
    setMobileHistoryOpen(false);
    if (hydrated) {
      void persistActiveId(null);
    }
  }, [abortActiveStream, hydrated, persistActiveId]);

  const handleSelectSession = useCallback(
    (id: string) => {
      if (id === activeSessionId) {
        setMobileHistoryOpen(false);
        return;
      }
      abortActiveStream();
      setActiveSessionId(id);
      setInput("");
      setConfirmDeleteId(null);
      setEditingId(null);
      setMobileHistoryOpen(false);
      if (hydrated) {
        void persistActiveId(id);
      }
    },
    [abortActiveStream, activeSessionId, hydrated, persistActiveId],
  );

  const handleStartRename = useCallback((session: ChatSession) => {
    setConfirmDeleteId(null);
    setEditingId(session.id);
    setEditingTitle(session.title);
  }, []);

  const handleCommitRename = useCallback(
    (id: string) => {
      const nextTitle = editingTitle.trim();
      setEditingId(null);
      if (!nextTitle) return;

      const next = commitSessions((prev) =>
        prev.map((s) => (s.id === id ? { ...s, title: nextTitle } : s)),
      );
      const updatedSession = next.find((s) => s.id === id);
      if (updatedSession && hydrated) {
        void persistSession(updatedSession);
      }
    },
    [commitSessions, editingTitle, hydrated, persistSession],
  );

  const handleDeleteSession = useCallback(
    (id: string) => {
      if (activeStreamSessionIdRef.current === id) {
        activeStreamSessionIdRef.current = null;
      }
      if (id === activeSessionId) {
        abortActiveStream();
        setInput("");
      }
      setConfirmDeleteId(null);
      if (editingId === id) setEditingId(null);

      commitSessions((prev) => prev.filter((s) => s.id !== id));
      if (activeSessionId === id) {
        setActiveSessionId(null);
        if (hydrated) {
          void persistActiveId(null);
        }
      }
      if (hydrated) {
        void deleteChatSession(id).then((ok) => {
          if (!ok) setStorageWarning("本地存储删除失败，刷新后可能仍存在");
        });
      }
    },
    [abortActiveStream, activeSessionId, commitSessions, editingId, hydrated, persistActiveId],
  );

  const sendMessage = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim().slice(0, MAX_MESSAGE_CHARS);
      if (!trimmed || abortRef.current || streaming || !hydrated || available !== true) return;

      const controller = new AbortController();
      abortRef.current = controller;

      const userMsg: ChatMessage = {
        id: createId(),
        role: "user",
        content: trimmed,
      };
      const assistantId = createId();
      const assistantMsg: ChatMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
      };

      const isNewSession = activeSession === null;
      const targetSessionId = isNewSession ? createId() : activeSession.id;
      activeStreamSessionIdRef.current = targetSessionId;
      const baseMessages = isNewSession ? [] : activeSession.messages;
      const nextHistory = [...baseMessages, userMsg];
      const now = Date.now();

      const initialSession: ChatSession = {
        id: targetSessionId,
        title: isNewSession ? deriveSessionTitle(nextHistory) : activeSession.title,
        messages: [...nextHistory, assistantMsg],
        updatedAt: now,
      };

      commitSessions((prev) => {
        const withoutTarget = prev.filter((s) => s.id !== targetSessionId);
        return [initialSession, ...withoutTarget];
      });
      if (isNewSession) {
        setActiveSessionId(targetSessionId);
        void persistActiveId(targetSessionId);
      }
      void persistSession(initialSession);

      setInput("");
      setStreaming(true);

      const payloadMessages = nextHistory
        .filter((m) => m.content.trim().length > 0)
        .slice(-MAX_CONTEXT_MESSAGES)
        .map((m) => ({
          role: m.role,
          content: m.content.slice(0, MAX_MESSAGE_CHARS),
        }));

      const updateAssistantInSession = (
        updater: (prev: ChatMessage) => ChatMessage,
        shouldPersist = false,
      ) => {
        if (controller.signal.aborted || abortRef.current !== controller) return;
        const next = commitSessions((prev) =>
          prev.map((s) => {
            if (s.id !== targetSessionId) return s;
            return {
              ...s,
              updatedAt: Date.now(),
              messages: s.messages.map((m) => (m.id === assistantId ? updater(m) : m)),
            };
          }),
        );
        if (shouldPersist) {
          const sessionToSave = next.find((s) => s.id === targetSessionId);
          if (sessionToSave) {
            void persistSession(sessionToSave);
          }
        }
      };

      let receivedTerminalEvent = false;

      try {
        const res = await fetch("/api/software-chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: payloadMessages }),
          signal: controller.signal,
        });

        if (controller.signal.aborted || abortRef.current !== controller) return;

        if (!res.ok) {
          if (res.status === 503) setAvailable(false);
          let errText = `请求失败 (${res.status})`;
          try {
            const errJson = (await res.json()) as { error?: string };
            if (errJson?.error) errText = errJson.error;
          } catch {
            // ignore non-JSON error body
          }
          updateAssistantInSession((m) => ({ ...m, error: errText }), true);
          return;
        }

        if (!res.body) {
          updateAssistantInSession((m) => ({ ...m, error: "服务端未返回流式响应" }), true);
          return;
        }

        const parser = createParser({
          onEvent(event: EventSourceMessage) {
            if (controller.signal.aborted || abortRef.current !== controller) return;

            if (event.event === "sources") {
              try {
                const data = JSON.parse(event.data) as { items?: ChatSourceItem[] };
                if (Array.isArray(data?.items)) {
                  updateAssistantInSession((m) => ({ ...m, sources: data.items }), true);
                }
              } catch {
                // ignore malformed sources JSON
              }
            } else if (event.event === "delta") {
              try {
                const data = JSON.parse(event.data) as { text?: string };
                if (typeof data?.text === "string" && data.text.length > 0) {
                  updateAssistantInSession((m) => ({
                    ...m,
                    content: m.content + data.text,
                  }));
                }
              } catch {
                // ignore malformed delta JSON
              }
            } else if (event.event === "error") {
              receivedTerminalEvent = true;
              try {
                const data = JSON.parse(event.data) as { message?: string; available?: boolean };
                if (data?.available === false) setAvailable(false);
                updateAssistantInSession(
                  (m) => ({
                    ...m,
                    error: data?.message || "生成回复时发生错误",
                  }),
                  true,
                );
              } catch {
                updateAssistantInSession(
                  (m) => ({
                    ...m,
                    error: "生成回复时发生错误",
                  }),
                  true,
                );
              }
            } else if (event.event === "done") {
              receivedTerminalEvent = true;
              updateAssistantInSession((m) => m, true);
            }
          },
        });

        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        while (true) {
          const { value, done } = await reader.read();
          if (controller.signal.aborted || abortRef.current !== controller) break;
          if (done) break;
          if (value) parser.feed(value);
        }

        if (!controller.signal.aborted && abortRef.current === controller && !receivedTerminalEvent) {
          updateAssistantInSession(
            (m) => ({
              ...m,
              error: m.error || "连接已中断，回复可能不完整",
            }),
            true,
          );
        }
      } catch (err) {
        if ((err as Error)?.name !== "AbortError" && !controller.signal.aborted && abortRef.current === controller) {
          updateAssistantInSession(
            (m) => ({
              ...m,
              error: m.error || "网络异常或连接已中断，请稍后重试",
            }),
            true,
          );
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          activeStreamSessionIdRef.current = null;
          setStreaming(false);
        }
      }
    },
    [activeSession, available, commitSessions, hydrated, persistActiveId, persistSession, streaming],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendMessage(input);
    }
  };

  const renderHistoryList = () => {
    if (sessions.length === 0) {
      return (
        <div className="px-3 py-6 text-center text-xs text-ink-muted">
          暂无历史对话，发送首条提问后将自动保存
        </div>
      );
    }

    return (
      <ul className="m-0 p-0 list-none flex flex-col gap-1">
        {sessions.map((session) => {
          const isActive = session.id === activeSessionId;
          const isEditing = editingId === session.id;
          const isConfirmingDelete = confirmDeleteId === session.id;

          return (
            <li
              key={session.id}
              className={`group rounded-xl border transition-colors ${
                isActive
                  ? "bg-surface-focus border-border-hover"
                  : "bg-transparent border-transparent hover:bg-well hover:border-ink-faint"
              }`}
            >
              {isEditing ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleCommitRename(session.id);
                  }}
                  className="flex items-center gap-1 p-1.5"
                >
                  <input
                    type="text"
                    value={editingTitle}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    maxLength={60}
                    autoFocus
                    aria-label="重命名对话"
                    className="min-w-0 flex-1 rounded-lg border border-border-hover bg-well px-2 py-1 text-xs text-ink focus:outline-none"
                  />
                  <button
                    type="submit"
                    aria-label="保存名称"
                    className="p-1 rounded-lg text-verified-text hover:bg-paper-dim cursor-pointer"
                  >
                    <Check size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    aria-label="取消重命名"
                    className="p-1 rounded-lg text-ink-muted hover:text-ink hover:bg-paper-dim cursor-pointer"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </form>
              ) : isConfirmingDelete ? (
                <div className="flex items-center justify-between gap-2 px-2.5 py-2">
                  <span className="text-xs text-ink truncate">确认删除此对话？</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDeleteSession(session.id)}
                      className="px-2 py-0.5 rounded-md bg-signal text-white text-[11px] font-semibold cursor-pointer"
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-2 py-0.5 rounded-md border border-ink-faint bg-well text-[11px] text-ink-muted hover:text-ink cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-1 px-2 py-1.5">
                  <button
                    type="button"
                    onClick={() => handleSelectSession(session.id)}
                    className="min-w-0 flex-1 text-left flex flex-col gap-0.5 py-0.5 cursor-pointer"
                  >
                    <span className="text-xs font-medium text-ink truncate">{session.title}</span>
                    <span className="font-mono text-[10px] text-ink-muted">
                      {formatSessionTime(session.updatedAt)}
                    </span>
                  </button>

                  <div className="flex items-center gap-0.5 shrink-0 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={() => handleStartRename(session)}
                      aria-label={`重命名 ${session.title}`}
                      className="p-1 rounded-lg text-ink-muted hover:text-ink hover:bg-paper-dim cursor-pointer"
                    >
                      <Pencil size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(session.id)}
                      aria-label={`删除 ${session.title}`}
                      className="p-1 rounded-lg text-ink-muted hover:text-signal-hover hover:bg-paper-dim cursor-pointer"
                    >
                      <Trash2 size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  };

  if (available === false && sessions.length === 0) {
    return (
      <section className="max-w-[760px] w-full mx-auto px-6 max-[720px]:px-4 py-16 flex flex-col items-start gap-4">
        <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full border border-ink-faint bg-paper-dim text-xs font-mono text-ink-muted">
          <span className="w-2 h-2 rounded-full bg-ink-muted" aria-hidden="true" />
          <span>AI 找软件暂不可用</span>
        </div>
        <h1 className="detail-title m-0 font-bold text-ink">AI 找软件功能当前未开启</h1>
        <p className="m-0 text-sm text-ink-muted leading-relaxed">
          当前站点未配置或暂未启用 AI 找软件服务。你可以直接前往软件目录，按分类、平台或关键词浏览全部开源软件。
        </p>
        <Link
          to="/catalog"
          className="keycap-primary inline-flex items-center gap-2 h-10 px-4 rounded-xl text-sm font-semibold"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          <span>回到软件目录</span>
        </Link>
      </section>
    );
  }

  return (
    <section className="max-w-[1120px] w-full mx-auto px-6 max-[720px]:px-4 py-6 sm:py-8 flex-1 flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-ink-faint">
        <div className="flex flex-col gap-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="led-dot" aria-hidden="true" />
            <h1 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">AI 找软件</h1>
          </div>
          <p className="m-0 text-xs sm:text-sm text-ink-muted">
            描述你的使用场景、系统平台或想平替的工具，优先为你检索站内收录的开源软件
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setMobileHistoryOpen((prev) => !prev)}
            aria-expanded={mobileHistoryOpen}
            className="md:hidden keycap-secondary inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] text-xs font-semibold text-ink cursor-pointer"
          >
            <History size={13} aria-hidden="true" />
            <span>历史对话{sessions.length > 0 ? ` (${sessions.length})` : ""}</span>
          </button>

          <button
            type="button"
            onClick={handleNewChat}
            className="keycap-secondary inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] text-xs font-semibold text-ink cursor-pointer"
          >
            <Plus size={13} aria-hidden="true" />
            <span>新对话</span>
          </button>
        </div>
      </div>

      {storageWarning && (
        <div
          role="status"
          className="px-3.5 py-2 rounded-xl border border-ink-faint bg-paper-dim text-xs text-ink-muted flex items-center justify-between gap-2"
        >
          <span>{storageWarning}</span>
          <button
            type="button"
            onClick={() => setStorageWarning(null)}
            aria-label="关闭提示"
            className="text-ink-muted hover:text-ink cursor-pointer"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {mobileHistoryOpen && (
        <aside
          aria-label="历史对话列表"
          className="md:hidden rounded-2xl border border-ink-faint bg-paper-dim p-2.5 max-h-[280px] overflow-y-auto"
        >
          <div className="flex items-center justify-between px-2 pb-2 mb-1 border-b border-ink-faint">
            <span className="text-xs font-bold text-ink">历史对话</span>
            <button
              type="button"
              onClick={() => setMobileHistoryOpen(false)}
              aria-label="收起历史对话"
              className="p-1 rounded-lg text-ink-muted hover:text-ink cursor-pointer"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          {renderHistoryList()}
        </aside>
      )}

      <div className="flex-1 flex gap-6 min-h-[360px]">
        <aside
          aria-label="历史对话"
          className="hidden md:flex flex-col w-64 shrink-0 rounded-2xl border border-ink-faint bg-paper-dim p-3 h-fit max-h-[calc(100vh-220px)] sticky top-20"
        >
          <div className="flex items-center justify-between px-2 pb-2.5 mb-2 border-b border-ink-faint">
            <span className="text-xs font-bold text-ink">历史对话</span>
            <span className="font-mono text-[11px] text-ink-muted">{sessions.length}</span>
          </div>
          <div className="overflow-y-auto pr-0.5">{renderHistoryList()}</div>
        </aside>

        <div className="flex-1 min-w-0 flex flex-col gap-4">
          <div className="flex-1 flex flex-col gap-4">
            {messages.length === 0 ? (
              <div className="my-auto py-8 flex flex-col items-center text-center gap-5">
                <div className="w-12 h-12 rounded-2xl border border-ink-faint bg-paper-dim flex items-center justify-center text-signal">
                  <Sparkles size={22} aria-hidden="true" />
                </div>
                <div className="flex flex-col gap-1.5 max-w-[460px]">
                  <h2 className="m-0 text-base font-bold text-ink">告诉我你想找什么软件</h2>
                  <p className="m-0 text-xs sm:text-sm text-ink-muted leading-relaxed">
                    支持按功能需求、适用系统或商业软件平替进行推荐，推荐结果会直接附上站内详情页链接。
                  </p>
                </div>
                {available !== false && (
                  <div className="flex flex-wrap justify-center gap-2 max-w-[680px]">
                    {EXAMPLE_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void sendMessage(prompt)}
                        disabled={streaming || available !== true || !hydrated}
                        className="keycap-secondary px-3 py-2 rounded-xl text-xs text-ink-muted hover:text-ink text-left cursor-pointer disabled:opacity-50"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {messages.map((msg) => {
                  const isUser = msg.role === "user";
                  return (
                    <article
                      key={msg.id}
                      className={`flex gap-3 ${isUser ? "justify-end" : "justify-start"}`}
                    >
                      {!isUser && (
                        <div className="w-8 h-8 rounded-xl border border-ink-faint bg-paper-dim flex items-center justify-center shrink-0 text-signal mt-0.5">
                          <Bot size={16} aria-hidden="true" />
                        </div>
                      )}

                      <div
                        className={`max-w-[85%] sm:max-w-[78%] rounded-2xl px-4 py-3 border ${
                          isUser
                            ? "bg-surface-focus border-border-hover text-ink"
                            : "bg-paper-dim border-ink-faint text-ink w-full"
                        }`}
                      >
                        {msg.content ? (
                          isUser ? (
                            <div className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                              {msg.content}
                            </div>
                          ) : (
                            <AssistantMarkdown content={msg.content} sources={msg.sources} />
                          )
                        ) : !isUser && !msg.error && streaming ? (
                          <div className="text-xs font-mono text-ink-muted">正在检索并生成推荐…</div>
                        ) : null}

                        {msg.error && (
                          <div
                            role="alert"
                            className="mt-2 px-3 py-2 rounded-xl border border-signal/40 bg-signal-bg text-xs text-ink"
                          >
                            {msg.error}
                          </div>
                        )}
                      </div>

                      {isUser && (
                        <div className="w-8 h-8 rounded-xl border border-ink-faint bg-paper-dim flex items-center justify-center shrink-0 text-ink-muted mt-0.5">
                          <User size={16} aria-hidden="true" />
                        </div>
                      )}
                    </article>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>
            )}
          </div>

          {available === false ? (
            <div className="rounded-2xl border border-ink-faint bg-paper-dim p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-bold text-ink">AI 找软件服务当前离线</span>
                <span className="text-xs text-ink-muted">
                  你仍可浏览左侧已保存的历史对话，或前往软件目录直接检索。
                </span>
              </div>
              <Link
                to="/catalog"
                className="keycap-secondary inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[10px] text-xs font-semibold text-ink"
              >
                <ArrowLeft size={13} aria-hidden="true" />
                <span>回到软件目录</span>
              </Link>
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              className="sticky bottom-3 z-20 rounded-2xl border border-ink-faint bg-paper-dim p-3 shadow-lg"
            >
              <div className="flex flex-col gap-2">
                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value.slice(0, MAX_MESSAGE_CHARS))}
                  onKeyDown={handleKeyDown}
                  placeholder="输入你的需求，例如：找一款轻量、支持深色模式的 Markdown 编辑器（Enter 发送，Shift+Enter 换行）"
                  rows={2}
                  maxLength={MAX_MESSAGE_CHARS}
                  disabled={available !== true || !hydrated}
                  aria-label="输入找软件需求"
                  className="w-full resize-none rounded-xl border border-ink-faint bg-well px-3 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-border-hover"
                />

                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-[11px] text-ink-muted">
                    {input.length}/{MAX_MESSAGE_CHARS} · 最多携带最近 {MAX_CONTEXT_MESSAGES} 条对话
                  </span>

                  <div className="flex items-center gap-2">
                    {streaming ? (
                      <button
                        type="button"
                        onClick={abortActiveStream}
                        className="keycap-secondary inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[10px] text-xs font-semibold text-ink cursor-pointer"
                      >
                        <Square size={13} aria-hidden="true" />
                        <span>停止</span>
                      </button>
                    ) : (
                      <button
                        type="submit"
                        disabled={!input.trim() || available !== true || !hydrated}
                        className="keycap-primary inline-flex items-center gap-1.5 h-9 px-4 rounded-[10px] text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Send size={13} aria-hidden="true" />
                        <span>发送</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
