import { readFileSync } from 'node:fs';
import type { ConnectionOptions } from 'node:tls';

import { Cluster, Redis, type RedisOptions } from 'ioredis';

import { parseNodes } from '../shared/redis-url';
import type { ConnectionConfig } from '../shared/schema';
import { openTunnel, type Tunnel } from './ssh';
import { errorMessage, expandHome, HttpError } from './util';

export type Client = Redis | Cluster;

const IDLE_CLOSE_MS = 10 * 60_000;
const CONNECT_TIMEOUT_MS = 10_000;

function tlsOptions(config: ConnectionConfig, host: string): ConnectionOptions | undefined {
  if (!config.tls) return undefined;
  const read = (path: string, what: string) => {
    try {
      return readFileSync(expandHome(path));
    } catch (error) {
      throw new Error(`Não foi possível ler ${what} (${path}): ${errorMessage(error)}`, { cause: error });
    }
  };
  const options: ConnectionOptions = {
    rejectUnauthorized: config.tlsRejectUnauthorized,
    servername: config.tlsServername || host,
  };
  if (config.tlsCaPath) options.ca = read(config.tlsCaPath, 'a CA');
  if (config.tlsCertPath) options.cert = read(config.tlsCertPath, 'o certificado do cliente');
  if (config.tlsKeyPath) options.key = read(config.tlsKeyPath, 'a chave do certificado');
  return options;
}

function baseOptions(config: ConnectionConfig, db: number, host: string): RedisOptions {
  return {
    username: config.username || undefined,
    password: config.password || undefined,
    db,
    tls: tlsOptions(config, host),
    connectTimeout: CONNECT_TIMEOUT_MS,
    maxRetriesPerRequest: 1,
    connectionName: 'olhy-redis-view',
    lazyConnect: true,
    // Poucas tentativas: uma ferramenta interativa deve mostrar o erro, não travar.
    retryStrategy: (times) => (times > 3 ? null : Math.min(times * 500, 2_000)),
  };
}

/** Mensagens de conexão em português e com a causa provável. */
export function friendlyConnectError(error: unknown, config: ConnectionConfig): Error {
  const message = errorMessage(error);
  const where = config.mode === 'standalone' ? `${config.host}:${config.port}` : config.nodes || config.host;
  if (/ECONNREFUSED/.test(message)) return new HttpError(502, `Conexão recusada em ${where}. O Redis está rodando nessa porta?`);
  if (/ENOTFOUND|EAI_AGAIN/.test(message)) return new HttpError(502, `Host não encontrado: ${where}`);
  if (/ETIMEDOUT|timeout/i.test(message)) return new HttpError(502, `Sem resposta de ${where} (tempo esgotado). Firewall, VPN ou TLS?`);
  if (/WRONGPASS|NOAUTH|invalid password|invalid username/i.test(message)) return new HttpError(502, 'Usuário ou senha inválidos');
  if (/self[- ]signed|unable to verify|certificate/i.test(message)) {
    return new HttpError(502, `Certificado TLS não confiável (${message}). Informe a CA ou desligue "Verificar certificado".`);
  }
  if (/wrong version number|packet length too long/i.test(message)) return new HttpError(502, 'TLS não bate: o servidor usa TLS? Ligue/desligue o TLS na conexão.');
  return new HttpError(502, message);
}

/**
 * Uma conexão configurada. Mantém um cliente por banco (SELECT por requisição
 * seria uma corrida entre abas), o túnel SSH e fecha tudo depois de 10 min parada.
 */
export class Target {
  private readonly clients = new Map<number, Promise<Client>>();
  private tunnel: Promise<Tunnel> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  /** O servidor não aceita `SCAN … TYPE` (Redis < 6): filtra depois. */
  scanTypeUnsupported = false;
  readonly cache = new Map<string, unknown>();

  constructor(readonly config: ConnectionConfig) {}

  get isCluster(): boolean {
    return this.config.mode === 'cluster';
  }

  async client(db: number): Promise<Client> {
    this.touch();
    if (this.isCluster && db !== 0) throw new HttpError(400, 'Redis Cluster só tem o banco 0');
    let pending = this.clients.get(db);
    if (!pending) {
      pending = this.create(db);
      this.clients.set(db, pending);
      pending.catch(() => this.clients.delete(db));
    }
    return pending;
  }

  /** Nós onde as chaves moram: os mestres no cluster; senão o próprio cliente. */
  async masters(db: number): Promise<Redis[]> {
    const client = await this.client(db);
    if (client instanceof Cluster) return client.nodes('master');
    return [client];
  }

  /** Um nó específico (INFO, CONFIG, CLIENT LIST, MONITOR são por nó). */
  async node(index: number, db = 0): Promise<Redis> {
    const nodes = await this.masters(this.isCluster ? 0 : db);
    const node = nodes[index] ?? nodes[0];
    if (!node) throw new HttpError(502, 'Nenhum nó disponível');
    return node;
  }

  /** Conexão nova e só sua (Pub/Sub, comandos bloqueantes). Feche ao terminar. */
  async dedicated(db: number): Promise<Client> {
    this.touch();
    const client = await this.client(db);
    const copy: Client = client instanceof Cluster ? client.duplicate() : client.duplicate();
    copy.on('error', () => undefined);
    try {
      await copy.connect();
    } catch (error) {
      copy.disconnect();
      throw friendlyConnectError(error, this.config);
    }
    return copy;
  }

  close(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    for (const pending of this.clients.values()) void pending.then((c) => c.disconnect()).catch(() => undefined);
    this.clients.clear();
    void this.tunnel?.then((t) => t.close()).catch(() => undefined);
    this.tunnel = null;
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS);
    this.idleTimer.unref();
  }

  private async endpoint(): Promise<{ host: string; port: number }> {
    const { config } = this;
    if (!config.sshEnabled) return { host: config.host, port: config.port };
    if (config.mode !== 'standalone') throw new HttpError(400, 'Túnel SSH só funciona com Redis standalone');
    this.tunnel ??= openTunnel(config, config.host, config.port);
    try {
      const tunnel = await this.tunnel;
      return { host: '127.0.0.1', port: tunnel.port };
    } catch (error) {
      this.tunnel = null;
      throw new HttpError(502, errorMessage(error));
    }
  }

  private async create(db: number): Promise<Client> {
    const { config } = this;
    let client: Client;
    if (config.mode === 'cluster') {
      const seeds = parseNodes(config.nodes || `${config.host}:${config.port}`, 6379);
      if (seeds.length === 0) throw new HttpError(400, 'Informe ao menos um nó do cluster');
      const first = seeds[0]?.host ?? config.host;
      const base = baseOptions(config, 0, first);
      client = new Cluster(seeds, {
        redisOptions: {
          username: base.username,
          password: base.password,
          tls: base.tls,
          connectTimeout: base.connectTimeout,
          maxRetriesPerRequest: base.maxRetriesPerRequest,
          connectionName: base.connectionName,
        },
        lazyConnect: true,
        scaleReads: 'master',
        clusterRetryStrategy: (times) => (times > 3 ? null : 1_000),
        // Endpoints com TLS (ex.: ElastiCache) precisam do nome original no SNI.
        dnsLookup: (address, callback) => callback(null, address),
      });
    } else if (config.mode === 'sentinel') {
      const sentinels = parseNodes(config.nodes || `${config.host}:${config.port}`, 26379);
      if (sentinels.length === 0) throw new HttpError(400, 'Informe ao menos um sentinel');
      client = new Redis({
        ...baseOptions(config, db, sentinels[0]?.host ?? config.host),
        sentinels,
        name: config.masterName,
        sentinelUsername: config.sentinelUsername || undefined,
        sentinelPassword: config.sentinelPassword || undefined,
        enableTLSForSentinelMode: config.tls,
      });
    } else {
      const { host, port } = await this.endpoint();
      client = new Redis({ ...baseOptions(config, db, config.host), host, port });
    }
    client.on('error', () => undefined);
    client.on('end', () => this.clients.delete(db));
    try {
      await client.connect();
    } catch (error) {
      client.disconnect();
      throw friendlyConnectError(error, config);
    }
    return client;
  }
}

export class ConnectionManager {
  private readonly targets = new Map<string, Target>();

  get(config: ConnectionConfig): Target {
    const current = this.targets.get(config.id);
    if (current && current.config === config) return current;
    current?.close();
    const target = new Target(config);
    this.targets.set(config.id, target);
    return target;
  }

  drop(id: string): void {
    this.targets.get(id)?.close();
    this.targets.delete(id);
  }

  closeAll(): void {
    for (const target of this.targets.values()) target.close();
    this.targets.clear();
  }
}
