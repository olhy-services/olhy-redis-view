import { Pencil, Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import { b64Label, b64ToBytes, textToB64 } from '../../../shared/bytes';
import type { Bytes, KeyOp, ValuePage } from '../../../shared/schema';
import { api, errorText } from '../../api';
import { formatInt } from '../../format';
import { useSession, useUi } from '../../ui';
import { EntryDialog, type EntryValues } from './EntryDialog';
import { draftFrom, draftToB64, emptyDraft } from './ValueEditor';

export interface ViewProps {
  keyB64: string;
  readOnly: boolean;
  /** Algo mudou: recarregar metadados (tamanho, TTL). */
  onChanged(): void;
}

const PAGE = 200;

export function preview(bytes: Bytes): string {
  const label = b64Label(bytes.b64);
  const short = label.length > 400 ? `${label.slice(0, 400)}…` : label;
  return bytes.truncated ? `${short} … (${formatInt(bytes.size)} bytes)` : short;
}

type Kind<K extends ValuePage['kind']> = Extract<ValuePage, { kind: K }>;

/**
 * Carrega páginas de uma coleção. `reload()` volta para o começo (depois de
 * editar, posições e cursores mudam).
 */
function usePages<K extends 'hash' | 'list' | 'set' | 'zset'>(
  kind: K,
  keyB64: string,
  match: string,
  order: 'asc' | 'desc',
): {
  pages: Kind<K>[];
  error: string | null;
  loading: boolean;
  more(): void;
  reload(): void;
} {
  const { conn, db } = useSession();
  const [rev, setRev] = useState(0);
  const [state, setState] = useState<{ rev: number; pages: Kind<K>[]; error: string | null }>({ rev: -1, pages: [], error: null });
  const [busy, setBusy] = useState(false);

  const fetchPage = useCallback(
    (cursor: string, offset: number) =>
      api.value(conn.id, { db, key: keyB64, type: kind, cursor, offset, after: '', count: PAGE, match, order }).then((page) => {
        if (page.kind !== kind) throw new Error(`A chave mudou de tipo (agora é ${page.kind})`);
        return page;
      }),
    [conn.id, db, keyB64, kind, match, order],
  );

  useEffect(() => {
    let stop = false;
    fetchPage('0', 0)
      .then((page) => {
        if (!stop && isKind(page, kind)) setState({ rev, pages: [page], error: null });
      })
      .catch((e: unknown) => {
        if (!stop) setState({ rev, pages: [], error: errorText(e) });
      });
    return () => {
      stop = true;
    };
  }, [rev, fetchPage, kind]);

  const last = state.pages.at(-1);
  return {
    pages: state.pages,
    error: state.error,
    loading: state.rev !== rev || busy,
    reload: () => setRev((r) => r + 1),
    more() {
      if (!last) return;
      const cursor = 'cursor' in last ? last.cursor : '0';
      const offset = 'offset' in last ? last.offset + PAGE : 0;
      setBusy(true);
      fetchPage(cursor, offset)
        .then((page) => {
          if (isKind(page, kind)) setState((s) => ({ ...s, pages: [...s.pages, page] }));
        })
        .catch((e: unknown) => setState((s) => ({ ...s, error: errorText(e) })))
        .finally(() => setBusy(false));
    },
  };
}

function isKind<K extends ValuePage['kind']>(page: ValuePage, kind: K): page is Kind<K> {
  return page.kind === kind;
}

function hasMore(page: ValuePage | undefined, loaded: number): boolean {
  if (!page) return false;
  if ('done' in page) return !page.done;
  if ('length' in page) return loaded < page.length;
  return false;
}

/** Aplica uma operação e recarrega. O erro sobe para quem chamou (diálogo ou aviso). */
function useOp(keyB64: string, after: () => void) {
  const { conn, db } = useSession();
  return async (op: KeyOp) => {
    await api.op(conn.id, db, keyB64, op);
    after();
  };
}

function Shell({
  toolbar,
  error,
  loading,
  empty,
  more,
  children,
}: {
  toolbar: ReactNode;
  error: string | null;
  loading: boolean;
  empty: boolean;
  more: { show: boolean; onClick(): void; label: string } | null;
  children: ReactNode;
}) {
  return (
    <div className="stack">
      <div className="toolbar">{toolbar}</div>
      {error && <p className="error">{error}</p>}
      {empty && !loading && !error ? <p className="empty">Nada aqui.</p> : children}
      {more?.show && (
        <button type="button" className="btn sm" style={{ justifySelf: 'start' }} disabled={loading} onClick={more.onClick}>
          {loading ? 'Carregando…' : more.label}
        </button>
      )}
    </div>
  );
}

function FilterBox({ onApply, placeholder }: { onApply(match: string): void; placeholder: string }) {
  const [text, setText] = useState('');
  return (
    <form
      className="row grow"
      onSubmit={(e) => {
        e.preventDefault();
        const t = text.trim();
        onApply(t === '' ? '' : /[*?[]/.test(t) ? t : `*${t}*`);
      }}
    >
      <input className="input sm mono" placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      <button type="submit" className="btn sm">
        Filtrar
      </button>
    </form>
  );
}

function RowActions({ readOnly, onEdit, onDelete, editDisabled }: { readOnly: boolean; onEdit(): void; onDelete(): void; editDisabled?: boolean }) {
  if (readOnly) return null;
  return (
    <>
      <button type="button" className="btn ghost icon sm" title={editDisabled ? 'Grande demais para editar aqui' : 'Editar'} aria-label="Editar" disabled={editDisabled} onClick={onEdit}>
        <Pencil size={13} />
      </button>
      <button type="button" className="btn ghost icon sm danger-text" title="Remover" aria-label="Remover" onClick={onDelete}>
        <Trash2 size={13} />
      </button>
    </>
  );
}

type Editor = { title: string; initial: { name: string; value: Awaited<ReturnType<typeof draftFrom>>; score: number }; submit(v: EntryValues): Promise<void>; submitLabel: string };

function useConfirmRemove() {
  const ui = useUi();
  return (what: string, run: () => Promise<void>) =>
    ui.confirm({
      title: 'Remover item',
      body: <p>Remover {what}?</p>,
      confirmLabel: 'Remover',
      tone: 'danger',
      typeToConfirm: null,
      onConfirm() {
        run().catch((e: unknown) => ui.notify('error', errorText(e)));
      },
    });
}

// ---------------------------------------------------------------------------- Hash

export function HashView({ keyB64, readOnly, onChanged }: ViewProps) {
  const [match, setMatch] = useState('');
  const data = usePages('hash', keyB64, match, 'asc');
  const [editor, setEditor] = useState<Editor | null>(null);
  const remove = useConfirmRemove();
  const run = useOp(keyB64, () => {
    data.reload();
    onChanged();
  });
  const entries = data.pages.flatMap((p) => p.entries);
  const length = data.pages[0]?.length ?? 0;

  async function edit(field: Bytes, value: Bytes) {
    setEditor({
      title: 'Editar campo',
      submitLabel: 'Salvar',
      initial: { name: b64Label(field.b64), value: await draftFrom(b64ToBytes(value.b64)), score: 0 },
      submit: async (v) => run({ op: 'hash.set', field: textToB64(v.name), value: await draftToB64(v.value), previousField: field.b64 }),
    });
  }

  return (
    <Shell
      error={data.error}
      loading={data.loading}
      empty={entries.length === 0}
      more={{ show: hasMore(data.pages.at(-1), entries.length), onClick: data.more, label: 'Carregar mais campos' }}
      toolbar={
        <>
          <span className="hint num">{formatInt(length)} campos</span>
          <FilterBox onApply={setMatch} placeholder="Filtrar campos (HSCAN MATCH)" />
          {!readOnly && (
            <button
              type="button"
              className="btn sm"
              onClick={() =>
                setEditor({
                  title: 'Novo campo',
                  submitLabel: 'Adicionar',
                  initial: { name: '', value: emptyDraft(), score: 0 },
                  submit: async (v) => run({ op: 'hash.set', field: textToB64(v.name), value: await draftToB64(v.value), previousField: null }),
                })
              }
            >
              <Plus size={13} /> Campo
            </button>
          )}
        </>
      }
    >
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th className="w-30">Campo</th>
              <th>Valor</th>
              <th className="actions" aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.field.b64}>
                <td className="wrapcell">{preview(e.field)}</td>
                <td className="wrapcell">{preview(e.value)}</td>
                <td className="actions">
                  <RowActions
                    readOnly={readOnly}
                    editDisabled={e.value.truncated || e.field.truncated}
                    onEdit={() => void edit(e.field, e.value)}
                    onDelete={() => remove(`o campo “${preview(e.field)}”`, () => run({ op: 'hash.del', fields: [e.field.b64] }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editor && (
        <EntryDialog
          title={editor.title}
          nameLabel="Campo"
          valueLabel="Valor"
          initial={editor.initial}
          submitLabel={editor.submitLabel}
          onClose={() => setEditor(null)}
          onSubmit={editor.submit}
        />
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------------------- List

export function ListView({ keyB64, readOnly, onChanged }: ViewProps) {
  const data = usePages('list', keyB64, '', 'asc');
  const [editor, setEditor] = useState<{ index: number | null; initial: Editor['initial'] } | null>(null);
  const remove = useConfirmRemove();
  const run = useOp(keyB64, () => {
    data.reload();
    onChanged();
  });
  const items = data.pages.flatMap((p) => p.items);
  const length = data.pages[0]?.length ?? 0;

  return (
    <Shell
      error={data.error}
      loading={data.loading}
      empty={items.length === 0}
      more={{ show: hasMore(data.pages.at(-1), items.length), onClick: data.more, label: 'Carregar mais itens' }}
      toolbar={
        <>
          <span className="hint num grow">{formatInt(length)} itens</span>
          {!readOnly && (
            <button type="button" className="btn sm" onClick={() => setEditor({ index: null, initial: { name: '', value: emptyDraft(), score: 0 } })}>
              <Plus size={13} /> Item
            </button>
          )}
        </>
      }
    >
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th className="r">Índice</th>
              <th style={{ width: '100%' }}>Valor</th>
              <th className="actions" aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.index}>
                <td className="r num muted">{item.index}</td>
                <td className="wrapcell">{preview(item.value)}</td>
                <td className="actions">
                  <RowActions
                    readOnly={readOnly}
                    editDisabled={item.value.truncated}
                    onEdit={() => void draftFrom(b64ToBytes(item.value.b64)).then((value) => setEditor({ index: item.index, initial: { name: '', value, score: 0 } }))}
                    onDelete={() => remove(`o item ${item.index}`, () => run({ op: 'list.remove', index: item.index }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editor && (
        <EntryDialog
          title={editor.index === null ? 'Novo item' : `Editar item ${editor.index}`}
          nameLabel={null}
          valueLabel="Valor"
          withSide={editor.index === null}
          initial={editor.initial}
          submitLabel={editor.index === null ? 'Adicionar' : 'Salvar'}
          onClose={() => setEditor(null)}
          onSubmit={async (v) => {
            const value = await draftToB64(v.value);
            await run(editor.index === null ? { op: 'list.push', value, side: v.side } : { op: 'list.set', index: editor.index, value });
          }}
        />
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------------------- Set

export function SetView({ keyB64, readOnly, onChanged }: ViewProps) {
  const [match, setMatch] = useState('');
  const data = usePages('set', keyB64, match, 'asc');
  const [editor, setEditor] = useState<{ member: string | null; initial: Editor['initial'] } | null>(null);
  const remove = useConfirmRemove();
  const run = useOp(keyB64, () => {
    data.reload();
    onChanged();
  });
  const members = data.pages.flatMap((p) => p.members);
  const length = data.pages[0]?.length ?? 0;

  return (
    <Shell
      error={data.error}
      loading={data.loading}
      empty={members.length === 0}
      more={{ show: hasMore(data.pages.at(-1), members.length), onClick: data.more, label: 'Carregar mais membros' }}
      toolbar={
        <>
          <span className="hint num">{formatInt(length)} membros</span>
          <FilterBox onApply={setMatch} placeholder="Filtrar membros (SSCAN MATCH)" />
          {!readOnly && (
            <button type="button" className="btn sm" onClick={() => setEditor({ member: null, initial: { name: '', value: emptyDraft(), score: 0 } })}>
              <Plus size={13} /> Membro
            </button>
          )}
        </>
      }
    >
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: '100%' }}>Membro</th>
              <th className="actions" aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.b64}>
                <td className="wrapcell">{preview(m)}</td>
                <td className="actions">
                  <RowActions
                    readOnly={readOnly}
                    editDisabled={m.truncated}
                    onEdit={() => void draftFrom(b64ToBytes(m.b64)).then((value) => setEditor({ member: m.b64, initial: { name: '', value, score: 0 } }))}
                    onDelete={() => remove(`o membro “${preview(m)}”`, () => run({ op: 'set.remove', members: [m.b64] }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editor && (
        <EntryDialog
          title={editor.member === null ? 'Novo membro' : 'Editar membro'}
          nameLabel={null}
          valueLabel="Membro"
          initial={editor.initial}
          submitLabel={editor.member === null ? 'Adicionar' : 'Salvar'}
          onClose={() => setEditor(null)}
          onSubmit={async (v) => {
            const value = await draftToB64(v.value);
            await run(editor.member === null ? { op: 'set.add', members: [value] } : { op: 'set.replace', member: editor.member, value });
          }}
        />
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------------------- Sorted set

export function ZSetView({ keyB64, readOnly, onChanged }: ViewProps) {
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  const data = usePages('zset', keyB64, '', order);
  const [editor, setEditor] = useState<{ member: string | null; initial: Editor['initial'] } | null>(null);
  const remove = useConfirmRemove();
  const run = useOp(keyB64, () => {
    data.reload();
    onChanged();
  });
  const items = data.pages.flatMap((p) => p.items);
  const length = data.pages[0]?.length ?? 0;

  return (
    <Shell
      error={data.error}
      loading={data.loading}
      empty={items.length === 0}
      more={{ show: hasMore(data.pages.at(-1), items.length), onClick: data.more, label: 'Carregar mais membros' }}
      toolbar={
        <>
          <span className="hint num">{formatInt(length)} membros</span>
          <select className="select sm" value={order} aria-label="Ordem" onChange={(e) => setOrder(e.target.value === 'desc' ? 'desc' : 'asc')}>
            <option value="asc">Menor score primeiro</option>
            <option value="desc">Maior score primeiro</option>
          </select>
          <span className="spacer" />
          {!readOnly && (
            <button type="button" className="btn sm" onClick={() => setEditor({ member: null, initial: { name: '', value: emptyDraft(), score: 0 } })}>
              <Plus size={13} /> Membro
            </button>
          )}
        </>
      }
    >
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th className="r">Posição</th>
              <th style={{ width: '100%' }}>Membro</th>
              <th className="r">Score</th>
              <th className="actions" aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.member.b64}>
                <td className="r num muted">{item.rank}</td>
                <td className="wrapcell">{preview(item.member)}</td>
                <td className="r num mono">{item.score}</td>
                <td className="actions">
                  <RowActions
                    readOnly={readOnly}
                    editDisabled={item.member.truncated}
                    onEdit={() =>
                      void draftFrom(b64ToBytes(item.member.b64)).then((value) =>
                        setEditor({ member: item.member.b64, initial: { name: '', value, score: Number(item.score) } }),
                      )
                    }
                    onDelete={() => remove(`o membro “${preview(item.member)}”`, () => run({ op: 'zset.remove', members: [item.member.b64] }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editor && (
        <EntryDialog
          title={editor.member === null ? 'Novo membro' : 'Editar membro'}
          nameLabel={null}
          valueLabel="Membro"
          withScore
          initial={editor.initial}
          submitLabel={editor.member === null ? 'Adicionar' : 'Salvar'}
          onClose={() => setEditor(null)}
          onSubmit={async (v) => run({ op: 'zset.add', member: await draftToB64(v.value), score: v.score, previousMember: editor.member })}
        />
      )}
    </Shell>
  );
}
