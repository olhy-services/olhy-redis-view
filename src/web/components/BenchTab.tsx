import { Copy, History, Play, Trash2 } from 'lucide-react';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';

import { b64ToBytes, bytesLabel } from '../../shared/bytes';
import type { CommandDoc, Reply } from '../../shared/schema';
import { scriptLines } from '../../shared/tokenize';
import { ApiError, api, errorText } from '../api';
import { formatClock, formatMs } from '../format';
import { Menu, readStored, Segmented, useSession, useUi, writeStored } from '../ui';

interface ResultItem {
  id: number;
  at: number;
  line: string;
  db: number;
  ms: number | null;
  reply: Reply | null;
  error: string | null;
}

const HistorySchema = z.array(z.string());
const MAX_HISTORY = 100;
const MAX_RESULTS = 200;

// ---------------------------------------------------------------------------- Renderização

function bulkText(b64: string): string {
  const { text, binary } = bytesLabel(b64ToBytes(b64));
  return binary ? `"${text}"` : JSON.stringify(text);
}

/** Igual ao redis-cli: 1) "valor", (integer) 3, (nil), (error) … */
function toCliLines(reply: Reply): string[] {
  switch (reply.t) {
    case 'bulk':
      return [bulkText(reply.b64) + (reply.truncated ? ` … (${reply.size} bytes, cortado)` : '')];
    case 'int':
      return [`(integer) ${reply.v}`];
    case 'nil':
      return ['(nil)'];
    case 'err':
      return [`(error) ${reply.msg}`];
    case 'arr': {
      if (reply.items.length === 0) return ['(empty array)'];
      const width = String(reply.items.length).length;
      const lines: string[] = [];
      reply.items.forEach((item, i) => {
        const prefix = `${String(i + 1).padStart(width)}) `;
        const sub = toCliLines(item);
        lines.push(prefix + (sub[0] ?? ''));
        for (const rest of sub.slice(1)) lines.push(' '.repeat(prefix.length) + rest);
      });
      return lines;
    }
  }
}

function toJson(reply: Reply): unknown {
  switch (reply.t) {
    case 'bulk':
      return bytesLabel(b64ToBytes(reply.b64)).text;
    case 'int':
      return reply.v;
    case 'nil':
      return null;
    case 'err':
      return { error: reply.msg };
    case 'arr':
      return reply.items.map(toJson);
  }
}

function ReplyView({ reply, mode }: { reply: Reply; mode: 'cli' | 'json' }) {
  if (mode === 'json') return <>{JSON.stringify(toJson(reply), null, 2)}</>;
  const cls = reply.t === 'err' ? 'r-err' : reply.t === 'nil' ? 'r-nil' : reply.t === 'int' ? 'r-int' : undefined;
  return <span className={cls}>{toCliLines(reply).join('\n')}</span>;
}

// ---------------------------------------------------------------------------- Aba

export function BenchTab({ request }: { request: { text: string; nonce: number } | null }) {
  const { conn, db, refreshInfo } = useSession();
  const ui = useUi();
  const historyKey = `redis-view:history:${conn.id}`;
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);
  const [docs, setDocs] = useState<CommandDoc[]>([]);
  const [results, setResults] = useState<ResultItem[]>([]);
  const [running, setRunning] = useState(false);
  const [mode, setMode] = useState<'cli' | 'json'>('cli');
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [suggestClosed, setSuggestClosed] = useState(false);
  const [history, setHistory] = useState<string[]>(() => {
    try {
      const parsed = HistorySchema.safeParse(JSON.parse(readStored(historyKey) ?? '[]'));
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  });
  const [seenRequest, setSeenRequest] = useState<number | null>(null);
  const editor = useRef<HTMLTextAreaElement | null>(null);
  const resultId = useRef(0);

  if (request && request.nonce !== seenRequest) {
    setSeenRequest(request.nonce);
    setText(request.text);
    setCursor(request.text.length);
  }

  useEffect(() => {
    let stop = false;
    api
      .commands(conn.id)
      .then((r) => {
        if (!stop) setDocs(r.commands);
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [conn.id]);

  const byName = useMemo(() => new Map(docs.map((d) => [d.name, d])), [docs]);

  // Linha atual até o cursor: base do autocomplete e da ajuda de sintaxe.
  const lineStart = text.lastIndexOf('\n', cursor - 1) + 1;
  const lineEnd = text.indexOf('\n', cursor) === -1 ? text.length : text.indexOf('\n', cursor);
  const typed = text.slice(lineStart, cursor).replace(/^\s+/, '');
  const fullLine = text.slice(lineStart, lineEnd).trim();

  const suggestions = useMemo(() => {
    if (!/^[A-Za-z][\w.-]*( [A-Za-z-]*)?$/.test(typed)) return [];
    const prefix = typed.toUpperCase();
    const list = docs.filter((d) => d.name.startsWith(prefix) && (d.name.includes(' ') === prefix.includes(' ')));
    return list.length === 1 && list[0]?.name === prefix ? [] : list.slice(0, 8);
  }, [typed, docs]);
  const showSuggest = suggestions.length > 0 && !suggestClosed;

  const syntax = useMemo(() => {
    const words = fullLine.split(/\s+/).slice(0, 2).map((w) => w.toUpperCase());
    return byName.get(words.join(' ')) ?? byName.get(words[0] ?? '') ?? null;
  }, [fullLine, byName]);

  function accept(doc: CommandDoc) {
    const before = text.slice(0, lineStart) + text.slice(lineStart, cursor).replace(/\S.*$/, '');
    const insert = `${doc.name} `;
    const next = before + insert + text.slice(cursor);
    setText(next);
    const pos = before.length + insert.length;
    setCursor(pos);
    setSuggestIndex(0);
    requestAnimationFrame(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(pos, pos);
    });
  }

  function remember(line: string) {
    setHistory((all) => {
      const next = [line, ...all.filter((l) => l !== line)].slice(0, MAX_HISTORY);
      writeStored(historyKey, JSON.stringify(next));
      return next;
    });
  }

  function ask(error: ApiError): Promise<{ ok: boolean; name?: string }> {
    return new Promise((resolve) => {
      ui.confirm({
        title: 'Confirmar comando',
        body: <p>{error.message}</p>,
        confirmLabel: 'Rodar',
        tone: 'danger',
        typeToConfirm: error.code === 'CONFIRM_NAME' ? conn.name : null,
        onConfirm: (name) => resolve({ ok: true, name }),
        onCancel: () => resolve({ ok: false }),
      });
    });
  }

  async function run() {
    const el = editor.current;
    const selection = el && el.selectionStart !== el.selectionEnd ? text.slice(el.selectionStart, el.selectionEnd) : text;
    const lines = scriptLines(selection);
    if (lines.length === 0 || running) return;
    setRunning(true);
    let confirmed = false;
    let confirmName: string | undefined;
    let wrote = false;
    try {
      for (const line of lines) {
        remember(line);
        resultId.current += 1;
        const id = resultId.current;
        const at = Date.now();
        let attempt = 0;
        while (attempt < 3) {
          attempt += 1;
          try {
            const r = await api.command(conn.id, db, line, confirmed, confirmName);
            setResults((all) => [{ id, at, line, db, ms: r.ms, reply: r.reply, error: null }, ...all].slice(0, MAX_RESULTS));
            wrote = true;
            break;
          } catch (e) {
            if (e instanceof ApiError && (e.code === 'CONFIRM' || e.code === 'CONFIRM_NAME')) {
              const answer = await ask(e);
              if (!answer.ok) {
                setResults((all) => [{ id, at, line, db, ms: null, reply: null, error: 'Cancelado' }, ...all]);
                return;
              }
              confirmed = true;
              confirmName = answer.name ?? confirmName;
              continue;
            }
            setResults((all) => [{ id, at, line, db, ms: null, reply: null, error: errorText(e) }, ...all].slice(0, MAX_RESULTS));
            break;
          }
        }
      }
    } finally {
      setRunning(false);
      if (wrote) refreshInfo();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      void run();
      return;
    }
    if (showSuggest) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSuggestIndex((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSuggestIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const doc = suggestions[suggestIndex] ?? suggestions[0];
        if (doc) accept(doc);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSuggestClosed(true);
        return;
      }
    }
  }

  return (
    <div className="bench">
      <div className="bench-editor">
        <div className="toolbar">
          <span className="section-title grow">
            db{db}
            <span className="hint" style={{ fontWeight: 400 }}>
              {' '}
              · uma linha por comando · Ctrl+Enter roda (ou só o trecho selecionado) · Tab completa · # comenta
            </span>
          </span>
          <Menu label={<History size={14} />} title="Histórico">
            {history.length === 0 ? (
              <span className="hint" style={{ padding: 8 }}>
                Sem histórico ainda.
              </span>
            ) : (
              history.slice(0, 30).map((h) => (
                <button key={h} type="button" role="menuitem" className="mono" style={{ maxWidth: 480, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onClick={() => setText((t) => (t.trim() ? `${t.replace(/\n*$/, '')}\n${h}` : h))}>
                  {h}
                </button>
              ))
            )}
          </Menu>
          <button type="button" className="btn primary sm" onClick={() => void run()} disabled={running || !text.trim()}>
            <Play size={13} /> {running ? 'Rodando…' : 'Rodar'}
          </button>
        </div>
        <textarea
          ref={editor}
          className="textarea"
          value={text}
          spellCheck={false}
          placeholder={'GET user:1\nHGETALL sessao:abc\n# comentários começam com #'}
          aria-label="Comandos"
          onChange={(e) => {
            setText(e.target.value);
            setCursor(e.target.selectionStart);
            setSuggestIndex(0);
            setSuggestClosed(false);
          }}
          onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onBlur={() => setTimeout(() => setSuggestClosed(true), 150)}
          onFocus={() => setSuggestClosed(false)}
        />
        {showSuggest && (
          <div className="suggest" role="listbox" aria-label="Comandos sugeridos" style={{ top: 'calc(100% - 8px)' }}>
            {suggestions.map((d, i) => (
              <button
                key={d.name}
                type="button"
                role="option"
                aria-selected={i === suggestIndex}
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(d);
                }}
              >
                <span className="mono">{d.name}</span>
                <span className="muted ellipsis">{d.summary}</span>
              </button>
            ))}
          </div>
        )}
        <p className="syntax">
          {syntax ? (
            <>
              <b>{syntax.name}</b> {syntax.syntax}
              {syntax.summary && <span> — {syntax.summary}</span>}
              {syntax.since && <span> (desde {syntax.since})</span>}
            </>
          ) : (
            <span>Digite um comando. A sintaxe aparece aqui.</span>
          )}
        </p>
      </div>

      <div className="results">
        <div className="toolbar">
          <span className="hint grow">{results.length ? `${results.length} resultado(s), o mais novo em cima` : 'Os resultados aparecem aqui.'}</span>
          <Segmented
            label="Formato do resultado"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'cli', label: 'Texto' },
              { value: 'json', label: 'JSON' },
            ]}
          />
          <button type="button" className="btn sm" disabled={results.length === 0} onClick={() => setResults([])}>
            <Trash2 size={13} /> Limpar
          </button>
        </div>
        {results.map((r) => (
          <article key={r.id} className="result">
            <div className="result-head">
              <span className="mono ellipsis grow" title={r.line}>
                {r.line}
              </span>
              <span className="num">
                {formatClock(r.at)} · db{r.db}
                {r.ms !== null && ` · ${formatMs(r.ms)}`}
              </span>
              <button
                type="button"
                className="btn ghost icon sm"
                aria-label="Copiar resultado"
                title="Copiar resultado"
                onClick={() => {
                  const out = r.reply ? (mode === 'json' ? JSON.stringify(toJson(r.reply), null, 2) : toCliLines(r.reply).join('\n')) : (r.error ?? '');
                  void navigator.clipboard.writeText(out).then(() => ui.notify('info', 'Copiado'));
                }}
              >
                <Copy size={13} />
              </button>
            </div>
            <pre className="result-body">{r.reply ? <ReplyView reply={r.reply} mode={mode} /> : <span className="r-err">{r.error}</span>}</pre>
          </article>
        ))}
      </div>
    </div>
  );
}
