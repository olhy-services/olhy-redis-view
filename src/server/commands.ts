import type { CommandDoc, CommandResult } from '../shared/schema';
import { tokenize } from '../shared/tokenize';
import type { Client, Target } from './redis';
import { toReply } from './reply';
import { asArray, asPairs, asText, HttpError, isReplyError, optional } from './util';

/** Comandos que mudam o estado da conexão compartilhada ou nunca terminam. */
const BLOCKED: Record<string, string> = {
  SUBSCRIBE: 'Use a aba Pub/Sub para assinar canais.',
  PSUBSCRIBE: 'Use a aba Pub/Sub para assinar padrões.',
  SSUBSCRIBE: 'Use a aba Pub/Sub para assinar canais.',
  UNSUBSCRIBE: 'Use a aba Pub/Sub.',
  PUNSUBSCRIBE: 'Use a aba Pub/Sub.',
  SUNSUBSCRIBE: 'Use a aba Pub/Sub.',
  MONITOR: 'Use a aba Monitor.',
  SELECT: 'Troque o banco no seletor do topo.',
  MULTI: 'Transações não funcionam linha a linha aqui. Use EVAL com um script Lua.',
  EXEC: 'Transações não funcionam linha a linha aqui. Use EVAL com um script Lua.',
  DISCARD: 'Transações não funcionam linha a linha aqui.',
  WATCH: 'Transações não funcionam linha a linha aqui.',
  UNWATCH: 'Transações não funcionam linha a linha aqui.',
  QUIT: 'A conexão é gerenciada pelo olhy-redis-view.',
  RESET: 'A conexão é gerenciada pelo olhy-redis-view.',
  HELLO: 'A conexão é gerenciada pelo olhy-redis-view (RESP2).',
  AUTH: 'Configure usuário e senha na conexão.',
  SYNC: 'Comando de replicação.',
  PSYNC: 'Comando de replicação.',
  REPLCONF: 'Comando de replicação.',
};

const BLOCKED_SUB: Record<string, string> = {
  'CLIENT REPLY': 'A conexão é gerenciada pelo olhy-redis-view.',
  'CLIENT TRACKING': 'A conexão é gerenciada pelo olhy-redis-view.',
};

/** Pedem confirmação mesmo fora de produção. */
const DANGEROUS = new Set([
  'FLUSHALL',
  'FLUSHDB',
  'SHUTDOWN',
  'DEBUG',
  'KEYS',
  'SWAPDB',
  'MIGRATE',
  'REPLICAOF',
  'SLAVEOF',
  'FAILOVER',
  'CONFIG SET',
  'CONFIG RESETSTAT',
  'CONFIG REWRITE',
  'SCRIPT FLUSH',
  'FUNCTION FLUSH',
  'FUNCTION DELETE',
  'FUNCTION RESTORE',
  'CLUSTER RESET',
  'CLUSTER FAILOVER',
  'CLUSTER FORGET',
  'CLUSTER FLUSHSLOTS',
  'ACL SETUSER',
  'ACL DELUSER',
  'ACL LOAD',
  'CLIENT KILL',
  'CLIENT PAUSE',
  'SLOWLOG RESET',
  'LATENCY RESET',
  'MODULE LOAD',
  'MODULE UNLOAD',
]);

const KNOWN_BLOCKING = new Set(['BLPOP', 'BRPOP', 'BRPOPLPUSH', 'BLMOVE', 'BLMPOP', 'BZPOPMIN', 'BZPOPMAX', 'BZMPOP', 'WAIT', 'WAITAOF']);

const BLOCKING_LIMIT_MS = 60_000;

interface CommandFlags {
  flags: Set<string>;
  categories: Set<string>;
  hasSubcommands: boolean;
}

async function commandFlags(target: Target, client: Client, name: string): Promise<CommandFlags | null> {
  const cacheKey = `flags:${name}`;
  const cached = target.cache.get(cacheKey);
  if (cached !== undefined) return cached === null ? null : toFlags(cached);
  const raw = await optional(client.callBuffer('COMMAND', 'INFO', name));
  const entry = raw === null ? null : (asArray(raw)[0] ?? null);
  target.cache.set(cacheKey, entry);
  return entry === null ? null : toFlags(entry);
}

function toFlags(entry: unknown): CommandFlags {
  const items = asArray(entry);
  const lower = (v: unknown) => asArray(v).map((x) => asText(x).toLowerCase());
  return {
    flags: new Set(lower(items[2])),
    categories: new Set(lower(items[6])),
    hasSubcommands: asArray(items[9]).length > 0,
  };
}

export interface Classification {
  name: string;
  /** "CONFIG SET" quando há subcomando. */
  fullName: string;
  write: boolean;
  dangerous: boolean;
  blocking: boolean;
}

export async function classify(target: Target, client: Client, args: Uint8Array[]): Promise<Classification> {
  const decoder = new TextDecoder();
  const name = decoder.decode(args[0]).toUpperCase();
  const second = args[1] ? decoder.decode(args[1]).toUpperCase() : '';
  const parent = await commandFlags(target, client, name.toLowerCase());
  let info = parent;
  let fullName = name;
  if (parent?.hasSubcommands && second) {
    fullName = `${name} ${second}`;
    info = (await commandFlags(target, client, `${name.toLowerCase()}|${second.toLowerCase()}`)) ?? parent;
  } else if (DANGEROUS.has(`${name} ${second}`) || BLOCKED_SUB[`${name} ${second}`]) {
    // Redis < 7 não informa subcomandos: usa a lista fixa.
    fullName = `${name} ${second}`;
  }
  const rest = args.slice(1).map((a) => decoder.decode(a).toUpperCase());
  const xreadBlock = (name === 'XREAD' || name === 'XREADGROUP') && rest.includes('BLOCK');
  return {
    name,
    fullName,
    write: info?.flags.has('write') ?? false,
    dangerous: DANGEROUS.has(fullName) || DANGEROUS.has(name),
    // XREAD/XREADGROUP têm a flag "blocking", mas só bloqueiam com BLOCK.
    blocking: KNOWN_BLOCKING.has(name) || xreadBlock,
  };
}

export async function runCommand(
  target: Target,
  db: number,
  line: string,
  options: { confirmed: boolean; confirmName: string | undefined },
): Promise<CommandResult> {
  let args: Uint8Array[];
  try {
    args = tokenize(line);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  }
  if (args.length === 0) throw new HttpError(400, 'Comando vazio');
  const client = await target.client(db);
  const kind = await classify(target, client, args);

  const blockedReason = BLOCKED[kind.name] ?? BLOCKED_SUB[kind.fullName];
  if (blockedReason) throw new HttpError(400, `${kind.fullName} não roda no Workbench. ${blockedReason}`);
  if (target.config.readOnly && (kind.write || kind.dangerous)) {
    throw new HttpError(403, `Conexão somente leitura: ${kind.fullName} altera dados.`, 'READ_ONLY');
  }
  const production = target.config.env === 'production';
  if (production && kind.dangerous && options.confirmName !== target.config.name) {
    throw new HttpError(409, `${kind.fullName} em produção: digite o nome da conexão para confirmar.`, 'CONFIRM_NAME');
  }
  if (!options.confirmed && (kind.dangerous || (production && kind.write))) {
    const why = kind.name === 'KEYS' ? 'KEYS trava o Redis enquanto percorre o banco inteiro.' : 'Este comando altera ou apaga dados.';
    throw new HttpError(409, `${why} Rodar ${kind.fullName}?`, 'CONFIRM');
  }

  const strings = args.map((a) => Buffer.from(a));
  const [command, ...rest] = strings;
  const commandName = command?.toString('utf8') ?? '';
  const started = performance.now();
  let raw: unknown;
  try {
    if (kind.blocking) {
      // Bloqueante: conexão própria com limite, para não travar o resto da interface.
      const own = await target.dedicated(db);
      const timer = setTimeout(() => own.disconnect(), BLOCKING_LIMIT_MS);
      try {
        raw = await own.callBuffer(commandName, ...rest);
      } finally {
        clearTimeout(timer);
        own.disconnect();
      }
    } else {
      raw = await client.callBuffer(commandName, ...rest);
    }
  } catch (error) {
    if (!isReplyError(error)) throw error;
    raw = error;
  }
  const ms = performance.now() - started;
  const decoder = new TextDecoder();
  return { reply: toReply(raw), ms, args: args.map((a) => decoder.decode(a)) };
}

// ---------------------------------------------------------------------------- Documentação

interface ArgDoc {
  name: string;
  type: string;
  token: string;
  display: string;
  optional: boolean;
  multiple: boolean;
  children: ArgDoc[];
}

function parseArg(raw: unknown): ArgDoc {
  const map = asPairs(raw);
  const flags = asArray(map.get('flags')).map((f) => asText(f));
  return {
    name: asText(map.get('name') ?? ''),
    type: asText(map.get('type') ?? ''),
    token: map.has('token') ? asText(map.get('token')) : '',
    display: map.has('display_text') ? asText(map.get('display_text')) : '',
    optional: flags.includes('optional'),
    multiple: flags.includes('multiple'),
    children: asArray(map.get('arguments')).map(parseArg),
  };
}

function formatArg(arg: ArgDoc): string {
  let inner: string;
  if (arg.type === 'oneof') inner = arg.children.map(formatArg).join(' | ');
  else if (arg.type === 'block') inner = arg.children.map(formatArg).join(' ');
  else if (arg.type === 'pure-token') inner = '';
  else inner = arg.display || arg.name;
  let text = arg.token ? (inner ? `${arg.token} ${inner}` : arg.token) : inner;
  if (arg.type === 'oneof' && !arg.token && !arg.optional) text = `<${text}>`;
  if (arg.multiple) text = `${text} [${text} ...]`;
  return arg.optional ? `[${text}]` : text;
}

function docsFrom(name: string, raw: unknown, out: CommandDoc[]): void {
  const map = asPairs(raw);
  const args = asArray(map.get('arguments')).map(parseArg);
  out.push({
    name: name.toUpperCase().replace('|', ' '),
    summary: map.has('summary') ? asText(map.get('summary')) : '',
    syntax: args.map(formatArg).join(' '),
    group: map.has('group') ? asText(map.get('group')) : '',
    since: map.has('since') ? asText(map.get('since')) : '',
  });
  const subs = asPairs(map.get('subcommands') ?? []);
  for (const [subName, subDoc] of subs) docsFrom(subName, subDoc, out);
}

/** COMMAND DOCS (Redis 7+); nas versões antigas, só os nomes via COMMAND. */
export async function commandDocs(target: Target): Promise<CommandDoc[]> {
  const cached = target.cache.get('docs');
  if (Array.isArray(cached)) return cached.filter(isDoc);
  const client = await target.client(target.isCluster ? 0 : target.config.db);
  const out: CommandDoc[] = [];
  const raw = await optional(client.callBuffer('COMMAND', 'DOCS'));
  if (raw !== null) {
    for (const [name, doc] of asPairs(raw)) docsFrom(name, doc, out);
  } else {
    const list = await optional(client.callBuffer('COMMAND'));
    for (const entry of asArray(list)) {
      out.push({ name: asText(asArray(entry)[0]).toUpperCase(), summary: '', syntax: '', group: '', since: '' });
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  target.cache.set('docs', out);
  return out;
}

function isDoc(value: unknown): value is CommandDoc {
  return typeof value === 'object' && value !== null && 'name' in value && 'syntax' in value;
}
