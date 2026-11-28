// 表单窗口注册中心：发布新版本、按版本取工件，并保留全部历史版本用于追溯。
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { compile } from './compiler.mjs';
import { mergeForms, revisionOf } from '../dsl/merge.mjs';
import { parseForm } from '../dsl/parser.mjs';

export class FormRegistry {
  constructor({ knownWays = null } = {}) {
    this.knownWays = knownWays ? new Set(knownWays) : null;
    this.sources = new Map(); // formName -> ast
    this.artifacts = new Map(); // key `${formName}@${revision}` -> artifact
    this.latest = new Map(); // baseName -> artifact
    this.buildErrors = new Map(); // formName -> Error
  }

  publishSource(source, file = null) {
    const ast = parseForm(source, file);
    this.sources.set(ast.name, ast);
    return ast.name;
  }

  async publishDirectory(directory) {
    const entries = await readdir(directory);
    const names = [];
    for (const name of entries.filter((f) => f.endsWith('.form')).sort()) {
      const source = await readFile(join(directory, name), 'utf8');
      names.push(this.publishSource(source, name));
    }
    this.buildAll();
    return names;
  }

  buildAll() {
    const built = new Set();
    const build = (name) => {
      if (built.has(name)) return;
      const ast = this.sources.get(name);
      if (!ast) throw new Error(`表单 ${name} 尚未发布`);
      let effective = ast;
      if (ast.extends) {
        if (!this.sources.has(ast.extends)) {
          throw new Error(`表单 ${name} 继承的基础表单 ${ast.extends} 不存在`);
        }
        build(ast.extends);
        if (this.buildErrors.has(ast.extends)) {
          this.buildErrors.set(name, new Error(`基础表单 ${ast.extends} 编译失败，${name} 无法构建`));
          built.add(name);
          return;
        }
        effective = mergeForms(this.sources.get(ast.extends), ast);
      }
      try {
        const artifact = compile(effective, { knownWays: this.knownWays });
        this.artifacts.set(keyOf(artifact), artifact);
        const base = baseName(ast.name);
        const current = this.latest.get(base);
        if (!current || artifact.revision > current.revision) this.latest.set(base, artifact);
      } catch (error) {
        this.buildErrors.set(name, error);
      }
      built.add(name);
    };
    for (const name of this.sources.keys()) build(name);
  }

  requireArtifact(name) {
    const revision = revisionOf(name);
    const hit = this.artifacts.get(`${name}@${revision}`);
    if (hit) return hit;
    // 可能传入的是基础名
    const latest = this.latest.get(name);
    if (latest) return latest;
    throw new Error(`找不到表单工件 ${name}`);
  }

  getArtifact(formName, revision = null) {
    if (revision !== null) {
      const hit = [...this.artifacts.values()].find((a) => baseName(a.formName) === baseName(formName) && a.revision === revision);
      if (!hit) throw new Error(`找不到 ${formName} 的第 ${revision} 版工件`);
      return hit;
    }
    return this.requireArtifact(formName);
  }

  listArtifacts() {
    return [...this.artifacts.values()].map((a) => ({
      formName: a.formName,
      revision: a.revision,
      artifactHash: a.artifactHash,
    }));
  }
}

function keyOf(artifact) {
  return `${artifact.formName}@${artifact.revision}`;
}

function baseName(formName) {
  return formName.replace(/\d+$/, '');
}
