import assert from 'node:assert/strict';
import test from 'node:test';
import { cases } from '../src/features/conversas/data.ts';
import { visibleCases } from '../src/features/conversas/fila.ts';

test('a busca normaliza nome, imóvel, unidade e processo', () => {
  for (const [term, expected] of [[' andRE ', 'andre'], ['jardins do bosque', 'rafael'], ['TORRE SUL', 'sofia'], ['cross-demo-024', 'marina']]) {
    assert.deepEqual(visibleCases(cases, term, 'all').map(item => item.id), [expected]);
  }
});

test('a situação restringe os resultados mantendo a ordem da fila', () => {
  assert.deepEqual(visibleCases(cases, '', 'negotiating').map(item => item.id), ['marina', 'sofia']);
  assert.deepEqual(visibleCases(cases, '', 'waiting').map(item => item.id), ['rafael', 'andre']);
  assert.deepEqual(visibleCases(cases, 'marina', 'waiting'), []);
  assert.deepEqual(visibleCases(cases, '', 'all'), cases);
});
