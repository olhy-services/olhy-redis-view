import type { ConnectionInput } from './schema';

export const DEFAULT_CONNECTION: ConnectionInput = {
  name: '',
  mode: 'standalone',
  host: '127.0.0.1',
  port: 6379,
  nodes: '',
  masterName: 'mymaster',
  username: '',
  password: '',
  sentinelUsername: '',
  sentinelPassword: '',
  db: 0,
  tls: false,
  tlsRejectUnauthorized: true,
  tlsCaPath: '',
  tlsCertPath: '',
  tlsKeyPath: '',
  tlsServername: '',
  sshEnabled: false,
  sshHost: '',
  sshPort: 22,
  sshUsername: '',
  sshAuth: 'key',
  sshPassword: '',
  sshKeyPath: '',
  sshPassphrase: '',
  readOnly: false,
  env: 'development',
  delimiter: ':',
};

/**
 * `redis://[usuário[:senha]@]host[:porta][/db]` ou `rediss://` (TLS).
 * Também aceita `?db=N`. Devolve só os campos que a URL define.
 */
export function parseRedisUrl(raw: string): ConnectionInput {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('URL inválida. Exemplo: redis://usuario:senha@host:6379/0');
  }
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    throw new Error('A URL precisa começar com redis:// ou rediss://');
  }
  const dbFromPath = url.pathname.replace(/^\//, '');
  const dbText = dbFromPath || url.searchParams.get('db') || '0';
  const db = Number(dbText);
  if (!Number.isInteger(db) || db < 0) throw new Error(`Banco inválido na URL: "${dbText}"`);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return {
    ...DEFAULT_CONNECTION,
    name: host || 'redis',
    host: host || '127.0.0.1',
    port: url.port ? Number(url.port) : 6379,
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    db,
    tls: url.protocol === 'rediss:',
  };
}

/** "a:1, b:2 c" → [{host:a,port:1},{host:b,port:2},{host:c,port:padrão}] */
export function parseNodes(text: string, defaultPort: number): { host: string; port: number }[] {
  return text
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map((entry) => {
      const ipv6 = /^\[(.+)\](?::(\d+))?$/.exec(entry);
      if (ipv6?.[1]) return { host: ipv6[1], port: ipv6[2] ? Number(ipv6[2]) : defaultPort };
      const sep = entry.lastIndexOf(':');
      if (sep > 0 && /^\d+$/.test(entry.slice(sep + 1))) return { host: entry.slice(0, sep), port: Number(entry.slice(sep + 1)) };
      return { host: entry, port: defaultPort };
    });
}
