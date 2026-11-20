import { Download, Plus, X } from 'lucide-react';
import { useState } from 'react';

import { b64Label, textToB64 } from '../../../shared/bytes';
import { type CreateKeyRequest, ExportFileSchema, type JobStatus } from '../../../shared/schema';
import { api, errorText } from '../../api';
import { formatBytes, formatInt } from '../../format';
import { useJob } from '../../hooks';
import { confirmDestructive, Field, Modal, useSession, useUi } from '../../ui';
import { BytesField, type BytesDraft, draftToB64, emptyDraft } from '../views/ValueEditor';

// ---------------------------------------------------------------------------- Progresso

export function JobProgress({ status, error, onCancel }: { status: JobStatus | null; error: string | null; onCancel(): void }) {
  if (error) return <p className="error">{error}</p>;
  if (!status) return <p className="hint">Começando…</p>;
  const pct = status.total ? Math.min(100, (status.processed / status.total) * 100) : null;
  return (
    <div className="stack">
      <div className="progress" aria-hidden="true">
        <i style={{ width: `${pct ?? (status.state === 'running' ? 30 : 100)}%` }} />
      </div>
      <div className="row">
        <span className="hint grow num">
          {status.state === 'running' ? 'Em andamento' : status.state === 'done' ? 'Concluído' : status.state === 'cancelled' ? 'Cancelado' : 'Falhou'}
          {' · '}
          {formatInt(status.processed)}
          {status.total !== null && ` de ${formatInt(status.total)}`} processadas · {formatInt(status.scanned)} varridas
        </span>
        {status.state === 'running' && (
          <button type="button" className="btn sm" onClick={onCancel}>
            Cancelar
          </button>
        )}
      </div>
      {status.error && <p className="error">{status.error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------- Nova chave

type NewType = CreateKeyRequest['data']['type'];
const NEW_TYPES: { value: NewType; label: string }[] = [
  { value: 'string', label: 'String' },
  { value: 'hash', label: 'Hash' },
  { value: 'list', label: 'List' },
  { value: 'set', label: 'Set' },
  { value: 'zset', label: 'Sorted set' },
  { value: 'stream', label: 'Stream' },
  { value: 'ReJSON-RL', label: 'JSON (RedisJSON)' },
];

export function NewKeyDialog({ onClose, onCreated }: { onClose(): void; onCreated(key: string): void }) {
  const { conn, db, info } = useSession();
  const [name, setName] = useState('');
  const [type, setType] = useState<NewType>('string');
  const [ttl, setTtl] = useState('');
  const [value, setValue] = useState<BytesDraft>(emptyDraft);
  const [field, setField] = useState('');
  const [score, setScore] = useState('0');
  const [pairs, setPairs] = useState([{ field: '', value: '' }]);
  const [json, setJson] = useState('{\n  \n}');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hasJson = info?.modules.some((m) => /rejson|json/i.test(m.name)) ?? false;

  async function submit() {
    if (!name) return setError('Dê um nome à chave');
    const ttlSec = ttl.trim() === '' ? null : Number(ttl);
    if (ttlSec !== null && (!Number.isInteger(ttlSec) || ttlSec < 1)) return setError('TTL em segundos inteiros (ou vazio)');
    setBusy(true);
    setError(null);
    try {
      let data: CreateKeyRequest['data'];
      const v = () => draftToB64(value);
      switch (type) {
        case 'string':
          data = { type, value: await v() };
          break;
        case 'hash':
          data = { type, fields: [{ field: textToB64(field), value: await v() }] };
          break;
        case 'list':
          data = { type, values: [await v()] };
          break;
        case 'set':
          data = { type, members: [await v()] };
          break;
        case 'zset': {
          const s = Number(score.replace(',', '.'));
          if (!Number.isFinite(s)) throw new Error('Score precisa ser um número');
          data = { type, items: [{ member: await v(), score: s }] };
          break;
        }
        case 'stream': {
          const valid = pairs.filter((p) => p.field !== '');
          if (valid.length === 0) throw new Error('Informe ao menos um campo');
          data = { type, fields: valid.map((p) => ({ field: textToB64(p.field), value: textToB64(p.value) })) };
          break;
        }
        case 'ReJSON-RL':
          JSON.parse(json);
          data = { type, text: json };
          break;
      }
      const key = textToB64(name);
      await api.create(conn.id, { db, key, ttlSec, data });
      onCreated(key);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Nova chave" onClose={onClose} size="wide">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="dialog-body">
          <div className="field-row">
            <Field label="Nome da chave">
              <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} autoFocus spellCheck={false} placeholder={`ex.: user${conn.delimiter}42`} />
            </Field>
            <Field label="Tipo">
              <select className="select" value={type} onChange={(e) => setType(NEW_TYPES.find((t) => t.value === e.target.value)?.value ?? 'string')}>
                {NEW_TYPES.map((t) => (
                  <option key={t.value} value={t.value} disabled={t.value === 'ReJSON-RL' && !hasJson}>
                    {t.label}
                    {t.value === 'ReJSON-RL' && !hasJson ? ' (módulo ausente)' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="TTL em segundos (vazio = sem expiração)">
              <input className="input mono" inputMode="numeric" value={ttl} onChange={(e) => setTtl(e.target.value)} />
            </Field>
          </div>
          {type === 'hash' && (
            <Field label="Campo">
              <input className="input mono" value={field} onChange={(e) => setField(e.target.value)} spellCheck={false} />
            </Field>
          )}
          {type === 'zset' && (
            <Field label="Score">
              <input className="input mono" value={score} onChange={(e) => setScore(e.target.value)} />
            </Field>
          )}
          {type === 'stream' ? (
            <div className="stack">
              <span className="hint">Primeira entrada (ID gerado automaticamente)</span>
              {pairs.map((p, i) => (
                <div className="row" key={i}>
                  <input className="input mono" placeholder="campo" value={p.field} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)))} />
                  <input className="input mono" placeholder="valor" value={p.value} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
                  <button type="button" className="btn ghost icon sm" aria-label="Remover campo" disabled={pairs.length === 1} onClick={() => setPairs(pairs.filter((_, j) => j !== i))}>
                    <X size={14} />
                  </button>
                </div>
              ))}
              <button type="button" className="btn sm" style={{ justifySelf: 'start' }} onClick={() => setPairs([...pairs, { field: '', value: '' }])}>
                <Plus size={13} /> Campo
              </button>
            </div>
          ) : type === 'ReJSON-RL' ? (
            <Field label="Documento JSON">
              <textarea className="textarea" rows={10} value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} />
            </Field>
          ) : (
            <BytesField label={type === 'zset' || type === 'set' ? 'Membro' : 'Valor'} draft={value} onChange={setValue} rows={8} />
          )}
          {error && <p className="error">{error}</p>}
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            Criar chave
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------- Renomear / copiar

export function RenameDialog({
  keyB64,
  mode,
  onClose,
  onDone,
}: {
  keyB64: string;
  mode: 'rename' | 'copy';
  onClose(): void;
  onDone(newKey: string): void;
}) {
  const { conn, db } = useSession();
  const ui = useUi();
  const [name, setName] = useState(() => (mode === 'copy' ? `${b64Label(keyB64)}${conn.delimiter}copia` : b64Label(keyB64)));
  const [overwrite, setOverwrite] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function run(confirmName: string | undefined) {
    const newKey = textToB64(name);
    api
      .op(conn.id, db, keyB64, { op: mode, newKey, overwrite }, confirmName)
      .then(() => {
        ui.notify('info', mode === 'rename' ? 'Chave renomeada' : 'Chave copiada');
        onDone(newKey);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }

  return (
    <Modal title={mode === 'rename' ? 'Renomear chave' : 'Duplicar chave'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (overwrite) {
            confirmDestructive(ui, conn, {
              title: 'Sobrescrever chave',
              body: <p>Se “{name}” já existir, ela será substituída.</p>,
              confirmLabel: 'Sobrescrever',
              onConfirm: run,
            });
          } else run(undefined);
        }}
      >
        <div className="dialog-body">
          <Field label="Novo nome">
            <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} autoFocus spellCheck={false} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
            Sobrescrever se já existir
          </label>
          {mode === 'copy' && <p className="hint">Usa COPY (Redis 6.2+). Em cluster, as duas chaves precisam cair no mesmo slot.</p>}
          {error && <p className="error">{error}</p>}
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary" disabled={!name}>
            {mode === 'rename' ? 'Renomear' : 'Duplicar'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------- TTL

const TTL_PRESETS = [
  { label: '1 min', sec: 60 },
  { label: '1 h', sec: 3600 },
  { label: '1 dia', sec: 86_400 },
  { label: '7 dias', sec: 604_800 },
  { label: '30 dias', sec: 2_592_000 },
];

export function TtlDialog({ keyB64, currentMs, onClose, onDone }: { keyB64: string; currentMs: number; onClose(): void; onDone(): void }) {
  const { conn, db } = useSession();
  const [seconds, setSeconds] = useState(currentMs > 0 ? String(Math.ceil(currentMs / 1000)) : '');
  const [error, setError] = useState<string | null>(null);
  const apply = (ttlSec: number | null) =>
    api
      .op(conn.id, db, keyB64, { op: 'expire', ttlSec })
      .then(onDone)
      .catch((e: unknown) => setError(errorText(e)));
  return (
    <Modal title="Expiração (TTL)" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const n = Number(seconds);
          if (!Number.isInteger(n) || n < 1) return setError('Informe segundos inteiros maiores que zero');
          void apply(n);
        }}
      >
        <div className="dialog-body">
          <Field label="Expirar em (segundos)">
            <input className="input mono" inputMode="numeric" value={seconds} onChange={(e) => setSeconds(e.target.value)} autoFocus />
          </Field>
          <div className="row wrap">
            {TTL_PRESETS.map((p) => (
              <button key={p.sec} type="button" className="btn sm" onClick={() => setSeconds(String(p.sec))}>
                {p.label}
              </button>
            ))}
          </div>
          {error && <p className="error">{error}</p>}
        </div>
        <div className="dialog-actions">
          {currentMs > 0 && (
            <button type="button" className="btn" style={{ marginRight: 'auto' }} onClick={() => void apply(null)}>
              Remover expiração
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary">
            Aplicar
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------- Apagar por padrão

export function BulkDeleteDialog({ initialMatch, type, onClose, onDone }: { initialMatch: string; type: string; onClose(): void; onDone(): void }) {
  const { conn, db, refreshInfo } = useSession();
  const ui = useUi();
  const [match, setMatch] = useState(initialMatch);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const job = useJob(jobId);
  const result = job.status?.result?.kind === 'delete' ? job.status.result : null;
  const running = job.status?.state === 'running' || (jobId !== null && !job.status && !job.error);

  function start(dryRun: boolean, confirmName?: string) {
    setError(null);
    api
      .startDelete(conn.id, db, match, type, dryRun, confirmName)
      .then((r) => setJobId(r.jobId))
      .catch((e: unknown) => setError(errorText(e)));
  }

  const finished = result && !result.dryRun && job.status?.state !== 'running';
  return (
    <Modal
      title="Apagar chaves por padrão"
      onClose={() => {
        if (finished) {
          refreshInfo();
          onDone();
        }
        onClose();
      }}
    >
      <div className="dialog-body">
        <Field label="Padrão (glob do SCAN)" hint="Ex.: sess:* apaga todas as sessões. O SCAN varre o banco sem travar o Redis; as chaves saem com UNLINK.">
          <input className="input mono" value={match} disabled={running} onChange={(e) => setMatch(e.target.value)} spellCheck={false} />
        </Field>
        {type && <p className="hint">Só chaves do tipo {type}.</p>}
        {jobId && <JobProgress status={job.status} error={job.error} onCancel={() => void api.cancelJob(jobId)} />}
        {result && job.status?.state === 'done' && (
          <p className={result.dryRun ? 'notice' : 'hint'}>
            {result.dryRun
              ? `${formatInt(result.matched)} chave(s) casam com ${match}. Nada foi apagado ainda.`
              : `${formatInt(result.deleted)} chave(s) apagada(s).`}
          </p>
        )}
        {error && <p className="error">{error}</p>}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn" disabled={running || !match} onClick={() => start(true)}>
          Contar antes
        </button>
        <button
          type="button"
          className="btn danger"
          disabled={running || !match || Boolean(finished)}
          onClick={() =>
            confirmDestructive(ui, conn, {
              title: 'Apagar chaves',
              body: (
                <p>
                  Apagar todas as chaves de db{db} que casam com <b className="mono">{match}</b>
                  {result?.dryRun ? ` (${formatInt(result.matched)} na última contagem)` : ''}? Não dá para desfazer.
                </p>
              ),
              confirmLabel: 'Apagar',
              onConfirm: (confirmName) => start(false, confirmName),
            })
          }
        >
          Apagar
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------- Exportar / importar

export function ExportDialog({ keys, initialMatch, type, onClose }: { keys: string[]; initialMatch: string; type: string; onClose(): void }) {
  const { conn, db } = useSession();
  const [match, setMatch] = useState(initialMatch || '*');
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const job = useJob(jobId);
  const result = job.status?.result?.kind === 'export' ? job.status.result : null;

  return (
    <Modal title="Exportar chaves" onClose={onClose}>
      <div className="dialog-body">
        {keys.length > 0 ? (
          <p>
            Exportar as <b>{formatInt(keys.length)}</b> chave(s) selecionada(s).
          </p>
        ) : (
          <Field label="Padrão das chaves" hint={type ? `Só chaves do tipo ${type}.` : undefined}>
            <input className="input mono" value={match} onChange={(e) => setMatch(e.target.value)} spellCheck={false} disabled={jobId !== null} />
          </Field>
        )}
        <p className="hint">
          Gera um arquivo JSON com o DUMP de cada chave e o TTL restante. Ele volta com “Importar arquivo” (RESTORE) em qualquer Redis de versão igual ou
          mais nova.
        </p>
        {jobId && <JobProgress status={job.status} error={job.error} onCancel={() => void api.cancelJob(jobId)} />}
        {result && (
          <a className="btn primary" style={{ justifySelf: 'start' }} href={api.downloadUrl(jobId ?? '')} download>
            <Download size={14} /> Baixar {formatInt(result.count)} chave(s) ({formatBytes(result.bytes)})
          </a>
        )}
        {error && <p className="error">{error}</p>}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Fechar
        </button>
        {!jobId && (
          <button
            type="button"
            className="btn primary"
            onClick={() =>
              api
                .startExport(conn.id, db, keys, keys.length ? '' : match, keys.length ? '' : type)
                .then((r) => setJobId(r.jobId))
                .catch((e: unknown) => setError(errorText(e)))
            }
          >
            Exportar
          </button>
        )}
      </div>
    </Modal>
  );
}

export function ImportDialog({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const { conn, db, refreshInfo } = useSession();
  const ui = useUi();
  const [file, setFile] = useState<{ name: string; text: string; count: number } | null>(null);
  const [replace, setReplace] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const job = useJob(jobId);
  const result = job.status?.result?.kind === 'import' ? job.status.result : null;

  async function pick(f: File) {
    setError(null);
    try {
      const text = await f.text();
      const parsed = ExportFileSchema.safeParse(JSON.parse(text));
      if (!parsed.success) throw new Error('Este arquivo não é uma exportação do olhy-redis-view');
      setFile({ name: f.name, text, count: parsed.data.keys.length });
    } catch (e) {
      setFile(null);
      setError(errorText(e));
    }
  }

  function start(confirmName?: string) {
    if (!file) return;
    api
      .startImport(conn.id, db, replace, file.text, confirmName)
      .then((r) => setJobId(r.jobId))
      .catch((e: unknown) => setError(errorText(e)));
  }

  return (
    <Modal
      title={`Importar para db${db}`}
      onClose={() => {
        if (result) {
          refreshInfo();
          onDone();
        }
        onClose();
      }}
    >
      <div className="dialog-body">
        <Field label="Arquivo exportado (.json)">
          <input className="input" type="file" accept="application/json,.json" disabled={jobId !== null} onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
        </Field>
        {file && (
          <p className="hint">
            {file.name}: {formatInt(file.count)} chave(s)
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={replace} disabled={jobId !== null} onChange={(e) => setReplace(e.target.checked)} />
          Substituir chaves que já existem (senão elas são puladas)
        </label>
        {jobId && <JobProgress status={job.status} error={job.error} onCancel={() => void api.cancelJob(jobId)} />}
        {result && (
          <p className="hint">
            {formatInt(result.restored)} restaurada(s) · {formatInt(result.skipped)} pulada(s)
            {result.errors.length > 0 && ` · ${result.errors.length} erro(s)`}
          </p>
        )}
        {result && result.errors.length > 0 && <p className="error">{result.errors.join('\n')}</p>}
        {error && <p className="error">{error}</p>}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Fechar
        </button>
        {!jobId && (
          <button
            type="button"
            className="btn primary"
            disabled={!file}
            onClick={() =>
              replace
                ? confirmDestructive(ui, conn, {
                    title: 'Importar substituindo',
                    body: <p>Chaves com o mesmo nome em db{db} serão sobrescritas.</p>,
                    confirmLabel: 'Importar',
                    onConfirm: start,
                  })
                : start()
            }
          >
            Importar
          </button>
        )}
      </div>
    </Modal>
  );
}
