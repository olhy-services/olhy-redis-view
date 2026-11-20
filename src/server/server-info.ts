import type { DatabaseInfo, Info, Slowlog } from '../shared/schema';
import { parseClientLine, parseInfo, parseKeyspace } from '../shared/info';
import type { Target } from './redis';
import { asArray, asInt, asPairs, asText, optional } from './util';

/** Nome do servidor: Valkey, Dragonfly, KeyDB e Redis falam o mesmo protocolo. */
function serverName(server: Record<string, string> | undefined): string {
  if (!server) return 'Redis';
  if (server.valkey_version) return 'Valkey';
  if (server.dragonfly_version) return 'Dragonfly';
  if (server.server_name) return server.server_name;
  return 'Redis';
}

export async function databaseInfo(target: Target): Promise<DatabaseInfo> {
  const node = await target.node(0, target.config.db);
  const started = performance.now();
  await node.callBuffer('PING');
  const latencyMs = performance.now() - started;

  const [infoRaw, dbConfig, modulesRaw] = await Promise.all([
    node.callBuffer('INFO'),
    target.isCluster ? Promise.resolve(null) : optional(node.callBuffer('CONFIG', 'GET', 'databases')),
    optional(node.callBuffer('MODULE', 'LIST')),
  ]);
  const info = parseInfo(asText(infoRaw));
  const keyspace = target.isCluster ? await clusterKeyspace(target) : parseKeyspace(info.keyspace);
  const configured = dbConfig === null ? null : Number(asText(asArray(dbConfig)[1] ?? '0'));
  const highest = Math.max(-1, ...keyspace.map((k) => k.db));
  const dbCount = target.isCluster ? 1 : Math.max(configured && configured > 0 ? configured : 16, highest + 1);

  const modules = asArray(modulesRaw).map((m) => {
    const map = asPairs(m);
    return { name: asText(map.get('name') ?? ''), version: asText(map.get('ver') ?? '') };
  });

  const nodes = target.isCluster
    ? (await target.masters(0)).map((n) => `${n.options.host ?? '?'}:${n.options.port ?? '?'}`)
    : [];

  return {
    server: serverName(info.server),
    version: info.server?.valkey_version ?? info.server?.redis_version ?? '?',
    mode: info.server?.redis_mode ?? target.config.mode,
    role: info.replication?.role ?? '?',
    dbCount,
    keyspace,
    modules,
    nodes,
    latencyMs,
  };
}

async function clusterKeyspace(target: Target): Promise<DatabaseInfo['keyspace']> {
  const masters = await target.masters(0);
  const parts = await Promise.all(masters.map(async (n) => parseKeyspace(parseInfo(asText(await n.callBuffer('INFO', 'keyspace'))).keyspace)));
  let keys = 0;
  let expires = 0;
  for (const part of parts.flat()) {
    keys += part.keys;
    expires += part.expires;
  }
  return [{ db: 0, keys, expires }];
}

export async function serverInfo(target: Target, node: number): Promise<Info> {
  const redis = await target.node(node, target.config.db);
  const text = asText(await redis.callBuffer('INFO', 'all').catch(() => redis.callBuffer('INFO')));
  const sections = parseInfo(text);
  // commandstats/latencystats deixam o INFO pesado; ficam de fora do painel.
  delete sections.latencystats;
  return { at: Date.now(), sections };
}

export async function clientList(target: Target, node: number): Promise<Record<string, string>[]> {
  const redis = await target.node(node, target.config.db);
  const text = asText(await redis.callBuffer('CLIENT', 'LIST'));
  return text
    .split('\n')
    .filter((l) => l.trim())
    .map(parseClientLine);
}

export async function killClient(target: Target, node: number, id: string): Promise<void> {
  const redis = await target.node(node, target.config.db);
  await redis.callBuffer('CLIENT', 'KILL', 'ID', id);
}

export async function slowlog(target: Target, node: number): Promise<Slowlog> {
  const redis = await target.node(node, target.config.db);
  const [raw, threshold, maxLen] = await Promise.all([
    redis.callBuffer('SLOWLOG', 'GET', 128),
    optional(redis.callBuffer('CONFIG', 'GET', 'slowlog-log-slower-than')),
    optional(redis.callBuffer('CONFIG', 'GET', 'slowlog-max-len')),
  ]);
  const configNumber = (value: unknown) => {
    if (value === null) return null;
    const second = asArray(value)[1];
    return second === undefined ? null : asInt(second);
  };
  return {
    entries: asArray(raw).map((e) => {
      const items = asArray(e);
      return {
        id: asInt(items[0]),
        at: asInt(items[1]) * 1000,
        durationUs: asInt(items[2]),
        args: asArray(items[3]).map((a) => asText(a)),
        client: items[4] === undefined ? '' : asText(items[4]),
        clientName: items[5] === undefined ? '' : asText(items[5]),
      };
    }),
    thresholdUs: configNumber(threshold),
    maxLen: configNumber(maxLen),
  };
}

export async function resetSlowlog(target: Target, node: number): Promise<void> {
  const redis = await target.node(node, target.config.db);
  await redis.callBuffer('SLOWLOG', 'RESET');
}

export async function configList(target: Target, node: number): Promise<{ name: string; value: string }[]> {
  const redis = await target.node(node, target.config.db);
  const items = [...asPairs(await redis.callBuffer('CONFIG', 'GET', '*'))].map(([name, value]) => ({ name, value: asText(value) }));
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

export async function configSet(target: Target, node: number, name: string, value: string): Promise<void> {
  const redis = await target.node(node, target.config.db);
  await redis.callBuffer('CONFIG', 'SET', name, value);
}
