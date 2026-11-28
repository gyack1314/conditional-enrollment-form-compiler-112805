// 把修订版 AST 合并到基础版 AST 上：
// - only when 收窄同名字段的适用条件
// - choose / score 同 id 整体替换
// - 新增字段与分支直接追加
import { CompileError } from './errors.mjs';

export function mergeForms(baseAst, revisionAst) {
  const merged = {
    file: revisionAst.file,
    name: revisionAst.name,
    extends: revisionAst.extends,
    fields: baseAst.fields.map((field) => ({ ...field, when: field.when })),
    only: [],
    branches: baseAst.branches.map((b) => ({ ...b })),
    scores: baseAst.scores.map((s) => ({ ...s })),
  };
  const fieldIndex = new Map(merged.fields.map((field, i) => [field.id, i]));
  const branchIndex = new Map(merged.branches.map((b, i) => [b.id, i]));
  const scoreIndex = new Map(merged.scores.map((s, i) => [s.id, i]));

  for (const only of revisionAst.only) {
    const index = fieldIndex.get(only.id);
    if (index === undefined) {
      throw new CompileError(`only when 修订引用了基础表单中不存在的问题 ${only.id}`, {
        file: revisionAst.file, line: only.line, code: 'UNKNOWN_REFERENCE',
      });
    }
    const current = merged.fields[index];
    merged.fields[index] = {
      ...current,
      when: { type: 'and', left: current.when, right: only.expr },
      revisedAt: only.line,
    };
  }

  for (const field of revisionAst.fields) {
    if (fieldIndex.has(field.id)) {
      throw new CompileError(`问题 ${field.id} 已在基础表单中声明，修订只能用 only when 收窄条件`, {
        file: revisionAst.file, line: field.line, code: 'DUPLICATE_FIELD',
      });
    }
    merged.fields.push({ ...field });
    fieldIndex.set(field.id, merged.fields.length - 1);
  }

  for (const branch of revisionAst.branches) {
    const index = branchIndex.get(branch.id);
    if (index === undefined) {
      merged.branches.push({ ...branch });
      branchIndex.set(branch.id, merged.branches.length - 1);
    } else {
      merged.branches[index] = { ...branch };
    }
  }

  for (const score of revisionAst.scores) {
    const index = scoreIndex.get(score.id);
    if (index === undefined) {
      merged.scores.push({ ...score });
      scoreIndex.set(score.id, merged.scores.length - 1);
    } else {
      merged.scores[index] = { ...score };
    }
  }
  return merged;
}

// spring1 -> 1，无尾号 -> 1
export function revisionOf(formName) {
  const match = /(\d+)$/.exec(formName);
  return match ? Number(match[1]) : 1;
}
