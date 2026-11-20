/** Bytes ↔ base64/texto. Funciona igual no Node 22 e no navegador (sem Buffer). */

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

export function bytesToB64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function b64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function textToBytes(text: string): Uint8Array {
  return utf8.encode(text);
}

export function textToB64(text: string): string {
  return bytesToB64(utf8.encode(text));
}

/** Texto UTF-8 válido, ou `null` se os bytes não forem texto. */
export function bytesToText(bytes: Uint8Array): string | null {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

/** Controle e bytes fora do ASCII imprimível viram \xNN, como no redis-cli. */
export function escapeBytes(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    if (byte === 0x5c) out += '\\\\';
    else if (byte === 0x0a) out += '\\n';
    else if (byte === 0x0d) out += '\\r';
    else if (byte === 0x09) out += '\\t';
    else if (byte >= 0x20 && byte < 0x7f) out += String.fromCharCode(byte);
    else out += `\\x${byte.toString(16).padStart(2, '0')}`;
  }
  return out;
}

/** Nome legível de uma chave/membro: texto se for UTF-8 sem controle; senão escapado. */
export function bytesLabel(bytes: Uint8Array): { text: string; binary: boolean } {
  const text = bytesToText(bytes);
  // eslint-disable-next-line no-control-regex
  if (text !== null && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return { text, binary: false };
  return { text: escapeBytes(bytes), binary: true };
}

export function b64Label(b64: string): string {
  return bytesLabel(b64ToBytes(b64)).text;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '').replace(/^0x/i, '');
  if (clean.length % 2 !== 0 || /[^0-9a-f]/i.test(clean)) throw new Error('Hex inválido');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const SIMPLE_ESCAPES: Record<string, number> = { n: 10, r: 13, t: 9, a: 7, b: 8, '\\': 92, '"': 34 };
const lenientUtf8 = new TextDecoder('utf-8');

/**
 * O MONITOR do Redis escreve bytes fora do ASCII como `\xHH` (e `\n`, `\"`…).
 * Volta para os bytes originais e lê como UTF-8: `ol\xc3\xa1` → `olá`.
 */
export function unescapeMonitorArg(text: string): string {
  if (!text.includes('\\')) return text;
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    const next = text[i + 1] ?? '';
    if (ch === '\\' && next === 'x' && /^[0-9a-f]{2}$/i.test(text.slice(i + 2, i + 4))) {
      out.push(parseInt(text.slice(i + 2, i + 4), 16));
      i += 3;
    } else if (ch === '\\' && next in SIMPLE_ESCAPES) {
      out.push(SIMPLE_ESCAPES[next] ?? 0);
      i += 1;
    } else {
      out.push(...utf8.encode(ch));
    }
  }
  return lenientUtf8.decode(new Uint8Array(out));
}
