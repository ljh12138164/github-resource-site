import { z } from "zod";
import { noticesEnabled } from "./submission-mail.ts";
import type { Context } from "hono";
import { enqueueSubmission } from "@openpick/server-core/weekly-store";

export function githubPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,100})\/?$/i.exec(value.trim());
  const name = match?.[2]?.replace(/\.git$/i, "");
  return match && name && !/^\.+$/.test(name) ? `${match[1]}/${name}`.toLowerCase() : null;
}

export function submissionLimiter() {
  const hits: { ip: string; time: number }[] = [];
  return (ip: string, time: number) => {
    while (hits.length && hits[0]!.time <= time - 3600000) hits.shift();
    if (hits.length >= 30 || hits.filter(hit => hit.ip === ip).length >= 5) return false;
    hits.push({ ip, time });
    return true;
  };
}

const allow = submissionLimiter();

export async function submitRepository(c: Context) {
  if (c.req.header("content-type")?.split(";")[0] !== "application/json") return c.json({}, 400);
  const body = await c.req.json().catch(() => null);
  const path = githubPath(body?.url);
  if (!path) return c.json({}, 400);
  const email = body.email === undefined ? "" : body.email;
  if (email !== "" && !z.email().max(254).safeParse(email).success) return c.json({}, 400);
  if (email && !noticesEnabled()) return c.json({}, 503);
  if (!allow(c.req.header("x-real-ip") ?? "unknown", Date.now())) return c.json({}, 429);
  const response = await fetch(`https://api.github.com/repos/${path}`, {
    headers: { "User-Agent": "OpenPick-submissions" }, redirect: "manual", signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (response?.status === 404 || response?.status === 301) return c.json({}, 422);
  if (!response?.ok) return c.json({}, 503);
  const repo = await response.json();
  if (!Number.isSafeInteger(repo.id) || repo.id <= 0 || repo.full_name?.toLowerCase() !== path ||
      repo.private !== false || repo.visibility !== "public" || repo.disabled || repo.archived || repo.fork) {
    return c.json({}, 422);
  }
  const status = await enqueueSubmission(String(repo.id), repo.full_name, email);
  if (status === "busy") return c.json({}, 429);
  return c.json({ status }, status === "queued" ? 202 : 200);
}
