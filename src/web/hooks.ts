import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';

import type { JobStatus } from '../shared/schema';
import { api, errorText } from './api';

/** Acompanha uma tarefa longa até terminar (consulta a cada 400 ms). */
export function useJob(jobId: string | null): { status: JobStatus | null; error: string | null } {
  const [state, setState] = useState<{ id: string | null; status: JobStatus | null; error: string | null }>({
    id: null,
    status: null,
    error: null,
  });
  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      api
        .job(jobId)
        .then((status) => {
          if (stop) return;
          setState({ id: jobId, status, error: null });
          if (status.state === 'running') timer = setTimeout(tick, 400);
        })
        .catch((e: unknown) => {
          if (!stop) setState({ id: jobId, status: null, error: errorText(e) });
        });
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [jobId]);
  return state.id === jobId && jobId ? { status: state.status, error: state.error } : { status: null, error: null };
}

const BatchSchema = z.object({ events: z.array(z.unknown()), dropped: z.number() });
const EndSchema = z.object({ message: z.string() });

/**
 * Lê um fluxo SSE do servidor (Pub/Sub, Monitor). Entrega lotes de eventos
 * crus (`unknown`) para quem chamou validar com o schema certo.
 */
export function useEventStream(
  url: string | null,
  onBatch: (events: unknown[], dropped: number) => void,
  onEnd: (message: string) => void,
): void {
  const handlers = useRef({ onBatch, onEnd });
  useEffect(() => {
    handlers.current = { onBatch, onEnd };
  });
  useEffect(() => {
    if (!url) return;
    const source = new EventSource(url);
    let ended = false;
    source.addEventListener('batch', (event) => {
      const parsed = BatchSchema.safeParse(JSON.parse(event.data));
      if (parsed.success) handlers.current.onBatch(parsed.data.events, parsed.data.dropped);
    });
    source.addEventListener('end', (event) => {
      ended = true;
      const parsed = EndSchema.safeParse(JSON.parse(event.data));
      handlers.current.onEnd(parsed.success ? parsed.data.message : 'Fluxo encerrado');
      source.close();
    });
    source.onerror = () => {
      if (ended) return;
      ended = true;
      source.close();
      handlers.current.onEnd('A conexão com o olhy-redis-view caiu');
    };
    return () => source.close();
  }, [url]);
}

/** Valor que só muda depois de `ms` sem alterações. */
export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}
