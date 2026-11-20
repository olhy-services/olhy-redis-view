import { randomUUID } from 'node:crypto';

import { Cluster, type Redis } from 'ioredis';

import type {
  CreateKeyRequest,
  KeyItem,
  KeyMeta,
  KeyOp,
  ScanRequest,
  ScanResult,
  ValuePage,
  ValueRequest,
} from '../shared/schema';
import type { Client, Target } from './redis';
import { toBytes } from './reply';
import {
  asArray,
  asBuffer,
  asInt,
  asNullableText,
  asPairs,
  asText,
  HttpError,
  isSyntaxError,
  isUnknownCommand,
  optional,
} from './util';

/** Cada item de hash/list/set/zset/stream vem cortado em 64 KiB; string inteira até 2 MiB. */
const ITEM_CAP = 64 * 1024;
const STRING_CAP = 2 * 1024 * 1024;
const JSON_CAP = 4 * 1024 * 1024;

const SCAN_BATCH = 1_000;
const SCAN_TIME_BUDGET_MS = 1_500;

export const fromB64 = (b64: string) => Buffer.from(b64, 'base64');

function hasGlob(pattern: string): boolean {
  return /[*?[\\]/.test(pattern);
}

// ---------------------------------------------------------------------------- SCAN

async function scanOnce(
  target: Target,
  node: Redis,
  cursor: string,
  match: string,
  type: string,
  count: number,
): Promise<{ cursor: string; keys: Buffer[] }> {
  const args: (string | number)[] = [cursor, 'MATCH', match || '*', 'COUNT', count];
  const useType = type !== '' && !target.scanTypeUnsupported;
  let raw: unknown;
  try {
    raw = await node.callBuffer('SCAN', ...args, ...(useType ? ['TYPE', type] : []));
  } catch (error) {
    if (useType && isSyntaxError(error)) {
      target.scanTypeUnsupported = true;
      raw = await node.callBuffer('SCAN', ...args);
    } else {
      throw error;
    }
  }
  const [next, keys] = asArray(raw);
  return { cursor: asText(next), keys: asArray(keys).map(asBuffer) };
}

async function describeKeys(client: Client, keys: Buffer[]): Promise<KeyItem[]> {
  return Promise.all(
    keys.map(async (key) => {
      const [type, ttl] = await Promise.all([client.callBuffer('TYPE', key), client.callBuffer('PTTL', key)]);
      return { key: key.toString('base64'), type: asText(type), ttl: asInt(ttl) };
    }),
  );
}

export async function dbSize(target: Target, db: number): Promise<number> {
  const nodes = await target.masters(db);
  const sizes = await Promise.all(nodes.map(async (n) => asInt(await n.callBuffer('DBSIZE'))));
  return sizes.reduce((a, b) => a + b, 0);
}

/**
 * Uma página do navegador de chaves. Repete o SCAN até juntar `count` chaves
 * (padrões raros devolvem páginas vazias) ou estourar ~1,5 s. Em cluster o
 * cursor é "índice do mestre:cursor".
 */
export async function scanPage(target: Target, req: ScanRequest): Promise<ScanResult> {
  const client = await target.client(req.db);
  const total = await dbSize(target, req.db);

  // Nome exato (sem curinga): vai direto na chave em vez de varrer o banco.
  if (req.match !== '' && !hasGlob(req.match)) {
    const key = Buffer.from(req.match);
    const exists = asInt(await client.callBuffer('EXISTS', key)) > 0;
    const keys = exists ? await describeKeys(client, [key]) : [];
    return { cursor: '0', done: true, keys: keys.filter((k) => !req.type || k.type === req.type), scanned: 1, total };
  }

  const nodes = await target.masters(req.db);
  let [nodeIndex, cursor] = parseCursor(req.cursor);
  const found: Buffer[] = [];
  let scanned = 0;
  const started = Date.now();

  while (nodeIndex < nodes.length) {
    const node = nodes[nodeIndex];
    if (!node) break;
    const page = await scanOnce(target, node, cursor, req.match, req.type, SCAN_BATCH);
    scanned += page.keys.length;
    found.push(...page.keys);
    cursor = page.cursor;
    if (cursor === '0') {
      nodeIndex += 1;
      cursor = '0';
    }
    if (found.length >= req.count || Date.now() - started > SCAN_TIME_BUDGET_MS) break;
  }

  let keys = await describeKeys(client, found);
  if (req.type && target.scanTypeUnsupported) keys = keys.filter((k) => k.type === req.type);
  const done = nodeIndex >= nodes.length;
  return { cursor: done ? '0' : `${nodeIndex}:${cursor}`, done, keys, scanned, total };
}

function parseCursor(cursor: string): [number, string] {
  const match = /^(\d+):(\d+)$/.exec(cursor);
  if (match?.[1] && match[2]) return [Number(match[1]), match[2]];
  return [0, /^\d+$/.test(cursor) ? cursor : '0'];
}

/** Varre o banco inteiro (tarefas longas). Lotes de chaves, nó por nó. */
export async function* scanAll(
  target: Target,
  db: number,
  match: string,
  type: string,
  isCancelled: () => boolean,
): AsyncGenerator<{ keys: Buffer[]; scanned: number }> {
  const client = await target.client(db);
  if (match !== '' && !hasGlob(match)) {
    const key = Buffer.from(match);
    const exists = asInt(await client.callBuffer('EXISTS', key)) > 0;
    if (exists && (!type || asText(await client.callBuffer('TYPE', key)) === type)) yield { keys: [key], scanned: 1 };
    return;
  }
  for (const node of await target.masters(db)) {
    let cursor = '0';
    do {
      if (isCancelled()) return;
      const page = await scanOnce(target, node, cursor, match, type, SCAN_BATCH);
      cursor = page.cursor;
      let keys = page.keys;
      if (type && target.scanTypeUnsupported) {
        const types = await Promise.all(keys.map(async (k) => asText(await client.callBuffer('TYPE', k))));
        keys = keys.filter((_, i) => types[i] === type);
      }
      yield { keys, scanned: page.keys.length };
    } while (cursor !== '0');
  }
}

// ---------------------------------------------------------------------------- Detalhes

const LENGTH_COMMAND: Record<string, string> = {
  string: 'STRLEN',
  hash: 'HLEN',
  list: 'LLEN',
  set: 'SCARD',
  zset: 'ZCARD',
  stream: 'XLEN',
};

export async function keyMeta(target: Target, db: number, key: Buffer): Promise<KeyMeta> {
  const client = await target.client(db);
  const [typeRaw, ttlRaw] = await Promise.all([client.callBuffer('TYPE', key), client.callBuffer('PTTL', key)]);
  const type = asText(typeRaw);
  if (type === 'none') {
    return { exists: false, type, ttl: -2, memory: null, encoding: null, length: null, idleSec: null };
  }
  const lengthCommand = LENGTH_COMMAND[type];
  const [memory, encoding, idle, length] = await Promise.all([
    optional(client.callBuffer('MEMORY', 'USAGE', key)),
    optional(client.callBuffer('OBJECT', 'ENCODING', key)),
    optional(client.callBuffer('OBJECT', 'IDLETIME', key)),
    lengthCommand ? optional(client.callBuffer(lengthCommand, key)) : Promise.resolve(null),
  ]);
  return {
    exists: true,
    type,
    ttl: asInt(ttlRaw),
    memory: memory === null ? null : asInt(memory),
    encoding: asNullableText(encoding),
    idleSec: idle === null ? null : asInt(idle),
    length: length === null ? null : asInt(length),
  };
}

export async function readValue(target: Target, req: ValueRequest): Promise<ValuePage> {
  const client = await target.client(req.db);
  const key = fromB64(req.key);
  const scanArgs = (cursor: string) => [key, cursor || '0', 'MATCH', req.match || '*', 'COUNT', req.count];

  switch (req.type) {
    case 'string': {
      const size = asInt(await client.callBuffer('STRLEN', key));
      const raw = size > STRING_CAP ? await client.callBuffer('GETRANGE', key, 0, STRING_CAP - 1) : await client.callBuffer('GET', key);
      const value = raw === null ? Buffer.alloc(0) : asBuffer(raw);
      return { kind: 'string', value: { b64: value.toString('base64'), size, truncated: size > value.length } };
    }
    case 'hash': {
      const [length, page] = await Promise.all([client.callBuffer('HLEN', key), client.callBuffer('HSCAN', ...scanArgs(req.cursor))]);
      const [cursor, flat] = asArray(page);
      const items = asArray(flat).map(asBuffer);
      const entries = [];
      for (let i = 0; i + 1 < items.length; i += 2) {
        const field = items[i];
        const value = items[i + 1];
        if (field && value) entries.push({ field: toBytes(field, ITEM_CAP), value: toBytes(value, ITEM_CAP) });
      }
      const next = asText(cursor);
      return { kind: 'hash', length: asInt(length), cursor: next, done: next === '0', entries };
    }
    case 'list': {
      const start = req.offset;
      const [length, values] = await Promise.all([
        client.callBuffer('LLEN', key),
        client.callBuffer('LRANGE', key, start, start + req.count - 1),
      ]);
      const items = asArray(values).map((v, i) => ({ index: start + i, value: toBytes(asBuffer(v), ITEM_CAP) }));
      return { kind: 'list', length: asInt(length), offset: start, items };
    }
    case 'set': {
      const [length, page] = await Promise.all([client.callBuffer('SCARD', key), client.callBuffer('SSCAN', ...scanArgs(req.cursor))]);
      const [cursor, members] = asArray(page);
      const next = asText(cursor);
      return {
        kind: 'set',
        length: asInt(length),
        cursor: next,
        done: next === '0',
        members: asArray(members).map((m) => toBytes(asBuffer(m), ITEM_CAP)),
      };
    }
    case 'zset': {
      const start = req.offset;
      const stop = start + req.count - 1;
      const command = req.order === 'desc' ? 'ZREVRANGE' : 'ZRANGE';
      const [length, flat] = await Promise.all([
        client.callBuffer('ZCARD', key),
        client.callBuffer(command, key, start, stop, 'WITHSCORES'),
      ]);
      const raw = asArray(flat);
      const items = [];
      for (let i = 0; i + 1 < raw.length; i += 2) {
        items.push({ rank: start + i / 2, member: toBytes(asBuffer(raw[i]), ITEM_CAP), score: asText(raw[i + 1]) });
      }
      return { kind: 'zset', length: asInt(length), offset: start, items };
    }
    case 'stream':
      return readStream(client, key, req);
    case 'ReJSON-RL': {
      const raw = await client.callBuffer('JSON.GET', key);
      const text = raw === null ? 'null' : asText(raw);
      if (text.length > JSON_CAP) throw new HttpError(413, 'JSON grande demais para mostrar aqui (use o Workbench com um caminho)');
      return { kind: 'json', text, size: Buffer.byteLength(text) };
    }
    default:
      return { kind: 'other', type: req.type };
  }
}

async function readStream(client: Client, key: Buffer, req: ValueRequest): Promise<ValuePage> {
  const end = req.after || '+';
  // Pede um a mais e descarta o próprio "after": funciona em qualquer versão (sem "(id").
  const [length, page, firstRaw, groupsRaw] = await Promise.all([
    client.callBuffer('XLEN', key),
    client.callBuffer('XREVRANGE', key, end, '-', 'COUNT', req.count + (req.after ? 1 : 0)),
    client.callBuffer('XRANGE', key, '-', '+', 'COUNT', 1),
    optional(client.callBuffer('XINFO', 'GROUPS', key)),
  ]);
  const entries = asArray(page)
    .map((entry) => {
      const [id, fields] = asArray(entry);
      const flat = asArray(fields).map(asBuffer);
      const pairs = [];
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const f = flat[i];
        const v = flat[i + 1];
        if (f && v) pairs.push({ field: toBytes(f, ITEM_CAP), value: toBytes(v, ITEM_CAP) });
      }
      return { id: asText(id), fields: pairs };
    })
    .filter((e) => e.id !== req.after)
    .slice(0, req.count);
  const first = asArray(firstRaw)[0];
  const firstId = first === undefined ? null : asText(asArray(first)[0]);
  const last = entries.at(-1);
  const groups = asArray(groupsRaw).map((g) => {
    const info = asPairs(g);
    const lag = info.get('lag');
    return {
      name: asText(info.get('name')),
      consumers: asInt(info.get('consumers') ?? 0),
      pending: asInt(info.get('pending') ?? 0),
      lastDeliveredId: asText(info.get('last-delivered-id') ?? ''),
      lag: lag === null || lag === undefined ? null : asInt(lag),
    };
  });
  const more = last !== undefined && last.id !== firstId;
  return {
    kind: 'stream',
    length: asInt(length),
    entries,
    next: more ? last.id : null,
    firstId,
    lastId: req.after ? null : (entries[0]?.id ?? null),
    groups,
  };
}

// ---------------------------------------------------------------------------- Escrita

/** Operações que apagam ou sobrescrevem dados: em produção pedem o nome digitado. */
export function isDestructive(op: KeyOp): boolean {
  switch (op.op) {
    case 'delete':
    case 'stream.trim':
    case 'stream.group-destroy':
      return true;
    case 'rename':
    case 'copy':
      return op.overwrite;
    default:
      return false;
  }
}

export async function applyOp(target: Target, db: number, key: Buffer, op: KeyOp): Promise<void> {
  const client = await target.client(db);
  const c = (command: string, ...args: (string | number | Buffer)[]) => client.callBuffer(command, ...args);

  switch (op.op) {
    case 'string.set': {
      try {
        await c('SET', key, fromB64(op.value), 'KEEPTTL');
      } catch (error) {
        if (!isSyntaxError(error)) throw error;
        const ttl = asInt(await c('PTTL', key));
        await c('SET', key, fromB64(op.value));
        if (ttl > 0) await c('PEXPIRE', key, ttl);
      }
      return;
    }
    case 'hash.set': {
      const field = fromB64(op.field);
      await c('HSET', key, field, fromB64(op.value));
      if (op.previousField && !fromB64(op.previousField).equals(field)) await c('HDEL', key, fromB64(op.previousField));
      return;
    }
    case 'hash.del':
      await c('HDEL', key, ...op.fields.map(fromB64));
      return;
    case 'list.push':
      await c(op.side === 'left' ? 'LPUSH' : 'RPUSH', key, fromB64(op.value));
      return;
    case 'list.set':
      await c('LSET', key, op.index, fromB64(op.value));
      return;
    case 'list.remove': {
      // Redis não remove por posição: marca o item com um valor único e remove esse valor.
      const marker = `__olhy_redis_view_removed__${randomUUID()}`;
      await c('LSET', key, op.index, marker);
      await c('LREM', key, 1, marker);
      return;
    }
    case 'set.add':
      await c('SADD', key, ...op.members.map(fromB64));
      return;
    case 'set.remove':
      await c('SREM', key, ...op.members.map(fromB64));
      return;
    case 'set.replace':
      await c('SADD', key, fromB64(op.value));
      if (op.member !== op.value) await c('SREM', key, fromB64(op.member));
      return;
    case 'zset.add': {
      const member = fromB64(op.member);
      await c('ZADD', key, String(op.score), member);
      if (op.previousMember && !fromB64(op.previousMember).equals(member)) await c('ZREM', key, fromB64(op.previousMember));
      return;
    }
    case 'zset.remove':
      await c('ZREM', key, ...op.members.map(fromB64));
      return;
    case 'stream.add':
      await c('XADD', key, op.id || '*', ...op.fields.flatMap((f) => [fromB64(f.field), fromB64(f.value)]));
      return;
    case 'stream.del':
      await c('XDEL', key, ...op.ids);
      return;
    case 'stream.trim':
      await c('XTRIM', key, 'MAXLEN', op.maxLen);
      return;
    case 'stream.group-create':
      await c('XGROUP', 'CREATE', key, op.group, op.id || '$', 'MKSTREAM');
      return;
    case 'stream.group-destroy':
      await c('XGROUP', 'DESTROY', key, op.group);
      return;
    case 'json.set':
      assertJson(op.text);
      await c('JSON.SET', key, op.path, op.text);
      return;
    case 'expire':
      if (op.ttlSec === null) await c('PERSIST', key);
      else await c('EXPIRE', key, op.ttlSec);
      return;
    case 'rename': {
      const renamed = await c(op.overwrite ? 'RENAME' : 'RENAMENX', key, fromB64(op.newKey));
      if (!op.overwrite && asInt(renamed) === 0) throw new HttpError(409, 'Já existe uma chave com esse nome');
      return;
    }
    case 'copy': {
      const copied = await c('COPY', key, fromB64(op.newKey), ...(op.overwrite ? ['REPLACE'] : []));
      if (asInt(copied) === 0) throw new HttpError(409, 'Já existe uma chave com esse nome');
      return;
    }
    case 'delete':
      await unlink(client, [key]);
      return;
  }
}

function assertJson(text: string): void {
  try {
    JSON.parse(text);
  } catch (error) {
    throw new HttpError(400, `JSON inválido: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** UNLINK (apaga em segundo plano); DEL no Redis < 4. Uma a uma em cluster (slots diferentes). */
export async function unlink(client: Client, keys: Buffer[]): Promise<number> {
  if (keys.length === 0) return 0;
  const run = async (command: string) => {
    if (client instanceof Cluster) {
      const results = await Promise.all(keys.map((k) => client.callBuffer(command, k)));
      return results.reduce<number>((sum, r) => sum + asInt(r), 0);
    }
    return asInt(await client.callBuffer(command, ...keys));
  };
  try {
    return await run('UNLINK');
  } catch (error) {
    if (isUnknownCommand(error)) return run('DEL');
    throw error;
  }
}

export async function createKey(target: Target, req: CreateKeyRequest): Promise<void> {
  const client = await target.client(req.db);
  const key = fromB64(req.key);
  if (asInt(await client.callBuffer('EXISTS', key)) > 0) throw new HttpError(409, 'Já existe uma chave com esse nome');
  const c = (command: string, ...args: (string | number | Buffer)[]) => client.callBuffer(command, ...args);
  const { data } = req;
  switch (data.type) {
    case 'string':
      await c('SET', key, fromB64(data.value), 'NX');
      break;
    case 'hash':
      await c('HSET', key, ...data.fields.flatMap((f) => [fromB64(f.field), fromB64(f.value)]));
      break;
    case 'list':
      await c('RPUSH', key, ...data.values.map(fromB64));
      break;
    case 'set':
      await c('SADD', key, ...data.members.map(fromB64));
      break;
    case 'zset':
      await c('ZADD', key, ...data.items.flatMap((i) => [String(i.score), fromB64(i.member)]));
      break;
    case 'stream':
      await c('XADD', key, '*', ...data.fields.flatMap((f) => [fromB64(f.field), fromB64(f.value)]));
      break;
    case 'ReJSON-RL':
      assertJson(data.text);
      await c('JSON.SET', key, '$', data.text, 'NX');
      break;
  }
  if (req.ttlSec !== null) await c('EXPIRE', key, req.ttlSec);
}
