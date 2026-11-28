import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseForm } from '../src/dsl/parser.mjs';
import { guardsCompatible, satisfiable, toDNF, covers } from '../src/dsl/logic.mjs';

const catalog = new Map([
  ['zone', { type: 'enum', options: ['east', 'west'] }],
  ['day', { type: 'enum', options: ['wed', 'sat'] }],
  ['badge', { type: 'code', options: null }],
]);

test('toDNF 展开 and/or 与否定', () => {
  const ast = parseForm('form f\nask a : bool when not (zone=east and day=wed)', 'f.form');
  const dnf = toDNF(ast.fields[0].when);
  // not(A and B) = not A or not B -> 两个析取支
  assert.equal(dnf.length, 2);
  for (const conjunct of dnf) assert.equal(satisfiable(conjunct, catalog), true);
});

test('同一枚举字段互斥取值不可同时满足', () => {
  const conj = [
    { kind: 'cmp', id: 'zone', op: '=', value: 'east' },
    { kind: 'cmp', id: 'zone', op: '=', value: 'west' },
  ];
  assert.equal(satisfiable(conj, catalog), false);
});

test('枚举外取值判为不可满足', () => {
  const conj = [{ kind: 'cmp', id: 'zone', op: '=', value: 'north' }];
  assert.equal(satisfiable(conj, catalog), false);
});

test('has 与 hidden 文字相互矛盾', () => {
  assert.equal(satisfiable([
    { kind: 'has', id: 'badge' },
    { kind: 'hidden', id: 'badge' },
  ], catalog), false);
});

test('covers 判定目标守卫覆盖来源路径', () => {
  const narrow = { type: 'cmp', id: 'zone', op: '=', value: 'east' };
  const wide = { type: 'lit', value: true };
  // 宽路径包含窄路径：窄路径上宽守卫恒成立
  assert.equal(covers(narrow, wide, catalog), true);
  // 宽路径上窄守卫不一定成立，未覆盖
  assert.equal(covers(wide, narrow, catalog), false);
  // 同构守卫互相覆盖
  assert.equal(covers(narrow, narrow, catalog), true);
});

test('guardsCompatible 识别互斥分支', () => {
  const east = { type: 'cmp', id: 'zone', op: '=', value: 'east' };
  const west = { type: 'cmp', id: 'zone', op: '=', value: 'west' };
  assert.equal(guardsCompatible(east, west, catalog), false);
});
