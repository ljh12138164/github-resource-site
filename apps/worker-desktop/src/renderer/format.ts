export function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${h ? `${h}h ` : ''}${m ? `${m}m ` : ''}${s}s`;
}

export function formatCountdown(iso: string | null): string | null {
  if (!iso) return null;
  const sec = Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 1000));
  return formatDuration(sec);
}

export function formatElapsedFromIso(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Math.max(0, Date.now() - Date.parse(iso));
  return `${(ms / 1000).toFixed(1)}s`;
}
