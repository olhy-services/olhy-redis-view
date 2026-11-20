import { useState } from 'react';

import { b64Label } from '../../shared/bytes';
import type { AnalysisResult } from '../../shared/schema';
import { api, errorText } from '../api';
import { formatBytes, formatDec, formatInt, formatTtl, typeLabel } from '../format';
import { useJob } from '../hooks';
import { globEscape } from '../tree';
import { Field, useSession, useUi } from '../ui';
import { JobProgress } from './keys/dialogs';

const LIMITS = [
  { value: 10_000, label: '10 mil chaves' },
  { value: 100_000, label: '100 mil chaves' },
  { value: 1_000_000, label: '1 milhão de chaves' },
  { value: 0, label: 'Todas' },
] as const;

export function AnalysisTab() {
  const { conn, db, goToKeys } = useSession();
  const ui = useUi();
  const [match, setMatch] = useState('*');
  const [limit, setLimit] = useState<number>(100_000);
  const [jobId, setJobId] = useState<string | null>(null);
  const { status, error } = useJob(jobId);
  const result = status?.result?.kind === 'analysis' ? status.result : null;
  const running = status?.state === 'running' || (jobId !== null && !status && !error);

  function start() {
    api
      .startAnalysis(conn.id, db, match || '*', limit)
      .then((r) => setJobId(r.jobId))
      .catch((e: unknown) => ui.notify('error', errorText(e)));
  }

  return (
    <div className="page" style={{ height: '100%' }}>
      <div className="page-body">
        <section className="section">
          <p className="hint">
            Varre as chaves de db{db} com SCAN e mede cada uma com MEMORY USAGE, em lotes, para achar o que ocupa memória: por tipo, por
            prefixo e as maiores chaves. Em bancos grandes, comece com um limite.
          </p>
          <form
            className="field-row"
            style={{ alignItems: 'end' }}
            onSubmit={(e) => {
              e.preventDefault();
              start();
            }}
          >
            <Field label="Padrão (MATCH)">
              <input className="input mono" value={match} onChange={(e) => setMatch(e.target.value)} spellCheck={false} />
            </Field>
            <Field label="Analisar até">
              <select className="select" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                {LIMITS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
            </Field>
            <div>
              <button type="submit" className="btn primary" disabled={running}>
                {result ? 'Analisar de novo' : 'Analisar'}
              </button>
            </div>
          </form>
          {jobId && (status?.state !== 'done' || error) && (
            <JobProgress status={status} error={error} onCancel={() => void api.cancelJob(jobId).catch(() => undefined)} />
          )}
        </section>

        {result && <Report result={result} onPrefix={(p) => goToKeys(`${globEscape(p)}*`, null)} onKey={(k) => goToKeys(globEscape(b64Label(k)), k)} />}
      </div>
    </div>
  );
}

function Report({ result, onPrefix, onKey }: { result: AnalysisResult; onPrefix(prefix: string): void; onKey(keyB64: string): void }) {
  const maxType = Math.max(1, ...result.byType.map((t) => t.bytes));
  const maxTtl = Math.max(1, ...result.ttl.map((t) => t.count));
  return (
    <>
      <dl className="stats">
        <div className="stat">
          <dt>Chaves analisadas</dt>
          <dd className="num">{formatInt(result.analyzed)}</dd>
          <dd className="sub">de {formatInt(result.total)} no banco</dd>
        </div>
        <div className="stat">
          <dt>Memória somada</dt>
          <dd className="num">{formatBytes(result.bytes)}</dd>
          <dd className="sub">média {formatBytes(result.analyzed ? result.bytes / result.analyzed : 0)} por chave</dd>
        </div>
      </dl>

      <div className="charts">
        <section className="section">
          <h2 className="section-title">Por tipo</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Tipo</th>
                <th className="r">Chaves</th>
                <th className="r">Memória</th>
                <th style={{ width: '40%' }} />
              </tr>
            </thead>
            <tbody>
              {result.byType.map((t) => (
                <tr key={t.type}>
                  <td>{typeLabel(t.type)}</td>
                  <td className="r num">{formatInt(t.count)}</td>
                  <td className="r num">{formatBytes(t.bytes)}</td>
                  <td>
                    <div className="bar">
                      <i style={{ width: `${(t.bytes / maxType) * 100}%` }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="section">
          <h2 className="section-title">Por expiração</h2>
          <table className="table">
            <thead>
              <tr>
                <th>TTL</th>
                <th className="r">Chaves</th>
                <th className="r">Memória</th>
                <th style={{ width: '40%' }} />
              </tr>
            </thead>
            <tbody>
              {result.ttl.map((t) => (
                <tr key={t.label}>
                  <td>{t.label}</td>
                  <td className="r num">{formatInt(t.count)}</td>
                  <td className="r num">{formatBytes(t.bytes)}</td>
                  <td>
                    <div className="bar">
                      <i style={{ width: `${(t.count / maxTtl) * 100}%` }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <section className="section">
        <h2 className="section-title">Prefixos que mais ocupam (separador “{result.delimiter}”)</h2>
        {result.namespaces.length === 0 ? (
          <p className="hint">Nenhuma chave com o separador.</p>
        ) : (
          <div className="table-wrap" style={{ maxHeight: '50vh' }}>
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: '100%' }}>Prefixo</th>
                  <th className="r">Chaves</th>
                  <th className="r">Memória</th>
                  <th className="r">% do total</th>
                </tr>
              </thead>
              <tbody>
                {result.namespaces.map((n) => (
                  <tr key={n.prefix} className="clickable" title="Ver estas chaves" onClick={() => onPrefix(n.prefix)}>
                    <td className="mono" style={{ paddingLeft: 8 + (n.depth - 1) * 16 }}>
                      {n.prefix}*
                    </td>
                    <td className="r num">{formatInt(n.count)}</td>
                    <td className="r num">{formatBytes(n.bytes)}</td>
                    <td className="r num muted">{result.bytes ? `${formatDec((n.bytes / result.bytes) * 100)}%` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="section">
        <h2 className="section-title">Maiores chaves</h2>
        {result.topKeys.length === 0 ? (
          <p className="hint">Nenhuma chave analisada.</p>
        ) : (
          <div className="table-wrap" style={{ maxHeight: '50vh' }}>
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: '100%' }}>Chave</th>
                  <th>Tipo</th>
                  <th className="r">Memória</th>
                  <th className="r">TTL</th>
                </tr>
              </thead>
              <tbody>
                {result.topKeys.map((k) => (
                  <tr key={k.key} className="clickable" title="Abrir chave" onClick={() => onKey(k.key)}>
                    <td className="mono">{b64Label(k.key)}</td>
                    <td>{typeLabel(k.type)}</td>
                    <td className="r num">{formatBytes(k.bytes)}</td>
                    <td className="r num muted">{formatTtl(k.ttl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
