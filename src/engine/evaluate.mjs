// 运行时求值引擎。两个入口（接待/自助）共用同一份工件与同一段逻辑，
// 差异只在主机能力（支持的输入形式与收集方式），从而保证同状态同结果。

// 答案形态：普通值，或 { value, way } 证据对象。
export function normalizeAnswer(entry) {
  if (entry === undefined || entry === null) return null;
  if (typeof entry === 'object' && 'value' in entry) {
    return { value: entry.value, way: entry.way ?? null, stale: entry.stale === true };
  }
  return { value: entry, way: null, stale: false };
}

// 条件求值：所有答案访问都经过 visible 保护——不可见字段视为不存在。
export function evalCondition(expr, ctx) {
  if (!expr) return true;
  switch (expr.type) {
    case 'lit':
      return expr.value;
    case 'has': {
      const answer = effectiveAnswer(ctx, expr.id);
      return answer !== null && answer.value !== undefined && answer.value !== null && answer.value !== '';
    }
    case 'visible':
      return isVisible(ctx, expr.id) && present(ctx, expr.id);
    case 'cmp': {
      const answer = effectiveAnswer(ctx, expr.id);
      if (answer === null) return false;
      return expr.op === '=' ? answer.value === expr.value : answer.value !== expr.value;
    }
    case 'not':
      return !evalCondition(expr.operand, ctx);
    case 'and':
      return evalCondition(expr.left, ctx) && evalCondition(expr.right, ctx);
    case 'or':
      return evalCondition(expr.left, ctx) || evalCondition(expr.right, ctx);
    default:
      throw new Error(`未知条件类型 ${expr.type}`);
  }
}

export function isVisible(ctx, fieldId) {
  const field = ctx.artifact.fields.find((f) => f.id === fieldId);
  if (!field) return false;
  return evalCondition(field.when, ctx);
}

function present(ctx, fieldId) {
  const answer = effectiveAnswer(ctx, fieldId);
  return answer !== null && answer.value !== undefined && answer.value !== null && answer.value !== '';
}

// 有效答案：可见、未被标记失效、且收集方式被当前入口接受。
export function effectiveAnswer(ctx, fieldId) {
  const field = ctx.artifact.fields.find((f) => f.id === fieldId);
  if (!field) return null;
  if (!evalCondition(field.when, ctx)) return null;
  const raw = ctx.answers[fieldId];
  if (raw === undefined) return null;
  const answer = normalizeAnswer(raw);
  if (answer.stale) return null;
  if (ctx.host && !hostAccepts(ctx.host, field, answer)) return null;
  if (field.options && !field.options.includes(answer.value)) return null;
  return answer;
}

function hostAccepts(host, field, answer) {
  if (!host.forms.includes(field.type)) return false;
  // 仅当字段声明了固定收集方式，或答案自身带 way 时才校验方式；
  // 普通 enum/bool 答案没有收集方式概念。
  if (field.way) {
    if (answer.way !== field.way) return false;
    if (!host.ways.includes(field.way)) return false;
  } else if (answer.way) {
    if (!host.ways.includes(answer.way)) return false;
  }
  return true;
}

// ---- 字段状态：empty（还没填）/ stale（已失效）/ blocked（当前不能问）/
//      hidden-stale（屏幕上不显示的旧答案）/ unsupported / ready ----
export function fieldStates(artifact, answers, host = null) {
  const ctx = { artifact, answers, host };
  const out = new Map();
  for (const field of artifact.fields) {
    const visible = evalCondition(field.when, ctx);
    const raw = answers[field.id];
    const answer = raw === undefined ? null : normalizeAnswer(raw);
    if (!visible) {
      // 有旧答案但当前隐藏：保留草稿，不影响评分，也不阻塞提交。
      out.set(field.id, answer ? 'hidden-stale' : 'blocked');
      continue;
    }
    if (answer === null) {
      out.set(field.id, 'empty');
      continue;
    }
    if (answer.stale) {
      out.set(field.id, 'stale');
      continue;
    }
    if (host && !hostAccepts(host, field, answer)) {
      out.set(field.id, 'unsupported');
      continue;
    }
    if (field.options && !field.options.includes(answer.value)) {
      out.set(field.id, 'stale');
      continue;
    }
    out.set(field.id, 'ready');
  }
  return out;
}

export const STATE_GUIDANCE = {
  empty: '还没填：该问题当前可问，请补录答案。',
  stale: '已失效：旧答案在当前路径不再有效，须重新采集；值可保留在草稿但不参与评分。',
  blocked: '当前不能问：该问题在现有答案下不适用，改变上游选择后才会出现。',
  'hidden-stale': '旧答案已随路径变化隐藏：仅保留在草稿中，不参与评分也不阻塞提交；工作规则允许时可在新路径重新沿用。',
  unsupported: '当前入口无法核验：请切换到支持该输入形式/收集方式的入口，或改选其他路径。',
  ready: '已具备有效答案。',
};

// ---- 分支与证据 ----
export function activeBranch(artifact, answers, host = null) {
  const ctx = { artifact, answers, host };
  const matches = artifact.branches.filter((b) => evalCondition(b.when, ctx));
  if (matches.length > 1) {
    throw new Error(`分支条件不唯一：${matches.map((b) => b.id).join('、')}`);
  }
  return matches[0] ?? null;
}

export function missingEvidence(artifact, answers, host = null) {
  const ctx = { artifact, answers, host };
  const branch = activeBranch(artifact, answers, host);
  const missing = [];
  if (!branch) {
    // 没有分支命中：找一个决定分支的关键枚举问题作为下一步
    const driver = branchDriver(artifact);
    if (driver && !present(ctx, driver.id)) missing.push({ fieldId: driver.id, reason: 'branch-undetermined' });
    return missing;
  }
  if (branch.requires && !evalCondition(branch.requires, ctx)) {
    for (const ref of requiredEvidenceRefs(branch.requires)) {
      const answer = effectiveAnswer(ctx, ref.id);
      if (answer === null) missing.push({ fieldId: ref.id, reason: ref.kind === 'visible' ? 'visible-evidence' : 'evidence' });
    }
  }
  // required 字段在可问时必须填写
  for (const field of artifact.fields) {
    if (field.required && evalCondition(field.when, ctx) && effectiveAnswer(ctx, field.id) === null) {
      missing.push({ fieldId: field.id, reason: 'required' });
    }
  }
  return missing;
}

function requiredEvidenceRefs(expr) {
  const refs = [];
  const walk = (node) => {
    if (!node) return;
    if (node.type === 'has' || node.type === 'visible' || node.type === 'cmp') {
      refs.push({ id: node.id, kind: node.type });
    }
    for (const key of ['left', 'right', 'operand']) if (node[key]) walk(node[key]);
  };
  walk(expr);
  const uniq = new Map();
  for (const ref of refs) if (!uniq.has(ref.id)) uniq.set(ref.id, ref);
  return [...uniq.values()];
}

function branchDriver(artifact) {
  const first = artifact.branches[0];
  if (!first) return null;
  const cmp = findFirstCmp(first.when);
  return cmp ? artifact.fields.find((f) => f.id === cmp.id) : null;
}

function findFirstCmp(expr) {
  if (!expr) return null;
  if (expr.type === 'cmp') return expr;
  for (const key of ['left', 'right', 'operand', 'cond']) {
    const found = expr[key] && findFirstCmp(expr[key]);
    if (found) return found;
  }
  return null;
}

// ---- 评分 ----
export function evaluateScore(artifact, answers, host = null) {
  const ctx = { artifact, answers, host };
  const branch = activeBranch(artifact, answers, host);
  if (!branch) return { branch: null, score: null, reason: 'no-branch' };
  const scoreRule = artifact.scores.find((s) => s.id === branch.id);
  if (!scoreRule) return { branch: branch.id, score: 0, reason: 'no-score-rule' };
  const score = evalValue(scoreRule.expr, ctx);
  return { branch: branch.id, score, reason: 'ok' };
}

function evalValue(expr, ctx) {
  switch (expr.type) {
    case 'num':
      return expr.value;
    case 'has':
    case 'visible':
    case 'cmp':
      return evalCondition(expr, ctx) ? 1 : 0;
    case 'if':
      return evalCondition(expr.cond, ctx) ? evalValue(expr.then, ctx) : evalValue(expr.else, ctx);
    case 'arith': {
      const l = evalValue(expr.left, ctx);
      const r = evalValue(expr.right, ctx);
      return expr.op === '+' ? l + r : l - r;
    }
    case 'neg':
      return -evalValue(expr.operand, ctx);
    default:
      throw new Error(`未知评分表达式类型 ${expr.type}`);
  }
}

// ---- 提交判定 ----
export function canSubmit(artifact, answers, host = null) {
  const states = fieldStates(artifact, answers, host);
  // 硬阻塞：当前路径上可见但失效、或当前入口无法核验的字段。
  // hidden-stale 只是被隐藏的旧答案，既不参与评分也不拦截提交。
  const hardBlockers = [...states.entries()]
    .filter(([, state]) => state === 'unsupported' || state === 'stale')
    .map(([fieldId, state]) => ({ fieldId, state }));
  const hiddenStale = [...states.entries()]
    .filter(([, state]) => state === 'hidden-stale')
    .map(([fieldId]) => ({ fieldId, state: 'hidden-stale' }));
  const missing = missingEvidence(artifact, answers, host);
  const blockedInput = [];
  for (const [fieldId, state] of states) {
    if (state === 'empty' || state === 'stale' || state === 'unsupported') blockedInput.push({ fieldId, state });
  }
  const score = evaluateScore(artifact, answers, host);
  const submittable = missing.length === 0 && hardBlockers.length === 0 && score.branch !== null;
  return {
    submittable,
    branch: score.branch,
    score: submittable ? score.score : null,
    missing,
    blockedInput,
    hardBlockers,
    hiddenStale,
    staleOrUnsupported: hardBlockers,
  };
}

// ---- 下一步建议（含入口切换/改选） ----
export function nextSteps(artifact, answers, hosts, currentHostId) {
  const currentHost = hosts[currentHostId];
  const states = fieldStates(artifact, answers, currentHost);
  const steps = [];
  for (const [fieldId, state] of states) {
    if (state === 'ready' || state === 'blocked' || state === 'hidden-stale') continue;
    const field = artifact.fields.find((f) => f.id === fieldId);
    const step = { fieldId, state, guidance: STATE_GUIDANCE[state] };
    if (state === 'unsupported' || (state === 'empty' && field.way && !currentHost.ways.includes(field.way))) {
      const alternatives = alternativeHosts(hosts, field, currentHostId);
      step.switchTo = alternatives.map((h) => h.hostId);
      step.guidance += step.switchTo.length
        ? ` 可切换到：${step.switchTo.join('、')}。`
        : ' 没有入口支持该收集方式，须请报名者改选其他路径。';
    }
    if (state === 'stale') {
      const alternatives = alternativeHosts(hosts, field, currentHostId);
      step.switchTo = alternatives.map((h) => h.hostId);
    }
    steps.push(step);
  }
  for (const item of missingEvidence(artifact, answers, currentHost)) {
    if (!steps.some((s) => s.fieldId === item.fieldId)) {
      const field = artifact.fields.find((f) => f.id === item.fieldId);
      const state = field ? states.get(item.fieldId) : 'empty';
      steps.push({ fieldId: item.fieldId, state: state ?? 'empty', guidance: STATE_GUIDANCE[state] ?? STATE_GUIDANCE.empty });
    }
  }
  return steps;
}

export function alternativeHosts(hosts, field, currentHostId) {
  const out = [];
  for (const [hostId, host] of Object.entries(hosts)) {
    if (hostId === currentHostId) continue;
    if (!host.forms.includes(field.type)) continue;
    if (field.way && !host.ways.includes(field.way)) continue;
    out.push({ hostId, host });
  }
  return out;
}

// 在当前入口无法满足证据时，枚举可以改选的枚举取值，给出可落地的替代路径。
export function planAlternatives(artifact, answers, hosts, currentHostId) {
  const host = hosts[currentHostId];
  const decision = canSubmit(artifact, answers, host);
  if (decision.submittable) return [];
  const blockedFields = new Set([
    ...decision.staleOrUnsupported.map((x) => x.fieldId),
    ...decision.missing.map((x) => x.fieldId),
  ]);
  const plans = [];
  for (const field of artifact.fields) {
    if (!field.options) continue;
    const current = answers[field.id];
    const currentValue = current && typeof current === 'object' ? current.value : current;
    for (const option of field.options) {
      if (option === currentValue) continue;
      const trial = { ...answers, [field.id]: { value: option, way: null } };
      const trialStates = fieldStates(artifact, trial, host);
      let feasible = true;
      for (const [fid, state] of trialStates) {
        if (state === 'stale' || state === 'unsupported') {
          const f = artifact.fields.find((x) => x.id === fid);
          if (alternativeHosts(hosts, f, currentHostId).length === 0) {
            feasible = false;
            break;
          }
        }
      }      if (feasible) {
        plans.push({ change: { fieldId: field.id, from: currentValue ?? null, to: option }, reopened: [...blockedFields] });
      }
    }
  }
  return plans;
}
