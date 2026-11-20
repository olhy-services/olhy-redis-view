const intFmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const decFmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

export const formatInt = (n: number) => intFmt.format(n);
export const formatDec = (n: number) => decFmt.format(n);

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (Math.abs(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? intFmt.format(value) : decFmt.format(value)} ${units[unit]}`;
}

/** Duração curta: "45 s", "12 min", "3 h 20 min", "2 d 4 h". */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/** TTL do Redis em ms (-1 = sem expiração, -2 = não existe). */
export function formatTtl(ttl: number): string {
  if (ttl === -1) return 'sem expiração';
  if (ttl === -2) return 'expirou';
  return formatDuration(ttl);
}

export function formatMicros(us: number): string {
  if (us < 1000) return `${formatInt(us)} µs`;
  if (us < 1_000_000) return `${formatDec(us / 1000)} ms`;
  return `${formatDec(us / 1_000_000)} s`;
}

export function formatMs(ms: number): string {
  if (ms < 1) return `${formatDec(ms * 1000)} µs`;
  if (ms < 1000) return `${formatDec(ms)} ms`;
  return `${formatDec(ms / 1000)} s`;
}

const timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });

export const formatClock = (ms: number) => timeFmt.format(ms);
export const formatDateTime = (ms: number) => dateTimeFmt.format(ms);

export const TYPE_LABEL: Record<string, string> = {
  string: 'string',
  hash: 'hash',
  list: 'list',
  set: 'set',
  zset: 'zset',
  stream: 'stream',
  'ReJSON-RL': 'json',
};

export const typeLabel = (type: string) => TYPE_LABEL[type] ?? type;
