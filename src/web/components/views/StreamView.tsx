import { Plus, Scissors, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { textToB64 } from '../../../shared/bytes';
import type { KeyOp, ValuePage } from '../../../shared/schema';
import { api, errorText } from '../../api';
import { formatDateTime, formatInt } from '../../format';
import { confirmDestructive, Field, Modal, useSession, useUi } from '../../ui';
import { preview, type ViewProps } from './collections';

type StreamPage = Extract<ValuePage, { kind: 'stream' }>;
const PAGE = 100;

/** "1700000000000-0" → data do ID (milissegundos antes do hífen). */
function idTime(id: string): string {
  const ms = Number(id.split('-')[0]);
  return Number.isFinite(ms) && ms > 0 ? formatDateTime(ms) : '';
}

export function StreamView({ keyB64, readOnly, onChanged }: ViewProps) {
  const { conn, db } = useSession();
  const ui = useUi();
  const [rev, setRev] = useState(0);
  const [state, setState] = useState<{ rev: number; pages: StreamPage[]; error: string | null }>({ rev: -1, pages: [], error: null });
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'add' | 'trim' | 'group' | null>(null);

  useEffect(() => {
    let stop = false;
    api
      .value(conn.id, { db, key: keyB64, type: 'stream', cursor: '0', offset: 0, after: '', count: PAGE, match: '', order: 'desc' })
      .then((page) => {
        if (!stop && page.kind === 'stream') setState({ rev, pages: [page], error: null });
      })
      .catch((e: unknown) => {
        if (!stop) setState({ rev, pages: [], error: errorText(e) });
      });
    return () => {
      stop = true;
    };
  }, [rev, conn.id, db, keyB64]);

  const first = state.pages[0];
  const last = state.pages.at(-1);
  const entries = state.pages.flatMap((p) => p.entries);
  const reload = () => {
    setRev((r) => r + 1);
    onChanged();
  };
  const run = (op: KeyOp, confirmName?: string) => api.op(conn.id, db, keyB64, op, confirmName).then(reload);

  function more() {
    if (!last?.next) return;
    setBusy(true);
    api
      .value(conn.id, { db, key: keyB64, type: 'stream', cursor: '0', offset: 0, after: last.next, count: PAGE, match: '', order: 'desc' })
      .then((page) => {
        if (page.kind === 'stream') setState((s) => ({ ...s, pages: [...s.pages, page] }));
      })
      .catch((e: unknown) => ui.notify('error', errorText(e)))
      .finally(() => setBusy(false));
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <span className="hint num grow">
          {formatInt(first?.length ?? 0)} entradas{first?.firstId && ` · primeira ${first.firstId}`}
        </span>
        {!readOnly && (
          <>
            <button type="button" className="btn sm" onClick={() => setDialog('add')}>
              <Plus size={13} /> Entrada
            </button>
            <button type="button" className="btn sm" onClick={() => setDialog('trim')} title="XTRIM MAXLEN">
              <Scissors size={13} /> Cortar
            </button>
          </>
        )}
      </div>
      {state.error && <p className="error">{state.error}</p>}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>ID</th>
              <th style={{ width: '100%' }}>Campos</th>
              <th className="actions" aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                  {entry.id}
                  <div className="hint">{idTime(entry.id)}</div>
                </td>
                <td className="wrapcell">
                  {entry.fields.map((f, i) => (
                    <div key={i}>
                      <span className="muted">{preview(f.field)}</span> {preview(f.value)}
                    </div>
                  ))}
                </td>
                <td className="actions">
                  {!readOnly && (
                    <button
                      type="button"
                      className="btn ghost icon sm danger-text"
                      aria-label="Apagar entrada"
                      title="Apagar entrada (XDEL)"
                      onClick={() =>
                        ui.confirm({
                          title: 'Apagar entrada',
                          body: <p>Apagar a entrada {entry.id}?</p>,
                          confirmLabel: 'Apagar',
                          tone: 'danger',
                          typeToConfirm: null,
                          onConfirm: () => void run({ op: 'stream.del', ids: [entry.id] }).catch((e: unknown) => ui.notify('error', errorText(e))),
                        })
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {last?.next && (
        <button type="button" className="btn sm" style={{ justifySelf: 'start' }} disabled={busy} onClick={more}>
          {busy ? 'Carregando…' : 'Entradas mais antigas'}
        </button>
      )}

      <div className="section" style={{ marginTop: 8 }}>
        <div className="section-head">
          <h3 className="section-title">Grupos de consumidores</h3>
          {!readOnly && (
            <button type="button" className="btn sm" onClick={() => setDialog('group')}>
              <Plus size={13} /> Grupo
            </button>
          )}
        </div>
        {first && first.groups.length === 0 ? (
          <p className="hint">Nenhum grupo.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Grupo</th>
                  <th className="r">Consumidores</th>
                  <th className="r">Pendentes</th>
                  <th>Último entregue</th>
                  <th className="r">Atraso</th>
                  <th className="actions" aria-label="Ações" />
                </tr>
              </thead>
              <tbody>
                {first?.groups.map((g) => (
                  <tr key={g.name}>
                    <td className="mono">{g.name}</td>
                    <td className="r num">{formatInt(g.consumers)}</td>
                    <td className="r num">{formatInt(g.pending)}</td>
                    <td className="mono">{g.lastDeliveredId}</td>
                    <td className="r num">{g.lag === null ? '—' : formatInt(g.lag)}</td>
                    <td className="actions">
                      {!readOnly && (
                        <button
                          type="button"
                          className="btn ghost icon sm danger-text"
                          aria-label="Apagar grupo"
                          title="Apagar grupo (XGROUP DESTROY)"
                          onClick={() =>
                            confirmDestructive(ui, conn, {
                              title: 'Apagar grupo',
                              body: <p>Apagar o grupo {g.name}? As pendências dele somem.</p>,
                              confirmLabel: 'Apagar',
                              onConfirm: (name) => void run({ op: 'stream.group-destroy', group: g.name }, name).catch((e: unknown) => ui.notify('error', errorText(e))),
                            })
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {dialog === 'add' && <AddEntryDialog onClose={() => setDialog(null)} onSubmit={(op) => run(op)} />}
      {dialog === 'trim' && (
        <SimpleDialog
          title="Cortar stream (XTRIM)"
          label="Manter só as N entradas mais novas"
          initial={String(Math.max(0, (first?.length ?? 0) - 1))}
          submitLabel="Cortar"
          onClose={() => setDialog(null)}
          onSubmit={(text) => {
            const maxLen = Number(text);
            if (!Number.isInteger(maxLen) || maxLen < 0) return Promise.reject(new Error('Informe um número inteiro'));
            return new Promise<void>((resolve) =>
              confirmDestructive(ui, conn, {
                title: 'Cortar stream',
                body: <p>Entradas além das {formatInt(maxLen)} mais novas serão apagadas.</p>,
                confirmLabel: 'Cortar',
                onConfirm: (name) =>
                  void run({ op: 'stream.trim', maxLen }, name)
                    .catch((e: unknown) => ui.notify('error', errorText(e)))
                    .finally(resolve),
              }),
            );
          }}
        />
      )}
      {dialog === 'group' && (
        <SimpleDialog
          title="Novo grupo de consumidores"
          label="Nome do grupo"
          initial=""
          submitLabel="Criar"
          hint="Começa a ler só as entradas novas ($)."
          onClose={() => setDialog(null)}
          onSubmit={(group) => run({ op: 'stream.group-create', group, id: '$' })}
        />
      )}
    </div>
  );
}

function AddEntryDialog({ onClose, onSubmit }: { onClose(): void; onSubmit(op: KeyOp): Promise<void> }) {
  const [id, setId] = useState('*');
  const [pairs, setPairs] = useState([{ field: '', value: '' }]);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title="Nova entrada (XADD)" onClose={onClose} size="wide">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const valid = pairs.filter((p) => p.field !== '');
          if (valid.length === 0) return setError('Informe ao menos um campo');
          onSubmit({ op: 'stream.add', id, fields: valid.map((p) => ({ field: textToB64(p.field), value: textToB64(p.value) })) })
            .then(onClose)
            .catch((err: unknown) => setError(errorText(err)));
        }}
      >
        <div className="dialog-body">
          <Field label="ID (* = gerado pelo Redis)">
            <input className="input mono" value={id} onChange={(e) => setId(e.target.value)} />
          </Field>
          {pairs.map((p, i) => (
            <div className="row" key={i}>
              <input className="input mono" placeholder="campo" value={p.field} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)))} autoFocus={i === 0} />
              <input className="input mono" placeholder="valor" value={p.value} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
              <button type="button" className="btn ghost icon sm" aria-label="Remover campo" disabled={pairs.length === 1} onClick={() => setPairs(pairs.filter((_, j) => j !== i))}>
                <X size={14} />
              </button>
            </div>
          ))}
          <button type="button" className="btn sm" style={{ justifySelf: 'start' }} onClick={() => setPairs([...pairs, { field: '', value: '' }])}>
            <Plus size={13} /> Campo
          </button>
          {error && <p className="error">{error}</p>}
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary">
            Adicionar
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SimpleDialog({
  title,
  label,
  initial,
  submitLabel,
  hint,
  onClose,
  onSubmit,
}: {
  title: string;
  label: string;
  initial: string;
  submitLabel: string;
  hint?: string;
  onClose(): void;
  onSubmit(value: string): Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(value)
            .then(onClose)
            .catch((err: unknown) => setError(errorText(err)));
        }}
      >
        <div className="dialog-body">
          <Field label={label} hint={hint}>
            <input className="input mono" value={value} onChange={(e) => setValue(e.target.value)} autoFocus spellCheck={false} />
          </Field>
          {error && <p className="error">{error}</p>}
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary">
            {submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
