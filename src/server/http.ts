import { timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

import type { ZodType } from 'zod';

import {
  AnalysisRequestSchema,
  BulkDeleteRequestSchema,
  CommandRequestSchema,
  ConfigSetSchema,
  ConnectionIdSchema,
  ConnectionInputSchema,
  ConnectionTestRequestSchema,
  CreateKeyRequestSchema,
  DbSchema,
  DeleteKeysRequestSchema,
  ExportFileSchema,
  ExportRequestSchema,
  KeyOpRequestSchema,
  KeyRequestSchema,
  KillClientSchema,
  NodeQuerySchema,
  PublishRequestSchema,
  ScanRequestSchema,
  SubscribeRequestSchema,
  ValueRequestSchema,
} from '../shared/schema';
import { commandDocs, runCommand } from './commands';
import { analyzeMemory, bulkDelete, exportKeys, importKeys, JobRegistry } from './jobs';
import { applyOp, createKey, fromB64, isDestructive, keyMeta, readValue, scanPage, unlink } from './keys';
import { type ConnectionManager, Target } from './redis';
import {
  clientList,
  configList,
  configSet,
  databaseInfo,
  killClient,
  resetSlowlog,
  serverInfo,
  slowlog,
} from './server-info';
import { type ConnectionStore, summarize } from './store';
import type { StreamRegistry } from './streams';
import { asArray, asInt, asText, errorMessage, HttpError, isReplyError } from './util';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_IMPORT_BYTES = 512 * 1024 * 1024;
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

interface Context {
  req: IncomingMessage;
  res: ServerResponse;
  params: string[];
  url: URL;
}

type Handler = (ctx: Context) => Promise<unknown>;

/** Resposta já escrita pelo handler (SSE, download). */
const HANDLED = Symbol('handled');

export interface ServerOptions {
  host: string;
  sessionToken: string;
  store: ConnectionStore;
  connections: ConnectionManager;
  streams: StreamRegistry;
  jobs: JobRegistry;
  staticDir: string;
  devMiddleware?: (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
}

const SESSION_COOKIE = 'olhy_redis_view_sid';

function safeTokenMatch(candidate: string | undefined, expected: string): boolean {
  if (!candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return undefined;
}

function isAuthorizedPeer(req: IncomingMessage, expectedToken: string): boolean {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ') && safeTokenMatch(auth.slice(7).trim(), expectedToken)) {
    return true;
  }
  return safeTokenMatch(readCookie(req, SESSION_COOKIE), expectedToken);
}

export function createAppServer(options: ServerOptions): Server {
  const { store, connections, streams, jobs } = options;
  const routes: { method: string; pattern: RegExp; handler: Handler; maxBytes: number }[] = [];
  const on = (method: string, path: string, handler: Handler, maxBytes = MAX_BODY_BYTES) => {
    routes.push({ method, pattern: new RegExp(`^${path.replace(/:\w+/g, '([^/]+)')}$`), handler, maxBytes });
  };
  const ok = { ok: true } as const;

  const target = async (ctx: Context): Promise<Target> => {
    const id = parse(ConnectionIdSchema, decodeURIComponent(ctx.params[0] ?? ''));
    return connections.get(await store.get(id));
  };
  const body = <T>(ctx: Context, schema: ZodType<T>, maxBytes = MAX_BODY_BYTES) =>
    readJson(ctx.req, maxBytes).then((value) => parse(schema, value));
  const nodeOf = (ctx: Context) => parse(NodeQuerySchema, Object.fromEntries(ctx.url.searchParams)).node;

  const writable = (t: Target) => {
    if (t.config.readOnly) throw new HttpError(403, 'Conexão somente leitura. Desligue isso na edição da conexão para alterar dados.', 'READ_ONLY');
  };
  const typed = (t: Target, confirmName: string | undefined) => {
    if (t.config.env === 'production' && confirmName !== t.config.name) {
      throw new HttpError(409, 'Conexão de produção: digite o nome da conexão para confirmar.', 'CONFIRM_NAME');
    }
  };

  // ------------------------------------------------------------------ conexões
  on('GET', '/api/connections', async () => ({ connections: (await store.list()).map(summarize) }));
  on('POST', '/api/connections', async (ctx) => summarize(await store.create(await body(ctx, ConnectionInputSchema))));
  on('PUT', '/api/connections/:id', async (ctx) => {
    const id = parse(ConnectionIdSchema, ctx.params[0]);
    const saved = await store.update(id, await body(ctx, ConnectionInputSchema));
    connections.drop(id);
    return summarize(saved);
  });
  on('DELETE', '/api/connections/:id', async (ctx) => {
    const id = parse(ConnectionIdSchema, ctx.params[0]);
    await store.remove(id);
    connections.drop(id);
    return ok;
  });
  on('POST', '/api/connections/test', async (ctx) => {
    const request = await body(ctx, ConnectionTestRequestSchema);
    const probe = new Target(await store.resolve(request.id, request.input));
    try {
      const info = await databaseInfo(probe);
      return { server: info.server, version: info.version, mode: info.mode, latencyMs: info.latencyMs };
    } finally {
      probe.close();
    }
  });

  // ------------------------------------------------------------------ banco e chaves
  on('GET', '/api/c/:id/info', async (ctx) => databaseInfo(await target(ctx)));
  on('POST', '/api/c/:id/scan', async (ctx) => scanPage(await target(ctx), await body(ctx, ScanRequestSchema)));
  on('POST', '/api/c/:id/key/meta', async (ctx) => {
    const req = await body(ctx, KeyRequestSchema);
    return keyMeta(await target(ctx), req.db, fromB64(req.key));
  });
  on('POST', '/api/c/:id/key/value', async (ctx) => readValue(await target(ctx), await body(ctx, ValueRequestSchema)));
  on('POST', '/api/c/:id/key/op', async (ctx) => {
    const t = await target(ctx);
    const req = await body(ctx, KeyOpRequestSchema);
    writable(t);
    if (isDestructive(req.op)) typed(t, req.confirmName);
    await applyOp(t, req.db, fromB64(req.key), req.op);
    return ok;
  });
  on('POST', '/api/c/:id/key/create', async (ctx) => {
    const t = await target(ctx);
    writable(t);
    await createKey(t, await body(ctx, CreateKeyRequestSchema));
    return ok;
  });
  on('POST', '/api/c/:id/keys/delete', async (ctx) => {
    const t = await target(ctx);
    const req = await body(ctx, DeleteKeysRequestSchema);
    writable(t);
    typed(t, req.confirmName);
    return { deleted: await unlink(await t.client(req.db), req.keys.map(fromB64)) };
  });

  // ------------------------------------------------------------------ workbench
  on('POST', '/api/c/:id/command', async (ctx) => {
    const req = await body(ctx, CommandRequestSchema);
    return runCommand(await target(ctx), req.db, req.line, { confirmed: req.confirmed, confirmName: req.confirmName });
  });
  on('GET', '/api/c/:id/commands', async (ctx) => ({ commands: await commandDocs(await target(ctx)) }));

  // ------------------------------------------------------------------ servidor
  on('GET', '/api/c/:id/server/info', async (ctx) => serverInfo(await target(ctx), nodeOf(ctx)));
  on('GET', '/api/c/:id/server/clients', async (ctx) => ({ clients: await clientList(await target(ctx), nodeOf(ctx)) }));
  on('POST', '/api/c/:id/server/clients/kill', async (ctx) => {
    const t = await target(ctx);
    const req = await body(ctx, KillClientSchema);
    writable(t);
    await killClient(t, req.node, req.id);
    return ok;
  });
  on('GET', '/api/c/:id/server/slowlog', async (ctx) => slowlog(await target(ctx), nodeOf(ctx)));
  on('POST', '/api/c/:id/server/slowlog/reset', async (ctx) => {
    const t = await target(ctx);
    writable(t);
    await resetSlowlog(t, nodeOf(ctx));
    return ok;
  });
  on('GET', '/api/c/:id/server/config', async (ctx) => ({ items: await configList(await target(ctx), nodeOf(ctx)) }));
  on('POST', '/api/c/:id/server/config', async (ctx) => {
    const t = await target(ctx);
    const req = await body(ctx, ConfigSetSchema);
    writable(t);
    typed(t, req.confirmName);
    await configSet(t, req.node, req.name, req.value);
    return ok;
  });

  // ------------------------------------------------------------------ tarefas longas
  on('POST', '/api/c/:id/jobs/delete', async (ctx) => {
    const t = await target(ctx);
    const req = await body(ctx, BulkDeleteRequestSchema);
    if (!req.dryRun) {
      writable(t);
      typed(t, req.confirmName);
    }
    return { jobId: jobs.start('delete', bulkDelete(t, req.db, req.match, req.type, req.dryRun)) };
  });
  on('POST', '/api/c/:id/jobs/export', async (ctx) => {
    const t = await target(ctx);
    const req = await body(ctx, ExportRequestSchema);
    return { jobId: jobs.start('export', exportKeys(t, req.db, req.keys, req.match, req.type)) };
  });
  on(
    'POST',
    '/api/c/:id/jobs/import',
    async (ctx) => {
      const t = await target(ctx);
      const db = parse(DbSchema, Number(ctx.url.searchParams.get('db') ?? '0'));
      const replace = ctx.url.searchParams.get('replace') === '1';
      writable(t);
      if (replace) typed(t, ctx.url.searchParams.get('confirmName') ?? undefined);
      const file = await body(ctx, ExportFileSchema, MAX_IMPORT_BYTES);
      return { jobId: jobs.start('import', importKeys(t, db, file, replace)) };
    },
    MAX_IMPORT_BYTES,
  );
  on('POST', '/api/c/:id/jobs/analysis', async (ctx) => {
    const t = await target(ctx);
    const req = await body(ctx, AnalysisRequestSchema);
    return { jobId: jobs.start('analysis', analyzeMemory(t, req.db, req.match, req.limit)) };
  });
  on('GET', '/api/jobs/:id', async (ctx) => {
    const job = jobs.get(ctx.params[0] ?? '');
    if (!job) throw new HttpError(404, 'Tarefa não encontrada (ela expira 30 min depois de terminar)');
    return job.status;
  });
  on('POST', '/api/jobs/:id/cancel', async (ctx) => {
    jobs.cancel(ctx.params[0] ?? '');
    return ok;
  });
  on('GET', '/api/jobs/:id/download', async (ctx) => {
    const job = jobs.get(ctx.params[0] ?? '');
    if (!job?.download) throw new HttpError(404, 'Arquivo não disponível');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    ctx.res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="redis-export-${stamp}.json"`,
      'Content-Length': job.download.length,
      'X-Content-Type-Options': 'nosniff',
    });
    ctx.res.end(job.download);
    return HANDLED;
  });

  // ------------------------------------------------------------------ pub/sub e monitor
  on('POST', '/api/c/:id/pubsub/subscribe', async (ctx) => {
    const t = await target(ctx);
    const req = await body(ctx, SubscribeRequestSchema);
    if (req.channels.length + req.patterns.length === 0) throw new HttpError(400, 'Informe ao menos um canal ou padrão');
    return { streamId: await streams.subscribe(t, t.isCluster ? 0 : t.config.db, req.channels, req.patterns) };
  });
  on('POST', '/api/c/:id/pubsub/publish', async (ctx) => {
    const t = await target(ctx);
    const req = await body(ctx, PublishRequestSchema);
    writable(t);
    const client = await t.client(t.isCluster ? 0 : t.config.db);
    return { receivers: asInt(await client.callBuffer('PUBLISH', req.channel, fromB64(req.message))) };
  });
  on('GET', '/api/c/:id/pubsub/channels', async (ctx) => {
    const t = await target(ctx);
    const node = await t.node(nodeOf(ctx), t.config.db);
    const pattern = ctx.url.searchParams.get('pattern') || '*';
    const names = asArray(await node.callBuffer('PUBSUB', 'CHANNELS', pattern)).map((c) => asText(c));
    const counts = names.length ? asArray(await node.callBuffer('PUBSUB', 'NUMSUB', ...names)) : [];
    const channels = names.map((name, i) => ({ name, subscribers: asInt(counts[i * 2 + 1] ?? 0) }));
    return { channels, patterns: asInt(await node.callBuffer('PUBSUB', 'NUMPAT')) };
  });
  on('POST', '/api/c/:id/monitor', async (ctx) => ({ streamId: await streams.monitor(await target(ctx), nodeOf(ctx)) }));
  on('GET', '/api/streams/:id', async (ctx) => {
    const stream = streams.get(ctx.params[0] ?? '');
    if (!stream) throw new HttpError(404, 'Fluxo encerrado');
    stream.attach(ctx.res);
    return HANDLED;
  });
  on('POST', '/api/streams/:id/stop', async (ctx) => {
    streams.get(ctx.params[0] ?? '')?.close(null);
    return ok;
  });

  return createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (!res.headersSent) sendJson(res, 500, { error: errorMessage(error) });
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Proteção contra DNS rebinding: só aceita Host local.
    const host = req.headers.host ?? '';
    const hostname = host.replace(/:\d+$/, '');
    if (!LOCAL_HOSTNAMES.has(hostname) && hostname !== options.host) {
      sendJson(res, 403, { error: 'Host não permitido' });
      return;
    }
    const url = new URL(req.url ?? '/', `http://${host}`);

    if (url.pathname === '/auth' && (req.method ?? 'GET') === 'GET') {
      const provided = url.searchParams.get('token') ?? undefined;
      if (!safeTokenMatch(provided, options.sessionToken)) {
        sendJson(res, 401, { error: 'Token de sessão inválido' });
        return;
      }
      const rawNext = url.searchParams.get('next') ?? '/';
      const safeNext = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/';
      res.writeHead(302, {
        'Set-Cookie': `${SESSION_COOKIE}=${options.sessionToken}; HttpOnly; SameSite=Strict; Path=/`,
        Location: safeNext,
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    if (!url.pathname.startsWith('/api/')) {
      if (options.devMiddleware) {
        options.devMiddleware(req, res, () => sendJson(res, 404, { error: 'Não encontrado' }));
        return;
      }
      serveStatic(options.staticDir, url.pathname, res);
      return;
    }

    if (!isAuthorizedPeer(req, options.sessionToken)) {
      sendJson(res, 401, { error: 'Não autorizado: abra a URL autenticada exibida no terminal.' });
      return;
    }

    const method = req.method ?? 'GET';
    if (method !== 'GET') {
      // Um site qualquer aberto no navegador não pode mandar comandos para cá:
      // JSON força preflight de CORS (que não respondemos) e a origem tem que ser esta.
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://${host}`) {
        sendJson(res, 403, { error: 'Origem não permitida' });
        return;
      }
      if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
        sendJson(res, 415, { error: 'Envie Content-Type: application/json' });
        return;
      }
    }

    for (const route of routes) {
      if (route.method !== method) continue;
      const match = route.pattern.exec(url.pathname);
      if (!match) continue;
      try {
        const result = await route.handler({ req, res, url, params: match.slice(1) });
        if (result !== HANDLED) sendJson(res, 200, result);
      } catch (error) {
        if (res.headersSent) {
          res.end();
          return;
        }
        if (error instanceof HttpError) {
          sendJson(res, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
        } else if (isReplyError(error)) {
          sendJson(res, 422, { error: error.message, code: 'REDIS' });
        } else {
          sendJson(res, 502, { error: errorMessage(error) });
        }
      }
      return;
    }
    sendJson(res, 404, { error: 'Rota não encontrada' });
  }
}

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
  throw new HttpError(400, `Dados inválidos — ${where}${issue?.message ?? 'formato inesperado'}`);
}

async function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > maxBytes) throw new HttpError(413, 'Corpo da requisição grande demais');
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    throw new HttpError(400, 'JSON inválido');
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

function serveStatic(root: string, pathname: string, res: ServerResponse): void {
  const index = join(root, 'index.html');
  if (!existsSync(index)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Interface não compilada. Rode "pnpm build" ou use "pnpm dev".');
    return;
  }
  const safe = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  let file = join(root, safe);
  if (!file.startsWith(root + sep) || !existsSync(file) || statSync(file).isDirectory()) file = index;
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': file === index ? 'no-store' : 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    ...(file === index ? { 'Content-Security-Policy': CSP } : {}),
  });
  createReadStream(file).pipe(res);
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

