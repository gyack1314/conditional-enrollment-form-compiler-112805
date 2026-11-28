#!/usr/bin/env node
// 编译入口：node src/cli/compile.mjs <表单目录> [输出目录]
// 不提供输出目录时把工件 JSON 打印到标准输出。
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { FormRegistry } from '../compiler/registry.mjs';

async function main() {
  const [formDir, outDir] = process.argv.slice(2);
  if (!formDir) {
    console.error('用法：node src/cli/compile.mjs <表单目录> [输出目录]');
    process.exit(2);
  }
  const registry = new FormRegistry();
  await registry.publishDirectory(resolve(formDir));
  const artifacts = registry.listArtifacts();
  if (outDir) {
    await mkdir(resolve(outDir), { recursive: true });
    for (const meta of artifacts) {
      const artifact = registry.getArtifact(meta.formName);
      const file = join(resolve(outDir), `${meta.formName}.v${meta.revision}.artifact.json`);
      await writeFile(file, JSON.stringify(artifact, null, 2) + '\n', 'utf8');
    }
    console.log(JSON.stringify({ compiled: artifacts, outDir: resolve(outDir) }, null, 2));
  } else {
    const full = artifacts.map((m) => registry.getArtifact(m.formName));
    console.log(JSON.stringify({ artifacts: full }, null, 2));
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
