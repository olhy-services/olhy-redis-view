import assert from 'node:assert/strict';
import { test } from 'node:test';

import { namespaceTree } from './jobs';

test('prefixos em ordem de árvore: filho logo depois do pai', () => {
  const ns = (prefix: string, depth: number, bytes: number) => ({ prefix, depth, count: 1, bytes });
  const result = namespaceTree(
    [ns('eventos:', 1, 46), ns('loja:', 1, 105), ns('loja:a:', 2, 105), ns('loja:a:cardapio:', 3, 39), ns('loja:a:pedido:', 3, 65), ns('sessao:', 1, 203)],
    10,
  );
  assert.deepEqual(
    result.map((n) => n.prefix),
    ['sessao:', 'loja:', 'loja:a:', 'loja:a:pedido:', 'loja:a:cardapio:', 'eventos:'],
  );
});

test('limite mantém os pais de quem entrou', () => {
  const ns = (prefix: string, depth: number, bytes: number) => ({ prefix, depth, count: 1, bytes });
  const result = namespaceTree([ns('a:', 1, 10), ns('a:b:', 2, 10), ns('c:', 1, 9)], 1);
  assert.deepEqual(
    result.map((n) => n.prefix),
    ['a:'],
  );
});
