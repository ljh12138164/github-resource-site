import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import {
  ArrowLeft,
  ArrowUpRight,
  Bot,
  Camera,
  Check,
  Copy,
  FileText,
  History,
  Layers,
  Pencil,
  Plus,
  Search,
  Send,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  User,
  X,
  ZoomIn,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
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
  {
    code: "01",
    tag: "截图录屏",
    icon: Camera,
    prompt: "推荐几款好用的 Windows 免费截图和录屏开源软件",
  },
  {
    code: "02",
    tag: "极速检索",
    icon: Search,
    prompt: "有没有类似 Everything 的跨平台文件搜索工具？",
  },
  {
    code: "03",
    tag: "本地优先",
    icon: FileText,
    prompt: "想找支持本地优先、Markdown 的开源笔记软件",
  },
  {
    code: "04",
    tag: "商业平替",
    icon: Layers,
    prompt: "有什么可以平替 Photoshop 或 Figma 的开源设计工具？",
  },
] as const;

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
      className="instrument-screen group mt-2.5 block w-full max-w-[380px] rounded-xl text-left transition-all hover:border-border-hover cursor-zoom-in"
    >
      <div className="relative overflow-hidden">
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
          className="block aspect-video w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
        />
        <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md border border-white/15 bg-black/65 px-2 py-0.5 font-mono text-[10px] text-white/90 opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
          <ZoomIn size={11} aria-hidden="true" />
          <span>预览</span>
        </span>
      </div>
      <div className="flex items-center justify-between border-t border-ink-faint bg-paper-dim/90 px-2.5 py-1.5 font-mono text-[10px] text-ink-muted">
        <span className="truncate">PREVIEW // {item.name}</span>
        <span className="shrink-0 text-signal-hover opacity-80 group-hover:opacity-100">ZOOM</span>
      </div>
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
    <ImagePreviewGallery className="text-sm leading-relaxed break-words space-y-2.5 [&>p]:m-0 [&>h1]:mt-3 [&>h1]:mb-1.5 [&>h1]:text-base [&>h1]:font-bold [&>h2]:mt-3 [&>h2]:mb-1.5 [&>h2]:text-sm [&>h2]:font-bold [&>h3]:mt-2.5 [&>h3]:mb-1 [&>h3]:text-sm [&>h3]:font-semibold [&>ul]:my-2 [&>ul]:pl-5 [&>ul]:list-disc [&>ul]:space-y-1.5 [&>ol]:my-2 [&>ol]:pl-5 [&>ol]:list-decimal [&>ol]:space-y-1.5 [&>blockquote]:my-2 [&>blockquote]:rounded-lg [&>blockquote]:border-l-2 [&>blockquote]:border-signal [&>blockquote]:bg-well/70 [&>blockquote]:px-3 [&>blockquote]:py-2 [&>blockquote]:text-xs [&>blockquote]:text-ink-muted [&_strong]:font-semibold [&_strong]:text-ink [&_code]:rounded [&_code]:border [&_code]:border-ink-faint [&_code]:bg-well [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-ink-faint [&_pre]:bg-well [&_pre]:p-3 [&_pre_code]:border-0 [&_pre_code]:bg-transparent [&_pre_code]:p-0">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeAssignPreviews]}
        urlTransform={(url) => (allowedByHref.has(url) ? url : "")}
        components={{
          a: ({ href, children }) => {
            if (href && allowedByHref.has(href)) {
              return (
                <Link
                  to={href}
                  className="inline-flex items-baseline gap-0.5 rounded px-1 -mx-0.5 font-semibold text-signal hover:bg-signal-bg hover:text-signal-hover underline underline-offset-4 decoration-signal/50 transition-colors"
                >
                  <span>{children}</span>
                  <ArrowUpRight size={12} className="inline shrink-0 self-center opacity-75" aria-hidden="true" />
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
          table: ({ children }) => (
            <div className="my-2.5 overflow-x-auto rounded-xl border border-ink-faint bg-well/60">
              <table className="w-full border-collapse text-left text-xs">{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-surface-focus/80 font-mono text-[11px] text-ink-muted">{children}</thead>,
          th: ({ children }) => <th className="border-b border-ink-faint px-3 py-2 font-semibold">{children}</th>,
          td: ({ children }) => <td className="border-b border-ink-faint/60 px-3 py-2 align-top">{children}</td>,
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
  const [composerFocused, setComposerFocused] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const activeStreamSessionIdRef = useRef<string | null>(null);
  const sessionsRef = useRef<ChatSession[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const emptyDeckRef = useRef<HTMLDivElement | null>(null);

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

  // 计算当前上下文窗口占用格数（最多 MAX_CONTEXT_MESSAGES = 5）
  const contextUsedCount = useMemo(
    () => Math.min(MAX_CONTEXT_MESSAGES, messages.filter((m) => m.content.trim().length > 0).length),
    [messages],
  );

  // 自动调整输入框高度
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [input]);

  // 空状态预设卡带微动效
  useEffect(() => {
    if (messages.length > 0 || !emptyDeckRef.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        ".preset-cartridge",
        { y: 10, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.32,
          stagger: 0.05,
          ease: "power2.out",
          clearProps: "transform,opacity",
        },
      );
    }, emptyDeckRef);
    return () => ctx.revert();
  }, [messages.length, activeSessionId]);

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
    window.requestAnimationFrame(() => textareaRef.current?.focus());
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

  const handleCopyMessage = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1800);
    } catch {
      // ignore clipboard denial
    }
  }, []);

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
        <div className="flex flex-col items-center justify-center gap-2 px-3 py-10 text-center">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-ink-faint bg-well text-ink-muted">
            <History size={15} aria-hidden="true" />
          </div>
          <span className="font-mono text-[10px] tracking-wider text-ink-muted uppercase">MEMORY EMPTY</span>
          <p className="m-0 text-xs text-ink-muted leading-relaxed">
            发送首条提问后，会话记录会自动归档到本地记忆库
          </p>
        </div>
      );
    }

    return (
      <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
        {sessions.map((session, idx) => {
          const isActive = session.id === activeSessionId;
          const isEditing = editingId === session.id;
          const isConfirmingDelete = confirmDeleteId === session.id;
          const turnCount = session.messages.filter((m) => m.role === "user").length;
          const slotCode = String(sessions.length - idx).padStart(2, "0");

          return (
            <li
              key={session.id}
              className={`group relative overflow-hidden rounded-xl border transition-all ${
                isActive
                  ? "border-border-hover bg-surface-focus shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                  : "border-transparent bg-transparent hover:border-ink-faint hover:bg-well/70"
              }`}
            >
              {/* 激活状态左侧橙色 LED 灯条 */}
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r-full bg-signal shadow-[0_0_8px_rgba(255,90,31,0.75)]"
                />
              )}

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
                    className="min-w-0 flex-1 rounded-lg border border-signal/60 bg-well px-2 py-1 text-xs text-ink focus:outline-none"
                  />
                  <button
                    type="submit"
                    aria-label="保存名称"
                    className="rounded-lg p-1.5 text-verified-text hover:bg-paper-dim cursor-pointer"
                  >
                    <Check size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    aria-label="取消重命名"
                    className="rounded-lg p-1.5 text-ink-muted hover:bg-paper-dim hover:text-ink cursor-pointer"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </form>
              ) : isConfirmingDelete ? (
                <div className="flex items-center justify-between gap-2 bg-signal-bg/60 px-2.5 py-2">
                  <span className="truncate text-xs font-medium text-ink">删除此记录？</span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleDeleteSession(session.id)}
                      className="rounded-md bg-signal px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-signal-hover cursor-pointer"
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded-md border border-ink-faint bg-paper-dim px-2 py-0.5 text-[11px] text-ink-muted hover:text-ink cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 py-2 pr-2 pl-3">
                  <button
                    type="button"
                    onClick={() => handleSelectSession(session.id)}
                    className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left"
                  >
                    <span
                      className={`truncate text-xs font-semibold transition-colors ${
                        isActive ? "text-ink" : "text-ink/85 group-hover:text-ink"
                      }`}
                    >
                      {session.title}
                    </span>
                    <span className="flex items-center gap-1.5 font-mono text-[10px] text-ink-muted tabular-nums">
                      <span className={isActive ? "text-signal" : ""}>#{slotCode}</span>
                      <span>·</span>
                      <span>{formatSessionTime(session.updatedAt)}</span>
                      {turnCount > 0 && (
                        <>
                          <span>·</span>
                          <span>{turnCount} 轮</span>
                        </>
                      )}
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={() => handleStartRename(session)}
                      aria-label={`重命名 ${session.title}`}
                      className="rounded-md p-1 text-ink-muted hover:bg-paper-dim hover:text-ink cursor-pointer"
                    >
                      <Pencil size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(session.id)}
                      aria-label={`删除 ${session.title}`}
                      className="rounded-md p-1 text-ink-muted hover:bg-signal-bg hover:text-signal-hover cursor-pointer"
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
      <section className="max-w-[780px] w-full mx-auto px-6 max-[720px]:px-4 py-14">
        <div className="instrument-housing rack-ticks rounded-2xl p-7 sm:p-10">
          <div className="inline-flex items-center gap-2 rounded-full border border-ink-faint bg-well px-3 py-1 font-mono text-[11px] text-ink-muted">
            <span className="h-2 w-2 rounded-full bg-ink-muted" aria-hidden="true" />
            <span>SOFTRACK AI // STANDBY</span>
          </div>
          <h1 className="detail-title mt-4 mb-2 font-bold text-ink">AI 找软件服务当前未开启</h1>
          <p className="m-0 max-w-[540px] text-sm text-ink-muted leading-relaxed">
            当前站点尚未启用 AI 检索终端。你可以直接进入软件目录，通过分类矩阵、适用平台与关键词快速筛选全部开源项目。
          </p>
          <div className="mt-6">
            <Link
              to="/catalog"
              className="keycap-primary inline-flex h-10 items-center gap-2 rounded-xl px-4 text-sm font-semibold"
            >
              <ArrowLeft size={15} aria-hidden="true" />
              <span>前往软件目录</span>
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const charPercent = Math.min(100, Math.round((input.length / MAX_MESSAGE_CHARS) * 100));
  const nearCharLimit = input.length >= MAX_MESSAGE_CHARS * 0.85;

  return (
    <section className="max-w-[1160px] w-full mx-auto px-6 max-[720px]:px-4 py-6 sm:py-8 flex-1 flex flex-col gap-5">
      {/* 顶部控制台铭牌栏 */}
      <header className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-ink-faint">
        <div className="min-w-0 flex flex-col gap-1">
          <div className="flex items-center gap-2 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
            <span
              className={
                available === true
                  ? "led-dot"
                  : available === false
                    ? "h-2 w-2 rounded-full bg-ink-muted"
                    : "h-2 w-2 rounded-full bg-star animate-pulse"
              }
              aria-hidden="true"
            />
            <span>
              SOFTRACK // AI SIGNAL TERMINAL ·{" "}
              {available === true ? "ONLINE" : available === false ? "OFFLINE" : "SYNCING"}
            </span>
          </div>
          <div className="flex flex-wrap items-baseline gap-2.5">
            <h1 className="m-0 text-2xl sm:text-[26px] font-bold tracking-tight text-ink">AI 找软件</h1>
            <p className="m-0 text-xs sm:text-sm text-ink-muted">
              描述场景、平台或想平替的商业软件，精准检索站内收录的开源方案
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setMobileHistoryOpen((prev) => !prev)}
            aria-expanded={mobileHistoryOpen}
            className="md:hidden keycap-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[10px] px-3 text-xs font-semibold text-ink"
          >
            <History size={13} aria-hidden="true" />
            <span>记忆库</span>
            {sessions.length > 0 && (
              <span className="rounded bg-well px-1.5 py-0.5 font-mono text-[10px] text-ink-muted tabular-nums">
                {sessions.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={handleNewChat}
            className="keycap-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[10px] px-3.5 text-xs font-semibold text-ink"
          >
            <Plus size={14} className="text-signal" aria-hidden="true" />
            <span>新对话</span>
          </button>
        </div>
      </header>

      {storageWarning && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-star/35 bg-star-bg px-3.5 py-2 text-xs text-ink"
        >
          <span>{storageWarning}</span>
          <button
            type="button"
            onClick={() => setStorageWarning(null)}
            aria-label="关闭提示"
            className="rounded p-0.5 text-ink-muted hover:text-ink cursor-pointer"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* 移动端历史记忆库抽屉 */}
      {mobileHistoryOpen && (
        <aside
          aria-label="历史对话列表"
          className="md:hidden instrument-housing rounded-2xl p-3 max-h-[300px] flex flex-col overflow-hidden"
        >
          <div className="mb-2 flex items-center justify-between border-b border-ink-faint px-1.5 pb-2">
            <span className="font-mono text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
              MEMORY BANK · {sessions.length}
            </span>
            <button
              type="button"
              onClick={() => setMobileHistoryOpen(false)}
              aria-label="收起历史对话"
              className="rounded-lg p-1 text-ink-muted hover:bg-surface-focus hover:text-ink cursor-pointer"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <div className="rack-scroll overflow-y-auto pr-0.5">{renderHistoryList()}</div>
        </aside>
      )}

      {/* 主双舱工作区 */}
      <div className="flex-1 flex gap-6 min-h-[420px]">
        {/* 左侧：会话记忆库机架 (Memory Bank) */}
        <aside
          aria-label="历史对话"
          className="hidden md:flex w-[272px] shrink-0 flex-col surface-card rounded-2xl overflow-hidden h-fit max-h-[calc(100vh-196px)] sticky top-20"
        >
          <div className="flex items-center justify-between border-b border-ink-faint bg-paper/40 px-3.5 py-3">
            <div className="flex items-center gap-2">
              <Terminal size={13} className="text-signal" aria-hidden="true" />
              <span className="font-mono text-[11px] font-semibold tracking-wider text-ink uppercase">
                MEMORY BANK
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="rounded-md border border-ink-faint bg-well px-1.5 py-0.5 font-mono text-[10px] text-ink-muted tabular-nums">
                {sessions.length}
              </span>
              <button
                type="button"
                onClick={handleNewChat}
                aria-label="新建对话"
                title="新建对话"
                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-ink-faint bg-surface-elevated text-ink-muted hover:border-border-hover hover:text-signal"
              >
                <Plus size={12} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="rack-scroll overflow-y-auto p-2.5">{renderHistoryList()}</div>
        </aside>

        {/* 右侧：主信号终端与指令台 */}
        <div className="flex-1 min-w-0 flex flex-col gap-5">
          <div className="flex-1 flex flex-col">
            {messages.length === 0 ? (
              <div ref={emptyDeckRef} className="my-auto flex flex-col gap-5 py-2 sm:py-4">
                {/* 调谐待机仪表舱 */}
                <div className="instrument-housing rack-ticks relative overflow-hidden rounded-2xl p-6 sm:p-8">
                  <div
                    aria-hidden="true"
                    className="hero-ambient pointer-events-none absolute inset-0 opacity-90"
                  />
                  <div className="relative flex flex-col items-start gap-4">
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 rounded-full border border-signal/35 bg-signal-bg px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider text-signal-hover uppercase">
                        <Sparkles size={11} aria-hidden="true" />
                        <span>SOFTRACK INDEX READY</span>
                      </span>
                      <span className="hidden sm:inline font-mono text-[10px] text-ink-muted">
                        CTX SLOT · {MAX_CONTEXT_MESSAGES} TURNS
                      </span>
                    </div>

                    <div className="max-w-[540px]">
                      <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">
                        告诉我你想解决什么问题
                      </h2>
                      <p className="mt-2 mb-0 text-xs sm:text-sm text-ink-muted leading-relaxed">
                        支持按功能需求、操作系统或商业软件平替进行检索。命中站内收录项目时，将自动附带详情页直达入口与界面预览图。
                      </p>
                    </div>
                  </div>
                </div>

                {/* 4 张预设场景卡带 (Preset Cartridges) */}
                {available !== false && (
                  <div>
                    <div className="mb-2.5 flex items-center justify-between px-1">
                      <span className="font-mono text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                        QUICK PRESETS · 试试这样提问
                      </span>
                      <span className="font-mono text-[10px] text-ink-muted">点击直接发送</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {EXAMPLE_PROMPTS.map((item) => {
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.code}
                            type="button"
                            onClick={() => void sendMessage(item.prompt)}
                            disabled={streaming || available !== true || !hydrated}
                            className="preset-cartridge channel-key group flex cursor-pointer flex-col justify-between gap-3 rounded-xl p-3.5 text-left disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-wider text-ink-muted">
                                <span className="text-signal font-semibold">P{item.code}</span>
                                <span>/</span>
                                <span>{item.tag}</span>
                              </span>
                              <span className="flex h-6 w-6 items-center justify-center rounded-md border border-ink-faint bg-well text-ink-muted transition-colors group-hover:border-signal/40 group-hover:text-signal">
                                <Icon size={12} aria-hidden="true" />
                              </span>
                            </div>
                            <div className="flex items-end justify-between gap-2">
                              <span className="text-[13px] font-medium leading-snug text-ink group-hover:text-signal-hover transition-colors">
                                {item.prompt}
                              </span>
                              <ArrowUpRight
                                size={14}
                                className="shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-signal"
                                aria-hidden="true"
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* 对话信号时间线 */
              <div className="flex flex-col gap-5 pb-2">
                {messages.map((msg, msgIdx) => {
                  const isUser = msg.role === "user";
                  const isLastMessage = msgIdx === messages.length - 1;
                  const isStreamingThis = !isUser && streaming && isLastMessage;
                  const uniqueSources =
                    !isUser && msg.sources?.length
                      ? Array.from(new Map(msg.sources.map((s) => [s.slug, s])).values())
                      : [];

                  if (isUser) {
                    return (
                      <article key={msg.id} className="flex justify-end gap-2.5">
                        <div className="max-w-[88%] sm:max-w-[76%] flex flex-col items-end gap-1">
                          <span className="px-1 font-mono text-[10px] tracking-wider text-ink-muted uppercase">
                            TX // QUERY
                          </span>
                          <div className="relative overflow-hidden rounded-2xl rounded-tr-md border border-border-hover bg-surface-focus px-4 py-3 text-sm leading-relaxed text-ink shadow-sm">
                            <span
                              aria-hidden="true"
                              className="absolute top-0 right-0 bottom-0 w-[3px] bg-signal/80"
                            />
                            <div className="whitespace-pre-wrap break-words pr-1">{msg.content}</div>
                          </div>
                        </div>
                        <div className="mt-5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-ink-faint bg-surface-elevated text-ink-muted">
                          <User size={15} aria-hidden="true" />
                        </div>
                      </article>
                    );
                  }

                  return (
                    <article key={msg.id} className="flex items-start gap-2.5">
                      <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-signal/35 bg-signal-bg text-signal">
                        <Bot size={16} aria-hidden="true" />
                      </div>

                      <div className="surface-card min-w-0 flex-1 overflow-hidden rounded-2xl rounded-tl-md">
                        {/* AI 读数面板顶栏 */}
                        <div className="flex items-center justify-between gap-2 border-b border-ink-faint bg-paper/45 px-4 py-2">
                          <div className="flex items-center gap-2 font-mono text-[10px] tracking-wider text-ink-muted uppercase">
                            {isStreamingThis ? (
                              <span className="inline-flex h-3 items-end gap-[2px]" aria-hidden="true">
                                <span className="rack-eq-bar" />
                                <span className="rack-eq-bar" />
                                <span className="rack-eq-bar" />
                              </span>
                            ) : msg.error ? (
                              <span className="h-2 w-2 rounded-full bg-signal" aria-hidden="true" />
                            ) : (
                              <span className="led-dot !h-1.5 !w-1.5" aria-hidden="true" />
                            )}
                            <span>
                              RX // SOFTRACK AI ·{" "}
                              {isStreamingThis ? "RECEIVING" : msg.error ? "INTERRUPTED" : "VERIFIED"}
                            </span>
                          </div>

                          {msg.content && !isStreamingThis && (
                            <button
                              type="button"
                              onClick={() => void handleCopyMessage(msg.id, msg.content)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10px] text-ink-muted transition-colors hover:bg-surface-focus hover:text-ink"
                              aria-label="复制回答内容"
                            >
                              {copiedId === msg.id ? (
                                <>
                                  <Check size={11} className="text-verified-text" aria-hidden="true" />
                                  <span className="text-verified-text">已复制</span>
                                </>
                              ) : (
                                <>
                                  <Copy size={11} aria-hidden="true" />
                                  <span>复制</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>

                        {/* AI 回答正文 */}
                        <div className="px-4 py-3.5 sm:px-5 sm:py-4">
                          {msg.content ? (
                            <AssistantMarkdown content={msg.content} sources={msg.sources} />
                          ) : !msg.error && isStreamingThis ? (
                            <div className="flex items-center gap-3 py-1">
                              <span className="inline-flex h-3.5 items-end gap-[3px]" aria-hidden="true">
                                <span className="rack-eq-bar" />
                                <span className="rack-eq-bar" />
                                <span className="rack-eq-bar" />
                              </span>
                              <span className="font-mono text-xs text-ink-muted">
                                正在检索站内开源软件库并匹配方案…
                              </span>
                            </div>
                          ) : null}

                          {msg.error && (
                            <div
                              role="alert"
                              className="mt-3 rounded-xl border border-signal/40 bg-signal-bg px-3.5 py-2.5 text-xs text-ink"
                            >
                              {msg.error}
                            </div>
                          )}
                        </div>

                        {/* 命中软架直达条 (Matched Rack Strip) */}
                        {uniqueSources.length > 0 && (
                          <div className="border-t border-ink-faint bg-well/55 px-4 py-2.5 sm:px-5">
                            <div className="mb-2 flex items-center justify-between font-mono text-[10px] tracking-wider text-ink-muted uppercase">
                              <span>MATCHED RACK · 站内命中 ({uniqueSources.length})</span>
                              <span>点击直达详情</span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {uniqueSources.map((srcItem) => (
                                <Link
                                  key={srcItem.slug}
                                  to={`/software/${encodeURIComponent(srcItem.slug)}`}
                                  className="channel-key group inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-ink"
                                >
                                  <span className="h-1.5 w-1.5 rounded-full bg-signal/80" aria-hidden="true" />
                                  <span className="max-w-[14rem] truncate group-hover:text-signal-hover transition-colors">
                                    {srcItem.name}
                                  </span>
                                  <ArrowUpRight
                                    size={12}
                                    className="text-ink-muted group-hover:text-signal transition-colors"
                                    aria-hidden="true"
                                  />
                                </Link>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>
            )}
          </div>

          {/* 底部指令控制台 (Command Deck Composer) */}
          {available === false ? (
            <div className="instrument-housing rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-bold text-ink">AI 找软件服务当前离线</span>
                <span className="text-xs text-ink-muted">
                  你仍可浏览左侧记忆库中的历史对话，或前往软件目录直接检索。
                </span>
              </div>
              <Link
                to="/catalog"
                className="keycap-secondary inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3.5 text-xs font-semibold text-ink"
              >
                <ArrowLeft size={13} aria-hidden="true" />
                <span>回到软件目录</span>
              </Link>
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              className={`instrument-housing sticky bottom-3 z-20 overflow-hidden rounded-2xl transition-colors ${
                composerFocused || streaming ? "border-border-hover" : ""
              }`}
            >
              {/* 顶部动态信号线 */}
              <div
                aria-hidden="true"
                className={`h-[2px] w-full bg-gradient-to-r from-transparent via-signal to-transparent transition-opacity duration-200 ${
                  streaming ? "opacity-100 animate-pulse" : composerFocused ? "opacity-85" : "opacity-25"
                }`}
              />

              <div className="p-3 sm:p-3.5 flex flex-col gap-2.5">
                {/* 凹陷玻璃输入槽 */}
                <div className="instrument-screen rounded-xl">
                  <textarea
                    ref={textareaRef}
                    value={input}
                    onFocus={() => setComposerFocused(true)}
                    onBlur={() => setComposerFocused(false)}
                    onChange={(e) => setInput(e.target.value.slice(0, MAX_MESSAGE_CHARS))}
                    onKeyDown={handleKeyDown}
                    placeholder="输入你的需求，例如：找一款轻量、支持深色模式的 Markdown 编辑器…"
                    rows={2}
                    maxLength={MAX_MESSAGE_CHARS}
                    disabled={available !== true || !hydrated}
                    aria-label="输入找软件需求"
                    className="rack-scroll block min-h-[54px] max-h-[168px] w-full resize-none bg-transparent px-3.5 py-2.5 text-sm leading-relaxed text-ink placeholder:text-ink-muted/75 focus:outline-none disabled:opacity-50"
                  />
                </div>

                {/* 底部遥测仪表条与硬件发送键帽 */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-0.5">
                  <div className="flex items-center gap-3">
                    {/* 5 格上下文窗口 LED 槽 */}
                    <div
                      className="flex items-center gap-1.5"
                      title={`当前上下文窗口：已携带最近 ${contextUsedCount}/${MAX_CONTEXT_MESSAGES} 条对话`}
                    >
                      <span className="font-mono text-[10px] tracking-wider text-ink-muted uppercase">CTX</span>
                      <div className="flex items-center gap-1" aria-hidden="true">
                        {Array.from({ length: MAX_CONTEXT_MESSAGES }).map((_, idx) => {
                          const filled = idx < contextUsedCount;
                          return (
                            <span
                              key={idx}
                              className={`h-1.5 w-2.5 rounded-full transition-colors ${
                                filled
                                  ? "bg-signal shadow-[0_0_5px_rgba(255,90,31,0.55)]"
                                  : "bg-ink-faint"
                              }`}
                            />
                          );
                        })}
                      </div>
                    </div>

                    <span className="h-3 w-px bg-ink-faint" aria-hidden="true" />

                    {/* 字数遥测进度条 */}
                    <div className="flex items-center gap-2">
                      <div className="hidden sm:block h-1 w-14 overflow-hidden rounded-full bg-well">
                        <div
                          className={`h-full rounded-full transition-all duration-150 ${
                            nearCharLimit ? "bg-signal" : "bg-ink-muted/60"
                          }`}
                          style={{ width: `${charPercent}%` }}
                        />
                      </div>
                      <span
                        className={`font-mono text-[11px] tabular-nums ${
                          nearCharLimit ? "font-semibold text-signal-hover" : "text-ink-muted"
                        }`}
                      >
                        {input.length}/{MAX_MESSAGE_CHARS}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 ml-auto">
                    <span className="hidden sm:inline font-mono text-[10px] text-ink-muted">
                      Enter 发送 · Shift+Enter 换行
                    </span>

                    {streaming ? (
                      <button
                        type="button"
                        onClick={abortActiveStream}
                        className="keycap-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[10px] border-signal/50 px-3.5 text-xs font-semibold text-signal-hover"
                      >
                        <Square size={12} className="fill-current" aria-hidden="true" />
                        <span>停止生成</span>
                      </button>
                    ) : (
                      <button
                        type="submit"
                        disabled={!input.trim() || available !== true || !hydrated}
                        className="keycap-primary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[10px] px-4 text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Send size={13} aria-hidden="true" />
                        <span>发送指令</span>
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
