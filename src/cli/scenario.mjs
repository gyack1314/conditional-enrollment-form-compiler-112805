#!/usr/bin/env node
// 联调入口：node src/cli/scenario.mjs [请求文件] [表单目录]
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FormRegistry } from '../compiler/registry.mjs';
import { runScenario } from '../engine/runner.mjs';

async function main() {
  const [requestArg, formArg] = process.argv.slice(2);
  const root = new URL('../../', import.meta.url);
  const requestFile = resolve(requestArg ?? fileURLToPath(new URL('inputs/requests.json', root)));
  const formDir = resolve(formArg ?? fileURLToPath(new URL('inputs/forms', root)));

  const request = JSON.parse(await readFile(requestFile, 'utf8'));
  const knownWays = new Set(Object.values(request.hosts).flatMap((h) => h.ways));
  const registry = new FormRegistry({ knownWays: [...knownWays] });
  await registry.publishDirectory(formDir);

  const { trace, ledger } = runScenario({
    registry,
    hosts: request.hosts,
    drafts: request.drafts,
    episodes: request.episodes,
    history: request.history,
  });

  console.log(JSON.stringify({
    published: registry.listArtifacts(),
    trace,
    ledger: [...ledger.records.keys()].map((id) => ledger.explain(id)),
  }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
