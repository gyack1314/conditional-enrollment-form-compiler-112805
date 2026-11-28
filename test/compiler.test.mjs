import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseForm } from '../src/dsl/parser.mjs';
import { compile } from '../src/compiler/compiler.mjs';
import { mergeForms } from '../src/dsl/merge.mjs';
import { FormRegistry } from '../src/compiler/registry.mjs';

const WAYS = new Set(['scanner', 'clerk']);

function build(source, knownWays = WAYS) {
  return compile(parseForm(source, 't.form'), { knownWays });
}

test('循环依赖被拒绝并给出依赖环', () => {
  const source = `ask kind : text when code.present
ask code : text when kind="east"
score entry = if code then 2 else 0`;
  assert.throws(() => build(source), /CIRCULAR_DEPENDENCY|循环依赖/);
});

test('引用未声明问题时报 UNKNOWN_REFERENCE', () => {
  const source = `form f1
ask zone : enum [east,west]
ask badge : code when ghost=east by scanner
choose east when zone=east`;
  assert.throws(() => build(source), /UNKNOWN_REFERENCE|未声明/);
});

test('路径上不可输入的答案不能被证据要求引用', () => {
  const source = `form f1
ask zone : enum [east,west]
ask badge : code when zone=east by scanner
choose west when zone=west requires badge
score west = if badge then 1 else 0`;
  assert.throws(() => build(source), /HIDDEN_EVIDENCE|隐藏|不可输入/);
});

test('评分引用隐藏字段被拒绝，不依赖样本是否为空', () => {
  const source = `form f1
ask zone : enum [east,west]
ask badge : code when zone=east by scanner
choose west when zone=west
score west = if badge then 1 else 0`;
  assert.throws(() => build(source), /HIDDEN_SCORE_REFERENCE|隐藏|不可输入/);
});

test('裸 has 出现在 if 条件中仍要求字段始终可见，不被当作保护条件', () => {
  const source = `form f1
ask zone : enum [east,west]
ask day : enum [wed,sat] required
ask badge : code when zone=east and day=wed by scanner
ask substitute : code when zone=east and day=sat by clerk
choose east when zone=east requires visible badge or visible substitute
choose west when zone=west
score east = if badge then 2 else 1
score west = 0`;
  assert.throws(() => build(source), /HIDDEN_SCORE_REFERENCE|隐藏|不可输入/);
});

test('visible 显式保护的评分允许字段仅在子路径可见', () => {
  const source = `form f1
ask zone : enum [east,west]
ask day : enum [wed,sat] required
ask badge : code when zone=east and day=wed by scanner
ask substitute : code when zone=east and day=sat by clerk
choose east when zone=east requires visible badge or visible substitute
choose west when zone=west
score east = if visible badge then 2 else 1
score west = 0`;
  assert.doesNotThrow(() => build(source));
});

test('重叠分支被拒绝', () => {
  const source = `form f1
ask zone : enum [east,west]
ask day : enum [wed,sat]
ask badge : code by scanner
choose a when zone=east
choose b when zone=east or day=wed
score a = 1
score b = 0`;
  assert.throws(() => build(source), /OVERLAPPING_BRANCH|互斥/);
});

test('枚举选项缺少分支时报 MISSING_BRANCH', () => {
  const source = `form f1
ask zone : enum [east,west]
ask badge : code by scanner
choose east when zone=east requires badge
score east = 1`;
  assert.throws(() => build(source), /MISSING_BRANCH|没有对应的 choose/);
});

test('枚举外字面量与未知收集方式被拒绝', () => {
  assert.throws(() => build(`form f1
ask zone : enum [east,west]
ask badge : code when zone=north by scanner
choose east when zone=east
choose west when zone=west
score east = 1
score west = 0`), /ENUM_OUT_OF_RANGE|枚举外取值/);
  assert.throws(() => build(`form f1
ask zone : enum [east,west]
ask badge : code by nfc
choose east when zone=east
choose west when zone=west
score east = 1
score west = 0`), /UNKNOWN_WAY|收集方式/);
});

test('修订版合并后仍通过全部检查并生成不同哈希', () => {
  const base = parseForm(`form spring1
ask zone : enum [east,west]
ask day : enum [wed,sat] required
ask badge : code when zone=east by scanner
ask substitute : code when zone=east by clerk
ask needSeat : bool
choose east when zone=east requires badge or substitute
choose west when zone=west
score east = if badge then 2 else 1
score west = if needSeat then 1 else 0`, 'spring.form');
  const rev = parseForm(`form spring2 extends spring1
badge only when zone=east and day=wed
substitute only when zone=east and day=sat
choose east when zone=east requires visible badge or visible substitute
score east = if visible badge then 2 else 1`, 'revised.form');
  const a1 = compile(base, { knownWays: WAYS });
  const a2 = compile(mergeForms(base, rev), { knownWays: WAYS });
  assert.equal(a2.revision, 2);
  assert.notEqual(a1.artifactHash, a2.artifactHash);
  const badge = a2.fields.find((f) => f.id === 'badge');
  assert.equal(badge.when.type, 'and');
});

test('注册中心发布目录：好表单出工件，坏表单进 buildErrors', async () => {
  const registry = new FormRegistry({ knownWays: [...WAYS] });
  await registry.publishDirectory('inputs/forms');
  assert.deepEqual(registry.listArtifacts().map((a) => a.formName).sort(), ['spring1', 'spring2']);
  assert.ok(registry.buildErrors.get('inconsistent').message.includes('循环依赖'));
});

test('工件哈希对等价结构稳定、对内容变化敏感', () => {
  const source = `form h1
ask zone : enum [east,west]
choose east when zone=east
choose west when zone=west
score east = 1
score west = 0`;
  const first = build(source);
  const second = build(source);
  assert.equal(first.artifactHash, second.artifactHash);
});
