import { openDB, type DBSchema, type IDBPDatabase } from "idb";

export interface ChatSourceItem {
  slug: string;
  name: string;
  summary: string;
  platform: string;
  previewImageUrl?: string;
  previewProxyUrl?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: ChatSourceItem[];
  error?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  messages: ChatMessage[];
  updatedAt: number;
}

interface StoredConversationRecord {
  id: string;
  title?: string;
  messages?: ChatMessage[];
  updatedAt?: number;
  activeId?: string | null;
}

interface ChatDBSchema extends DBSchema {
  conversations: {
    key: string;
    value: StoredConversationRecord;
  };
}

const DB_NAME = "openpick-software-chat";
const DB_VERSION = 1;
const STORE_NAME = "conversations";
const META_KEY = "__meta__";

let dbPromise: Promise<IDBPDatabase<ChatDBSchema>> | null = null;

function getChatDB(): Promise<IDBPDatabase<ChatDBSchema>> | null {
  if (typeof indexedDB === "undefined") return null;
  if (!dbPromise) {
    dbPromise = openDB<ChatDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      },
    });
  }
  return dbPromise;
}

export function deriveSessionTitle(messages: ChatMessage[]): string {
  const firstUser = messages.find((m) => m.role === "user" && m.content.trim().length > 0);
  if (!firstUser) return "新对话";
  const singleLine = firstUser.content.trim().replace(/\s+/g, " ");
  return singleLine.length > 28 ? `${singleLine.slice(0, 28)}…` : singleLine;
}

export async function loadChatState(): Promise<{
  sessions: ChatSession[];
  activeSessionId: string | null;
  storageError: boolean;
}> {
  const db = getChatDB();
  if (!db) return { sessions: [], activeSessionId: null, storageError: false };

  try {
    const allRecords = await (await db).getAll(STORE_NAME);
    let storedActiveId: string | null = null;
    const sessions: ChatSession[] = [];

    for (const rec of allRecords) {
      if (rec.id === META_KEY) {
        storedActiveId = typeof rec.activeId === "string" ? rec.activeId : null;
        continue;
      }
      const msgs = Array.isArray(rec.messages) ? rec.messages : [];
      if (msgs.length === 0) continue;
      sessions.push({
        id: rec.id,
        title: rec.title?.trim() || deriveSessionTitle(msgs),
        messages: msgs,
        updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now(),
      });
    }

    sessions.sort((a, b) => b.updatedAt - a.updatedAt);

    const activeExists = storedActiveId && sessions.some((s) => s.id === storedActiveId);
    const activeSessionId = activeExists
      ? storedActiveId
      : sessions.length > 0 && storedActiveId === null && allRecords.some((r) => r.id === "current" && (r.messages?.length ?? 0) > 0) && !allRecords.some((r) => r.id === META_KEY)
        ? "current"
        : null;

    return { sessions, activeSessionId, storageError: false };
  } catch {
    return { sessions: [], activeSessionId: null, storageError: true };
  }
}

export async function saveChatSession(session: ChatSession): Promise<boolean> {
  const db = getChatDB();
  if (!db) return true;
  if (session.messages.length === 0) return true;
  try {
    await (await db).put(STORE_NAME, {
      id: session.id,
      title: session.title,
      messages: session.messages,
      updatedAt: session.updatedAt,
    });
    return true;
  } catch {
    return false;
  }
}

export async function deleteChatSession(id: string): Promise<boolean> {
  const db = getChatDB();
  if (!db) return true;
  try {
    await (await db).delete(STORE_NAME, id);
    return true;
  } catch {
    return false;
  }
}

export async function saveActiveSessionId(activeId: string | null): Promise<boolean> {
  const db = getChatDB();
  if (!db) return true;
  try {
    await (await db).put(STORE_NAME, {
      id: META_KEY,
      activeId,
      updatedAt: Date.now(),
    });
    return true;
  } catch {
    return false;
  }
}
