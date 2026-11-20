import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import { unescapeMonitorArg } from '../shared/bytes';
import type { MonitorLine, PubSubMessage } from '../shared/schema';
import type { Client, Target } from './redis';
import { toBytes } from './reply';
import { errorMessage } from './util';

const ATTACH_TIMEOUT_MS = 30_000;
const MONITOR_MAX_MS = 15 * 60_000;
const FLUSH_MS = 150;
const MAX_PENDING = 2_000;
const MESSAGE_CAP = 64 * 1024;

type Event = { type: 'message'; data: PubSubMessage } | { type: 'command'; data: MonitorLine };

/**
 * Fluxos ao vivo (Pub/Sub e MONITOR). O POST cria a assinatura numa conexão
 * própria; o GET (SSE) recebe os eventos em lotes. Fechar a aba encerra tudo.
 */
class LiveStream {
  private pending: Event[] = [];
  private dropped = 0;
  private res: ServerResponse | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly attachTimer: NodeJS.Timeout;
  private maxTimer: NodeJS.Timeout | null = null;
  closed = false;

  constructor(
    readonly id: string,
    private readonly cleanup: () => void,
    private readonly onClose: () => void,
  ) {
    this.attachTimer = setTimeout(() => this.close('Ninguém abriu o fluxo'), ATTACH_TIMEOUT_MS);
  }

  limit(ms: number, reason: string): void {
    this.maxTimer = setTimeout(() => this.close(reason), ms);
  }

  push(event: Event): void {
    if (this.closed) return;
    if (this.pending.length >= MAX_PENDING) {
      this.dropped += 1;
      return;
    }
    this.pending.push(event);
    this.flushTimer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  attach(res: ServerResponse): void {
    clearTimeout(this.attachTimer);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(': ok\n\n');
    this.res = res;
    const keepAlive = setInterval(() => res.write(': ping\n\n'), 20_000);
    res.on('close', () => {
      clearInterval(keepAlive);
      this.close(null);
    });
    this.flush();
  }

  private flush(): void {
    this.flushTimer = null;
    if (!this.res || this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    this.res.write(`event: batch\ndata: ${JSON.stringify({ events: batch.map((e) => e.data), dropped: this.dropped })}\n\n`);
    this.dropped = 0;
  }

  close(reason: string | null): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.attachTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.flush();
    if (this.res && reason) this.res.write(`event: end\ndata: ${JSON.stringify({ message: reason })}\n\n`);
    this.res?.end();
    this.cleanup();
    this.onClose();
  }
}

export class StreamRegistry {
  private readonly streams = new Map<string, LiveStream>();

  get(id: string): LiveStream | undefined {
    return this.streams.get(id);
  }

  closeAll(): void {
    for (const s of this.streams.values()) s.close('O olhy-redis-view foi encerrado');
  }

  private create(cleanup: () => void): LiveStream {
    const id = randomUUID();
    const stream = new LiveStream(id, cleanup, () => this.streams.delete(id));
    this.streams.set(id, stream);
    return stream;
  }

  async subscribe(target: Target, db: number, channels: string[], patterns: string[]): Promise<string> {
    const sub: Client = await target.dedicated(db);
    const stream = this.create(() => sub.disconnect());
    sub.on('messageBuffer', (channel: Buffer, message: Buffer) => {
      stream.push({ type: 'message', data: { at: Date.now(), channel: channel.toString(), pattern: null, message: toBytes(message, MESSAGE_CAP) } });
    });
    sub.on('pmessageBuffer', (pattern: Buffer, channel: Buffer, message: Buffer) => {
      stream.push({
        type: 'message',
        data: { at: Date.now(), channel: channel.toString(), pattern: pattern.toString(), message: toBytes(message, MESSAGE_CAP) },
      });
    });
    sub.on('end', () => stream.close('A conexão com o Redis caiu'));
    try {
      if (channels.length) await sub.subscribe(...channels);
      if (patterns.length) await sub.psubscribe(...patterns);
    } catch (error) {
      stream.close(null);
      throw new Error(`Não foi possível assinar: ${errorMessage(error)}`, { cause: error });
    }
    return stream.id;
  }

  async monitor(target: Target, node: number): Promise<string> {
    const base = await target.node(node, target.config.db);
    const monitor = await base.monitor();
    monitor.on('error', () => undefined);
    const stream = this.create(() => monitor.disconnect());
    stream.limit(MONITOR_MAX_MS, 'O Monitor para sozinho depois de 15 minutos (ele pesa no servidor).');
    monitor.on('monitor', (time: string, args: string[], source: string, database: string) => {
      stream.push({ type: 'command', data: { at: Math.round(Number(time) * 1000), db: Number(database), source, args: args.map(unescapeMonitorArg) } });
    });
    monitor.on('end', () => stream.close('A conexão com o Redis caiu'));
    return stream.id;
  }
}
