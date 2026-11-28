import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FormRegistry } from '../src/compiler/registry.mjs';
import { runScenario } from '../src/engine/runner.mjs';
import { SubmissionLedger } from '../src/engine/ledger.mjs';

async function setup(requestFile = 'inputs/requests.full.json') {
  // import.meta.url 位于 /workspace/test/，上一级即项目根。
  const projectRoot = new URL('../', import.meta.url);
  const request = JSON.parse(await readFile(fileURLToPath(new URL(requestFile, projectRoot))));
  const registry = new FormRegistry({
    knownWays: [...new Set(Object.values(request.hosts).flatMap((h) => h.ways))],
  });
  await registry.publishDirectory(fileURLToPath(new URL('inputs/forms/', projectRoot)));
  return { request, registry };
}

test('联调全流程：拒绝、切换入口、提交、阻塞、追溯', async () => {
  const { request, registry } = await setup();
  const { trace, ledger } = runScenario({
    registry,
    hosts: request.hosts,
    drafts: request.drafts,
    episodes: request.episodes,
    history: request.history,
  });

  const rejected = trace.find((t) => t.kind === 'enter-rejected');
  assert.equal(rejected.episode[4], 'clerk');
  assert.deepEqual(rejected.switchTo, ['desk']);

  const accepted = trace.find((t) => t.kind === 'enter-accepted');
  assert.equal(accepted.hostId, 'desk');

  const ok = trace.filter((t) => t.kind === 'submit-ok');
  const byId = Object.fromEntries(ok.map((t) => [t.episode[1], t.record]));
  assert.equal(byId.A.score, 1); // 隐藏的旧 badge 不加分
  assert.equal(byId.A.hostId, 'desk');
  assert.equal(byId.B.score, 2);
  assert.equal(byId.B.hostId, 'self'); // 同一证据两端口等价

  const blocked = trace.find((t) => t.kind === 'submit-blocked');
  assert.equal(blocked.episode[1], 'P');
  assert.ok(blocked.decision.missing.some((m) => m.fieldId === 'day'));

  // 追溯：从处置结果能回到路径与有效证据
  const recordA = ledger.lookup('A');
  assert.equal(recordA.artifactHash, registry.getArtifact('spring2').artifactHash);
  assert.equal(recordA.branch, 'east');
  assert.deepEqual(recordA.evidence.map((e) => e.fieldId).sort(),
    ['day', 'needSeat', 'substitute', 'zone']);
  assert.ok(!recordA.evidence.some((e) => e.fieldId === 'badge'));
});

test('历史提交按旧版依据固化，不被新规则改判', async () => {
  const { request, registry } = await setup();
  const ledger = new SubmissionLedger();
  const record = ledger.ingestHistorical(request.history[0], registry, request.hosts);
  assert.equal(record.revision, 1);
  assert.equal(record.score, 2); // 保留当时声明分数
  assert.equal(record.artifactHash, registry.getArtifact('spring', 1).artifactHash);
  assert.ok(record.historical);
});

test('原 requests.json 脚本仍可复现：A 在接待端补齐证据后成功提交', async () => {
  const { request, registry } = await setup('inputs/requests.json');
  const { trace, ledger } = runScenario({
    registry,
    hosts: request.hosts,
    drafts: request.drafts,
    episodes: request.episodes,
    history: request.history,
  });
  const ok = trace.find((t) => t.kind === 'submit-ok');
  assert.equal(ok.episode[1], 'A');
  assert.equal(ok.record.score, 1); // 隐藏的旧 badge 不加分
  assert.equal(ok.record.hostId, 'desk');
  const record = ledger.lookup('A');
  assert.ok(!record.evidence.some((e) => e.fieldId === 'badge'));
});

test('台账记录包含可校验哈希且冻结不可变', async () => {
  const { request, registry } = await setup();
  const { ledger } = runScenario({
    registry,
    hosts: request.hosts,
    drafts: request.drafts,
    episodes: request.episodes,
    history: request.history,
  });
  const record = ledger.lookup('B');
  assert.match(record.recordHash, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(record));
});
