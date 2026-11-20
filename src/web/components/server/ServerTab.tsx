import { RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { parseKeyspace } from '../../../shared/info';
import type { Info, Slowlog } from '../../../shared/schema';
import { api, errorText } from '../../api';
import { formatBytes, formatDateTime, formatDec, formatDuration, formatInt, formatMicros } from '../../format';
import { confirmDestructive, Field, Modal, Segmented, useSession, useUi } from '../../ui';
import { LineChart } from '../LineChart';

type Sub = 'overview' | 'clients' | 'slowlog' | 'config' | 'info';

const SUBS = [
  { value: 'overview', label: 'Visão geral' },
  { value: 'clients', label: 'Clientes' },
  { value: 'slowlog', label: 'Slowlog' },
  { value: 'config', label: 'Configuração' },
  { value: 'info', label: 'INFO' },
] as const;

export function ServerTab({ active }: { active: boolean }) {
  const { conn, info } = useSession();
  const [sub, setSub] = useState<Sub>('overview');
  const [node, setNode] = useState(0);
  const nodes = info?.nodes ?? [];

  return (
    <div className="page" style={{ height: '100%' }}>
      <div className="page-body">
        <div className="section-head">
          <Segmented label="Seção" value={sub} options={SUBS} onChange={setSub} />
          {conn.mode === 'cluster' && nodes.length > 0 && (
            <select className="select sm" aria-label="Nó" value={node} onChange={(e) => setNode(Number(e.target.value))}>
              {nodes.map((n, i) => (
                <option key={n} value={i}>
                  {n}
                </option>
              ))}
            </select>
          )}
        </div>
        {sub === 'overview' && <Overview key={node} node={node} active={active} />}
        {sub === 'clients' && <Clients key={node} node={node} />}
        {sub === 'slowlog' && <SlowlogView key={node} node={node} />}
        {sub === 'config' && <Config key={node} node={node} />}
        {sub === 'info' && <RawInfo key={node} node={node} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------- Visão geral

interface Sample {
  at: number;
  ops: number;
  memory: number;
  clients: number;
  inKbps: number;
  outKbps: number;
  hitRate: number | null;
}

const WINDOW = 120;
const num = (s: Record<string, string> | undefined, k: string): number => Number(s?.[k] ?? 0) || 0;

function Overview({ node, active }: { node: number; active: boolean }) {
  const { conn } = useSession();
  const [latest, setLatest] = useState<Info | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let prev: { hits: number; misses: number } | null = null;
    const tick = () => {
      api
        .serverInfo(conn.id, node)
        .then((data) => {
          if (stop) return;
          const st = data.sections.stats;
          const hits = num(st, 'keyspace_hits');
          const misses = num(st, 'keyspace_misses');
          const dh = prev ? hits - prev.hits : 0;
          const dm = prev ? misses - prev.misses : 0;
          prev = { hits, misses };
          const sample: Sample = {
            at: data.at,
            ops: num(st, 'instantaneous_ops_per_sec'),
            memory: num(data.sections.memory, 'used_memory'),
            clients: num(data.sections.clients, 'connected_clients'),
            inKbps: num(st, 'instantaneous_input_kbps'),
            outKbps: num(st, 'instantaneous_output_kbps'),
            hitRate: dh + dm > 0 ? (dh / (dh + dm)) * 100 : null,
          };
          setLatest(data);
          setError(null);
          setSamples((all) => [...all, sample].slice(-WINDOW));
          timer = setTimeout(tick, 1000);
        })
        .catch((e: unknown) => {
          if (stop) return;
          setError(errorText(e));
          timer = setTimeout(tick, 3000);
        });
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [conn.id, node, active]);

  const times = samples.map((s) => s.at);
  const s = latest?.sections ?? {};
  const keyspace = parseKeyspace(s.keyspace);
  const totalKeys = keyspace.reduce((sum, k) => sum + k.keys, 0);
  const totalExpires = keyspace.reduce((sum, k) => sum + k.expires, 0);
  const hits = num(s.stats, 'keyspace_hits');
  const misses = num(s.stats, 'keyspace_misses');
  const maxmemory = num(s.memory, 'maxmemory');
  const used = num(s.memory, 'used_memory');

  return (
    <>
      {error && <p className="error">{error}</p>}
      {!latest && !error && <p className="hint">Carregando…</p>}
      {latest && (
        <>
          <dl className="stats">
            <Stat label="Versão" value={s.server?.redis_version ?? s.server?.valkey_version ?? '—'} sub={s.server?.redis_mode ?? ''} />
            <Stat label="No ar há" value={formatDuration(num(s.server, 'uptime_in_seconds') * 1000)} sub={s.replication?.role ?? ''} />
            <Stat
              label="Memória usada"
              value={formatBytes(used)}
              sub={maxmemory > 0 ? `de ${formatBytes(maxmemory)} (${formatDec((used / maxmemory) * 100)}%) · ${s.memory?.maxmemory_policy ?? ''}` : `pico ${formatBytes(num(s.memory, 'used_memory_peak'))} · sem limite`}
            />
            <Stat label="Chaves" value={formatInt(totalKeys)} sub={`${formatInt(totalExpires)} com expiração`} />
            <Stat label="Clientes" value={formatInt(num(s.clients, 'connected_clients'))} sub={`${formatInt(num(s.clients, 'blocked_clients'))} bloqueados`} />
            <Stat
              label="Acertos de leitura"
              value={hits + misses > 0 ? `${formatDec((hits / (hits + misses)) * 100)}%` : '—'}
              sub={`${formatInt(hits)} acertos · ${formatInt(misses)} sem a chave`}
            />
            <Stat label="Expiradas / despejadas" value={`${formatInt(num(s.stats, 'expired_keys'))} / ${formatInt(num(s.stats, 'evicted_keys'))}`} sub="desde que subiu" />
            <Stat
              label="Fragmentação"
              value={s.memory?.mem_fragmentation_ratio ? formatDec(Number(s.memory.mem_fragmentation_ratio)) : '—'}
              sub={`RSS ${formatBytes(num(s.memory, 'used_memory_rss'))}`}
            />
          </dl>

          <div className="charts">
            <LineChart title="Comandos por segundo" times={times} series={[{ key: 'ops', label: 'ops/s', color: '--series-1', values: samples.map((x) => x.ops) }]} format={formatInt} />
            <LineChart title="Memória usada" times={times} series={[{ key: 'mem', label: 'memória', color: '--series-1', values: samples.map((x) => x.memory) }]} format={formatBytes} />
            <LineChart title="Clientes conectados" times={times} series={[{ key: 'cl', label: 'clientes', color: '--series-1', values: samples.map((x) => x.clients) }]} format={formatInt} />
            <LineChart
              title="Rede (KB/s)"
              times={times}
              series={[
                { key: 'in', label: 'entrada', color: '--series-1', values: samples.map((x) => x.inKbps) },
                { key: 'out', label: 'saída', color: '--series-2', values: samples.map((x) => x.outKbps) },
              ]}
              format={formatDec}
            />
            <LineChart
              title="Acertos de leitura no último segundo"
              times={times}
              max={100}
              series={[{ key: 'hit', label: 'acertos', color: '--series-1', values: samples.map((x) => x.hitRate) }]}
              format={(v) => `${formatInt(v)}%`}
            />
          </div>

          <section className="section">
            <h2 className="section-title">Persistência</h2>
            <dl className="props">
              <Prop k="RDB: último save" v={num(s.persistence, 'rdb_last_save_time') > 0 ? formatDateTime(num(s.persistence, 'rdb_last_save_time') * 1000) : '—'} />
              <Prop k="RDB: status do último save" v={s.persistence?.rdb_last_bgsave_status ?? '—'} />
              <Prop k="RDB: mudanças desde o save" v={s.persistence?.rdb_changes_since_last_save ?? '—'} />
              <Prop k="AOF ligado" v={s.persistence?.aof_enabled === '1' ? 'sim' : 'não'} />
              {s.persistence?.aof_enabled === '1' && <Prop k="AOF: status da última escrita" v={s.persistence.aof_last_write_status ?? '—'} />}
            </dl>
          </section>

          <section className="section">
            <h2 className="section-title">Replicação</h2>
            <dl className="props">
              {Object.entries(s.replication ?? {}).map(([k, v]) => (
                <Prop key={k} k={k} v={v} />
              ))}
            </dl>
          </section>

          {keyspace.length > 0 && (
            <section className="section">
              <h2 className="section-title">Bancos</h2>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Banco</th>
                      <th className="r">Chaves</th>
                      <th className="r">Com expiração</th>
                    </tr>
                  </thead>
                  <tbody>
                    {keyspace.map((k) => (
                      <tr key={k.db}>
                        <td>db{k.db}</td>
                        <td className="r num">{formatInt(k.keys)}</td>
                        <td className="r num">{formatInt(k.expires)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd className="num">{value}</dd>
      {sub && <dd className="sub">{sub}</dd>}
    </div>
  );
}

function Prop({ k, v }: { k: string; v: string }) {
  return (
    <div className="prop">
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------- Carregamento simples

/** Carrega `load()` de novo quando `key` muda ou ao chamar `reload()`. */
function useLoad<T>(load: () => Promise<T>, key: string) {
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const [rev, setRev] = useState(0);
  const [state, setState] = useState<{ data: T | null; error: string | null } | null>(null);
  useEffect(() => {
    let stop = false;
    loadRef
      .current()
      .then((data) => {
        if (!stop) setState({ data, error: null });
      })
      .catch((e: unknown) => {
        if (!stop) setState({ data: null, error: errorText(e) });
      });
    return () => {
      stop = true;
    };
  }, [key, rev]);
  return { state, reload: () => setRev((r) => r + 1) };
}

// ---------------------------------------------------------------------------- Clientes

function Clients({ node }: { node: number }) {
  const { conn } = useSession();
  const ui = useUi();
  const { state, reload } = useLoad(() => api.clients(conn.id, node), `${conn.id}:${node}`);
  const [filter, setFilter] = useState('');
  const rows = useMemo(() => {
    const list = state?.data?.clients ?? [];
    const f = filter.trim().toLowerCase();
    return f ? list.filter((c) => Object.values(c).some((v) => v.toLowerCase().includes(f))) : list;
  }, [state, filter]);

  function kill(c: Record<string, string>) {
    const id = c.id ?? '';
    confirmDestructive(ui, conn, {
      title: 'Derrubar cliente',
      body: (
        <p>
          Desconectar o cliente <b className="mono">{c.addr}</b>
          {c.name ? ` (${c.name})` : ''}? Ele pode reconectar sozinho.
        </p>
      ),
      confirmLabel: 'Derrubar',
      onConfirm() {
        api
          .killClient(conn.id, node, id)
          .then(() => {
            ui.notify('info', 'Cliente desconectado');
            reload();
          })
          .catch((e: unknown) => ui.notify('error', errorText(e)));
      },
    });
  }

  return (
    <section className="section">
      <div className="section-head">
        <h2 className="section-title">
          Clientes conectados {state?.data && <span className="hint num">({formatInt(state.data.clients.length)})</span>}
        </h2>
        <div className="toolbar">
          <input className="input sm" style={{ width: 220 }} placeholder="Filtrar endereço, nome, comando" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button type="button" className="btn sm" onClick={reload}>
            <RefreshCw size={13} /> Atualizar
          </button>
        </div>
      </div>
      {state?.error && <p className="error">{state.error}</p>}
      {!state && <p className="hint">Carregando…</p>}
      {state?.data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Endereço</th>
                <th>Nome</th>
                <th className="r">db</th>
                <th className="r">Conectado há</th>
                <th className="r">Parado há</th>
                <th>Último comando</th>
                <th>Flags</th>
                {!conn.readOnly && <th />}
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td className="mono">{c.addr}</td>
                  <td>{c.name || <span className="muted">—</span>}</td>
                  <td className="r num">{c.db}</td>
                  <td className="r num">{formatDuration(Number(c.age ?? 0) * 1000)}</td>
                  <td className="r num">{formatDuration(Number(c.idle ?? 0) * 1000)}</td>
                  <td className="mono">{c.cmd}</td>
                  <td className="mono muted">{c.flags}</td>
                  {!conn.readOnly && (
                    <td className="r">
                      <button type="button" className="btn sm danger-text" onClick={() => kill(c)}>
                        Derrubar
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------- Slowlog

function SlowlogView({ node }: { node: number }) {
  const { conn, goToBench } = useSession();
  const ui = useUi();
  const { state, reload } = useLoad<Slowlog>(() => api.slowlog(conn.id, node), `${conn.id}:${node}`);
  const data = state?.data ?? null;

  function reset() {
    confirmDestructive(ui, conn, {
      title: 'Limpar slowlog',
      body: <p>Apagar todas as entradas do slowlog deste servidor?</p>,
      confirmLabel: 'Limpar',
      onConfirm() {
        api
          .resetSlowlog(conn.id, node)
          .then(() => {
            ui.notify('info', 'Slowlog limpo');
            reload();
          })
          .catch((e: unknown) => ui.notify('error', errorText(e)));
      },
    });
  }

  return (
    <section className="section">
      <div className="section-head">
        <h2 className="section-title">Comandos lentos</h2>
        <div className="toolbar">
          <button type="button" className="btn sm" onClick={reload}>
            <RefreshCw size={13} /> Atualizar
          </button>
          {!conn.readOnly && (
            <button type="button" className="btn sm danger-text" onClick={reset} disabled={!data || data.entries.length === 0}>
              Limpar
            </button>
          )}
        </div>
      </div>
      {data && (
        <p className="hint">
          Registra comandos acima de {data.thresholdUs === null ? '—' : formatMicros(data.thresholdUs)} (slowlog-log-slower-than), guardando até{' '}
          {data.maxLen === null ? '—' : formatInt(data.maxLen)} entradas (slowlog-max-len).
        </p>
      )}
      {state?.error && <p className="error">{state.error}</p>}
      {!state && <p className="hint">Carregando…</p>}
      {data && data.entries.length === 0 && <p className="hint">Nenhum comando lento registrado.</p>}
      {data && data.entries.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Quando</th>
                <th className="r">Duração</th>
                <th style={{ width: '100%' }}>Comando</th>
                <th>Cliente</th>
              </tr>
            </thead>
            <tbody>
              {data.entries.map((e) => (
                <tr key={e.id} className="clickable" title="Abrir no Workbench" onClick={() => goToBench(e.args.join(' '))}>
                  <td className="num muted" style={{ whiteSpace: 'nowrap' }}>
                    {formatDateTime(e.at)}
                  </td>
                  <td className="r num">{formatMicros(e.durationUs)}</td>
                  <td className="wrapcell">{e.args.join(' ')}</td>
                  <td className="mono muted">
                    {e.client}
                    {e.clientName && <div>{e.clientName}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------- Configuração

function Config({ node }: { node: number }) {
  const { conn } = useSession();
  const ui = useUi();
  const { state, reload } = useLoad(() => api.config(conn.id, node), `${conn.id}:${node}`);
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<{ name: string; value: string } | null>(null);
  const items = useMemo(() => {
    const list = state?.data?.items ?? [];
    const f = filter.trim().toLowerCase();
    return f ? list.filter((i) => i.name.includes(f) || i.value.toLowerCase().includes(f)) : list;
  }, [state, filter]);

  function save(name: string, value: string) {
    const run = (confirmName?: string) =>
      api
        .setConfig(conn.id, node, name, value, confirmName)
        .then(() => {
          ui.notify('info', `${name} alterado (só na memória; use CONFIG REWRITE para gravar no arquivo)`);
          setEditing(null);
          reload();
        })
        .catch((e: unknown) => ui.notify('error', errorText(e)));
    if (conn.env !== 'production') return void run();
    confirmDestructive(ui, conn, {
      title: 'Alterar configuração',
      body: (
        <p>
          Mudar <b className="mono">{name}</b> para <b className="mono">{value || '""'}</b>?
        </p>
      ),
      confirmLabel: 'Alterar',
      onConfirm: (confirmName) => void run(confirmName),
    });
  }

  return (
    <section className="section">
      <div className="section-head">
        <h2 className="section-title">CONFIG GET *</h2>
        <div className="toolbar">
          <input className="input sm" style={{ width: 220 }} placeholder="Filtrar parâmetro" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button type="button" className="btn sm" onClick={reload}>
            <RefreshCw size={13} /> Atualizar
          </button>
        </div>
      </div>
      {state?.error && <p className="error">{state.error}</p>}
      {!state && <p className="hint">Carregando…</p>}
      {state?.data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Parâmetro</th>
                <th style={{ width: '100%' }}>Valor</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr
                  key={i.name}
                  className={conn.readOnly ? undefined : 'clickable'}
                  title={conn.readOnly ? undefined : 'Editar (CONFIG SET)'}
                  onClick={conn.readOnly ? undefined : () => setEditing(i)}
                >
                  <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                    {i.name}
                  </td>
                  <td className="wrapcell">{i.value || <span className="muted">(vazio)</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <ConfigDialog item={editing} onClose={() => setEditing(null)} onSave={(v) => save(editing.name, v)} />}
    </section>
  );
}

function ConfigDialog({ item, onClose, onSave }: { item: { name: string; value: string }; onClose(): void; onSave(value: string): void }) {
  const [value, setValue] = useState(item.value);
  return (
    <Modal title={`CONFIG SET ${item.name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave(value);
        }}
      >
        <div className="dialog-body">
          <Field label="Valor" hint="Vale até o servidor reiniciar, a menos que você rode CONFIG REWRITE.">
            <input className="input mono" value={value} onChange={(e) => setValue(e.target.value)} autoFocus spellCheck={false} />
          </Field>
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary" disabled={value === item.value}>
            Salvar
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------- INFO bruto

function RawInfo({ node }: { node: number }) {
  const { conn } = useSession();
  const { state, reload } = useLoad(() => api.serverInfo(conn.id, node), `${conn.id}:${node}`);
  const [filter, setFilter] = useState('');
  const f = filter.trim().toLowerCase();
  const sections = Object.entries(state?.data?.sections ?? {})
    .map(([name, entries]) => [name, Object.entries(entries).filter(([k, v]) => !f || k.includes(f) || v.toLowerCase().includes(f) || name.includes(f))] as const)
    .filter(([, entries]) => entries.length > 0);

  return (
    <>
      <div className="section-head">
        <input className="input sm" style={{ width: 240 }} placeholder="Filtrar campo" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button type="button" className="btn sm" onClick={reload}>
          <RefreshCw size={13} /> Atualizar
        </button>
      </div>
      {state?.error && <p className="error">{state.error}</p>}
      {!state && <p className="hint">Carregando…</p>}
      {sections.map(([name, entries]) => (
        <section key={name} className="section">
          <h2 className="section-title">{name}</h2>
          <dl className="props">
            {entries.map(([k, v]) => (
              <Prop key={k} k={k} v={v} />
            ))}
          </dl>
        </section>
      ))}
    </>
  );
}
