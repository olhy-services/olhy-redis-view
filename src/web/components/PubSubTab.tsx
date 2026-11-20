import { Pause, Play, RefreshCw, Send, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { b64Label, textToB64 } from '../../shared/bytes';
import { type PubSubMessage, PubSubMessageSchema } from '../../shared/schema';
import { api, errorText } from '../api';
import { formatClock, formatInt } from '../format';
import { useEventStream } from '../hooks';
import { Field, useSession, useUi } from '../ui';

const MAX_MESSAGES = 2_000;

const splitList = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

export function PubSubTab() {
  const { conn } = useSession();
  const ui = useUi();
  const [channels, setChannels] = useState('');
  const [patterns, setPatterns] = useState('');
  const [stream, setStream] = useState<{ id: string; channels: string[]; patterns: string[] } | null>(null);
  const [messages, setMessages] = useState<PubSubMessage[]>([]);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const [filter, setFilter] = useState('');
  const [endReason, setEndReason] = useState<string | null>(null);
  const [pubChannel, setPubChannel] = useState('');
  const [pubMessage, setPubMessage] = useState('');
  const [active, setActive] = useState<{ name: string; subscribers: number }[] | null>(null);
  const [activeRev, setActiveRev] = useState(0);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEventStream(
    stream ? api.streamUrl(stream.id) : null,
    (events) => {
      if (pausedRef.current) return;
      const parsed = events.map((e) => PubSubMessageSchema.safeParse(e)).flatMap((r) => (r.success ? [r.data] : []));
      setMessages((all) => [...parsed.reverse(), ...all].slice(0, MAX_MESSAGES));
    },
    (message) => {
      setEndReason(message);
      setStream(null);
    },
  );

  useEffect(() => {
    let stop = false;
    api
      .channels(conn.id, 0, '*')
      .then((r) => {
        if (!stop) setActive(r.channels);
      })
      .catch(() => {
        if (!stop) setActive([]);
      });
    return () => {
      stop = true;
    };
  }, [conn.id, activeRev]);

  // Encerrar a assinatura ao sair da aba de vez (desmontar).
  const streamRef = useRef<string | null>(null);
  useEffect(() => {
    streamRef.current = stream?.id ?? null;
  }, [stream]);
  useEffect(
    () => () => {
      if (streamRef.current) void api.stopStream(streamRef.current).catch(() => undefined);
    },
    [],
  );

  function subscribe() {
    const ch = splitList(channels);
    const pt = splitList(patterns);
    if (ch.length + pt.length === 0) return ui.notify('error', 'Informe ao menos um canal ou padrão');
    setEndReason(null);
    api
      .subscribe(conn.id, ch, pt)
      .then((r) => setStream({ id: r.streamId, channels: ch, patterns: pt }))
      .catch((e: unknown) => ui.notify('error', errorText(e)));
  }

  function stop() {
    if (stream) void api.stopStream(stream.id).catch(() => undefined);
    setStream(null);
  }

  const visible = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return messages;
    return messages.filter((m) => m.channel.toLowerCase().includes(f) || b64Label(m.message.b64).toLowerCase().includes(f));
  }, [messages, filter]);

  return (
    <div className="page" style={{ height: '100%' }}>
      <div className="page-body">
        <section className="section">
          <h2 className="section-title">Assinar</h2>
          {stream ? (
            <div className="toolbar">
              <span className="dot ok" />
              <span className="grow">
                Ouvindo {stream.channels.length > 0 && <span className="mono">{stream.channels.join(', ')}</span>}
                {stream.patterns.length > 0 && (
                  <>
                    {stream.channels.length > 0 && ' e '}padrões <span className="mono">{stream.patterns.join(', ')}</span>
                  </>
                )}
              </span>
              <button type="button" className="btn sm" onClick={() => setPaused((p) => !p)}>
                {paused ? <Play size={13} /> : <Pause size={13} />} {paused ? 'Continuar' : 'Pausar'}
              </button>
              <button type="button" className="btn sm" onClick={stop}>
                Parar
              </button>
            </div>
          ) : (
            <form
              className="field-row"
              style={{ alignItems: 'end' }}
              onSubmit={(e) => {
                e.preventDefault();
                subscribe();
              }}
            >
              <Field label="Canais (SUBSCRIBE)">
                <input className="input mono" value={channels} onChange={(e) => setChannels(e.target.value)} placeholder="pedidos, notificacoes" />
              </Field>
              <Field label="Padrões (PSUBSCRIBE)">
                <input className="input mono" value={patterns} onChange={(e) => setPatterns(e.target.value)} placeholder="pedido:*" />
              </Field>
              <div>
                <button type="submit" className="btn primary">
                  Assinar
                </button>
              </div>
            </form>
          )}
          {endReason && <p className="notice">{endReason}</p>}
        </section>

        <section className="section">
          <div className="section-head">
            <h2 className="section-title">
              Mensagens <span className="hint num">({formatInt(messages.length)})</span>
            </h2>
            <div className="toolbar">
              <input className="input sm" style={{ width: 220 }} placeholder="Filtrar canal ou conteúdo" value={filter} onChange={(e) => setFilter(e.target.value)} />
              <button type="button" className="btn sm" disabled={messages.length === 0} onClick={() => setMessages([])}>
                <Trash2 size={13} /> Limpar
              </button>
            </div>
          </div>
          {visible.length === 0 ? (
            <p className="hint">{stream ? 'Esperando mensagens…' : 'Assine um canal para ver as mensagens chegando.'}</p>
          ) : (
            <div className="table-wrap" style={{ maxHeight: '50vh' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Hora</th>
                    <th>Canal</th>
                    <th style={{ width: '100%' }}>Mensagem</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((m, i) => (
                    <tr key={`${m.at}:${i}`}>
                      <td className="num muted" style={{ whiteSpace: 'nowrap' }}>
                        {formatClock(m.at)}
                      </td>
                      <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                        {m.channel}
                        {m.pattern && <div className="hint">via {m.pattern}</div>}
                      </td>
                      <td className="wrapcell">
                        {b64Label(m.message.b64)}
                        {m.message.truncated && <span className="muted"> … ({formatInt(m.message.size)} bytes)</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="section">
          <h2 className="section-title">Publicar</h2>
          {conn.readOnly ? (
            <p className="hint">Conexão somente leitura: publicar está desligado.</p>
          ) : (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (!pubChannel) return;
                api
                  .publish(conn.id, pubChannel, textToB64(pubMessage))
                  .then((r) => ui.notify('info', `Entregue a ${formatInt(r.receivers)} assinante(s)`))
                  .catch((err: unknown) => ui.notify('error', errorText(err)));
              }}
            >
              <div className="field-row">
                <Field label="Canal">
                  <input className="input mono" value={pubChannel} onChange={(e) => setPubChannel(e.target.value)} />
                </Field>
              </div>
              <Field label="Mensagem">
                <textarea className="textarea" rows={4} value={pubMessage} onChange={(e) => setPubMessage(e.target.value)} spellCheck={false} />
              </Field>
              <button type="submit" className="btn" style={{ justifySelf: 'start' }} disabled={!pubChannel}>
                <Send size={13} /> Publicar
              </button>
            </form>
          )}
        </section>

        <section className="section">
          <div className="section-head">
            <h2 className="section-title">Canais com assinantes agora</h2>
            <button type="button" className="btn sm" onClick={() => setActiveRev((r) => r + 1)}>
              <RefreshCw size={13} /> Atualizar
            </button>
          </div>
          {active === null ? (
            <p className="hint">Carregando…</p>
          ) : active.length === 0 ? (
            <p className="hint">Nenhum canal com assinantes (PUBSUB CHANNELS).</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: '100%' }}>Canal</th>
                    <th className="r">Assinantes</th>
                  </tr>
                </thead>
                <tbody>
                  {active.map((c) => (
                    <tr key={c.name} className="clickable" onClick={() => setPubChannel(c.name)} title="Usar para publicar">
                      <td className="mono">{c.name}</td>
                      <td className="r num">{formatInt(c.subscribers)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
