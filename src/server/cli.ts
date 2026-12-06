import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { parseRedisUrl } from '../shared/redis-url';
import { createAppServer } from './http';
import { JobRegistry } from './jobs';
import { ConnectionManager } from './redis';
import { ConnectionStore } from './store';
import { StreamRegistry } from './streams';
import { DATA_DIR, errorMessage } from './util';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const HELP = `olhy-redis-view — ver, gerenciar e consultar bancos Redis pelo navegador

Uso:
  olhy-redis-view [redis://…]    Abre a interface (http://127.0.0.1:4800)
      --port <n>                 Porta (padrão 4800)
      --url <redis://…>          Abre já com esta conexão (não é salva). Também lê REDIS_URL.
      --read-only                A conexão de --url/REDIS_URL fica somente leitura
      --no-open                  Não abrir o navegador

Variáveis: REDIS_URL, REDIS_VIEW_HOME (onde ficam as conexões, padrão ~/.olhy-redis-view)`;

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    // `pnpm dev -- --flag` repassa um "--" solto; sem isso ele encerraria as opções.
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    allowPositionals: true,
    options: {
      port: { type: 'string' },
      url: { type: 'string' },
      'read-only': { type: 'boolean' },
      dev: { type: 'boolean' },
      'no-open': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || positionals[0] === 'help') {
    console.log(HELP);
    return;
  }
  const positionalUrl = positionals.find((p) => /^rediss?:\/\//.test(p));
  const unknown = positionals.find((p) => p !== 'serve' && p !== positionalUrl);
  if (unknown) throw new Error(`Argumento desconhecido "${unknown}".\n\n${HELP}`);

  await serve({
    port: z.coerce.number().int().min(1).max(65_535).parse(values.port ?? '4800'),
    url: values.url ?? positionalUrl ?? process.env.REDIS_URL ?? null,
    readOnly: values['read-only'] ?? false,
    dev: values.dev ?? false,
    open: !(values['no-open'] ?? false),
  });
}

interface ServeOptions {
  port: number;
  url: string | null;
  readOnly: boolean;
  dev: boolean;
  open: boolean;
}

async function serve(options: ServeOptions): Promise<void> {
  const host = '127.0.0.1';
  const store = new ConnectionStore();
  const connections = new ConnectionManager();
  const streams = new StreamRegistry();
  const jobs = new JobRegistry();

  let initial: string | null = null;
  if (options.url) {
    const input = parseRedisUrl(options.url);
    initial = store.addTemporary({ ...input, name: `${input.host}:${input.port}`, readOnly: options.readOnly }).id;
  }

  let devMiddleware: Parameters<typeof createAppServer>[0]['devMiddleware'];
  let closeVite: (() => Promise<void>) | undefined;
  if (options.dev) {
    const { createServer: createVite } = await import('vite');
    const vite = await createVite({
      configFile: join(PROJECT_ROOT, 'vite.config.ts'),
      server: { middlewareMode: true },
      appType: 'spa',
    });
    devMiddleware = (req, res, next) => vite.middlewares(req, res, next);
    closeVite = () => vite.close();
  }

  const sessionToken = randomBytes(32).toString('base64url');
  const server = createAppServer({
    host,
    sessionToken,
    store,
    connections,
    streams,
    jobs,
    staticDir: join(PROJECT_ROOT, 'dist', 'web'),
    devMiddleware,
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', (error) => {
      reject(/EADDRINUSE/.test(errorMessage(error)) ? new Error(`A porta ${options.port} está ocupada. Use --port.`) : error);
    });
    server.listen(options.port, host, () => resolveListen());
  });

  const nextPath = initial ? `/?c=${encodeURIComponent(initial)}` : '/';
  const url = `http://${host}:${options.port}/auth?token=${encodeURIComponent(sessionToken)}&next=${encodeURIComponent(nextPath)}`;
  console.log(`olhy-redis-view rodando em ${url}`);
  console.log(`conexões salvas em ${DATA_DIR}`);
  if (options.open) openBrowser(url);

  let closing = false;
  const shutdown = () => {
    if (closing) process.exit(1);
    closing = true;
    streams.closeAll();
    connections.closeAll();
    server.close();
    void (closeVite?.() ?? Promise.resolve()).finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => undefined).unref();
  } catch {
    // Sem navegador disponível: a URL já foi impressa.
  }
}

main().catch((error: unknown) => {
  console.error(`olhy-redis-view: ${errorMessage(error)}`);
  process.exit(1);
});
