// 语义编译器：在生成工件前完成全部静态检查。
//
// 检查项对应需求：
//  1. 路径引用的答案必须在该路径已可输入且可用（reachability）
//  2. 字段守卫之间的循环依赖直接拒绝，不靠样本碰巧为空掩盖
//  3. 隐藏字段不能参与 requires/score（visible 约束）
//  4. 分支条件两两互斥，且当条件为同一枚举的等值匹配时覆盖全部选项
//  5. 多个入口（host）按输入语义核对声明的收集方式
import { createHash } from 'node:crypto';
import { CompileError } from '../dsl/errors.mjs';
import { covers, guardsCompatible, satisfiable, toDNF } from '../dsl/logic.mjs';
import { revisionOf } from '../dsl/merge.mjs';

export function compile(ast, { knownWays = null } = {}) {
  const ctx = new CompileContext(ast, knownWays);
  ctx.run();
  return ctx.artifact;
}

class CompileContext {
  constructor(ast, knownWays) {
    this.ast = ast;
    this.knownWays = knownWays;
    this.file = ast.file;
    this.fields = new Map();
    this.fieldOrder = [];
    for (const field of ast.fields) {
      if (this.fields.has(field.id)) {
        throw new CompileError(`问题标识 ${field.id} 重复声明`, { file: this.file, line: field.line, code: 'DUPLICATE_FIELD' });
      }
      this.fields.set(field.id, field);
      this.fieldOrder.push(field.id);
    }
    this.branchIds = new Set(ast.branches.map((b) => b.id));
    this.scoreIds = new Set(ast.scores.map((s) => s.id));
  }

  err(line, message, code = 'COMPILE_ERROR') {
    throw new CompileError(message, { file: this.file, line, code });
  }

  catalog() {
    const catalog = new Map();
    for (const [id, field] of this.fields) {
      catalog.set(id, { type: field.type, options: field.options });
    }
    return catalog;
  }

  run() {
    this.checkReferencesExist();
    this.checkEnumLiterals();
    this.checkDeclaredWays();
    this.checkGuardCycles();
    this.checkReachability();
    this.checkBranches();
    this.checkScores();
    this.artifact = this.buildArtifact();
  }

  // ---- 1. 所有引用都必须指向已声明问题 ----
  checkReferencesExist() {
    const walk = (expr, line, owner) => {
      if (!expr) return;
      switch (expr.type) {
        case 'lit':
        case 'num':
          return;
        case 'has':
        case 'visible':
        case 'cmp':
          if (!this.fields.has(expr.id)) {
            this.err(line, `${owner} 引用了未声明的问题 ${expr.id}`, 'UNKNOWN_REFERENCE');
          }
          return;
        case 'not':
          walk(expr.operand, line, owner);
          return;
        case 'and':
        case 'or':
          walk(expr.left, line, owner);
          walk(expr.right, line, owner);
          return;
        case 'if':
          walk(expr.cond, line, owner);
          walk(expr.then, line, owner);
          walk(expr.else, line, owner);
          return;
        case 'arith':
          walk(expr.left, line, owner);
          walk(expr.right, line, owner);
          return;
        case 'neg':
          walk(expr.operand, line, owner);
          return;
        default:
          this.err(line, `${owner} 含未知表达式类型 ${expr.type}`);
      }
    };
    for (const field of this.ast.fields) walk(field.when, field.line, `问题 ${field.id} 的适用条件`);
    for (const branch of this.ast.branches) {
      walk(branch.when, branch.line, `分支 ${branch.id} 的条件`);
      if (branch.requires) walk(branch.requires, branch.line, `分支 ${branch.id} 的证据要求`);
    }
    for (const score of this.ast.scores) walk(score.expr, score.line, `分支 ${score.id} 的评分`);
  }

  // ---- 2. 枚举比较的字面量必须在被引用字段的选项内 ----
  checkEnumLiterals() {
    const checkExpr = (expr, line, owner) => {
      for (const ref of collectCmpRefs(expr)) {
        const target = this.fields.get(ref.id);
        if (target?.options && !target.options.includes(ref.value)) {
          this.err(line, `${owner} 使用了 ${ref.id} 的枚举外取值 ${String(ref.value)}`, 'ENUM_OUT_OF_RANGE');
        }
      }
    };
    for (const field of this.ast.fields) checkExpr(field.when, field.line, `问题 ${field.id} 的适用条件`);
    for (const branch of this.ast.branches) checkExpr(branch.when, branch.line, `分支 ${branch.id} 的条件`);
    for (const branch of this.ast.branches) {
      if (branch.requires) checkExpr(branch.requires, branch.line, `分支 ${branch.id} 的证据要求`);
    }
  }

  // ---- 3. 声明的收集方式必须是至少一个入口支持的已知方式 ----
  checkDeclaredWays() {
    if (!this.knownWays) return;
    for (const field of this.ast.fields) {
      if (field.way && !this.knownWays.has(field.way)) {
        this.err(field.line, `问题 ${field.id} 声明的收集方式 ${field.way} 不被任何入口支持`, 'UNKNOWN_WAY');
      }
      if (field.type === 'code' && !field.way) {
        this.err(field.line, `code 类问题 ${field.id} 必须用 by 声明收集方式`, 'MISSING_WAY');
      }
    }
  }

  // ---- 4. 守卫依赖图的循环检测 ----
  checkGuardCycles() {
    const graph = new Map();
    for (const field of this.ast.fields) {
      graph.set(field.id, new Set(collectRefs(field.when)));
    }
    const state = new Map(); // 0=未访问 1=栈中 2=完成
    const stack = [];
    const visit = (id) => {
      const mark = state.get(id) ?? 0;
      if (mark === 1) {
        const cycle = [...stack.slice(stack.indexOf(id)), id].join(' -> ');
        const field = this.fields.get(id);
        this.err(field.line, `问题适用条件存在循环依赖：${cycle}`, 'CIRCULAR_DEPENDENCY');
      }
      if (mark === 2) return;
      state.set(id, 1);
      stack.push(id);
      for (const dep of graph.get(id) ?? []) {
        if (this.fields.has(dep)) visit(dep);
      }
      stack.pop();
      state.set(id, 2);
    };
    for (const id of this.fieldOrder) visit(id);
  }

  // ---- 5. 路径可达性：被引用答案必须在引用点可输入且可用 ----
  checkReachability() {
    const catalog = this.catalog();
    const guardOf = (id) => this.fields.get(id).when;

    // 5a. 字段守卫：每条可行路径上，引用的问题必须存在（条件引用不要求可见，因为条件本身决定可见性）
    for (const field of this.ast.fields) {
      const refs = collectRefs(field.when);
      for (const refId of refs) {
        const target = this.fields.get(refId);
        if (!target) continue; // 已在引用检查中报错
        if (!covers(field.when, target.when, catalog)) {
          this.err(field.line,
            `问题 ${field.id} 的适用条件引用了 ${refId}，但存在 ${refId} 尚不可输入的路径`, 'UNREACHABLE_REFERENCE');
        }
      }
    }

    // 5b. 分支条件引用：同 5a 的可达性要求
    for (const branch of this.ast.branches) {
      for (const refId of collectRefs(branch.when)) {
        if (!this.fields.has(refId)) continue;
        if (!covers(branch.when, guardOf(refId), catalog)) {
          this.err(branch.line,
            `分支 ${branch.id} 的条件引用了 ${refId}，但存在 ${refId} 尚不可输入的路径`, 'UNREACHABLE_REFERENCE');
        }
      }
    }

    // 5c. requires：每个析取支内引用的证据，都必须存在一条同时满足
    // “分支条件 ∧ 证据支条件 ∧ 问题适用守卫”的可行路径（即在该路径上可被问到）。
    for (const branch of this.ast.branches) {
      if (!branch.requires) continue;
      const disjuncts = toDNF(branch.requires).filter((c) => satisfiable(c, catalog));
      if (!disjuncts.length) {
        this.err(branch.line, `分支 ${branch.id} 的证据要求不可满足`, 'UNSATISFIABLE_REQUIREMENT');
      }
      for (const conjunct of disjuncts) {
        for (const lit of conjunct) {
          const target = this.fields.get(lit.id);
          if (!target) continue;
          const path = [...toDNF(branch.when).flat(), ...conjunct];
          const feasible = toDNF(target.when)
            .some((guardConjunct) => satisfiable([...path, ...guardConjunct], catalog));
          if (!feasible) {
            this.err(branch.line,
              `分支 ${branch.id} 的证据要求引用了 ${lit.id}，但该问题在对应路径上隐藏或不可输入`, 'HIDDEN_EVIDENCE');
          }
        }
      }
    }

    // 5d. score：隐藏答案不得影响评分。
    // - 裸 has/cmp 引用：字段必须在作用域的每条可行路径上都可见（无条件读取）
    // - 被 if 条件中的 visible/has 保护的引用：只需在“作用域 ∧ 保护条件”路径上可见
    for (const score of this.ast.scores) {
      const branch = this.ast.branches.find((b) => b.id === score.id);
      const scopeGuard = branch ? branch.when : { type: 'lit', value: true };
      this.checkScoreExpr(score.expr, scopeGuard, score.line, score.id, catalog, new Set());
    }
  }

  checkScoreExpr(expr, scopeGuard, line, branchId, catalog, guardedIds) {
    if (!expr) return;
    if (expr.type === 'if') {
      // 显式存在性/可见性测试（visible x、x.present）保护 then 分支中的同名字段；
      // 裸 has 或 cmp 不提供保护——它们仍要求字段在作用域上始终可见。
      const protecting = new Set(
        collectAllRefs(expr.cond)
          .filter((r) => r.kind === 'visible' || r.kind === 'has')
          .map((r) => r.id),
      );
      const thenGuarded = new Set([...guardedIds, ...protecting]);
      // 条件自身的引用按当前保护集合检查
      this.checkScoreRefs(expr.cond, scopeGuard, line, branchId, catalog, guardedIds);
      const thenGuard = { type: 'and', left: scopeGuard, right: expr.cond };
      const elseGuard = { type: 'and', left: scopeGuard, right: { type: 'not', operand: expr.cond } };
      this.checkScoreExpr(expr.then, thenGuard, line, branchId, catalog, thenGuarded);
      this.checkScoreExpr(expr.else, elseGuard, line, branchId, catalog, guardedIds);
      return;
    }
    if (expr.type === 'arith') {
      this.checkScoreExpr(expr.left, scopeGuard, line, branchId, catalog, guardedIds);
      this.checkScoreExpr(expr.right, scopeGuard, line, branchId, catalog, guardedIds);
      return;
    }
    if (expr.type === 'neg') {
      this.checkScoreExpr(expr.operand, scopeGuard, line, branchId, catalog, guardedIds);
      return;
    }
    this.checkScoreRefs(expr, scopeGuard, line, branchId, catalog, guardedIds);
  }

  checkScoreRefs(expr, scopeGuard, line, branchId, catalog, guardedIds) {
    for (const ref of collectAllRefs(expr)) {
      const target = this.fields.get(ref.id);
      if (!target) continue;
      // 仅 visible 显式测试或外层 if 已保护的字段按可行性检查；
      // 裸 has（badge）与 cmp 都要求字段在作用域上始终可见。
      if (guardedIds.has(ref.id) || ref.kind === 'visible') {
        const feasible = toDNF(scopeGuard)
          .filter((c) => satisfiable(c, catalog))
          .some((path) => toDNF(target.when).some((g) => satisfiable([...path, ...g], catalog)));
        if (!feasible) {
          this.err(line, `分支 ${branchId} 的评分引用了 ${ref.id}，但该问题在此路径上不可输入`,
            'HIDDEN_SCORE_REFERENCE');
        }
      } else {
        if (!covers(scopeGuard, target.when, catalog)) {
          this.err(line,
            `分支 ${branchId} 的评分引用了 ${ref.id}，但该问题在此分支上可能隐藏；隐藏答案不得影响评分`,
            'HIDDEN_SCORE_REFERENCE');
        }
      }
    }
  }

  // ---- 6. 分支互斥与枚举覆盖 ----
  checkBranches() {
    const catalog = this.catalog();
    const branches = this.ast.branches;
    for (let i = 0; i < branches.length; i += 1) {
      for (let j = i + 1; j < branches.length; j += 1) {
        if (guardsCompatible(branches[i].when, branches[j].when, catalog)) {
          this.err(branches[j].line,
            `分支 ${branches[j].id} 与 ${branches[i].id} 的条件可以同时成立，分支必须互斥`, 'OVERLAPPING_BRANCH');
        }
      }
    }
    // 若所有分支守卫都是同一枚举字段的等值匹配，检查选项全覆盖
    const equalityRefs = branches.map((b) => singleEnumEquality(b.when));
    if (branches.length && equalityRefs.every((r) => r && r.id === equalityRefs[0].id)) {
      const fieldId = equalityRefs[0].id;
      const field = this.fields.get(fieldId);
      const covered = new Set(equalityRefs.map((r) => r.value));
      for (const option of field.options ?? []) {
        if (!covered.has(option)) {
          this.err(field.line, `枚举问题 ${fieldId} 的选项 ${option} 没有对应的 choose 分支`, 'MISSING_BRANCH');
        }
      }
    }
  }

  // ---- 7. 评分分支必须有对应 choose ----
  checkScores() {
    for (const score of this.ast.scores) {
      if (!this.branchIds.has(score.id)) {
        this.err(score.line, `评分 ${score.id} 没有对应的 choose 分支`, 'ORPHAN_SCORE');
      }
    }
    // 分支条件本身必须可满足
    const catalog = this.catalog();
    for (const branch of this.ast.branches) {
      if (!toDNF(branch.when).some((c) => satisfiable(c, catalog))) {
        this.err(branch.line, `分支 ${branch.id} 的条件不可满足`, 'UNSATISFIABLE_BRANCH');
      }
    }
  }

  buildArtifact() {
    const fields = this.ast.fields.map((field) => ({
      id: field.id,
      type: field.type,
      options: field.options ? [...field.options] : null,
      required: field.required,
      way: field.way,
      when: field.when,
      line: field.line,
    }));
    const payload = {
      schema: 'community-enrollment/1',
      formName: this.ast.name,
      revision: revisionOf(this.ast.name),
      fields,
      branches: this.ast.branches.map((b) => ({
        id: b.id, when: b.when, requires: b.requires, line: b.line,
      })),
      scores: this.ast.scores.map((s) => ({ id: s.id, expr: s.expr, line: s.line })),
    };
    const canonical = canonicalJSON(payload);
    const hash = createHash('sha256').update(canonical).digest('hex');
    return { ...payload, artifactHash: hash, canonical };
  }
}

export function canonicalJSON(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJSON(value[k])}`).join(',')}}`;
}

// ---- 表达式引用收集工具 ----
export function collectRefs(expr) {
  const ids = new Set();
  const walk = (node) => {
    if (!node) return;
    if (node.id) ids.add(node.id);
    for (const key of ['left', 'right', 'operand', 'cond', 'then', 'else']) {
      if (node[key]) walk(node[key]);
    }
  };
  walk(expr);
  return [...ids];
}

export function collectAllRefs(expr) {
  const refs = [];
  const walk = (node) => {
    if (!node) return;
    if (node.type === 'has' || node.type === 'visible' || node.type === 'cmp') {
      refs.push({ id: node.id, kind: node.type });
    }
    for (const key of ['left', 'right', 'operand', 'cond', 'then', 'else']) {
      if (node[key]) walk(node[key]);
    }
  };
  walk(expr);
  return refs;
}

function collectCmpRefs(expr) {
  const out = [];
  const walk = (node) => {
    if (!node) return;
    if (node.type === 'cmp') out.push(node);
    for (const key of ['left', 'right', 'operand', 'cond', 'then', 'else']) {
      if (node[key]) walk(node[key]);
    }
  };
  walk(expr);
  return out;
}

function singleEnumEquality(expr) {
  const dnf = toDNF(expr);
  if (dnf.length !== 1 || dnf[0].length !== 1) return null;
  const lit = dnf[0][0];
  if (lit.kind !== 'cmp' || lit.op !== '=') return null;
  return { id: lit.id, value: lit.value };
}
