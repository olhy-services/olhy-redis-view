import { decode as decodeMsgpack, encode as encodeMsgpack } from '@msgpack/msgpack';

import { bytesToB64, bytesToHex, bytesToText, escapeBytes, b64ToBytes, hexToBytes, textToBytes } from './bytes';

/** Como mostrar (e gravar de volta) um valor. Tudo roda no navegador. */
export const FORMATS = ['text', 'json', 'hex', 'base64', 'gzip', 'deflate', 'msgpack'] as const;
export type Format = (typeof FORMATS)[number];

export const FORMAT_LABEL: Record<Format, string> = {
  text: 'Texto',
  json: 'JSON',
  hex: 'Hex',
  base64: 'Base64',
  gzip: 'GZip',
  deflate: 'Deflate (zlib)',
  msgpack: 'MessagePack',
};

export type Decoded = { ok: true; text: string; editable: boolean } | { ok: false; error: string };

function blobOf(bytes: Uint8Array): Blob {
  return new Blob([new Uint8Array(bytes)]);
}

async function inflate(bytes: Uint8Array, kind: 'gzip' | 'deflate'): Promise<Uint8Array> {
  const stream = blobOf(bytes).stream().pipeThrough(new DecompressionStream(kind));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function deflate(bytes: Uint8Array, kind: 'gzip' | 'deflate'): Promise<Uint8Array> {
  const stream = blobOf(bytes).stream().pipeThrough(new CompressionStream(kind));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** JSON bonito se o texto for JSON; senão o próprio texto. */
function prettyIfJson(text: string): string {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return text;
  try {
    const value: unknown = JSON.parse(trimmed);
    return JSON.stringify(value, null, 2);
  } catch {
    return text;
  }
}

function jsonSafe(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return { $bytes: bytesToB64(value) };
  if (value instanceof Map) return Object.fromEntries(value);
  return value;
}

/** Hex em linhas de 16 bytes, com o deslocamento à esquerda. */
function hexDump(bytes: Uint8Array): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, i + 16);
    const hex = Array.from(row, (b) => b.toString(16).padStart(2, '0')).join(' ');
    lines.push(`${i.toString(16).padStart(8, '0')}  ${hex}`);
  }
  return lines.join('\n');
}

export async function decodeValue(bytes: Uint8Array, format: Format): Promise<Decoded> {
  try {
    switch (format) {
      case 'text': {
        const text = bytesToText(bytes);
        return text === null ? { ok: true, text: escapeBytes(bytes), editable: false } : { ok: true, text, editable: true };
      }
      case 'json': {
        const text = bytesToText(bytes);
        if (text === null) return { ok: false, error: 'O valor não é texto UTF-8' };
        const value: unknown = JSON.parse(text);
        return { ok: true, text: JSON.stringify(value, null, 2), editable: true };
      }
      case 'hex':
        return { ok: true, text: hexDump(bytes), editable: true };
      case 'base64':
        return { ok: true, text: bytesToB64(bytes), editable: true };
      case 'gzip':
      case 'deflate': {
        const raw = await inflate(bytes, format);
        const text = bytesToText(raw);
        return text === null
          ? { ok: true, text: escapeBytes(raw), editable: false }
          : { ok: true, text: prettyIfJson(text), editable: true };
      }
      case 'msgpack': {
        const value = decodeMsgpack(bytes, { useBigInt64: true });
        return { ok: true, text: JSON.stringify(value, jsonSafe, 2), editable: true };
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Não dá para ler como ${FORMAT_LABEL[format]}: ${reason}` };
  }
}

/** Converte o texto editado de volta para bytes no formato escolhido. */
export async function encodeValue(text: string, format: Format): Promise<Uint8Array> {
  switch (format) {
    case 'text':
      return textToBytes(text);
    case 'json': {
      const value: unknown = JSON.parse(text);
      return textToBytes(JSON.stringify(value));
    }
    case 'hex':
      // Aceita o próprio hexdump (ignora o deslocamento no começo de cada linha).
      return hexToBytes(
        text
          .split('\n')
          .map((line) => line.replace(/^[0-9a-f]{8}\s{2}/i, ''))
          .join(' '),
      );
    case 'base64':
      return b64ToBytes(text.replace(/\s+/g, ''));
    case 'gzip':
    case 'deflate':
      return deflate(textToBytes(compactIfJson(text)), format);
    case 'msgpack': {
      const value: unknown = JSON.parse(text);
      return encodeMsgpack(value);
    }
  }
}

function compactIfJson(text: string): string {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return text;
  try {
    const value: unknown = JSON.parse(trimmed);
    return JSON.stringify(value);
  } catch {
    return text;
  }
}

/** Palpite do melhor formato para mostrar estes bytes. */
export function guessFormat(bytes: Uint8Array): Format {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return 'gzip';
  if (bytes.length >= 2 && bytes[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(bytes[1] ?? 0)) return 'deflate';
  const text = bytesToText(bytes);
  if (text === null) return 'hex';
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      return 'text';
    }
  }
  return 'text';
}

export { bytesToHex };
