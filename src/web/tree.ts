import { b64Label } from '../shared/bytes';
import type { KeyItem } from '../shared/schema';

/** Linha visível da árvore (pasta ou chave), já na ordem e com a indentação. */
export type TreeRow =
  | { kind: 'folder'; id: string; prefix: string; name: string; depth: number; count: number; expanded: boolean }
  | { kind: 'key'; id: string; item: KeyItem; label: string; name: string; depth: number };

interface Folder {
  prefix: string;
  name: string;
  count: number;
  folders: Map<string, Folder>;
  keys: { item: KeyItem; label: string; name: string }[];
}

const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

function newFolder(prefix: string, name: string): Folder {
  return { prefix, name, count: 0, folders: new Map(), keys: [] };
}

/**
 * Agrupa as chaves carregadas pelo separador ("user:1:name" → user ▸ 1 ▸ name).
 * É só apresentação do que já veio do SCAN; a ordem é alfabética natural.
 */
export function buildTree(items: readonly KeyItem[], delimiter: string): Folder {
  const root = newFolder('', '');
  for (const item of items) {
    const label = b64Label(item.key);
    const parts = label.split(delimiter);
    let folder = root;
    folder.count += 1;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i] ?? '';
      prefix += part + delimiter;
      let next = folder.folders.get(part);
      if (!next) {
        next = newFolder(prefix, part);
        folder.folders.set(part, next);
      }
      next.count += 1;
      folder = next;
    }
    folder.keys.push({ item, label, name: parts.at(-1) ?? label });
  }
  return root;
}

export function flattenTree(root: Folder, expanded: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (folder: Folder, depth: number) => {
    const folders = [...folder.folders.values()].sort((a, b) => collator.compare(a.name, b.name));
    for (const child of folders) {
      const open = expanded.has(child.prefix);
      rows.push({ kind: 'folder', id: `f:${child.prefix}`, prefix: child.prefix, name: child.name, depth, count: child.count, expanded: open });
      if (open) walk(child, depth + 1);
    }
    const keys = [...folder.keys].sort((a, b) => collator.compare(a.name, b.name));
    for (const key of keys) rows.push({ kind: 'key', id: `k:${key.item.key}`, item: key.item, label: key.label, name: key.name, depth });
  };
  walk(root, 0);
  return rows;
}

export function flatList(items: readonly KeyItem[]): TreeRow[] {
  return items
    .map((item) => {
      const label = b64Label(item.key);
      return { kind: 'key' as const, id: `k:${item.key}`, item, label, name: label, depth: 0 };
    })
    .sort((a, b) => collator.compare(a.label, b.label));
}

/** Chaves carregadas que estão dentro de uma pasta. */
export function keysUnder(items: readonly KeyItem[], prefix: string): KeyItem[] {
  return items.filter((item) => b64Label(item.key).startsWith(prefix));
}

/** Escapa curingas do padrão do SCAN para um prefixo literal. */
export function globEscape(text: string): string {
  return text.replace(/[*?[\]\\]/g, (ch) => `\\${ch}`);
}
