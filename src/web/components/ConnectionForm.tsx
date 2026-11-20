import { useState } from 'react';

import { parseRedisUrl } from '../../shared/redis-url';
import {
  type ConnectionInput,
  ConnectionInputSchema,
  type ConnectionSummary,
  type ConnectionTestResult,
} from '../../shared/schema';
import { api, errorText } from '../api';
import { formatMs } from '../format';
import { Field, Segmented } from '../ui';

type SecretState = { kind: 'keep' } | { kind: 'set'; value: string };

/** Campo de senha: ao editar, vazio = manter a salva ("••• salva"). */
function SecretInput({
  label,
  saved,
  state,
  onChange,
}: {
  label: string;
  saved: boolean;
  state: SecretState;
  onChange(state: SecretState): void;
}) {
  return (
    <Field label={label} hint={saved && state.kind === 'keep' ? 'Salva. Digite para trocar.' : undefined}>
      <input
        className="input"
        type="password"
        autoComplete="new-password"
        placeholder={saved && state.kind === 'keep' ? '••••••••' : ''}
        value={state.kind === 'set' ? state.value : ''}
        onChange={(e) => onChange(e.target.value === '' && saved ? { kind: 'keep' } : { kind: 'set', value: e.target.value })}
      />
    </Field>
  );
}

const secretOf = (value: string | null): SecretState => (value === null ? { kind: 'keep' } : { kind: 'set', value });
const secretValue = (s: SecretState) => (s.kind === 'keep' ? null : s.value);

export function ConnectionForm({
  id,
  summary,
  initial,
  onCancel,
  onSaved,
}: {
  id: string | null;
  summary: ConnectionSummary | null;
  initial: ConnectionInput;
  onCancel: (() => void) | null;
  onSaved(saved: ConnectionSummary, open: boolean): void;
}) {
  const [form, setForm] = useState(initial);
  const [password, setPassword] = useState(() => secretOf(initial.password));
  const [sentinelPassword, setSentinelPassword] = useState(() => secretOf(initial.sentinelPassword));
  const [sshPassword, setSshPassword] = useState(() => secretOf(initial.sshPassword));
  const [sshPassphrase, setSshPassphrase] = useState(() => secretOf(initial.sshPassphrase));
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [test, setTest] = useState<{ ok: true; result: ConnectionTestResult } | { ok: false; error: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof ConnectionInput>(key: K, value: ConnectionInput[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setTest(null);
  };
  const num = (text: string, fallback: number) => (/^\d+$/.test(text) ? Number(text) : fallback);

  function build(): ConnectionInput | null {
    const parsed = ConnectionInputSchema.safeParse({
      ...form,
      name: form.name.trim() || (form.mode === 'standalone' ? `${form.host}:${form.port}` : form.nodes.split(/[\s,]/)[0] || 'redis'),
      password: secretValue(password),
      sentinelPassword: secretValue(sentinelPassword),
      sshPassword: secretValue(sshPassword),
      sshPassphrase: secretValue(sshPassphrase),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Dados inválidos');
      return null;
    }
    setError(null);
    return parsed.data;
  }

  function applyUrl() {
    try {
      const parsed = parseRedisUrl(url);
      setForm((f) => ({ ...f, host: parsed.host, port: parsed.port, username: parsed.username, db: parsed.db, tls: parsed.tls, mode: 'standalone', name: f.name || parsed.name }));
      setPassword({ kind: 'set', value: parsed.password ?? '' });
      setUrl('');
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }

  function runTest() {
    const input = build();
    if (!input) return;
    setBusy('test');
    api
      .testConnection(id, input)
      .then((result) => setTest({ ok: true, result }))
      .catch((e: unknown) => setTest({ ok: false, error: errorText(e) }))
      .finally(() => setBusy(null));
  }

  function save(open: boolean) {
    const input = build();
    if (!input) return;
    setBusy('save');
    (id ? api.updateConnection(id, input) : api.createConnection(input))
      .then((saved) => onSaved(saved, open))
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(null));
  }

  return (
    <form
      className="conn-form"
      onSubmit={(e) => {
        e.preventDefault();
        save(true);
      }}
    >
      <div className="section-head">
        <h1 style={{ fontSize: 16 }}>{id ? `Editar “${summary?.name ?? ''}”` : 'Nova conexão'}</h1>
      </div>

      <fieldset>
        <legend>Colar URL</legend>
        <div className="row">
          <input
            className="input grow mono"
            placeholder="redis://usuario:senha@host:6379/0  ou  rediss://… (TLS)"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                applyUrl();
              }
            }}
            spellCheck={false}
          />
          <button type="button" className="btn" onClick={applyUrl} disabled={!url.trim()}>
            Preencher
          </button>
        </div>
      </fieldset>

      <fieldset>
        <legend>Geral</legend>
        <div className="field-row">
          <Field label="Nome">
            <input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Ex.: Cache produção" />
          </Field>
          <Field label="Ambiente" hint={form.env === 'production' ? 'Ações destrutivas pedem para digitar o nome.' : undefined}>
            <select className="select" value={form.env} onChange={(e) => set('env', e.target.value === 'production' ? 'production' : e.target.value === 'staging' ? 'staging' : 'development')}>
              <option value="development">Desenvolvimento</option>
              <option value="staging">Homologação</option>
              <option value="production">Produção</option>
            </select>
          </Field>
          <Field label="Separador da árvore">
            <input className="input mono" value={form.delimiter} maxLength={4} onChange={(e) => set('delimiter', e.target.value || ':')} />
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" checked={form.readOnly} onChange={(e) => set('readOnly', e.target.checked)} />
          Somente leitura (bloqueia qualquer escrita, inclusive no Workbench)
        </label>
      </fieldset>

      <fieldset>
        <legend>Endereço</legend>
        <Segmented
          label="Modo"
          value={form.mode}
          onChange={(mode) => set('mode', mode)}
          options={[
            { value: 'standalone', label: 'Standalone' },
            { value: 'sentinel', label: 'Sentinel' },
            { value: 'cluster', label: 'Cluster' },
          ]}
        />
        {form.mode === 'standalone' ? (
          <div className="field-row">
            <Field label="Host">
              <input className="input mono" value={form.host} onChange={(e) => set('host', e.target.value)} spellCheck={false} />
            </Field>
            <Field label="Porta">
              <input className="input mono" inputMode="numeric" value={form.port} onChange={(e) => set('port', num(e.target.value, form.port))} />
            </Field>
            <Field label="Banco padrão">
              <input className="input mono" inputMode="numeric" value={form.db} onChange={(e) => set('db', num(e.target.value, 0))} />
            </Field>
          </div>
        ) : (
          <>
            <Field label={form.mode === 'sentinel' ? 'Sentinels (host:porta, separados por vírgula)' : 'Nós do cluster (host:porta, separados por vírgula)'}>
              <input
                className="input mono"
                value={form.nodes}
                onChange={(e) => set('nodes', e.target.value)}
                placeholder={form.mode === 'sentinel' ? '10.0.0.1:26379, 10.0.0.2:26379' : '10.0.0.1:7000, 10.0.0.2:7001'}
                spellCheck={false}
              />
            </Field>
            {form.mode === 'sentinel' && (
              <div className="field-row">
                <Field label="Nome do mestre">
                  <input className="input mono" value={form.masterName} onChange={(e) => set('masterName', e.target.value)} />
                </Field>
                <Field label="Banco padrão">
                  <input className="input mono" inputMode="numeric" value={form.db} onChange={(e) => set('db', num(e.target.value, 0))} />
                </Field>
              </div>
            )}
          </>
        )}
      </fieldset>

      <fieldset>
        <legend>Autenticação</legend>
        <div className="field-row">
          <Field label="Usuário (ACL, opcional)">
            <input className="input" value={form.username} onChange={(e) => set('username', e.target.value)} autoComplete="off" />
          </Field>
          <SecretInput label="Senha" saved={summary?.hasPassword ?? false} state={password} onChange={setPassword} />
        </div>
        {form.mode === 'sentinel' && (
          <div className="field-row">
            <Field label="Usuário do sentinel">
              <input className="input" value={form.sentinelUsername} onChange={(e) => set('sentinelUsername', e.target.value)} autoComplete="off" />
            </Field>
            <SecretInput label="Senha do sentinel" saved={summary?.hasSentinelPassword ?? false} state={sentinelPassword} onChange={setSentinelPassword} />
          </div>
        )}
      </fieldset>

      <fieldset>
        <legend>TLS</legend>
        <label className="check">
          <input type="checkbox" checked={form.tls} onChange={(e) => set('tls', e.target.checked)} />
          Usar TLS
        </label>
        {form.tls && (
          <>
            <label className="check">
              <input type="checkbox" checked={form.tlsRejectUnauthorized} onChange={(e) => set('tlsRejectUnauthorized', e.target.checked)} />
              Verificar o certificado do servidor
            </label>
            <div className="field-row">
              <Field label="CA (arquivo .pem)">
                <input className="input mono" value={form.tlsCaPath} onChange={(e) => set('tlsCaPath', e.target.value)} placeholder="~/certs/ca.pem" />
              </Field>
              <Field label="Certificado do cliente">
                <input className="input mono" value={form.tlsCertPath} onChange={(e) => set('tlsCertPath', e.target.value)} />
              </Field>
              <Field label="Chave do cliente">
                <input className="input mono" value={form.tlsKeyPath} onChange={(e) => set('tlsKeyPath', e.target.value)} />
              </Field>
              <Field label="Nome do servidor (SNI)">
                <input className="input mono" value={form.tlsServername} onChange={(e) => set('tlsServername', e.target.value)} placeholder="padrão: o host" />
              </Field>
            </div>
          </>
        )}
      </fieldset>

      <fieldset>
        <legend>Túnel SSH</legend>
        <label className="check">
          <input type="checkbox" checked={form.sshEnabled} disabled={form.mode !== 'standalone'} onChange={(e) => set('sshEnabled', e.target.checked)} />
          Conectar por um servidor SSH {form.mode !== 'standalone' && <span className="muted">(só no modo standalone)</span>}
        </label>
        {form.sshEnabled && form.mode === 'standalone' && (
          <>
            <div className="field-row">
              <Field label="Servidor SSH">
                <input className="input mono" value={form.sshHost} onChange={(e) => set('sshHost', e.target.value)} />
              </Field>
              <Field label="Porta">
                <input className="input mono" inputMode="numeric" value={form.sshPort} onChange={(e) => set('sshPort', num(e.target.value, 22))} />
              </Field>
              <Field label="Usuário">
                <input className="input" value={form.sshUsername} onChange={(e) => set('sshUsername', e.target.value)} />
              </Field>
            </div>
            <Segmented
              label="Autenticação SSH"
              value={form.sshAuth}
              onChange={(v) => set('sshAuth', v)}
              options={[
                { value: 'key', label: 'Chave privada' },
                { value: 'password', label: 'Senha' },
                { value: 'agent', label: 'ssh-agent' },
              ]}
            />
            {form.sshAuth === 'key' && (
              <div className="field-row">
                <Field label="Arquivo da chave">
                  <input className="input mono" value={form.sshKeyPath} onChange={(e) => set('sshKeyPath', e.target.value)} placeholder="~/.ssh/id_ed25519" />
                </Field>
                <SecretInput label="Senha da chave (se houver)" saved={summary?.hasSshPassphrase ?? false} state={sshPassphrase} onChange={setSshPassphrase} />
              </div>
            )}
            {form.sshAuth === 'password' && (
              <SecretInput label="Senha do SSH" saved={summary?.hasSshPassword ?? false} state={sshPassword} onChange={setSshPassword} />
            )}
            <p className="hint">O host e a porta do Redis acima são vistos a partir do servidor SSH (ex.: 127.0.0.1:6379).</p>
          </>
        )}
      </fieldset>

      {error && <p className="error">{error}</p>}
      {test &&
        (test.ok ? (
          <p className="notice" style={{ background: 'var(--surface-2)' }}>
            <span className="dot ok" style={{ display: 'inline-block', marginRight: 6 }} />
            Conectou: {test.result.server} {test.result.version} ({test.result.mode}) em {formatMs(test.result.latencyMs)}
          </p>
        ) : (
          <p className="error">{test.error}</p>
        ))}

      <div className="conn-actions">
        <button type="submit" className="btn primary" disabled={busy !== null}>
          Salvar e abrir
        </button>
        <button type="button" className="btn" onClick={() => save(false)} disabled={busy !== null}>
          Salvar
        </button>
        <button type="button" className="btn" onClick={runTest} disabled={busy !== null}>
          {busy === 'test' ? 'Testando…' : 'Testar conexão'}
        </button>
        <span className="spacer" />
        {onCancel && (
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancelar
          </button>
        )}
      </div>
    </form>
  );
}
