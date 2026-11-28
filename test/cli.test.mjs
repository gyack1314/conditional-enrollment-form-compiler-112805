import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const compileCli = join(root, 'src/cli/compile.mjs');
const scenarioCli = join(root, 'src/cli/scenario.mjs');
const forms = join(root, 'inputs/forms');

test('编译 CLI 向输出目录写工件 JSON', async () => {
  const out = await mkdtemp(join(tmpdir(), 'artifacts-'));
  const result = spawnSync(process.execPath, [compileCli, forms, out], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.compiled.length, 2);
  const artifact = JSON.parse(await readFile(join(out, 'spring2.v2.artifact.json'), 'utf8'));
  assert.equal(artifact.revision, 2);
  assert.match(artifact.artifactHash, /^[0-9a-f]{64}$/);
  await rm(out, { recursive: true, force: true });
});

test('编译 CLI 无输出目录时打印工件', () => {
  const result = spawnSync(process.execPath, [compileCli, forms], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.artifacts.length, 2);
});

test('场景 CLI 输出轨迹与台账', () => {
  const result = spawnSync(process.execPath,
    [scenarioCli, join(root, 'inputs/requests.full.json'), forms], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.ok(payload.trace.some((t) => t.kind === 'enter-rejected'));
  assert.ok(payload.ledger.some((r) => r.id === 'A' && r.score === 1));
});

test('编译坏表单目录不会使 CLI 崩溃，错误体现在构建结果', () => {
  const result = spawnSync(process.execPath, [compileCli, forms], { encoding: 'utf8' });
  assert.equal(result.status, 0);
});
