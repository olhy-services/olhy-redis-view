import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import {
  type ConnectionConfig,
  ConnectionConfigSchema,
  type ConnectionInput,
  type ConnectionSummary,
  SECRET_FIELDS,
} from '../shared/schema';
import { DATA_DIR, HttpError } from './util';

const FileSchema = z.object({ version: z.literal(1), connections: z.array(ConnectionConfigSchema) });

/**
 * Conexões salvas em `~/.olhy-redis-view/connections.json` (pasta 0700, arquivo
 * 0600: só o seu usuário lê as senhas). Conexões de --url/REDIS_URL ficam só
 * na memória.
 */
export class ConnectionStore {
  private readonly file = join(DATA_DIR, 'connections.json');
  private saved: ConnectionConfig[] = [];
  private readonly temporary: ConnectionConfig[] = [];
  private loaded = false;

  async list(): Promise<ConnectionConfig[]> {
    await this.load();
    return [...this.temporary, ...this.saved];
  }

  async get(id: string): Promise<ConnectionConfig> {
    const found = (await this.list()).find((c) => c.id === id);
    if (!found) throw new HttpError(404, 'Conexão não encontrada');
    return found;
  }

  addTemporary(input: ConnectionInput): ConnectionConfig {
    const config = toConfig(`tmp-${randomUUID().slice(0, 8)}`, input, null, true);
    this.temporary.push(config);
    return config;
  }

  async create(input: ConnectionInput): Promise<ConnectionConfig> {
    await this.load();
    const config = toConfig(`c-${randomUUID().slice(0, 8)}`, input, null, false);
    this.saved.push(config);
    await this.persist();
    return config;
  }

  async update(id: string, input: ConnectionInput): Promise<ConnectionConfig> {
    await this.load();
    const tmpIndex = this.temporary.findIndex((c) => c.id === id);
    if (tmpIndex >= 0) {
      // Editar uma conexão temporária a salva de vez.
      const previous = this.temporary[tmpIndex] ?? null;
      this.temporary.splice(tmpIndex, 1);
      const config = toConfig(`c-${randomUUID().slice(0, 8)}`, input, previous, false);
      this.saved.push(config);
      await this.persist();
      return config;
    }
    const index = this.saved.findIndex((c) => c.id === id);
    const previous = this.saved[index];
    if (!previous) throw new HttpError(404, 'Conexão não encontrada');
    const config = toConfig(id, input, previous, false);
    this.saved[index] = config;
    await this.persist();
    return config;
  }

  async remove(id: string): Promise<void> {
    await this.load();
    const tmpIndex = this.temporary.findIndex((c) => c.id === id);
    if (tmpIndex >= 0) {
      this.temporary.splice(tmpIndex, 1);
      return;
    }
    const before = this.saved.length;
    this.saved = this.saved.filter((c) => c.id !== id);
    if (this.saved.length === before) throw new HttpError(404, 'Conexão não encontrada');
    await this.persist();
  }

  /** Para "Testar" no formulário: aplica as senhas salvas onde o formulário mandou `null`. */
  async resolve(id: string | null, input: ConnectionInput): Promise<ConnectionConfig> {
    const previous = id ? await this.get(id) : null;
    return toConfig(id ?? 'teste', input, previous, true);
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch {
      return;
    }
    const parsed = FileSchema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new Error(`Arquivo de conexões inválido: ${this.file}`);
    this.saved = parsed.data.connections;
  }

  private async persist(): Promise<void> {
    await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ version: 1, connections: this.saved }, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, this.file);
    await chmod(this.file, 0o600);
  }
}

function toConfig(
  id: string,
  input: ConnectionInput,
  previous: ConnectionConfig | null,
  temporary: boolean,
): ConnectionConfig {
  const secret = (field: (typeof SECRET_FIELDS)[number]) => input[field] ?? previous?.[field] ?? '';
  return {
    ...input,
    id,
    temporary,
    password: secret('password'),
    sentinelPassword: secret('sentinelPassword'),
    sshPassword: secret('sshPassword'),
    sshPassphrase: secret('sshPassphrase'),
  };
}

export function summarize(config: ConnectionConfig): ConnectionSummary {
  const { password, sentinelPassword, sshPassword, sshPassphrase, ...rest } = config;
  return {
    ...rest,
    hasPassword: password !== '',
    hasSentinelPassword: sentinelPassword !== '',
    hasSshPassword: sshPassword !== '',
    hasSshPassphrase: sshPassphrase !== '',
  };
}
