import { X } from 'lucide-react';
import {
  createContext,
  type CSSProperties,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import type { ConnectionSummary, DatabaseInfo } from '../shared/schema';

// ---------------------------------------------------------------------------- Modal

/** Diálogo nativo (<dialog>): Esc fecha, foco fica preso dentro. Monte só quando aberto. */
export function Modal({
  title,
  onClose,
  size = 'normal',
  children,
}: {
  title: string;
  onClose(): void;
  size?: 'normal' | 'wide';
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={size === 'wide' ? 'dialog wide' : 'dialog'}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      aria-label={title}
    >
      <div className="row">
        <h2 className="grow">{title}</h2>
        <button type="button" className="btn ghost icon sm" onClick={onClose} aria-label="Fechar" title="Fechar (Esc)">
          <X size={16} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

// ---------------------------------------------------------------------------- Confirmação

export interface ConfirmRequest {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** Apaga algo: botão vermelho. */
  tone: 'danger' | 'default';
  /** Produção: o usuário precisa digitar este texto (nome da conexão). */
  typeToConfirm: string | null;
  onConfirm(confirmName: string | undefined): void;
  /** Fechou sem confirmar (Esc, Cancelar, X). */
  onCancel?(): void;
}

export function ConfirmDialog({ request, onClose }: { request: ConfirmRequest; onClose(): void }) {
  const [typed, setTyped] = useState('');
  const needsTyping = request.typeToConfirm !== null;
  const ready = !needsTyping || typed === request.typeToConfirm;
  const cancel = () => {
    request.onCancel?.();
    onClose();
  };
  return (
    <Modal title={request.title} onClose={cancel}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready) return;
          request.onConfirm(needsTyping ? typed : undefined);
          onClose();
        }}
      >
        <div className="dialog-body">
          {request.body}
          {needsTyping && (
            <label className="field">
              <span>
                Conexão de <b>produção</b>. Para confirmar, digite <b className="mono">{request.typeToConfirm}</b>
              </span>
              <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus spellCheck={false} autoComplete="off" />
            </label>
          )}
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={cancel} autoFocus={!needsTyping}>
            Cancelar
          </button>
          <button type="submit" className={request.tone === 'danger' ? 'btn danger' : 'btn primary'} disabled={!ready}>
            {request.confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------- Avisos

export interface Toast {
  id: number;
  tone: 'error' | 'info';
  text: string;
}

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss(id: number): void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`}>
          <span className={`dot ${t.tone === 'error' ? 'danger' : 'ok'}`} style={{ marginTop: 5 }} />
          <span>{t.text}</span>
          <button type="button" className="btn ghost icon sm" onClick={() => onDismiss(t.id)} aria-label="Fechar aviso">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------- Menu

export function Menu({ label, children, title }: { label: ReactNode; children: ReactNode; title: string }) {
  const ref = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    const close = (event: MouseEvent) => {
      const el = ref.current;
      if (el?.open && event.target instanceof Node && !el.contains(event.target)) el.open = false;
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  return (
    <details ref={ref} className="menu">
      <summary className="btn sm" title={title} aria-label={title}>
        {label}
      </summary>
      <div
        className="menu-list"
        role="menu"
        onClick={() => {
          if (ref.current) ref.current.open = false;
        }}
      >
        {children}
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------- Lista virtual

/** Renderiza só as linhas visíveis (dezenas de milhares de chaves sem travar). */
export function VirtualList({
  count,
  rowHeight,
  renderRow,
  label,
}: {
  count: number;
  rowHeight: number;
  renderRow(index: number, style: CSSProperties): ReactNode;
  label: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setHeight(entry ? entry.contentRect.height : 600));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const overscan = 8;
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(count, Math.ceil((scrollTop + height) / rowHeight) + overscan);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) rows.push(renderRow(i, { top: i * rowHeight }));
  return (
    <div ref={ref} className="vlist" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} role="tree" aria-label={label}>
      <div className="vlist-inner" style={{ height: count * rowHeight }}>
        {rows}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------- Contexto

export interface Ui {
  notify(tone: Toast['tone'], text: string): void;
  confirm(request: ConfirmRequest): void;
}

export interface Session {
  conn: ConnectionSummary;
  db: number;
  info: DatabaseInfo | null;
  refreshInfo(): void;
  /** Abre a aba Chaves com um filtro (e uma chave selecionada). */
  goToKeys(match: string, key: string | null): void;
  /** Abre o Workbench com um comando no editor. */
  goToBench(text: string): void;
}

export const UiContext = createContext<Ui | null>(null);
export const SessionContext = createContext<Session | null>(null);

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error('UiContext ausente');
  return ui;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('SessionContext ausente');
  return session;
}

/** Confirmação que vira "digite o nome" em conexões de produção. */
export function confirmDestructive(
  ui: Ui,
  conn: ConnectionSummary,
  request: Omit<ConfirmRequest, 'typeToConfirm' | 'tone'>,
): void {
  ui.confirm({ ...request, tone: 'danger', typeToConfirm: conn.env === 'production' ? conn.name : null });
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: readonly { readonly value: NoInfer<T>; readonly label: string }[];
  onChange(value: NoInfer<T>): void;
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Sem armazenamento (aba privada): só não lembra.
  }
}
