import { Clock, Copy, CopyPlus, PencilLine, RefreshCw, SquareTerminal, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { b64Label, b64ToBytes, bytesToB64, bytesToText, textToBytes } from '../../../shared/bytes';
import type { KeyMeta } from '../../../shared/schema';
import { api, errorText } from '../../api';
import { formatBytes, formatDuration, formatInt, formatTtl, typeLabel } from '../../format';
import { confirmDestructive, useSession, useUi } from '../../ui';
import { HashView, ListView, SetView, ZSetView } from '../views/collections';
import { StreamView } from '../views/StreamView';
import { ValueEditor } from '../views/ValueEditor';
import { RenameDialog, TtlDialog } from './dialogs';

/** Comando equivalente para abrir a chave no Workbench. */
function benchCommand(type: string, name: string): string {
  const quoted = /^[\w:.\-/@]+$/.test(name) ? name : `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const by: Record<string, string> = {
    string: `GET ${quoted}`,
    hash: `HGETALL ${quoted}`,
    list: `LRANGE ${quoted} 0 99`,
    set: `SSCAN ${quoted} 0 COUNT 100`,
    zset: `ZRANGE ${quoted} 0 99 WITHSCORES`,
    stream: `XREVRANGE ${quoted} + - COUNT 50`,
    'ReJSON-RL': `JSON.GET ${quoted} $`,
  };
  return by[type] ?? `TYPE ${quoted}`;
}

export function KeyDetail({
  keyB64,
  onDeleted,
  onRenamed,
  onCopied,
}: {
  keyB64: string;
  onDeleted(): void;
  onRenamed(newKey: string): void;
  onCopied(): void;
}) {
  const { conn, db, goToBench } = useSession();
  const ui = useUi();
  const [rev, setRev] = useState(0);
  const [viewRev, setViewRev] = useState(0);
  const [meta, setMeta] = useState<{ rev: number; meta: KeyMeta | null; error: string | null } | null>(null);
  const [dialog, setDialog] = useState<'ttl' | 'rename' | 'copy' | null>(null);
  const name = b64Label(keyB64);

  useEffect(() => {
    let stop = false;
    api
      .meta(conn.id, db, keyB64)
      .then((m) => {
        if (!stop) setMeta({ rev, meta: m, error: null });
      })
      .catch((e: unknown) => {
        if (!stop) setMeta({ rev, meta: null, error: errorText(e) });
      });
    return () => {
      stop = true;
    };
  }, [conn.id, db, keyB64, rev]);

  const m = meta?.meta ?? null;
  const reloadMeta = () => setRev((r) => r + 1);
  const readOnly = conn.readOnly;

  function remove() {
    confirmDestructive(ui, conn, {
      title: 'Apagar chave',
      body: (
        <p>
          Apagar <b className="mono">{name}</b> de db{db}? Não dá para desfazer.
        </p>
      ),
      confirmLabel: 'Apagar',
      onConfirm(confirmName) {
        api
          .op(conn.id, db, keyB64, { op: 'delete' }, confirmName)
          .then(() => {
            ui.notify('info', 'Chave apagada');
            onDeleted();
          })
          .catch((e: unknown) => ui.notify('error', errorText(e)));
      },
    });
  }

  return (
    <>
      <header className="detail-head">
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <h2 className="key-title grow">{name}</h2>
          <button
            type="button"
            className="btn ghost icon sm"
            title="Copiar nome"
            aria-label="Copiar nome"
            onClick={() => void navigator.clipboard.writeText(name).then(() => ui.notify('info', 'Nome copiado'))}
          >
            <Copy size={14} />
          </button>
        </div>
        {m && m.exists && (
          <p className="meta num">
            <span>
              <b>{typeLabel(m.type)}</b>
              {m.encoding && <span> · {m.encoding}</span>}
            </span>
            {m.length !== null && (
              <span>
                <b>{formatInt(m.length)}</b> {m.type === 'string' ? 'bytes' : 'itens'}
              </span>
            )}
            {m.memory !== null && (
              <span>
                <b>{formatBytes(m.memory)}</b> na memória
              </span>
            )}
            <span>
              TTL <b>{formatTtl(m.ttl)}</b>
            </span>
            {m.idleSec !== null && <span>sem acesso há {formatDuration(m.idleSec * 1000)}</span>}
          </p>
        )}
        <div className="toolbar">
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              reloadMeta();
              setViewRev((r) => r + 1);
            }}
            title="Recarregar"
          >
            <RefreshCw size={13} /> Recarregar
          </button>
          {!readOnly && m?.exists && (
            <>
              <button type="button" className="btn sm" onClick={() => setDialog('ttl')}>
                <Clock size={13} /> TTL
              </button>
              <button type="button" className="btn sm" onClick={() => setDialog('rename')}>
                <PencilLine size={13} /> Renomear
              </button>
              <button type="button" className="btn sm" onClick={() => setDialog('copy')}>
                <CopyPlus size={13} /> Duplicar
              </button>
            </>
          )}
          {m?.exists && (
            <button type="button" className="btn sm" onClick={() => goToBench(benchCommand(m.type, name))} title="Abrir o comando no Workbench">
              <SquareTerminal size={13} /> Workbench
            </button>
          )}
          <span className="spacer" />
          {!readOnly && m?.exists && (
            <button type="button" className="btn sm danger-text" onClick={remove}>
              <Trash2 size={13} /> Apagar
            </button>
          )}
        </div>
      </header>

      <div className="detail-body">
        {meta?.error && <p className="error">{meta.error}</p>}
        {!meta && <p className="hint">Carregando…</p>}
        {m && !m.exists && <p className="notice">Esta chave não existe mais (expirou ou foi apagada).</p>}
        {m?.exists && (
          <TypeView key={`${m.type}:${viewRev}`} type={m.type} keyB64={keyB64} readOnly={readOnly} onChanged={reloadMeta} />
        )}
      </div>

      {dialog === 'ttl' && m && (
        <TtlDialog
          keyB64={keyB64}
          currentMs={m.ttl}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            reloadMeta();
          }}
        />
      )}
      {(dialog === 'rename' || dialog === 'copy') && (
        <RenameDialog
          keyB64={keyB64}
          mode={dialog}
          onClose={() => setDialog(null)}
          onDone={(newKey) => {
            setDialog(null);
            if (dialog === 'rename') onRenamed(newKey);
            else onCopied();
          }}
        />
      )}
    </>
  );
}

function TypeView({ type, keyB64, readOnly, onChanged }: { type: string; keyB64: string; readOnly: boolean; onChanged(): void }) {
  switch (type) {
    case 'string':
      return <StringView keyB64={keyB64} readOnly={readOnly} onChanged={onChanged} />;
    case 'hash':
      return <HashView keyB64={keyB64} readOnly={readOnly} onChanged={onChanged} />;
    case 'list':
      return <ListView keyB64={keyB64} readOnly={readOnly} onChanged={onChanged} />;
    case 'set':
      return <SetView keyB64={keyB64} readOnly={readOnly} onChanged={onChanged} />;
    case 'zset':
      return <ZSetView keyB64={keyB64} readOnly={readOnly} onChanged={onChanged} />;
    case 'stream':
      return <StreamView keyB64={keyB64} readOnly={readOnly} onChanged={onChanged} />;
    case 'ReJSON-RL':
      return <JsonView keyB64={keyB64} readOnly={readOnly} onChanged={onChanged} />;
    default:
      return (
        <p className="notice">
          O tipo <b>{type}</b> (de um módulo) não tem visualização própria. Use o Workbench com os comandos do módulo.
        </p>
      );
  }
}

function useValue<K extends 'string' | 'ReJSON-RL'>(keyB64: string, type: K) {
  const { conn, db } = useSession();
  const [rev, setRev] = useState(0);
  const [state, setState] = useState<{ rev: number; value: Uint8Array; size: number; truncated: boolean; error: string | null } | null>(null);
  useEffect(() => {
    let stop = false;
    api
      .value(conn.id, { db, key: keyB64, type, cursor: '0', offset: 0, after: '', count: 1, match: '', order: 'asc' })
      .then((page) => {
        if (stop) return;
        if (page.kind === 'string') setState({ rev, value: b64ToBytes(page.value.b64), size: page.value.size, truncated: page.value.truncated, error: null });
        else if (page.kind === 'json') setState({ rev, value: textToBytes(page.text), size: page.size, truncated: false, error: null });
      })
      .catch((e: unknown) => {
        if (!stop) setState({ rev, value: new Uint8Array(), size: 0, truncated: false, error: errorText(e) });
      });
    return () => {
      stop = true;
    };
  }, [conn.id, db, keyB64, type, rev]);
  return { state, reload: () => setRev((r) => r + 1) };
}

function StringView({ keyB64, readOnly, onChanged }: { keyB64: string; readOnly: boolean; onChanged(): void }) {
  const { conn, db } = useSession();
  const ui = useUi();
  const { state, reload } = useValue(keyB64, 'string');
  if (!state) return <p className="hint">Carregando valor…</p>;
  if (state.error) return <p className="error">{state.error}</p>;
  return (
    <ValueEditor
      value={state.value}
      size={state.size}
      truncated={state.truncated}
      readOnly={readOnly}
      onSave={async (bytes) => {
        await api.op(conn.id, db, keyB64, { op: 'string.set', value: bytesToB64(bytes) });
        ui.notify('info', 'Valor salvo (TTL mantido)');
        reload();
        onChanged();
      }}
    />
  );
}

function JsonView({ keyB64, readOnly, onChanged }: { keyB64: string; readOnly: boolean; onChanged(): void }) {
  const { conn, db } = useSession();
  const ui = useUi();
  const { state, reload } = useValue(keyB64, 'ReJSON-RL');
  if (!state) return <p className="hint">Carregando documento…</p>;
  if (state.error) return <p className="error">{state.error}</p>;
  return (
    <ValueEditor
      value={state.value}
      size={state.size}
      truncated={false}
      readOnly={readOnly}
      onSave={async (bytes) => {
        const text = bytesToText(bytes);
        if (text === null) throw new Error('O documento precisa ser texto JSON');
        await api.op(conn.id, db, keyB64, { op: 'json.set', path: '$', text });
        ui.notify('info', 'Documento salvo');
        reload();
        onChanged();
      }}
    />
  );
}
