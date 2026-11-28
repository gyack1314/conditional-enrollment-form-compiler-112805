import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FormRegistry } from '../src/compiler/registry.mjs';
import { parseForm } from '../src/dsl/parser.mjs';
import { compile } from '../src/compiler/compiler.mjs';
import {
  canSubmit,
  effectiveAnswer,
  evaluateScore,
  fieldStates,
  nextSteps,
  planAlternatives,
} from '../src/engine/evaluate.mjs';
import { migrateDraft } from '../src/engine/migrate.mjs';

function buildSync(source) {
  return compile(parseForm(source, 't.form'), { knownWays: new Set(['scanner', 'clerk']) });
}

const HOSTS = {
  desk: { forms: ['enum', 'bool', 'code'], ways: ['scanner', 'clerk'] },
  self: { forms: ['enum', 'bool', 'code'], ways: ['scanner'] },
};

async function registry() {
  const r = new FormRegistry({ knownWays: ['scanner', 'clerk'] });
  await r.publishDirectory('inputs/forms');
  return r;
}

test('三种字段状态：还没填、已失效、当前不能问', async () => {
  const r = await registry();
  const artifact = r.getArtifact('spring2');
  const answers = {
    zone: 'east',
    day: 'sat',
    badge: { value: 'B3', way: 'scanner', stale: true }, // 守卫不再成立
    needSeat: true,
  };
  const states = fieldStates(artifact, answers, HOSTS.desk);
  assert.equal(states.get('day'), 'ready');
  assert.equal(states.get('badge'), 'hidden-stale');
  assert.equal(states.get('substitute'), 'empty');
  // west 路径下的 east 专属问题是 blocked 而非 stale
  const west = fieldStates(artifact, { zone: 'west', day: 'wed' }, HOSTS.desk);
  assert.equal(west.get('badge'), 'blocked');
  assert.equal(west.get('substitute'), 'blocked');
});

test('屏幕上不显示的旧答案不影响评分，也不阻塞提交', async () => {
  const r = await registry();
  const artifact = r.getArtifact('spring2');
  const answers = {
    zone: 'east',
    day: 'sat',
    badge: { value: 'B3', way: 'scanner', stale: true },
    substitute: { value: 'C-1', way: 'clerk' },
    needSeat: true,
  };
  const score = evaluateScore(artifact, answers, HOSTS.desk);
  assert.equal(score.score, 1); // 不是 2：隐藏 badge 不能加分
  const decision = canSubmit(artifact, answers, HOSTS.desk);
  assert.equal(decision.submittable, true);
  assert.deepEqual(decision.hiddenStale.map((x) => x.fieldId), ['badge']);
});

test('同一份充分证据在接待端与自助端得到相同结果', async () => {
  const r = await registry();
  const artifact = r.getArtifact('spring2');
  const answers = {
    zone: 'east',
    day: 'wed',
    badge: { value: 'B4', way: 'scanner' },
    needSeat: false,
  };
  const desk = canSubmit(artifact, answers, HOSTS.desk);
  const self = canSubmit(artifact, answers, HOSTS.self);
  assert.equal(desk.submittable, true);
  assert.equal(self.submittable, true);
  assert.equal(desk.score, self.score);
  assert.equal(evaluateScore(artifact, answers, HOSTS.desk).score,
    evaluateScore(artifact, answers, HOSTS.self).score);
});

test('自助端无法核验 clerk 代录证据，建议切换接待端或改选', async () => {
  const r = await registry();
  const artifact = r.getArtifact('spring2');
  const answers = { zone: 'east', day: 'sat', needSeat: false, substitute: { value: 'C-2', way: 'clerk' } };
  const states = fieldStates(artifact, answers, HOSTS.self);
  assert.equal(states.get('substitute'), 'unsupported');
  const steps = nextSteps(artifact, answers, HOSTS, 'self');
  const sub = steps.find((s) => s.fieldId === 'substitute');
  assert.deepEqual(sub.switchTo, ['desk']);
  const plans = planAlternatives(artifact, answers, HOSTS, 'self');
  assert.ok(plans.some((p) => p.change.fieldId === 'zone' && p.change.to === 'west'));
});

test('接待端代录方式不匹配字段声明时答案无效', async () => {
  const r = await registry();
  const artifact = r.getArtifact('spring2');
  // badge 声明 by scanner，用 clerk 录入不能作为有效答案
  const answers = { zone: 'east', day: 'wed', badge: { value: 'X', way: 'clerk' }, needSeat: false };
  assert.equal(effectiveAnswer({ artifact, answers, host: HOSTS.desk }, 'badge'), null);
  const decision = canSubmit(artifact, answers, HOSTS.desk);
  assert.equal(decision.submittable, false);
});

test('续填：前置条件变化的证据标 stale 并重开，无关字段保留', async () => {
  const r = await registry();
  const artifact = r.getArtifact('spring2');
  const migration = migrateDraft(artifact, {
    id: 'A', revision: 1, zone: 'east', day: 'sat',
    badge: { value: 'B3', way: 'scanner' }, needSeat: true,
  });
  assert.deepEqual(migration.retained.sort(), ['day', 'needSeat', 'zone']);
  assert.equal(migration.stale[0].fieldId, 'badge');
  assert.ok(migration.reopened.some((x) => x.fieldId === 'badge'));
  assert.ok(migration.reopened.some((x) => x.fieldId === 'substitute'));
  // 迁移后可直接在接待端补齐 substitute 并提交
  migration.answers.substitute = { value: 'C-1', way: 'clerk' };
  assert.equal(canSubmit(artifact, migration.answers, HOSTS.desk).submittable, true);
});

test('续填保真：收集方式与字段声明冲突时必须重采', async () => {
  const r = await registry();
  const artifact = r.getArtifact('spring2');
  const migration = migrateDraft(artifact, {
    id: 'X', revision: 1, zone: 'east', day: 'wed',
    badge: { value: 'B4', way: 'clerk' }, needSeat: false,
  }, { host: HOSTS.desk });
  assert.ok(migration.stale.some((x) => x.fieldId === 'badge' && x.reason === 'way-changed'));
});

test('required 字段在可问但未填时阻止提交并给出下一步', async () => {
  const r = await registry();
  const artifact = r.getArtifact('spring2');
  const decision = canSubmit(artifact, { zone: 'west', needSeat: true }, HOSTS.desk);
  assert.equal(decision.submittable, false);
  assert.ok(decision.missing.some((m) => m.fieldId === 'day'));
});

test('west 分支评分只依赖可见字段', async () => {
  const r = await registry();
  const artifact = r.getArtifact('spring2');
  const score = evaluateScore(artifact, { zone: 'west', day: 'sat', needSeat: true }, HOSTS.desk);
  assert.equal(score.branch, 'west');
  assert.equal(score.score, 1);
});

test('算术评分与枚举越界答案的失效处理', () => {
  const source = `form calc1
ask zone : enum [east,west]
ask code1 : code when zone=east by scanner
choose east when zone=east requires visible code1
choose west when zone=west
score east = (if visible code1 then 2 else 0) + 1
score west = 0`;
  const artifact = buildSync(source);
  const host = { forms: ['enum', 'bool', 'code'], ways: ['scanner', 'clerk'] };
  assert.equal(evaluateScore(artifact, { zone: 'east', code1: { value: 'X', way: 'scanner' } }, host).score, 3);
  const states = fieldStates(artifact, { zone: 'north', code1: { value: 'X', way: 'scanner' } }, host);
  assert.equal(states.get('zone'), 'stale');
  assert.equal(states.get('code1'), 'hidden-stale');
});
