import assert from 'node:assert/strict';
import { test } from 'node:test';

import { textToB64 } from '../shared/bytes';
import { buildTree, flattenTree, globEscape, keysUnder } from './tree';

const item = (name: string) => ({ key: textToB64(name), type: 'string', ttl: -1 });
const items = ['user:10:name', 'user:2:name', 'user:2:email', 'config', 'user:index'].map(item);

test('árvore: pastas primeiro, ordem natural, contagem por pasta', () => {
  const root = buildTree(items, ':');
  const closed = flattenTree(root, new Set());
  assert.deepEqual(
    closed.map((r) => (r.kind === 'folder' ? `${r.name}/ (${r.count})` : r.name)),
    ['user/ (4)', 'config'],
  );
  const open = flattenTree(root, new Set(['user:', 'user:2:']));
  assert.deepEqual(
    open.map((r) => `${'  '.repeat(r.depth)}${r.kind === 'folder' ? `${r.name}/` : r.name}`),
    ['user/', '  2/', '    email', '    name', '  10/', '  index', 'config'],
  );
});

test('chaves dentro de uma pasta e escape de curingas', () => {
  assert.equal(keysUnder(items, 'user:2:').length, 2);
  assert.equal(globEscape('a*b?[c]\\'), 'a\\*b\\?\\[c\\]\\\\');
});
