import { z } from 'zod';

/*
 * Contratos entre o servidor e a interface. Chaves e valores do Redis são bytes
 * arbitrários: na rede eles andam sempre em base64 (`b64`), e cada lado decide
 * como mostrar (texto, JSON, hex…).
 */

export const ApiErrorSchema = z.object({ error: z.string(), code: z.string().optional() });
export const OkSchema = z.object({ ok: z.literal(true) });

/** Base64 padrão. Limite generoso: valores grandes chegam por aqui. */
export const B64Schema = z.string().max(64 * 1024 * 1024).regex(/^[A-Za-z0-9+/]*={0,2}$/, 'base64 inválido');

export const BytesSchema = z.object({
  b64: z.string(),
  /** Tamanho real em bytes (o `b64` pode estar cortado). */
  size: z.number().int(),
  truncated: z.boolean(),
});
export type Bytes = z.infer<typeof BytesSchema>;

// ---------------------------------------------------------------------------
// Conexões

export const ModeSchema = z.enum(['standalone', 'sentinel', 'cluster']);
export type Mode = z.infer<typeof ModeSchema>;
export const EnvSchema = z.enum(['development', 'staging', 'production']);
export type Env = z.infer<typeof EnvSchema>;
export const SshAuthSchema = z.enum(['password', 'key', 'agent']);

export const ConnectionIdSchema = z.string().regex(/^[a-z0-9-]{1,64}$/, 'id inválido');

const connectionFields = {
  name: z.string().trim().min(1, 'Dê um nome à conexão').max(80),
  mode: ModeSchema,
  host: z.string().trim().max(255),
  port: z.number().int().min(1).max(65_535),
  /** Sentinel/Cluster: lista "host:porta" separada por vírgula ou espaço. */
  nodes: z.string().max(4000),
  masterName: z.string().trim().max(200),
  username: z.string().max(200),
  sentinelUsername: z.string().max(200),
  db: z.number().int().min(0).max(100_000),
  tls: z.boolean(),
  tlsRejectUnauthorized: z.boolean(),
  tlsCaPath: z.string().max(1024),
  tlsCertPath: z.string().max(1024),
  tlsKeyPath: z.string().max(1024),
  tlsServername: z.string().max(255),
  sshEnabled: z.boolean(),
  sshHost: z.string().trim().max(255),
  sshPort: z.number().int().min(1).max(65_535),
  sshUsername: z.string().max(200),
  sshAuth: SshAuthSchema,
  sshKeyPath: z.string().max(1024),
  readOnly: z.boolean(),
  env: EnvSchema,
  /** Separador da árvore de chaves. */
  delimiter: z.string().min(1).max(4),
};

const secretFields = {
  password: z.string().max(4096),
  sentinelPassword: z.string().max(4096),
  sshPassword: z.string().max(4096),
  sshPassphrase: z.string().max(4096),
};
export const SECRET_FIELDS = ['password', 'sentinelPassword', 'sshPassword', 'sshPassphrase'] as const;
export type SecretField = (typeof SECRET_FIELDS)[number];

/** Como fica salvo no disco (com senhas). */
export const ConnectionConfigSchema = z.object({
  id: ConnectionIdSchema,
  ...connectionFields,
  ...secretFields,
  /** Veio de --url / REDIS_URL: não é salva. */
  temporary: z.boolean(),
});
export type ConnectionConfig = z.infer<typeof ConnectionConfigSchema>;

/** O que a interface recebe: senhas nunca saem do servidor. */
export const ConnectionSummarySchema = z.object({
  id: ConnectionIdSchema,
  ...connectionFields,
  temporary: z.boolean(),
  hasPassword: z.boolean(),
  hasSentinelPassword: z.boolean(),
  hasSshPassword: z.boolean(),
  hasSshPassphrase: z.boolean(),
});
export type ConnectionSummary = z.infer<typeof ConnectionSummarySchema>;
export const ConnectionListSchema = z.object({ connections: z.array(ConnectionSummarySchema) });

/** Formulário. Senha `null` = manter a que está salva. */
export const ConnectionInputSchema = z.object({
  ...connectionFields,
  password: secretFields.password.nullable(),
  sentinelPassword: secretFields.sentinelPassword.nullable(),
  sshPassword: secretFields.sshPassword.nullable(),
  sshPassphrase: secretFields.sshPassphrase.nullable(),
});
export type ConnectionInput = z.infer<typeof ConnectionInputSchema>;

export const ConnectionTestRequestSchema = z.object({
  /** Ao editar: senhas `null` vêm desta conexão salva. */
  id: ConnectionIdSchema.nullable(),
  input: ConnectionInputSchema,
});
export const ConnectionTestResultSchema = z.object({
  server: z.string(),
  version: z.string(),
  mode: z.string(),
  latencyMs: z.number(),
});
export type ConnectionTestResult = z.infer<typeof ConnectionTestResultSchema>;

export const ConfirmSchema = z.object({
  /** Conexões de produção: o nome da conexão digitado, para ações destrutivas. */
  confirmName: z.string().max(200).optional(),
});

// ---------------------------------------------------------------------------
// Banco

export const DbSchema = z.number().int().min(0).max(100_000);

export const KeyspaceSchema = z.object({ db: z.number().int(), keys: z.number().int(), expires: z.number().int() });

export const DatabaseInfoSchema = z.object({
  server: z.string(),
  version: z.string(),
  mode: z.string(),
  role: z.string(),
  dbCount: z.number().int(),
  keyspace: z.array(KeyspaceSchema),
  modules: z.array(z.object({ name: z.string(), version: z.string() })),
  /** Cluster: nós mestres ("host:porta"); nos outros modos, vazio. */
  nodes: z.array(z.string()),
  latencyMs: z.number(),
});
export type DatabaseInfo = z.infer<typeof DatabaseInfoSchema>;

// ---------------------------------------------------------------------------
// Chaves

export const KEY_TYPES = ['string', 'hash', 'list', 'set', 'zset', 'stream', 'ReJSON-RL'] as const;

export const ScanRequestSchema = z.object({
  db: DbSchema,
  /** "0" começa. Em cluster: "nó:cursor". */
  cursor: z.string().max(64),
  match: z.string().max(4096),
  type: z.string().max(64),
  count: z.number().int().min(10).max(10_000),
});
export type ScanRequest = z.infer<typeof ScanRequestSchema>;

export const KeyItemSchema = z.object({
  key: z.string(),
  type: z.string(),
  /** Milissegundos. -1 = sem expiração, -2 = não existe mais. */
  ttl: z.number().int(),
});
export type KeyItem = z.infer<typeof KeyItemSchema>;

export const ScanResultSchema = z.object({
  cursor: z.string(),
  done: z.boolean(),
  keys: z.array(KeyItemSchema),
  /** Quantas chaves o SCAN percorreu nesta página (antes do filtro de tipo). */
  scanned: z.number().int(),
  /** Total de chaves do banco (DBSIZE; em cluster, soma dos mestres). */
  total: z.number().int(),
});
export type ScanResult = z.infer<typeof ScanResultSchema>;

export const KeyRequestSchema = z.object({ db: DbSchema, key: B64Schema });

export const KeyMetaSchema = z.object({
  exists: z.boolean(),
  type: z.string(),
  ttl: z.number().int(),
  memory: z.number().int().nullable(),
  encoding: z.string().nullable(),
  length: z.number().int().nullable(),
  idleSec: z.number().int().nullable(),
});
export type KeyMeta = z.infer<typeof KeyMetaSchema>;

export const ValueRequestSchema = z.object({
  db: DbSchema,
  key: B64Schema,
  type: z.string().max(64),
  /** Hash/set: cursor do HSCAN/SSCAN. */
  cursor: z.string().max(64),
  /** List/zset: posição inicial. Stream: id final exclusivo da página anterior ("" = do fim). */
  offset: z.number().int().min(0),
  after: z.string().max(64),
  count: z.number().int().min(1).max(5_000),
  /** Hash/set/zset: filtro (padrão do SCAN para hash/set; texto para zset). */
  match: z.string().max(4096),
  order: z.enum(['asc', 'desc']),
});
export type ValueRequest = z.infer<typeof ValueRequestSchema>;

const PairSchema = z.object({ field: BytesSchema, value: BytesSchema });

export const StreamGroupSchema = z.object({
  name: z.string(),
  consumers: z.number().int(),
  pending: z.number().int(),
  lastDeliveredId: z.string(),
  lag: z.number().int().nullable(),
});

export const ValuePageSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('string'), value: BytesSchema }),
  z.object({
    kind: z.literal('hash'),
    length: z.number().int(),
    cursor: z.string(),
    done: z.boolean(),
    entries: z.array(PairSchema),
  }),
  z.object({
    kind: z.literal('list'),
    length: z.number().int(),
    offset: z.number().int(),
    items: z.array(z.object({ index: z.number().int(), value: BytesSchema })),
  }),
  z.object({
    kind: z.literal('set'),
    length: z.number().int(),
    cursor: z.string(),
    done: z.boolean(),
    members: z.array(BytesSchema),
  }),
  z.object({
    kind: z.literal('zset'),
    length: z.number().int(),
    offset: z.number().int(),
    items: z.array(z.object({ rank: z.number().int(), member: BytesSchema, score: z.string() })),
  }),
  z.object({
    kind: z.literal('stream'),
    length: z.number().int(),
    entries: z.array(z.object({ id: z.string(), fields: z.array(PairSchema) })),
    /** Próxima página (passar em `after`); null = acabou. */
    next: z.string().nullable(),
    firstId: z.string().nullable(),
    lastId: z.string().nullable(),
    groups: z.array(StreamGroupSchema),
  }),
  z.object({ kind: z.literal('json'), text: z.string(), size: z.number().int() }),
  z.object({ kind: z.literal('other'), type: z.string() }),
]);
export type ValuePage = z.infer<typeof ValuePageSchema>;

const FieldValueSchema = z.object({ field: B64Schema, value: B64Schema });

export const KeyOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('string.set'), value: B64Schema }),
  z.object({ op: z.literal('hash.set'), field: B64Schema, value: B64Schema, previousField: B64Schema.nullable() }),
  z.object({ op: z.literal('hash.del'), fields: z.array(B64Schema).min(1).max(10_000) }),
  z.object({ op: z.literal('list.push'), value: B64Schema, side: z.enum(['left', 'right']) }),
  z.object({ op: z.literal('list.set'), index: z.number().int(), value: B64Schema }),
  z.object({ op: z.literal('list.remove'), index: z.number().int() }),
  z.object({ op: z.literal('set.add'), members: z.array(B64Schema).min(1).max(10_000) }),
  z.object({ op: z.literal('set.remove'), members: z.array(B64Schema).min(1).max(10_000) }),
  z.object({ op: z.literal('set.replace'), member: B64Schema, value: B64Schema }),
  z.object({ op: z.literal('zset.add'), member: B64Schema, score: z.number(), previousMember: B64Schema.nullable() }),
  z.object({ op: z.literal('zset.remove'), members: z.array(B64Schema).min(1).max(10_000) }),
  z.object({ op: z.literal('stream.add'), id: z.string().max(64), fields: z.array(FieldValueSchema).min(1).max(1_000) }),
  z.object({ op: z.literal('stream.del'), ids: z.array(z.string().max(64)).min(1).max(10_000) }),
  z.object({ op: z.literal('stream.trim'), maxLen: z.number().int().min(0) }),
  z.object({ op: z.literal('stream.group-create'), group: z.string().min(1).max(200), id: z.string().max(64) }),
  z.object({ op: z.literal('stream.group-destroy'), group: z.string().min(1).max(200) }),
  z.object({ op: z.literal('json.set'), path: z.string().min(1).max(1000), text: z.string().max(64 * 1024 * 1024) }),
  z.object({ op: z.literal('expire'), ttlSec: z.number().int().min(1).nullable() }),
  z.object({ op: z.literal('rename'), newKey: B64Schema, overwrite: z.boolean() }),
  z.object({ op: z.literal('copy'), newKey: B64Schema, overwrite: z.boolean() }),
  z.object({ op: z.literal('delete') }),
]);
export type KeyOp = z.infer<typeof KeyOpSchema>;
export const KeyOpRequestSchema = z.object({ db: DbSchema, key: B64Schema, op: KeyOpSchema, ...ConfirmSchema.shape });

export const CreateKeyRequestSchema = z.object({
  db: DbSchema,
  key: B64Schema,
  ttlSec: z.number().int().min(1).nullable(),
  data: z.discriminatedUnion('type', [
    z.object({ type: z.literal('string'), value: B64Schema }),
    z.object({ type: z.literal('hash'), fields: z.array(FieldValueSchema).min(1) }),
    z.object({ type: z.literal('list'), values: z.array(B64Schema).min(1) }),
    z.object({ type: z.literal('set'), members: z.array(B64Schema).min(1) }),
    z.object({ type: z.literal('zset'), items: z.array(z.object({ member: B64Schema, score: z.number() })).min(1) }),
    z.object({ type: z.literal('stream'), fields: z.array(FieldValueSchema).min(1) }),
    z.object({ type: z.literal('ReJSON-RL'), text: z.string() }),
  ]),
});
export type CreateKeyRequest = z.infer<typeof CreateKeyRequestSchema>;

export const DeleteKeysRequestSchema = z.object({
  db: DbSchema,
  keys: z.array(B64Schema).min(1).max(5_000),
  ...ConfirmSchema.shape,
});
export const DeletedSchema = z.object({ deleted: z.number().int() });

// ---------------------------------------------------------------------------
// Workbench

export type Reply =
  | { t: 'bulk'; b64: string; size: number; truncated: boolean }
  | { t: 'int'; v: number }
  | { t: 'nil' }
  | { t: 'err'; msg: string }
  | { t: 'arr'; items: Reply[] };

export const ReplySchema: z.ZodType<Reply> = z.lazy(() =>
  z.discriminatedUnion('t', [
    z.object({ t: z.literal('bulk'), b64: z.string(), size: z.number().int(), truncated: z.boolean() }),
    z.object({ t: z.literal('int'), v: z.number() }),
    z.object({ t: z.literal('nil') }),
    z.object({ t: z.literal('err'), msg: z.string() }),
    z.object({ t: z.literal('arr'), items: z.array(ReplySchema) }),
  ]),
);

export const CommandRequestSchema = z.object({
  db: DbSchema,
  line: z.string().min(1).max(1024 * 1024),
  /** O usuário já confirmou um comando perigoso. */
  confirmed: z.boolean(),
  ...ConfirmSchema.shape,
});
export const CommandResultSchema = z.object({ reply: ReplySchema, ms: z.number(), args: z.array(z.string()) });
export type CommandResult = z.infer<typeof CommandResultSchema>;

/** Resposta 409 quando o comando precisa de confirmação. */
export const ConfirmNeededSchema = z.object({
  error: z.string(),
  code: z.enum(['CONFIRM', 'CONFIRM_NAME']),
});

export const CommandDocSchema = z.object({
  name: z.string(),
  summary: z.string(),
  syntax: z.string(),
  group: z.string(),
  since: z.string(),
});
export type CommandDoc = z.infer<typeof CommandDocSchema>;
export const CommandDocsSchema = z.object({ commands: z.array(CommandDocSchema) });

// ---------------------------------------------------------------------------
// Servidor

export const NodeQuerySchema = z.object({ node: z.coerce.number().int().min(0).max(1000).default(0) });

export const InfoSchema = z.object({
  at: z.number(),
  sections: z.record(z.string(), z.record(z.string(), z.string())),
});
export type Info = z.infer<typeof InfoSchema>;

export const ClientListSchema = z.object({ clients: z.array(z.record(z.string(), z.string())) });
export const KillClientSchema = z.object({ id: z.string().regex(/^\d+$/), node: z.number().int().min(0) });

export const SlowlogSchema = z.object({
  entries: z.array(
    z.object({
      id: z.number().int(),
      at: z.number(),
      durationUs: z.number(),
      args: z.array(z.string()),
      client: z.string(),
      clientName: z.string(),
    }),
  ),
  thresholdUs: z.number().nullable(),
  maxLen: z.number().nullable(),
});
export type Slowlog = z.infer<typeof SlowlogSchema>;

export const ConfigListSchema = z.object({ items: z.array(z.object({ name: z.string(), value: z.string() })) });
export const ConfigSetSchema = z.object({
  name: z.string().min(1).max(200),
  value: z.string().max(100_000),
  node: z.number().int().min(0),
  ...ConfirmSchema.shape,
});

// ---------------------------------------------------------------------------
// Tarefas longas (apagar por padrão, exportar, importar, análise de memória)

export const BulkDeleteRequestSchema = z.object({
  db: DbSchema,
  match: z.string().min(1).max(4096),
  type: z.string().max(64),
  dryRun: z.boolean(),
  ...ConfirmSchema.shape,
});

export const ExportRequestSchema = z.object({
  db: DbSchema,
  /** Chaves escolhidas; vazio = todas que casam com `match`/`type`. */
  keys: z.array(B64Schema).max(100_000),
  match: z.string().max(4096),
  type: z.string().max(64),
});

export const ExportFileSchema = z.object({
  format: z.literal('olhy-redis-view/dump'),
  version: z.literal(1),
  exportedAt: z.string(),
  keys: z.array(z.object({ key: B64Schema, ttl: z.number().int(), dump: B64Schema })),
});
export type ExportFile = z.infer<typeof ExportFileSchema>;

export const AnalysisRequestSchema = z.object({
  db: DbSchema,
  match: z.string().max(4096),
  /** Máximo de chaves a analisar (0 = todas). */
  limit: z.number().int().min(0).max(10_000_000),
});

const SizeBucketSchema = z.object({ label: z.string(), count: z.number().int(), bytes: z.number() });

export const AnalysisResultSchema = z.object({
  kind: z.literal('analysis'),
  analyzed: z.number().int(),
  total: z.number().int(),
  bytes: z.number(),
  byType: z.array(z.object({ type: z.string(), count: z.number().int(), bytes: z.number() })),
  namespaces: z.array(z.object({ prefix: z.string(), depth: z.number().int(), count: z.number().int(), bytes: z.number() })),
  topKeys: z.array(z.object({ key: z.string(), type: z.string(), bytes: z.number(), ttl: z.number().int() })),
  ttl: z.array(SizeBucketSchema),
  delimiter: z.string(),
});
export type AnalysisResult = z.infer<typeof AnalysisResultSchema>;

export const JobResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('delete'), matched: z.number().int(), deleted: z.number().int(), dryRun: z.boolean() }),
  z.object({ kind: z.literal('export'), count: z.number().int(), bytes: z.number().int() }),
  z.object({
    kind: z.literal('import'),
    restored: z.number().int(),
    skipped: z.number().int(),
    errors: z.array(z.string()),
  }),
  AnalysisResultSchema,
]);
export type JobResult = z.infer<typeof JobResultSchema>;

export const JobStatusSchema = z.object({
  id: z.string(),
  kind: z.enum(['delete', 'export', 'import', 'analysis']),
  state: z.enum(['running', 'done', 'error', 'cancelled']),
  scanned: z.number().int(),
  processed: z.number().int(),
  total: z.number().int().nullable(),
  error: z.string().nullable(),
  result: JobResultSchema.nullable(),
});
export type JobStatus = z.infer<typeof JobStatusSchema>;
export const JobStartedSchema = z.object({ jobId: z.string() });

// ---------------------------------------------------------------------------
// Pub/Sub e Monitor (SSE)

export const SubscribeRequestSchema = z.object({
  channels: z.array(z.string().min(1).max(1024)).max(100),
  patterns: z.array(z.string().min(1).max(1024)).max(100),
});
export const StreamStartedSchema = z.object({ streamId: z.string() });
export const PublishRequestSchema = z.object({ channel: z.string().min(1).max(1024), message: B64Schema });
export const PublishResultSchema = z.object({ receivers: z.number().int() });
export const ChannelListSchema = z.object({
  channels: z.array(z.object({ name: z.string(), subscribers: z.number().int() })),
  patterns: z.number().int(),
});

export const PubSubMessageSchema = z.object({
  at: z.number(),
  channel: z.string(),
  pattern: z.string().nullable(),
  message: BytesSchema,
});
export type PubSubMessage = z.infer<typeof PubSubMessageSchema>;

export const MonitorLineSchema = z.object({
  at: z.number(),
  db: z.number().int(),
  source: z.string(),
  args: z.array(z.string()),
});
export type MonitorLine = z.infer<typeof MonitorLineSchema>;

/** Evento que encerra um fluxo (erro ou fim). */
export const StreamEndSchema = z.object({ message: z.string() });
