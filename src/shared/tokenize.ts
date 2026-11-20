/**
 * Divide uma linha de comando como o redis-cli: espaços separam argumentos,
 * "aspas duplas" aceitam escapes (\n, \t, \xNN, \", \\) e 'aspas simples' são
 * literais (só \' escapa). Devolve bytes para valores binários (\xNN) chegarem
 * intactos ao Redis.
 */
export function tokenize(line: string): Uint8Array[] {
  const encoder = new TextEncoder();
  const args: Uint8Array[] = [];
  let i = 0;
  const n = line.length;

  while (i < n) {
    while (i < n && /\s/.test(line.charAt(i))) i++;
    if (i >= n) break;

    const parts: number[] = [];
    const pushText = (text: string) => parts.push(...encoder.encode(text));

    while (i < n && !/\s/.test(line.charAt(i))) {
      const ch = line.charAt(i);
      if (ch === '"') {
        let closed = false;
        i++;
        while (i < n) {
          const c = line.charAt(i);
          if (c === '\\' && i + 1 < n) {
            const next = line.charAt(i + 1);
            const hex = line.slice(i + 2, i + 4);
            if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(hex)) {
              parts.push(Number.parseInt(hex, 16));
              i += 4;
              continue;
            }
            const map: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', a: '\x07' };
            pushText(map[next] ?? next);
            i += 2;
            continue;
          }
          if (c === '"') {
            closed = true;
            i++;
            break;
          }
          pushText(c);
          i++;
        }
        if (!closed) throw new Error('Aspas duplas sem fechar');
        if (i < n && !/\s/.test(line.charAt(i))) throw new Error('Depois de fechar aspas, use um espaço');
      } else if (ch === "'") {
        let closed = false;
        i++;
        while (i < n) {
          const c = line.charAt(i);
          if (c === '\\' && line.charAt(i + 1) === "'") {
            pushText("'");
            i += 2;
            continue;
          }
          if (c === "'") {
            closed = true;
            i++;
            break;
          }
          pushText(c);
          i++;
        }
        if (!closed) throw new Error('Aspas simples sem fechar');
        if (i < n && !/\s/.test(line.charAt(i))) throw new Error('Depois de fechar aspas, use um espaço');
      } else {
        pushText(ch);
        i++;
      }
    }
    args.push(Uint8Array.from(parts));
  }
  return args;
}

/** Linhas de um script do Workbench: ignora vazias e comentários (# ou //). */
export function scriptLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#') && !l.startsWith('//'));
}
