import type { ZodType } from 'zod';

import {
  ApiErrorSchema,
  ChannelListSchema,
  ClientListSchema,
  CommandDocsSchema,
  CommandResultSchema,
  ConfigListSchema,
  type ConnectionInput,
  ConnectionListSchema,
  ConnectionSummarySchema,
  ConnectionTestResultSchema,
  type CreateKeyRequest,
  DatabaseInfoSchema,
  DeletedSchema,
  InfoSchema,
  JobStartedSchema,
  JobStatusSchema,
  type KeyOp,
  KeyMetaSchema,
  OkSchema,
  PublishResultSchema,
  type ScanRequest,
  ScanResultSchema,
  SlowlogSchema,
  StreamStartedSchema,
  type ValueRequest,
  ValuePageSchema,
} from '../shared/schema';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

async function request<T>(schema: ZodType<T>, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body ?? {}),
  });
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    const parsed = ApiErrorSchema.safeParse(data);
    throw new ApiError(parsed.success ? parsed.data.error : `Erro HTTP ${response.status}`, response.status, parsed.success ? (parsed.data.code ?? null) : null);
  }
  const data: unknown = await response.json();
  return schema.parse(data);
}

const c = (id: string, rest: string) => `/api/c/${encodeURIComponent(id)}${rest}`;
const n = (node: number) => `?node=${node}`;

export const api = {
  connections: () => request(ConnectionListSchema, 'GET', '/api/connections'),
  createConnection: (input: ConnectionInput) => request(ConnectionSummarySchema, 'POST', '/api/connections', input),
  updateConnection: (id: string, input: ConnectionInput) =>
    request(ConnectionSummarySchema, 'PUT', `/api/connections/${encodeURIComponent(id)}`, input),
  deleteConnection: (id: string) => request(OkSchema, 'DELETE', `/api/connections/${encodeURIComponent(id)}`),
  testConnection: (id: string | null, input: ConnectionInput) =>
    request(ConnectionTestResultSchema, 'POST', '/api/connections/test', { id, input }),

  info: (id: string) => request(DatabaseInfoSchema, 'GET', c(id, '/info')),
  scan: (id: string, req: ScanRequest) => request(ScanResultSchema, 'POST', c(id, '/scan'), req),
  meta: (id: string, db: number, key: string) => request(KeyMetaSchema, 'POST', c(id, '/key/meta'), { db, key }),
  value: (id: string, req: ValueRequest) => request(ValuePageSchema, 'POST', c(id, '/key/value'), req),
  op: (id: string, db: number, key: string, op: KeyOp, confirmName?: string) =>
    request(OkSchema, 'POST', c(id, '/key/op'), { db, key, op, confirmName }),
  create: (id: string, req: CreateKeyRequest) => request(OkSchema, 'POST', c(id, '/key/create'), req),
  deleteKeys: (id: string, db: number, keys: string[], confirmName?: string) =>
    request(DeletedSchema, 'POST', c(id, '/keys/delete'), { db, keys, confirmName }),

  command: (id: string, db: number, line: string, confirmed: boolean, confirmName?: string) =>
    request(CommandResultSchema, 'POST', c(id, '/command'), { db, line, confirmed, confirmName }),
  commands: (id: string) => request(CommandDocsSchema, 'GET', c(id, '/commands')),

  serverInfo: (id: string, node: number) => request(InfoSchema, 'GET', c(id, `/server/info${n(node)}`)),
  clients: (id: string, node: number) => request(ClientListSchema, 'GET', c(id, `/server/clients${n(node)}`)),
  killClient: (id: string, node: number, clientId: string) =>
    request(OkSchema, 'POST', c(id, '/server/clients/kill'), { node, id: clientId }),
  slowlog: (id: string, node: number) => request(SlowlogSchema, 'GET', c(id, `/server/slowlog${n(node)}`)),
  resetSlowlog: (id: string, node: number) => request(OkSchema, 'POST', c(id, `/server/slowlog/reset${n(node)}`)),
  config: (id: string, node: number) => request(ConfigListSchema, 'GET', c(id, `/server/config${n(node)}`)),
  setConfig: (id: string, node: number, name: string, value: string, confirmName?: string) =>
    request(OkSchema, 'POST', c(id, '/server/config'), { node, name, value, confirmName }),

  startDelete: (id: string, db: number, match: string, type: string, dryRun: boolean, confirmName?: string) =>
    request(JobStartedSchema, 'POST', c(id, '/jobs/delete'), { db, match, type, dryRun, confirmName }),
  startExport: (id: string, db: number, keys: string[], match: string, type: string) =>
    request(JobStartedSchema, 'POST', c(id, '/jobs/export'), { db, keys, match, type }),
  startImport: (id: string, db: number, replace: boolean, fileText: string, confirmName?: string) => {
    const params = new URLSearchParams({ db: String(db), replace: replace ? '1' : '0' });
    if (confirmName) params.set('confirmName', confirmName);
    return request(JobStartedSchema, 'POST', c(id, `/jobs/import?${params}`), fileText);
  },
  startAnalysis: (id: string, db: number, match: string, limit: number) =>
    request(JobStartedSchema, 'POST', c(id, '/jobs/analysis'), { db, match, limit }),
  job: (jobId: string) => request(JobStatusSchema, 'GET', `/api/jobs/${encodeURIComponent(jobId)}`),
  cancelJob: (jobId: string) => request(OkSchema, 'POST', `/api/jobs/${encodeURIComponent(jobId)}/cancel`),
  downloadUrl: (jobId: string) => `/api/jobs/${encodeURIComponent(jobId)}/download`,

  subscribe: (id: string, channels: string[], patterns: string[]) =>
    request(StreamStartedSchema, 'POST', c(id, '/pubsub/subscribe'), { channels, patterns }),
  publish: (id: string, channel: string, message: string) =>
    request(PublishResultSchema, 'POST', c(id, '/pubsub/publish'), { channel, message }),
  channels: (id: string, node: number, pattern: string) =>
    request(ChannelListSchema, 'GET', c(id, `/pubsub/channels${n(node)}&pattern=${encodeURIComponent(pattern)}`)),
  monitor: (id: string, node: number) => request(StreamStartedSchema, 'POST', c(id, `/monitor${n(node)}`)),
  stopStream: (streamId: string) => request(OkSchema, 'POST', `/api/streams/${encodeURIComponent(streamId)}/stop`),
  streamUrl: (streamId: string) => `/api/streams/${encodeURIComponent(streamId)}`,
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
