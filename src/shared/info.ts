/** Lê a saída do INFO: "# Seção" seguido de linhas "campo:valor". */
export function parseInfo(text: string): Record<string, Record<string, string>> {
  const sections: Record<string, Record<string, string>> = {};
  let current: Record<string, string> = {};
  sections.default = current;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const name = line.slice(1).trim().toLowerCase();
      current = sections[name] ?? {};
      sections[name] = current;
      continue;
    }
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    current[line.slice(0, sep)] = line.slice(sep + 1);
  }
  if (Object.keys(sections.default ?? {}).length === 0) delete sections.default;
  return sections;
}

/** "keys=10,expires=2,avg_ttl=0" → { keys: "10", expires: "2", avg_ttl: "0" } */
export function parseKv(value: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of value.split(',')) {
    const sep = part.indexOf('=');
    if (sep > 0) out[part.slice(0, sep)] = part.slice(sep + 1);
  }
  return out;
}

export function parseKeyspace(section: Record<string, string> | undefined): { db: number; keys: number; expires: number }[] {
  if (!section) return [];
  return Object.entries(section)
    .map(([name, value]) => {
      const match = /^db(\d+)$/.exec(name);
      if (!match?.[1]) return null;
      const kv = parseKv(value);
      return { db: Number(match[1]), keys: Number(kv.keys ?? 0), expires: Number(kv.expires ?? 0) };
    })
    .filter((x) => x !== null)
    .sort((a, b) => a.db - b.db);
}

/** Uma linha do CLIENT LIST: "id=3 addr=… name= age=12 …". */
export function parseClientLine(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of line.trim().split(' ')) {
    const sep = part.indexOf('=');
    if (sep > 0) out[part.slice(0, sep)] = part.slice(sep + 1);
  }
  return out;
}
