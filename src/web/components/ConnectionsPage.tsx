import { Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { DEFAULT_CONNECTION } from '../../shared/redis-url';
import { type ConnectionInput, ConnectionInputSchema, type ConnectionSummary } from '../../shared/schema';
import { api, errorText } from '../api';
import { useUi } from '../ui';
import { ConnectionForm } from './ConnectionForm';

const MODE_LABEL: Record<ConnectionSummary['mode'], string> = { standalone: 'Standalone', sentinel: 'Sentinel', cluster: 'Cluster' };
const ENV_LABEL: Record<ConnectionSummary['env'], string> = { development: 'Desenvolvimento', staging: 'Homologação', production: 'Produção' };

function endpoint(c: ConnectionSummary): string {
  if (c.mode === 'standalone') return `${c.host}:${c.port}${c.db ? ` / db${c.db}` : ''}`;
  return c.nodes || `${c.host}:${c.port}`;
}

/** Senhas não voltam do servidor: `null` = manter a salva. */
function toInput(c: ConnectionSummary): ConnectionInput {
  // O schema de entrada descarta os campos só de leitura (id, has*, temporary).
  return ConnectionInputSchema.parse({ ...c, password: null, sentinelPassword: null, sshPassword: null, sshPassphrase: null });
}

type Editing = { mode: 'new'; initial: ConnectionInput } | { mode: 'edit'; conn: ConnectionSummary };

export function ConnectionsPage({
  connections,
  onChanged,
  onOpen,
}: {
  connections: ConnectionSummary[];
  onChanged(): void;
  onOpen(id: string): void;
}) {
  const ui = useUi();
  const [editing, setEditing] = useState<Editing | null>(connections.length === 0 ? { mode: 'new', initial: DEFAULT_CONNECTION } : null);

  if (editing) {
    return (
      <div className="conn-page">
        <ConnectionForm
          key={editing.mode === 'edit' ? editing.conn.id : 'new'}
          id={editing.mode === 'edit' ? editing.conn.id : null}
          summary={editing.mode === 'edit' ? editing.conn : null}
          initial={editing.mode === 'edit' ? toInput(editing.conn) : editing.initial}
          onCancel={connections.length ? () => setEditing(null) : null}
          onSaved={(saved, open) => {
            setEditing(null);
            onChanged();
            if (open) onOpen(saved.id);
          }}
        />
      </div>
    );
  }

  function remove(c: ConnectionSummary) {
    ui.confirm({
      title: 'Apagar conexão',
      body: (
        <p>
          Apagar <b>{c.name}</b> da lista? Os dados do Redis não são tocados.
        </p>
      ),
      confirmLabel: 'Apagar',
      tone: 'danger',
      typeToConfirm: null,
      onConfirm() {
        api
          .deleteConnection(c.id)
          .then(onChanged)
          .catch((e: unknown) => ui.notify('error', errorText(e)));
      },
    });
  }

  return (
    <div className="conn-page">
      <div className="section-head">
        <h1 style={{ fontSize: 16 }}>Conexões</h1>
        <button type="button" className="btn primary" onClick={() => setEditing({ mode: 'new', initial: DEFAULT_CONNECTION })}>
          <Plus size={15} /> Nova conexão
        </button>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Nome</th>
              <th>Endereço</th>
              <th>Modo</th>
              <th>Ambiente</th>
              <th className="actions" aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {connections.map((c) => (
              <tr key={c.id} className="clickable" onClick={() => onOpen(c.id)}>
                <td>
                  <button type="button" className="btn ghost sm" style={{ color: 'var(--text)', fontWeight: 600, padding: 0 }} onClick={() => onOpen(c.id)}>
                    {c.name}
                  </button>
                  {c.temporary && <span className="badge muted" style={{ marginLeft: 6 }}>não salva</span>}
                  {c.readOnly && <span className="badge muted" style={{ marginLeft: 6 }}>somente leitura</span>}
                </td>
                <td className="mono">
                  {endpoint(c)}
                  {c.tls && <span className="muted"> · TLS</span>}
                  {c.sshEnabled && <span className="muted"> · SSH {c.sshHost}</span>}
                </td>
                <td>{MODE_LABEL[c.mode]}</td>
                <td>
                  <span className={c.env === 'production' ? 'badge danger' : c.env === 'staging' ? 'badge warn' : 'muted'}>{ENV_LABEL[c.env]}</span>
                </td>
                <td className="actions" onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="btn ghost icon sm" title={c.temporary ? 'Salvar / editar' : 'Editar'} aria-label="Editar" onClick={() => setEditing({ mode: 'edit', conn: c })}>
                    <Pencil size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn ghost icon sm"
                    title="Duplicar"
                    aria-label="Duplicar"
                    onClick={() => setEditing({ mode: 'new', initial: { ...toInput(c), name: `${c.name} (cópia)`, password: '', sentinelPassword: '', sshPassword: '', sshPassphrase: '' } })}
                  >
                    <Copy size={14} />
                  </button>
                  <button type="button" className="btn ghost icon sm danger-text" title="Apagar" aria-label="Apagar" onClick={() => remove(c)}>
                    <Trash2 size={14} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">
        As conexões ficam em <span className="mono">~/.olhy-redis-view/connections.json</span>, legível só pelo seu usuário. Senhas nunca
        voltam para o navegador.
      </p>
    </div>
  );
}
