import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';

import { bytesToB64 } from '../../../shared/bytes';
import { type Decoded, decodeValue, encodeValue, type Format, FORMAT_LABEL, FORMATS, guessFormat } from '../../../shared/format';
import { errorText } from '../../api';
import { formatBytes } from '../../format';
import { useUi } from '../../ui';

export function FormatSelect({ value, onChange }: { value: Format; onChange(format: Format): void }) {
  return (
    <select
      className="select sm"
      value={value}
      aria-label="Formato de exibição"
      onChange={(e) => {
        const next = FORMATS.find((f) => f === e.target.value);
        if (next) onChange(next);
      }}
    >
      {FORMATS.map((f) => (
        <option key={f} value={f}>
          {FORMAT_LABEL[f]}
        </option>
      ))}
    </select>
  );
}

/**
 * Mostra e edita um valor binário no formato escolhido (texto, JSON, hex, gzip…).
 * Salvar converte o texto de volta para bytes no mesmo formato.
 */
export function ValueEditor({
  value,
  truncated,
  size,
  readOnly,
  onSave,
}: {
  value: Uint8Array;
  truncated: boolean;
  size: number;
  readOnly: boolean;
  onSave(bytes: Uint8Array): Promise<void>;
}) {
  const ui = useUi();
  const [format, setFormat] = useState<Format>(() => guessFormat(value));
  const [decoded, setDecoded] = useState<{ value: Uint8Array; format: Format; result: Decoded } | null>(null);
  const [draft, setDraft] = useState<{ source: Decoded; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let stop = false;
    void decodeValue(value, format).then((result) => {
      if (!stop) setDecoded({ value, format, result });
    });
    return () => {
      stop = true;
    };
  }, [value, format]);

  const current = decoded && decoded.value === value && decoded.format === format ? decoded.result : null;
  const original = current?.ok ? current.text : '';
  const text = draft && current && draft.source === current ? draft.text : original;
  const dirty = current?.ok === true && text !== original;
  const editable = !readOnly && !truncated && current?.ok === true && current.editable;

  async function save() {
    setSaving(true);
    try {
      await onSave(await encodeValue(text, format));
      setDraft(null);
    } catch (e) {
      ui.notify('error', errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="value-editor">
      <div className="toolbar">
        <FormatSelect
          value={format}
          onChange={(f) => {
            setFormat(f);
            setDraft(null);
          }}
        />
        <span className="hint num">
          {formatBytes(size)}
          {truncated && ' · mostrando só o começo (edição desligada)'}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="btn sm"
          title="Copiar"
          onClick={() => {
            void navigator.clipboard.writeText(text).then(() => ui.notify('info', 'Copiado'));
          }}
        >
          <Copy size={13} /> Copiar
        </button>
        {!readOnly && (
          <>
            <button type="button" className="btn sm" disabled={!dirty || saving} onClick={() => setDraft(null)}>
              Descartar
            </button>
            <button type="button" className="btn sm primary" disabled={!dirty || saving || !editable} onClick={() => void save()}>
              {saving ? 'Salvando…' : 'Salvar'}
            </button>
          </>
        )}
      </div>
      {current && !current.ok ? (
        <p className="error">{current.error}</p>
      ) : (
        <textarea
          className="textarea"
          value={text}
          readOnly={!editable}
          spellCheck={false}
          aria-label="Valor"
          onChange={(e) => current && setDraft({ source: current, text: e.target.value })}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 's' && dirty && editable) {
              e.preventDefault();
              void save();
            }
          }}
        />
      )}
      {current?.ok && !current.editable && !truncated && !readOnly && (
        <p className="hint">Estes bytes não são texto neste formato. Para editar, escolha Hex ou Base64.</p>
      )}
    </div>
  );
}

/** Campo de valor de um formulário (texto + formato). */
export interface BytesDraft {
  format: Format;
  text: string;
}

export const emptyDraft = (): BytesDraft => ({ format: 'text', text: '' });

export async function draftFrom(bytes: Uint8Array): Promise<BytesDraft> {
  const format = guessFormat(bytes);
  const decoded = await decodeValue(bytes, format);
  if (decoded.ok && decoded.editable) return { format, text: decoded.text };
  const hex = await decodeValue(bytes, 'hex');
  return { format: 'hex', text: hex.ok ? hex.text : '' };
}

export async function draftToB64(draft: BytesDraft): Promise<string> {
  return bytesToB64(await encodeValue(draft.text, draft.format));
}

export function BytesField({
  label,
  draft,
  onChange,
  rows = 6,
}: {
  label: string;
  draft: BytesDraft;
  onChange(draft: BytesDraft): void;
  rows?: number;
}) {
  return (
    <div className="field">
      <div className="row">
        <span className="grow muted">{label}</span>
        <FormatSelect value={draft.format} onChange={(format) => onChange({ ...draft, format })} />
      </div>
      <textarea className="textarea" rows={rows} value={draft.text} spellCheck={false} aria-label={label} onChange={(e) => onChange({ ...draft, text: e.target.value })} />
    </div>
  );
}
