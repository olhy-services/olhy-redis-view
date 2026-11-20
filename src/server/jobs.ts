import { randomUUID } from 'node:crypto';

import { bytesLabel } from '../shared/bytes';
import type { AnalysisResult, ExportFile, JobResult, JobStatus } from '../shared/schema';
import { fromB64, scanAll, unlink } from './keys';
import type { Target } from './redis';
import { asBuffer, asInt, asText, errorMessage, isReplyError, optional } from './util';

const KEEP_FINISHED_MS = 30 * 60_000;
const BATCH = 500;

interface Job {
  status: JobStatus;
  cancelled: boolean;
  download: Buffer | null;
}

/** Tarefas que varrem o banco: rodam em segundo plano e a interface consulta o progresso. */
export class JobRegistry {
  private readonly jobs = new Map<string, Job>();

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  cancel(id: string): void {
    const job = this.jobs.get(id);
    if (job) job.cancelled = true;
  }

  start(kind: JobStatus['kind'], work: (job: Job) => Promise<JobResult>): string {
    const id = randomUUID();
    const job: Job = {
      status: { id, kind, state: 'running', scanned: 0, processed: 0, total: null, error: null, result: null },
      cancelled: false,
      download: null,
    };
    this.jobs.set(id, job);
    void work(job)
      .then((result) => {
        job.status.result = result;
        job.status.state = job.cancelled ? 'cancelled' : 'done';
      })
      .catch((error: unknown) => {
        job.status.state = 'error';
        job.status.error = errorMessage(error);
      })
      .finally(() => {
        setTimeout(() => this.jobs.delete(id), KEEP_FINISHED_MS).unref();
      });
    return id;
  }
}

export function bulkDelete(target: Target, db: number, match: string, type: string, dryRun: boolean) {
  return async (job: Job): Promise<JobResult> => {
    const client = await target.client(db);
    let matched = 0;
    let deleted = 0;
    for await (const page of scanAll(target, db, match, type, () => job.cancelled)) {
      job.status.scanned += page.scanned;
      matched += page.keys.length;
      if (!dryRun) {
        for (let i = 0; i < page.keys.length; i += BATCH) {
          if (job.cancelled) break;
          deleted += await unlink(client, page.keys.slice(i, i + BATCH));
        }
      }
      job.status.processed = dryRun ? matched : deleted;
    }
    return { kind: 'delete', matched, deleted, dryRun };
  };
}

export function exportKeys(target: Target, db: number, keys: string[], match: string, type: string) {
  return async (job: Job): Promise<JobResult> => {
    const client = await target.client(db);
    const out: ExportFile['keys'] = [];
    const dumpBatch = async (batch: Buffer[]) => {
      const rows = await Promise.all(
        batch.map(async (key) => {
          const [dump, ttl] = await Promise.all([client.callBuffer('DUMP', key), client.callBuffer('PTTL', key)]);
          return dump === null ? null : { key: key.toString('base64'), ttl: asInt(ttl), dump: asBuffer(dump).toString('base64') };
        }),
      );
      for (const row of rows) if (row) out.push(row);
      job.status.processed = out.length;
    };

    if (keys.length > 0) {
      job.status.total = keys.length;
      for (let i = 0; i < keys.length && !job.cancelled; i += BATCH) await dumpBatch(keys.slice(i, i + BATCH).map(fromB64));
    } else {
      for await (const page of scanAll(target, db, match, type, () => job.cancelled)) {
        job.status.scanned += page.scanned;
        await dumpBatch(page.keys);
      }
    }
    const file: ExportFile = { format: 'olhy-redis-view/dump', version: 1, exportedAt: new Date().toISOString(), keys: out };
    job.download = Buffer.from(JSON.stringify(file));
    return { kind: 'export', count: out.length, bytes: job.download.length };
  };
}

export function importKeys(target: Target, db: number, file: ExportFile, replace: boolean) {
  return async (job: Job): Promise<JobResult> => {
    const client = await target.client(db);
    job.status.total = file.keys.length;
    let restored = 0;
    let skipped = 0;
    const errors: string[] = [];
    for (let i = 0; i < file.keys.length && !job.cancelled; i += BATCH) {
      const batch = file.keys.slice(i, i + BATCH);
      await Promise.all(
        batch.map(async (row) => {
          // RESTORE recebe o TTL restante em ms; 0 = sem expiração. Já expirada: pula.
          if (row.ttl === -2) {
            skipped += 1;
            return;
          }
          try {
            await client.callBuffer('RESTORE', fromB64(row.key), Math.max(0, row.ttl), fromB64(row.dump), ...(replace ? ['REPLACE'] : []));
            restored += 1;
          } catch (error) {
            if (isReplyError(error) && /BUSYKEY/.test(error.message)) {
              skipped += 1;
              return;
            }
            if (errors.length < 20) errors.push(`${bytesLabel(fromB64(row.key)).text}: ${errorMessage(error)}`);
          }
        }),
      );
      job.status.processed = restored + skipped;
    }
    return { kind: 'import', restored, skipped, errors };
  };
}

const TTL_BUCKETS: { label: string; maxMs: number }[] = [
  { label: 'Até 1 hora', maxMs: 3_600_000 },
  { label: '1 hora a 1 dia', maxMs: 86_400_000 },
  { label: '1 a 7 dias', maxMs: 7 * 86_400_000 },
  { label: '7 a 30 dias', maxMs: 30 * 86_400_000 },
  { label: 'Mais de 30 dias', maxMs: Number.POSITIVE_INFINITY },
];
const MAX_NAMESPACE_DEPTH = 3;
const MAX_PREFIXES = 100_000;
const TOP = 100;

type Namespace = AnalysisResult['namespaces'][number];

/**
 * Os `limit` prefixos que mais ocupam, em ordem de árvore: cada prefixo vem logo
 * depois do pai, irmãos do maior para o menor. Assim a indentação na tela nunca
 * põe um prefixo embaixo de outro que não é o pai dele.
 */
export function namespaceTree(all: Namespace[], limit: number): Namespace[] {
  const byPrefix = new Map(all.map((n) => [n.prefix, n]));
  const chosen = new Set(
    [...all]
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, limit)
      .map((n) => n.prefix),
  );
  // Um filho escolhido leva junto os pais (mesmo que fiquem um pouco além do limite).
  for (const prefix of [...chosen]) {
    for (const parent of all) {
      if (parent.depth < (byPrefix.get(prefix)?.depth ?? 0) && prefix.startsWith(parent.prefix)) chosen.add(parent.prefix);
    }
  }
  const nodes = all.filter((n) => chosen.has(n.prefix));
  const children = (parent: Namespace | null) =>
    nodes
      .filter((n) => (parent ? n.depth === parent.depth + 1 && n.prefix.startsWith(parent.prefix) : n.depth === 1))
      .sort((a, b) => b.bytes - a.bytes || a.prefix.localeCompare(b.prefix));
  const out: Namespace[] = [];
  const walk = (parent: Namespace | null) => {
    for (const child of children(parent)) {
      out.push(child);
      walk(child);
    }
  };
  walk(null);
  return out;
}

/**
 * Análise de memória: MEMORY USAGE de cada chave (amostra ou banco todo),
 * somando por tipo, por prefixo (até 3 níveis do separador) e por faixa de TTL.
 */
export function analyzeMemory(target: Target, db: number, match: string, limit: number) {
  return async (job: Job): Promise<JobResult> => {
    const client = await target.client(db);
    const delimiter = target.config.delimiter;
    const total = asInt(await client.callBuffer('DBSIZE'));
    job.status.total = limit > 0 ? Math.min(limit, total) : total;

    const byType = new Map<string, { count: number; bytes: number }>();
    const prefixes = new Map<string, { depth: number; count: number; bytes: number }>();
    const ttl = [{ label: 'Sem expiração', maxMs: -1 }, ...TTL_BUCKETS].map((b) => ({ ...b, count: 0, bytes: 0 }));
    let top: AnalysisResult['topKeys'] = [];
    let analyzed = 0;
    let bytes = 0;

    outer: for await (const page of scanAll(target, db, match, '', () => job.cancelled)) {
      job.status.scanned += page.scanned;
      const rows = await Promise.all(
        page.keys.map(async (key) => {
          const [type, memory, pttl] = await Promise.all([
            client.callBuffer('TYPE', key),
            optional(client.callBuffer('MEMORY', 'USAGE', key)),
            client.callBuffer('PTTL', key),
          ]);
          return { key, type: asText(type), bytes: memory === null ? 0 : asInt(memory), ttl: asInt(pttl) };
        }),
      );
      for (const row of rows) {
        if (row.type === 'none') continue;
        if (limit > 0 && analyzed >= limit) break outer;
        analyzed += 1;
        bytes += row.bytes;

        const t = byType.get(row.type) ?? { count: 0, bytes: 0 };
        t.count += 1;
        t.bytes += row.bytes;
        byType.set(row.type, t);

        const label = bytesLabel(row.key).text;
        const parts = label.split(delimiter);
        for (let depth = 1; depth < parts.length && depth <= MAX_NAMESPACE_DEPTH; depth++) {
          const prefix = parts.slice(0, depth).join(delimiter) + delimiter;
          const entry = prefixes.get(prefix);
          if (entry) {
            entry.count += 1;
            entry.bytes += row.bytes;
          } else if (prefixes.size < MAX_PREFIXES) {
            prefixes.set(prefix, { depth, count: 1, bytes: row.bytes });
          }
        }

        const bucket = row.ttl < 0 ? ttl[0] : ttl.slice(1).find((b) => row.ttl <= b.maxMs);
        if (bucket) {
          bucket.count += 1;
          bucket.bytes += row.bytes;
        }

        top.push({ key: row.key.toString('base64'), type: row.type, bytes: row.bytes, ttl: row.ttl });
        if (top.length > TOP * 5) top = top.sort((a, b) => b.bytes - a.bytes).slice(0, TOP);
      }
      job.status.processed = analyzed;
    }

    return {
      kind: 'analysis',
      analyzed,
      total,
      bytes,
      byType: [...byType].map(([type, v]) => ({ type, ...v })).sort((a, b) => b.bytes - a.bytes),
      namespaces: namespaceTree([...prefixes].map(([prefix, v]) => ({ prefix, ...v })), 300),
      topKeys: top.sort((a, b) => b.bytes - a.bytes).slice(0, TOP),
      ttl: ttl.map(({ label, count, bytes: b }) => ({ label, count, bytes: b })),
      delimiter,
    };
  };
}
