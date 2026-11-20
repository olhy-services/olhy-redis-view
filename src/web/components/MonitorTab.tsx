import { Pause, Play, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { type MonitorLine, MonitorLineSchema } from '../../shared/schema';
import { api, errorText } from '../api';
import { formatClock, formatInt } from '../format';
import { useEventStream } from '../hooks';
import { useSession, useUi } from '../ui';

const MAX_LINES = 5_000;

function quote(arg: string): string {
  return /^[\w:.\-/@*]+$/.test(arg) ? arg : JSON.stringify(arg);
}

export function MonitorTab() {
  const { conn, info } = useSession();
  const ui = useUi();
  const [node, setNode] = useState(0);
  const [streamId, setStreamId] = useState<string | null>(null);
  const [lines, setLines] = useState<MonitorLine[]>([]);
  const [dropped, setDropped] = useState(0);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const [filter, setFilter] = useState('');
  const [endReason, setEndReason] = useState<string | null>(null);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEventStream(
    streamId ? api.streamUrl(streamId) : null,
    (events, lost) => {
      if (lost) setDropped((d) => d + lost);
      if (pausedRef.current) return;
      const parsed = events.map((e) => MonitorLineSchema.safeParse(e)).flatMap((r) => (r.success ? [r.data] : []));
      setLines((all) => [...parsed.reverse(), ...all].slice(0, MAX_LINES));
    },
    (message) => {
      setEndReason(message);
      setStreamId(null);
    },
  );

  const idRef = useRef<string | null>(null);
  useEffect(() => {
    idRef.current = streamId;
  }, [streamId]);
  useEffect(
    () => () => {
      if (idRef.current) void api.stopStream(idRef.current).catch(() => undefined);
    },
    [],
  );

  const visible = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return lines;
    return lines.filter((l) => l.args.join(' ').toLowerCase().includes(f) || l.source.includes(f));
  }, [lines, filter]);

  function start() {
    setEndReason(null);
    setDropped(0);
    api
      .monitor(conn.id, node)
      .then((r) => setStreamId(r.streamId))
      .catch((e: unknown) => ui.notify('error', errorText(e)));
  }

  function stop() {
    if (streamId) void api.stopStream(streamId).catch(() => undefined);
    setStreamId(null);
  }

  return (
    <div className="page" style={{ height: '100%' }}>
      <div className="page-body">
        <div className="section-head">
          <div className="toolbar">
            {streamId ? (
              <>
                <span className="dot ok" />
                <span>Gravando comandos{conn.mode === 'cluster' ? ` do nó ${info?.nodes[node] ?? node}` : ''}</span>
                <button type="button" className="btn sm" onClick={() => setPaused((p) => !p)}>
                  {paused ? <Play size={13} /> : <Pause size={13} />} {paused ? 'Continuar' : 'Pausar'}
                </button>
                <button type="button" className="btn sm" onClick={stop}>
                  Parar
                </button>
              </>
            ) : (
              <>
                {conn.mode === 'cluster' && (
                  <select className="select sm" value={node} aria-label="Nó" onChange={(e) => setNode(Number(e.target.value))}>
                    {(info?.nodes ?? []).map((n, i) => (
                      <option key={n} value={i}>
                        {n}
                      </option>
                    ))}
                  </select>
                )}
                <button type="button" className="btn primary sm" onClick={start}>
                  <Play size={13} /> Iniciar Monitor
                </button>
              </>
            )}
          </div>
          <div className="toolbar">
            <input className="input sm" style={{ width: 240 }} placeholder="Filtrar comando, chave ou cliente" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <button type="button" className="btn sm" disabled={lines.length === 0} onClick={() => setLines([])}>
              <Trash2 size={13} /> Limpar
            </button>
          </div>
        </div>
        <p className="hint">
          MONITOR mostra todo comando que o servidor recebe. Ele pesa no Redis (pode cortar a vazão pela metade): use por pouco tempo
          {conn.env === 'production' ? ', principalmente em produção' : ''}. Para sozinho em 15 minutos.
          {dropped > 0 && ` ${formatInt(dropped)} comando(s) foram descartados por excesso de volume.`}
        </p>
        {endReason && <p className="notice">{endReason}</p>}
        {visible.length === 0 ? (
          <p className="hint">{streamId ? 'Esperando comandos…' : 'Inicie para ver os comandos em tempo real.'}</p>
        ) : (
          <div className="table-wrap" style={{ maxHeight: 'calc(100dvh - 260px)' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Hora</th>
                  <th className="r">db</th>
                  <th>Cliente</th>
                  <th style={{ width: '100%' }}>Comando</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((l, i) => (
                  <tr key={`${l.at}:${i}`}>
                    <td className="num muted" style={{ whiteSpace: 'nowrap' }}>
                      {formatClock(l.at)}.{String(l.at % 1000).padStart(3, '0')}
                    </td>
                    <td className="r num muted">{l.db}</td>
                    <td className="mono muted" style={{ whiteSpace: 'nowrap' }}>
                      {l.source}
                    </td>
                    <td className="wrapcell">
                      <b>{l.args[0]?.toUpperCase()}</b> {l.args.slice(1).map(quote).join(' ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
