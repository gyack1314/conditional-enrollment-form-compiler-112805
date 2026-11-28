// 布尔逻辑的析取范式（DNF）工具，用于编译期路径检查。
// 文字（literal）：
//   { kind: 'has'|'visible'|'hidden'|'cmp', id, op?, value? }

export function toDNF(expr) {
  if (!expr) return [[]]; // 无条件 = 恒真
  switch (expr.type) {
    case 'lit':
      return expr.value ? [[]] : [];
    case 'has':
      return [[{ kind: 'has', id: expr.id }]];
    case 'visible':
      return [[{ kind: 'visible', id: expr.id }]];
    case 'cmp':
      return [[{ kind: 'cmp', id: expr.id, op: expr.op, value: expr.value }]];
    case 'not':
      return negate(expr.operand);
    case 'and': {
      const left = toDNF(expr.left);
      const right = toDNF(expr.right);
      const out = [];
      for (const a of left) {
        for (const b of right) out.push([...a, ...b]);
      }
      return out;
    }
    case 'or':
      return [...toDNF(expr.left), ...toDNF(expr.right)];
    default:
      throw new Error(`未知表达式类型 ${expr.type}`);
  }
}

function negate(expr) {
  switch (expr.type) {
    case 'lit':
      return expr.value ? [] : [[]];
    case 'has':
      return [[{ kind: 'hidden', id: expr.id }]];
    case 'visible':
      return [[{ kind: 'hidden', id: expr.id }]];
    case 'cmp':
      return [[{ kind: 'cmp', id: expr.id, op: expr.op === '=' ? '!=' : '=', value: expr.value }]];
    case 'not':
      return toDNF(expr.operand);
    case 'and': // 德摩根
      return toDNF({ type: 'or', left: { type: 'not', operand: expr.left }, right: { type: 'not', operand: expr.right } });
    case 'or':
      return toDNF({ type: 'and', left: { type: 'not', operand: expr.left }, right: { type: 'not', operand: expr.right } });
    default:
      throw new Error(`无法否定表达式类型 ${expr.type}`);
  }
}

// 文字集合内部是否矛盾。catalog: Map<id, { type, options }>
export function satisfiable(conjunction, catalog) {
  const seen = new Map(); // id -> 归一化后的要求描述
  for (const lit of conjunction) {
    const field = catalog.get(lit.id);
    if (!field) return false; // 未声明的引用在别处报错，这里按不可满足处理
    const prev = seen.get(lit.id);
    const next = describe(lit);
    if (prev) {
      if ((prev.presence === 'present' && next.presence === 'absent')
        || (prev.presence === 'absent' && next.presence === 'present')) {
        return false;
      }
      const merged = mergeRequirement(prev, next);
      if (contradicts(merged, merged, field)) return false;
      seen.set(lit.id, merged);
    } else {
      if (contradicts(next, next, field)) return false;
      seen.set(lit.id, next);
    }
  }
  return true;
}

function describe(lit) {
  if (lit.kind === 'has') return { presence: 'present', values: new Set() };
  if (lit.kind === 'hidden') return { presence: 'absent', values: new Set() };
  if (lit.kind === 'visible') return { visible: true, presence: null, values: new Set() };
  return {
    presence: null,
    visible: false,
    values: new Set([lit.op === '=' ? lit.value : `__neq__${lit.value}`]),
  };
}

function mergeRequirement(a, b) {
  return {
    presence: b.presence ?? a.presence,
    visible: Boolean(a.visible || b.visible),
    values: new Set([...(a.values ?? []), ...(b.values ?? [])]),
  };
}

function contradicts(requirements, _unused, field) {
  const { presence, visible, values } = requirements;
  if (visible && presence === 'absent') return true;
  const allValues = [...values];
  // 枚举字段：任何等值/不等值文字引用了选项外取值即不可满足
  if (field.type === 'enum' && field.options) {
    for (const v of allValues) {
      const raw = String(v).startsWith('__neq__') ? String(v).slice('__neq__'.length) : v;
      if (!field.options.includes(raw)) return true;
    }
  }
  // 同一字段的等值集合出现两个不同取值
  const equals = new Set();
  for (const v of allValues) {
    if (String(v).startsWith('__neq__')) continue;
    if (equals.size && !equals.has(v)) return true;
    equals.add(v);
  }
  // x=v 与 x!=v 同时出现
  const eq = [...equals];
  for (const v of allValues.filter((x) => String(x).startsWith('__neq__'))) {
    if (eq.includes(String(v).slice('__neq__'.length))) return true;
  }
  return false;
}

// 两个守卫能否同时成立（用于分支互斥检查）
export function guardsCompatible(exprA, exprB, catalog) {
  const dnfA = toDNF(exprA);
  const dnfB = toDNF(exprB);
  for (const a of dnfA) {
    for (const b of dnfB) {
      if (satisfiable([...a, ...b], catalog)) return true;
    }
  }
  return false;
}

// 目标守卫是否覆盖来源守卫的每条可行路径：
// 对来源的每个可行合取支 src，目标都须存在一个合取支 tgt，使 src 蕴含 tgt
// （src 成立时 tgt 必然成立），而不只是二者相容。
export function covers(sourceExpr, targetExpr, catalog) {
  const sourceDNF = toDNF(sourceExpr).filter((c) => satisfiable(c, catalog));
  const targetDNF = toDNF(targetExpr).filter((c) => satisfiable(c, catalog));
  if (!sourceDNF.length) return true; // 来源本身不可达，视为通过
  if (!targetDNF.length) return false;
  return sourceDNF.every((src) => targetDNF.some((tgt) => entails(src, tgt, catalog)));
}

// src 合取支是否蕴含 tgt 合取支（src 成立时 tgt 必成立）。
// 逐字段判断：src 对该字段的约束必须强于 tgt 的约束。
function entails(src, tgt) {
  const srcReqs = requirementsOf(src);
  const tgtReqs = requirementsOf(tgt);
  for (const [id, tgtReq] of tgtReqs) {
    const srcReq = srcReqs.get(id);
    if (!srcReq) return false; // 目标约束的字段在来源上完全没约束
    if (!entailsRequirement(srcReq, tgtReq)) return false;
  }
  return true;
}

function entailsRequirement(src, tgt) {
  const srcEq = [...src.values].filter((v) => !String(v).startsWith('__neq__'));
  const tgtEq = [...tgt.values].filter((v) => !String(v).startsWith('__neq__'));
  const srcNeq = [...src.values].filter((v) => String(v).startsWith('__neq__')).map((v) => String(v).slice('__neq__'.length));
  const tgtNeq = [...tgt.values].filter((v) => String(v).startsWith('__neq__')).map((v) => String(v).slice('__neq__'.length));
  const srcUnconstrained = srcEq.length === 0 && srcNeq.length === 0
    && src.presence === null && !src.visible;

  // 目标对取值有任何要求，而来源完全没有约束 -> 来源过弱，不蕴含
  if (srcUnconstrained && (tgtEq.length || tgtNeq.length)) return false;

  // 目标要求存在性：来源须显式 present/visible，或有确定性等值
  if ((tgt.presence === 'present' || tgt.visible)
    && src.presence !== 'present' && !src.visible && srcEq.length === 0) {
    return false;
  }
  // 目标要求 absent：来源也须 absent
  if (tgt.presence === 'absent' && src.presence !== 'absent') return false;

  // 来源的等值必须全部落在目标等值集合内
  for (const value of srcEq) {
    if (!tgtEq.includes(value)) return false;
  }
  if (tgtEq.length && srcEq.length === 0 && srcNeq.length === 0) return false;
  // 目标的不等值要求：来源的等值必须避开，或来源自身已含该不等值
  for (const forbidden of tgtNeq) {
    if (srcEq.includes(forbidden)) return false;
    if (!srcNeq.includes(forbidden) && srcEq.length === 0) return false;
  }
  return true;
}

function requirementsOf(conjunction) {
  const map = new Map();
  for (const lit of conjunction) {
    const prev = map.get(lit.id) ?? { presence: null, visible: false, values: new Set() };
    if (lit.kind === 'has') prev.presence = 'present';
    if (lit.kind === 'hidden') prev.presence = 'absent';
    if (lit.kind === 'visible') prev.visible = true;
    if (lit.kind === 'cmp') prev.values.add(lit.op === '=' ? lit.value : `__neq__${lit.value}`);
    map.set(lit.id, prev);
  }
  return map;
}
