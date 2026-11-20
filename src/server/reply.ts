import type { Bytes, Reply } from '../shared/schema';

/** Corta valores grandes antes de mandar para o navegador. */
export function toBytes(value: Buffer, cap: number): Bytes {
  const truncated = value.length > cap;
  const slice = truncated ? value.subarray(0, cap) : value;
  return { b64: slice.toString('base64'), size: value.length, truncated };
}

/** Resposta crua do ioredis (modo buffer) → árvore tipada para o Workbench. */
export function toReply(value: unknown, cap = 512 * 1024): Reply {
  if (value === null || value === undefined) return { t: 'nil' };
  if (Buffer.isBuffer(value)) return { t: 'bulk', ...toBytes(value, cap) };
  if (typeof value === 'string') return { t: 'bulk', ...toBytes(Buffer.from(value), cap) };
  if (typeof value === 'number') return { t: 'int', v: value };
  if (typeof value === 'bigint') return { t: 'int', v: Number(value) };
  if (value instanceof Error) return { t: 'err', msg: value.message };
  if (Array.isArray(value)) return { t: 'arr', items: value.map((item) => toReply(item, cap)) };
  return { t: 'bulk', ...toBytes(Buffer.from(String(value)), cap) };
}
