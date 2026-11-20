import { ChevronDown, ChevronRight, Filter, MoreHorizontal, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { KEY_TYPES, type KeyItem } from '../../../shared/schema';
import { api, errorText } from '../../api';
import { formatInt, formatTtl, typeLabel } from '../../format';
import { buildTree, flatList, flattenTree, globEscape, keysUnder, type TreeRow } from '../../tree';
import { confirmDestructive, Menu, readStored, Segmented, useSession, useUi, VirtualList, writeStored } from '../../ui';
import { BulkDeleteDialog, ExportDialog, ImportDialog, NewKeyDialog } from './dialogs';
import { KeyDetail } from './KeyDetail';

const PAGE = 500;
const LOAD_ALL_CAP = 200_000;
const VIEW_KEY = 'redis-view:key-view';

interface Query {
  match: string;
  type: string;
  n: number;
}

interface Page {
  n: number;
  items: KeyItem[];
  cursor: string;
  done: boolean;
  total: number;
  scanned: number;
  error: string | null;
}

type Dialog =
  | { kind: 'new' }
  | { kind: 'bulk-delete'; match: string }
  | { kind: 'export'; keys: string[]; match: string }
  | { kind: 'import' };

export function KeysTab({ request }: { request: { match: string; key: string | null; nonce: number } | null }) {
  const { conn, db, refreshInfo } = useSession();
  const ui = useUi();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState<Query>({ match: '', type: '', n: 0 });
  const [page, setPage] = useState<Page | null>(null);
  const [moreBusy, setMoreBusy] = useState<'more' | 'all' | null>(null);
  const stopAll = useRef(false);
  const [view, setView] = useState<'tree' | 'list'>(() => (readStored(VIEW_KEY) === 'list' ? 'list' : 'tree'));
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [seenRequest, setSeenRequest] = useState<number | null>(null);

  // Pedido de outra aba (Análise → "ver chaves"): aplica o filtro e seleciona a chave.
  if (request && request.nonce !== seenRequest) {
    setSeenRequest(request.nonce);
    setInput(request.match);
    setQuery((q) => ({ match: request.match, type: '', n: q.n + 1 }));
    setSelected(request.key);
  }

  useEffect(() => {
    let stop = false;
    api
      .scan(conn.id, { db, cursor: '0', match: query.match, type: query.type, count: PAGE })
      .then((r) => {
        if (!stop) setPage({ n: query.n, items: r.keys, cursor: r.cursor, done: r.done, total: r.total, scanned: r.scanned, error: null });
      })
      .catch((e: unknown) => {
        if (!stop) setPage({ n: query.n, items: [], cursor: '0', done: true, total: 0, scanned: 0, error: errorText(e) });
      });
    return () => {
      stop = true;
    };
  }, [conn.id, db, query]);

  const loading = page === null || page.n !== query.n;
  const items = useMemo(() => (page && !loading ? page.items : []), [page, loading]);

  // A árvore só é remontada quando as chaves mudam; abrir/fechar pasta só achata de novo.
  const root = useMemo(() => buildTree(items, conn.delimiter), [items, conn.delimiter]);
  const rows: TreeRow[] = useMemo(() => (view === 'tree' ? flattenTree(root, expanded) : flatList(items)), [root, items, view, expanded]);

  function refresh() {
    setQuery((q) => ({ ...q, n: q.n + 1 }));
    refreshInfo();
  }

  function applyFilter(text: string) {
    const trimmed = text.trim();
    // Texto sem curinga vira "contém" (*texto*); quem quer o nome exato usa o botão ou aspas.
    const match = trimmed === '' ? '' : /[*?[]/.test(trimmed) ? trimmed : `*${globEscape(trimmed)}*`;
    setQuery((q) => ({ match, type: q.type, n: q.n + 1 }));
  }

  async function loadMore(all: boolean) {
    if (!page || page.done) return;
    setMoreBusy(all ? 'all' : 'more');
    stopAll.current = false;
    let current = page;
    try {
      do {
        const r = await api.scan(conn.id, { db, cursor: current.cursor, match: query.match, type: query.type, count: all ? 5_000 : PAGE });
        current = { ...current, items: [...current.items, ...r.keys], cursor: r.cursor, done: r.done, total: r.total, scanned: current.scanned + r.scanned };
        setPage(current);
      } while (all && !current.done && !stopAll.current && current.items.length < LOAD_ALL_CAP);
    } catch (e) {
      ui.notify('error', errorText(e));
    } finally {
      setMoreBusy(null);
    }
  }

  function removeLoaded(keys: readonly string[]) {
    const gone = new Set(keys);
    setPage((p) => (p ? { ...p, items: p.items.filter((i) => !gone.has(i.key)) } : p));
    setPicked((all) => new Set([...all].filter((k) => !gone.has(k))));
    if (selected && gone.has(selected)) setSelected(null);
    refreshInfo();
  }

  function deletePicked() {
    const keys = [...picked];
    confirmDestructive(ui, conn, {
      title: `Apagar ${formatInt(keys.length)} chave(s)`,
      body: <p>As chaves selecionadas serão apagadas de db{db}. Não dá para desfazer.</p>,
      confirmLabel: 'Apagar',
      onConfirm(confirmName) {
        api
          .deleteKeys(conn.id, db, keys, confirmName)
          .then((r) => {
            ui.notify('info', `${formatInt(r.deleted)} chave(s) apagada(s)`);
            removeLoaded(keys);
            setPicking(false);
          })
          .catch((e: unknown) => ui.notify('error', errorText(e)));
      },
    });
  }

  function togglePick(keys: string[], on: boolean) {
    setPicked((all) => {
      const next = new Set(all);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  }

  const typeName = (t: string) => (t === 'ReJSON-RL' ? 'json' : t);

  return (
    <div className="keys">
      <aside className="browser" aria-label="Chaves">
        <div className="browser-head">
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              applyFilter(input);
            }}
          >
            <input
              className="input sm grow mono"
              placeholder="Filtrar (ex.: user:*  ou parte do nome)"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-label="Filtro de chaves (padrão do SCAN)"
              spellCheck={false}
            />
            <select
              className="select sm"
              value={query.type}
              aria-label="Tipo"
              onChange={(e) => setQuery((q) => ({ ...q, type: e.target.value, n: q.n + 1 }))}
            >
              <option value="">Todos</option>
              {KEY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {typeName(t)}
                </option>
              ))}
            </select>
            <button type="submit" className="btn sm icon" title="Filtrar (Enter)" aria-label="Filtrar">
              <Filter size={14} />
            </button>
          </form>
          <div className="row">
            <Segmented
              label="Visualização"
              value={view}
              onChange={(v) => {
                setView(v);
                writeStored(VIEW_KEY, v);
              }}
              options={[
                { value: 'tree', label: 'Árvore' },
                { value: 'list', label: 'Lista' },
              ]}
            />
            <span className="spacer" />
            <button type="button" className="btn sm icon" onClick={refresh} title="Recarregar" aria-label="Recarregar">
              <RefreshCw size={14} className={loading ? 'spin' : undefined} />
            </button>
            {!conn.readOnly && (
              <button type="button" className="btn sm" onClick={() => setDialog({ kind: 'new' })} title="Nova chave">
                <Plus size={14} /> Nova
              </button>
            )}
            <Menu label={<MoreHorizontal size={14} />} title="Mais ações">
              <button type="button" role="menuitem" onClick={() => setPicking((p) => !p)}>
                {picking ? 'Parar de selecionar' : 'Selecionar várias'}
              </button>
              <button type="button" role="menuitem" onClick={() => setDialog({ kind: 'export', keys: [], match: query.match })}>
                Exportar chaves…
              </button>
              {!conn.readOnly && (
                <>
                  <button type="button" role="menuitem" onClick={() => setDialog({ kind: 'import' })}>
                    Importar arquivo…
                  </button>
                  <button type="button" role="menuitem" className="danger-text" onClick={() => setDialog({ kind: 'bulk-delete', match: query.match || '*' })}>
                    Apagar por padrão…
                  </button>
                </>
              )}
            </Menu>
          </div>
        </div>

        <div className="browser-bar">
          {picking ? (
            <>
              <span>
                <b className="num">{formatInt(picked.size)}</b> selecionada(s)
              </span>
              <span className="spacer" />
              <button type="button" className="btn sm" disabled={picked.size === 0} onClick={() => setDialog({ kind: 'export', keys: [...picked], match: '' })}>
                Exportar
              </button>
              {!conn.readOnly && (
                <button type="button" className="btn sm danger-text" disabled={picked.size === 0} onClick={deletePicked}>
                  <Trash2 size={13} /> Apagar
                </button>
              )}
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => {
                  setPicking(false);
                  setPicked(new Set());
                }}
              >
                Cancelar
              </button>
            </>
          ) : (
            <span className="ellipsis">
              {query.match ? (
                <>
                  Filtro <span className="mono">{query.match}</span>
                  {query.type && <> · tipo {typeName(query.type)}</>}
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => {
                      setInput('');
                      setQuery((q) => ({ match: '', type: q.type, n: q.n + 1 }));
                    }}
                  >
                    Limpar
                  </button>
                </>
              ) : (
                <>Todas as chaves{query.type && <> · tipo {typeName(query.type)}</>}</>
              )}
            </span>
          )}
        </div>

        {page?.error && !loading ? (
          <p className="error" style={{ margin: 10 }}>
            {page.error}
          </p>
        ) : loading ? (
          <p className="empty">Procurando chaves…</p>
        ) : rows.length === 0 ? (
          <p className="empty">{query.match || query.type ? 'Nenhuma chave com esse filtro.' : 'Banco vazio.'}</p>
        ) : (
          <VirtualList
            count={rows.length}
            rowHeight={28}
            label="Chaves"
            renderRow={(i, style) => {
              const row = rows[i];
              if (!row) return null;
              const pad = 10 + row.depth * 14;
              if (row.kind === 'folder') {
                const under = picking ? keysUnder(items, row.prefix).map((k) => k.key) : [];
                const allPicked = picking && under.length > 0 && under.every((k) => picked.has(k));
                return (
                  <div
                    key={row.id}
                    className="krow"
                    style={{ ...style, paddingLeft: pad }}
                    role="treeitem"
                    aria-expanded={row.expanded}
                    tabIndex={0}
                    onClick={() =>
                      setExpanded((all) => {
                        const next = new Set(all);
                        if (next.has(row.prefix)) next.delete(row.prefix);
                        else next.add(row.prefix);
                        return next;
                      })
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.currentTarget.click();
                      }
                    }}
                  >
                    {picking && (
                      <input
                        type="checkbox"
                        checked={allPicked}
                        aria-label={`Selecionar ${row.prefix}`}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => togglePick(under, e.target.checked)}
                      />
                    )}
                    {row.expanded ? <ChevronDown className="chev" /> : <ChevronRight className="chev" />}
                    <span className="name">{row.name}</span>
                    <span className="count num">{formatInt(row.count)}</span>
                    <span className="row-actions">
                      <button
                        type="button"
                        className="btn ghost sm"
                        title="Filtrar por esta pasta (varre o banco)"
                        onClick={(e) => {
                          e.stopPropagation();
                          const match = `${globEscape(row.prefix)}*`;
                          setInput(match);
                          setQuery((q) => ({ match, type: q.type, n: q.n + 1 }));
                        }}
                      >
                        <Filter size={12} />
                      </button>
                      {!conn.readOnly && (
                        <button
                          type="button"
                          className="btn ghost sm danger-text"
                          title="Apagar todas as chaves desta pasta"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDialog({ kind: 'bulk-delete', match: `${globEscape(row.prefix)}*` });
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </span>
                  </div>
                );
              }
              return (
                <div
                  key={row.id}
                  className="krow"
                  style={{ ...style, paddingLeft: pad + (view === 'tree' ? 22 : 0) }}
                  role="treeitem"
                  aria-selected={selected === row.item.key}
                  tabIndex={0}
                  title={row.label}
                  onClick={() => (picking ? togglePick([row.item.key], !picked.has(row.item.key)) : setSelected(row.item.key))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setSelected(row.item.key);
                  }}
                >
                  {picking && (
                    <input
                      type="checkbox"
                      checked={picked.has(row.item.key)}
                      aria-label={`Selecionar ${row.label}`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => togglePick([row.item.key], e.target.checked)}
                    />
                  )}
                  <span className="type" style={{ width: 44, flex: 'none' }}>
                    {typeLabel(row.item.type)}
                  </span>
                  <span className="name">{row.name}</span>
                  {row.item.ttl >= 0 && <span className="ttl">{formatTtl(row.item.ttl)}</span>}
                </div>
              );
            }}
          />
        )}

        <div className="browser-foot">
          <span className="ellipsis num">
            {page && !loading ? (
              <>
                {formatInt(page.items.length)} carregadas · {formatInt(page.total)} no banco
              </>
            ) : (
              '—'
            )}
          </span>
          <span className="spacer" />
          {page && !loading && !page.done && (
            <>
              <button type="button" className="btn sm" disabled={moreBusy !== null} onClick={() => void loadMore(false)}>
                {moreBusy === 'more' ? 'Carregando…' : 'Carregar mais'}
              </button>
              {moreBusy === 'all' ? (
                <button type="button" className="btn sm" onClick={() => (stopAll.current = true)}>
                  Parar
                </button>
              ) : (
                <button type="button" className="btn sm" disabled={moreBusy !== null} onClick={() => void loadMore(true)} title={`Até ${formatInt(LOAD_ALL_CAP)} chaves`}>
                  Carregar tudo
                </button>
              )}
            </>
          )}
        </div>
      </aside>

      <section className="detail" aria-label="Chave selecionada">
        {selected ? (
          <KeyDetail
            key={`${selected}:${db}`}
            keyB64={selected}
            onDeleted={() => removeLoaded([selected])}
            onRenamed={(newKey) => {
              setSelected(newKey);
              refresh();
            }}
            onCopied={refresh}
          />
        ) : (
          <div className="empty" style={{ alignSelf: 'center' }}>
            Escolha uma chave à esquerda{conn.readOnly ? '.' : ' ou crie uma nova.'}
            {query.match === '' && page && page.total > 0 && !loading && page.items.length < page.total && (
              <p className="hint" style={{ marginTop: 8 }}>
                O SCAN traz as chaves aos poucos: use <b>Carregar mais</b> ou filtre por um padrão.
              </p>
            )}
          </div>
        )}
      </section>

      {dialog?.kind === 'new' && (
        <NewKeyDialog
          onClose={() => setDialog(null)}
          onCreated={(key) => {
            setDialog(null);
            setSelected(key);
            refresh();
          }}
        />
      )}
      {dialog?.kind === 'bulk-delete' && (
        <BulkDeleteDialog
          initialMatch={dialog.match}
          type={query.type}
          onClose={() => setDialog(null)}
          onDone={() => {
            setSelected(null);
            refresh();
          }}
        />
      )}
      {dialog?.kind === 'export' && <ExportDialog keys={dialog.keys} initialMatch={dialog.match} type={query.type} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'import' && <ImportDialog onClose={() => setDialog(null)} onDone={refresh} />}
    </div>
  );
}
