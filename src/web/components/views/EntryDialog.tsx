import { useState } from 'react';

import { errorText } from '../../api';
import { Field, Modal } from '../../ui';
import { BytesField, type BytesDraft } from './ValueEditor';

export interface EntryValues {
  name: string;
  value: BytesDraft;
  score: number;
  side: 'left' | 'right';
}

/**
 * Formulário de um item de coleção: campo (hash), valor/membro, score (zset)
 * ou lado do push (list). Só mostra o que a coleção usa.
 */
export function EntryDialog({
  title,
  nameLabel,
  valueLabel,
  initial,
  withScore = false,
  withSide = false,
  submitLabel,
  onClose,
  onSubmit,
}: {
  title: string;
  nameLabel: string | null;
  valueLabel: string;
  initial: { name: string; value: BytesDraft; score: number };
  withScore?: boolean;
  withSide?: boolean;
  submitLabel: string;
  onClose(): void;
  onSubmit(values: EntryValues): Promise<void>;
}) {
  const [name, setName] = useState(initial.name);
  const [value, setValue] = useState(initial.value);
  const [score, setScore] = useState(String(initial.score));
  const [side, setSide] = useState<'left' | 'right'>('right');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Modal title={title} onClose={onClose} size="wide">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const parsedScore = Number(score.replace(',', '.'));
          if (withScore && !Number.isFinite(parsedScore)) {
            setError('Score precisa ser um número');
            return;
          }
          if (nameLabel !== null && name === '') {
            setError(`Informe ${nameLabel.toLowerCase()}`);
            return;
          }
          setBusy(true);
          onSubmit({ name, value, score: parsedScore, side })
            .then(onClose)
            .catch((err: unknown) => setError(errorText(err)))
            .finally(() => setBusy(false));
        }}
      >
        <div className="dialog-body">
          {nameLabel !== null && (
            <Field label={nameLabel}>
              <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} autoFocus spellCheck={false} />
            </Field>
          )}
          {withScore && (
            <Field label="Score">
              <input className="input mono" value={score} onChange={(e) => setScore(e.target.value)} inputMode="decimal" />
            </Field>
          )}
          {withSide && (
            <Field label="Onde inserir">
              <select className="select" value={side} onChange={(e) => setSide(e.target.value === 'left' ? 'left' : 'right')}>
                <option value="right">No fim (RPUSH)</option>
                <option value="left">No início (LPUSH)</option>
              </select>
            </Field>
          )}
          <BytesField label={valueLabel} draft={value} onChange={setValue} rows={10} />
          {error && <p className="error">{error}</p>}
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
