import { RefreshCw, Settings2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ConnectionSummary, DatabaseInfo } from '../shared/schema';
import { api, errorText } from './api';
import { ConnectionsPage } from './components/ConnectionsPage';
import { KeysTab } from './components/keys/KeysTab';
import { formatInt, formatMs } from './format';
import {
  ConfirmDialog,
  type ConfirmRequest,
  type Session,
  SessionContext,
  type Toast,
  Toasts,
  type Ui,
  UiContext,
} from './ui';

const BenchTab = lazy(() => import('./components/BenchTab').then((m) => ({ default: m.BenchTab })));
const PubSubTab = lazy(() => import('./components/PubSubTab').then((m) => ({ default: m.PubSubTab })));
const MonitorTab = lazy(() => import('./components/MonitorTab').then((m) => ({ default: m.MonitorTab })));
const ServerTab = lazy(() => import('./components/server/ServerTab').then((m) => ({ default: m.ServerTab })));
const AnalysisTab = lazy(() => import('./components/AnalysisTab').then((m) => ({ default: m.AnalysisTab })));

const TABS = [
  { id: 'keys', label: 'Chaves' },
  { id: 'bench', label: 'Workbench' },
  { id: 'pubsub', label: 'Pub/Sub' },
  { id: 'monitor', label: 'Monitor' },
  { id: 'server', label: 'Servidor' },
  { id: 'analysis', label: 'Análise de memória' },
] as const;
type TabId = (typeof TABS)[number]['id'];

function isTab(value: string | null): value is TabId {
  return TABS.some((t) => t.id === value);
}

interface Route {
  conn: string | null;
  db: number | null;
  tab: TabId;
}

function readRoute(): Route {
  const params = new URLSearchParams(location.search);
  const db = params.get('db');
  const tab = params.get('tab');
  return {
    conn: params.get('c'),
    db: db !== null && /^\d+$/.test(db) ? Number(db) : null,
    tab: isTab(tab) ? tab : 'keys',
  };
}

function writeRoute(route: Route): void {
  const params = new URLSearchParams();
  if (route.conn) params.set('c', route.conn);
  if (route.db !== null) params.set('db', String(route.db));
  if (route.tab !== 'keys') params.set('tab', route.tab);
  const query = params.toString();
  history.replaceState(null, '', query ? `?${query}` : location.pathname);
}

export function App() {
  const [connections, setConnections] = useState<ConnectionSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>(readRoute);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const toastId = useRef(0);

  const loadConnections = useCallback(() => {
    api
      .connections()
      .then((data) => {
        setConnections(data.connections);
        setLoadError(null);
      })
      .catch((e: unknown) => setLoadError(errorText(e)));
  }, []);
  useEffect(loadConnections, [loadConnections]);

  useEffect(() => writeRoute(route), [route]);

  const ui = useMemo<Ui>(
    () => ({
      notify(tone, text) {
        toastId.current += 1;
        const id = toastId.current;
        setToasts((all) => [...all.slice(-3), { id, tone, text }]);
        setTimeout(() => setToasts((all) => all.filter((t) => t.id !== id)), tone === 'error' ? 9_000 : 4_000);
      },
      confirm: setConfirmRequest,
    }),
    [],
  );

  const conn = connections?.find((c) => c.id === route.conn) ?? null;

  return (
    <UiContext.Provider value={ui}>
      {conn ? (
        <Workspace
          key={conn.id}
          conn={conn}
          connections={connections ?? []}
          route={route}
          onRoute={setRoute}
          onManage={() => setRoute({ conn: null, db: null, tab: 'keys' })}
        />
      ) : (
        <div className="app bare">
          <header className="topbar">
            <span className="brand">Redis View</span>
          </header>
          <main className="page">
            {loadError ? (
              <p className="error" style={{ margin: 16 }}>
                {loadError}
              </p>
            ) : connections === null ? (
              <p className="empty">Carregando conexões…</p>
            ) : (
              <ConnectionsPage
                connections={connections}
                onChanged={loadConnections}
                onOpen={(id) => setRoute({ conn: id, db: null, tab: 'keys' })}
              />
            )}
          </main>
        </div>
      )}
      <Toasts toasts={toasts} onDismiss={(id) => setToasts((all) => all.filter((t) => t.id !== id))} />
      {confirmRequest && <ConfirmDialog key={confirmRequest.title} request={confirmRequest} onClose={() => setConfirmRequest(null)} />}
    </UiContext.Provider>
  );
}

const ENV_BADGE: Record<ConnectionSummary['env'], { label: string; tone: string } | null> = {
  development: null,
  staging: { label: 'Homologação', tone: 'warn' },
  production: { label: 'Produção', tone: 'danger' },
};

function Workspace({
  conn,
  connections,
  route,
  onRoute,
  onManage,
}: {
  conn: ConnectionSummary;
  connections: ConnectionSummary[];
  route: Route;
  onRoute(route: Route): void;
  onManage(): void;
}) {
  const [info, setInfo] = useState<DatabaseInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [visited, setVisited] = useState<ReadonlySet<TabId>>(() => new Set([route.tab]));
  const [keysRequest, setKeysRequest] = useState<{ match: string; key: string | null; nonce: number } | null>(null);
  const [benchRequest, setBenchRequest] = useState<{ text: string; nonce: number } | null>(null);
  const db = route.db ?? (conn.mode === 'cluster' ? 0 : conn.db);

  const refreshInfo = useCallback(() => {
    api
      .info(conn.id)
      .then((data) => {
        setInfo(data);
        setInfoError(null);
      })
      .catch((e: unknown) => setInfoError(errorText(e)));
  }, [conn.id]);

  useEffect(() => {
    refreshInfo();
    const timer = setInterval(refreshInfo, 15_000);
    return () => clearInterval(timer);
  }, [refreshInfo]);

  const selectTab = useCallback(
    (tab: TabId) => {
      setVisited((all) => new Set(all).add(tab));
      onRoute({ ...route, tab });
    },
    [onRoute, route],
  );

  const session = useMemo<Session>(
    () => ({
      conn,
      db,
      info,
      refreshInfo,
      goToKeys(match, key) {
        setKeysRequest({ match, key, nonce: Date.now() });
        selectTab('keys');
      },
      goToBench(text) {
        setBenchRequest({ text, nonce: Date.now() });
        selectTab('bench');
      },
    }),
    [conn, db, info, refreshInfo, selectTab],
  );

  const badge = ENV_BADGE[conn.env];
  const dbKeys = new Map((info?.keyspace ?? []).map((k) => [k.db, k.keys]));
  const dbCount = info?.dbCount ?? 16;

  return (
    <SessionContext.Provider value={session}>
      <div className="app">
        <header className="topbar">
          <span className="brand">Redis View</span>
          <select
            className="select sm conn-select"
            value={conn.id}
            aria-label="Conexão"
            onChange={(e) => (e.target.value === '' ? onManage() : onRoute({ conn: e.target.value, db: null, tab: route.tab }))}
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value="">Gerenciar conexões…</option>
          </select>
          {conn.mode !== 'cluster' && (
            <select
              className="select sm"
              value={db}
              aria-label="Banco"
              onChange={(e) => onRoute({ ...route, db: Number(e.target.value) })}
            >
              {Array.from({ length: dbCount }, (_, i) => (
                <option key={i} value={i}>
                  db{i}
                  {dbKeys.has(i) ? ` · ${formatInt(dbKeys.get(i) ?? 0)} chaves` : ''}
                </option>
              ))}
            </select>
          )}
          {badge && <span className={`badge ${badge.tone}`}>{badge.label}</span>}
          {conn.readOnly && <span className="badge muted">Somente leitura</span>}
          <span className="server-line">
            <span className={`dot ${infoError ? 'danger' : info ? 'ok' : ''}`} />
            {infoError ? 'Sem conexão' : info ? `${info.server} ${info.version} · ${info.mode} · ${formatMs(info.latencyMs)}` : 'Conectando…'}
          </span>
          <span className="spacer" />
          <button type="button" className="btn ghost sm" onClick={onManage} title="Conexões salvas">
            <Settings2 size={15} /> Conexões
          </button>
        </header>
        {infoError && !info ? (
          <main className="page">
            <div className="page-body" style={{ maxWidth: 640 }}>
              <h1 style={{ fontSize: 16 }}>Não foi possível conectar em “{conn.name}”</h1>
              <p className="error">{infoError}</p>
              <div className="row">
                <button type="button" className="btn primary" onClick={refreshInfo}>
                  <RefreshCw size={15} /> Tentar de novo
                </button>
                <button type="button" className="btn" onClick={onManage}>
                  Editar conexão
                </button>
              </div>
            </div>
          </main>
        ) : (
          <>
            <nav className="tabs" role="tablist" aria-label="Seções">
              {TABS.map((t) => (
                <button key={t.id} type="button" role="tab" aria-selected={route.tab === t.id} onClick={() => selectTab(t.id)}>
                  {t.label}
                </button>
              ))}
            </nav>
            <main className="page" style={{ overflow: 'hidden' }}>
              <Suspense fallback={<p className="empty">Carregando…</p>}>
                {TABS.filter((t) => visited.has(t.id) || route.tab === t.id).map((t) => (
                  <section key={`${t.id}:${db}`} hidden={route.tab !== t.id} style={{ height: '100%' }} role="tabpanel" aria-label={t.label}>
                    {t.id === 'keys' && <KeysTab request={keysRequest} />}
                    {t.id === 'bench' && <BenchTab request={benchRequest} />}
                    {t.id === 'pubsub' && <PubSubTab />}
                    {t.id === 'monitor' && <MonitorTab />}
                    {t.id === 'server' && <ServerTab active={route.tab === 'server'} />}
                    {t.id === 'analysis' && <AnalysisTab />}
                  </section>
                ))}
              </Suspense>
            </main>
          </>
        )}
      </div>
    </SessionContext.Provider>
  );
}
