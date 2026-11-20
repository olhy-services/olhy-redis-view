import { homedir } from 'node:os';
import { join } from 'node:path';

/** Erro com status HTTP (e código opcional para a interface reagir). */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const DATA_DIR = process.env.REDIS_VIEW_HOME ?? join(homedir(), '.olhy-redis-view');

export function expandHome(path: string): string {
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

// ---------------------------------------------------------------- respostas do Redis

/** Respostas do ioredis em modo buffer chegam como `unknown`: estes leitores validam. */
export function asBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === 'string') return Buffer.from(value);
  if (typeof value === 'number') return Buffer.from(String(value));
  throw new Error(`Resposta inesperada do Redis (esperava texto, veio ${describe(value)})`);
}

export function asText(value: unknown): string {
  return asBuffer(value).toString('utf8');
}

export function asNullableText(value: unknown): string | null {
  return value === null || value === undefined ? null : asText(value);
}

export function asInt(value: unknown): number {
  if (typeof value === 'number') return value;
  if (Buffer.isBuffer(value) || typeof value === 'string') {
    const n = Number(value.toString());
    if (Number.isFinite(n)) return n;
  }
  throw new Error(`Resposta inesperada do Redis (esperava número, veio ${describe(value)})`);
}

export function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  throw new Error(`Resposta inesperada do Redis (esperava lista, veio ${describe(value)})`);
}

/** [k1, v1, k2, v2] → { k1: v1, … } com chaves em texto. */
export function asPairs(value: unknown): Map<string, unknown> {
  const items = asArray(value);
  const map = new Map<string, unknown>();
  for (let i = 0; i + 1 < items.length; i += 2) map.set(asText(items[i]), items[i + 1]);
  return map;
}

function describe(value: unknown): string {
  if (value === null) return 'nulo';
  if (Array.isArray(value)) return 'lista';
  return typeof value;
}

/** Erros de comando do Redis ("ERR …", "WRONGTYPE …"). */
export function isReplyError(error: unknown): error is Error {
  return error instanceof Error && error.name === 'ReplyError';
}

export function isUnknownCommand(error: unknown): boolean {
  return isReplyError(error) && /unknown command|unknown subcommand/i.test(error.message);
}

export function isSyntaxError(error: unknown): boolean {
  return isReplyError(error) && /syntax error/i.test(error.message);
}

/** Roda e devolve `null` se o Redis recusar (comando ausente, ACL, módulo…). */
export async function optional<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch {
    return null;
  }
}
