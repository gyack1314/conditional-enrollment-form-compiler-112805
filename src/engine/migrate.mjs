// 草稿跨版本续填。
//
// 规则（对应工作规则）：
// - 前置条件仍成立、字段仍适用、收集方式（way）与字段类型保真 -> 沿用为有效答案
// - 守卫不再成立、枚举取值失效、类型/方式变化 -> 标记 stale，值保留在草稿但不参与评分
// - 新版要求重新打开的问题进入 reopen 清单；与新路径无关的字段原样保留
import { effectiveAnswer, fieldStates, isVisible, normalizeAnswer } from './evaluate.mjs';

export function migrateDraft(artifact, draft, { host = null } = {}) {
  const answers = {};
  const reopened = [];
  const retained = [];
  const stale = [];
  const fieldMap = new Map(artifact.fields.map((f) => [f.id, f]));

  for (const [fieldId, raw] of Object.entries(draft)) {
    if (['id', 'revision'].includes(fieldId)) continue;
    const field = fieldMap.get(fieldId);
    const answer = normalizeAnswer(raw);
    if (!field) {
      // 新版已删除的问题：保留在草稿记录里，但不进入活动答案
      stale.push({ fieldId, reason: 'field-removed', kept: true });
      continue;
    }
    const ctx = { artifact, answers, host };
    // 收集过程保真优先：声明方式与实际 way 不一致即须重采
    if (field.way && answer.way && answer.way !== field.way) {
      answers[fieldId] = { ...answer, stale: true };
      stale.push({ fieldId, reason: 'way-changed', kept: true });
      reopened.push({ fieldId, reason: 'collection-fidelity' });
      continue;
    }
    if (!isVisible(ctx, fieldId)) {
      answers[fieldId] = { ...answer, stale: true };
      stale.push({ fieldId, reason: 'no-longer-visible', kept: true });
      reopened.push({ fieldId, reason: 'precondition-changed' });
      continue;
    }
    if (field.options && !field.options.includes(answer.value)) {
      answers[fieldId] = { ...answer, stale: true };
      stale.push({ fieldId, reason: 'enum-out-of-range', kept: true });
      reopened.push({ fieldId, reason: 'applicability-changed' });
      continue;
    }
    if (host) {
      const check = effectiveAnswer({ artifact, answers, host }, fieldId);
      if (check === null) {
        answers[fieldId] = { ...answer, stale: true };
        stale.push({ fieldId, reason: 'host-cannot-verify', kept: true });
        reopened.push({ fieldId, reason: 'collection-fidelity' });
        continue;
      }
    }
    answers[fieldId] = raw;
    retained.push(fieldId);
  }

  // 新版新增、当前可问但草稿没有答案的问题
  const states = fieldStates(artifact, answers, host);
  for (const [fieldId, state] of states) {
    if (state === 'empty' && !(fieldId in answers)) {
      reopened.push({ fieldId, reason: 'new-question' });
    }
  }

  return {
    draftId: draft.id,
    fromRevision: draft.revision,
    toRevision: artifact.revision,
    answers,
    retained,
    reopened: dedupe(reopened),
    stale,
    states: [...states.entries()].map(([fieldId, state]) => ({ fieldId, state })),
  };
}

function dedupe(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = `${item.fieldId}:${item.reason}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}
