// 本地联调场景运行器：消费 requests.json 的 episodes，
// 产出每一步的处置结果、入口能力判定与可回溯的提交记录。
import { fieldStates, nextSteps, planAlternatives, STATE_GUIDANCE, alternativeHosts } from './evaluate.mjs';
import { migrateDraft } from './migrate.mjs';
import { SubmissionLedger } from './ledger.mjs';

export function runScenario({ registry, hosts, drafts, episodes, history }) {
  const ledger = new SubmissionLedger();
  const trace = [];
  const sessions = new Map(); // draftId -> 当前迁移后的答案
  const sessionHost = new Map(); // draftId -> 最近使用的入口
  let activeHostId = null;

  const log = (episode, kind, detail) => {
    trace.push({ episode, kind, ...detail });
  };

  for (const historical of history ?? []) {
    ledger.ingestHistorical(historical, registry, hosts);
  }

  episodes.forEach((episode, index) => {
    const [verb, ...args] = episode;
    if (verb === 'resume') {
      const [draftId, revision] = args;
      const draft = drafts.find((d) => d.id === draftId);
      if (!draft) throw new Error(`草稿 ${draftId} 不存在`);
      const artifact = registry.getArtifact('spring', revision);
      const migration = migrateDraft(artifact, draft);
      sessions.set(draftId, { artifact, answers: migration.answers, migration });
      log(episode, 'resume', {
        draftId,
        fromRevision: migration.fromRevision,
        toRevision: migration.toRevision,
        retained: migration.retained,
        reopened: migration.reopened,
        stale: migration.stale,
        states: migration.states,
      });
      return;
    }
    if (verb === 'use') {
      const [hostId] = args;
      if (!hosts[hostId]) throw new Error(`入口 ${hostId} 未在 hosts 中声明`);
      activeHostId = hostId;
      // 切换入口后，所有仍打开的会话都在新入口上继续办理。
      for (const draftId of sessions.keys()) sessionHost.set(draftId, hostId);
      log(episode, 'use-host', {
        hostId,
        forms: hosts[hostId].forms,
        ways: hosts[hostId].ways,
      });
      return;
    }
    if (verb === 'enter') {
      const [draftId, fieldId, value, way] = args;
      if (!activeHostId) throw new Error('enter 之前必须先 use 一个入口');
      const session = sessions.get(draftId);
      if (!session) throw new Error(`报名 ${draftId} 尚未 resume`);
      const host = hosts[activeHostId];
      const field = session.artifact.fields.find((f) => f.id === fieldId);
      const entry = { value, way };
      const checks = checkEntry(host, field, entry);
      if (!checks.ok) {
        const switchTo = field ? alternativeHosts(hosts, field, activeHostId).map((h) => h.hostId) : [];
        log(episode, 'enter-rejected', {
          draftId, hostId: activeHostId, fieldId, value, way,
          reason: checks.reason,
          switchTo,
          nextSteps: nextSteps(session.artifact, session.answers, hosts, activeHostId),
          reselection: planAlternatives(session.artifact, session.answers, hosts, activeHostId),
        });
        return;
      }
      sessionHost.set(draftId, activeHostId);
      session.answers[fieldId] = entry;
      log(episode, 'enter-accepted', {
        draftId, hostId: activeHostId, fieldId, value, way,
        states: [...fieldStates(session.artifact, session.answers, host).entries()]
          .map(([id, state]) => ({ fieldId: id, state, guidance: STATE_GUIDANCE[state] })),
      });
      return;
    }
    if (verb === 'submit') {
      const [draftId] = args;
      const session = sessions.get(draftId);
      if (!session) throw new Error(`报名 ${draftId} 尚未 resume`);
      const hostId = sessionHost.get(draftId);
      if (!hostId) throw new Error(`报名 ${draftId} 还未在任何入口上办理，无法提交`);
      try {
        const record = ledger.submit({
          id: draftId,
          artifact: session.artifact,
          answers: session.answers,
          hostId,
          hosts,
        });
        log(episode, 'submit-ok', { hostId, record: ledger.explain(draftId) });
      } catch (error) {
        if (error.code !== 'NOT_SUBMITTABLE') throw error;
        log(episode, 'submit-blocked', {
          draftId,
          hostId,
          decision: error.decision,
          nextSteps: nextSteps(session.artifact, session.answers, hosts, hostId),
          reselection: planAlternatives(session.artifact, session.answers, hosts, hostId),
        });
      }
      return;
    }
    if (verb === 'lookup') {
      const [id] = args;
      log(episode, 'lookup', { record: ledger.explain(id) });
      return;
    }
    throw new Error(`未知处置动作 ${verb}（第 ${index + 1} 步）`);
  });

  return { trace, ledger };
}

function checkEntry(host, field, entry) {
  if (!field) return { ok: false, reason: 'unknown-field', switchTo: [] };
  if (!host.forms.includes(field.type)) {
    return { ok: false, reason: `入口不支持输入形式 ${field.type}`, switchTo: [] };
  }
  const requiredWay = field.way ?? entry.way;
  if (field.way && entry.way !== field.way) {
    return { ok: false, reason: `问题 ${field.id} 要求收集方式 ${field.way}，实际为 ${entry.way}`, switchTo: [] };
  }
  if (!host.ways.includes(requiredWay)) {
    return {
      ok: false,
      reason: `当前入口不支持收集方式 ${requiredWay}`,
      switchTo: [], // 由 nextSteps 层给出可切换入口
    };
  }
  if (field.options && !field.options.includes(entry.value)) {
    return { ok: false, reason: `取值 ${entry.value} 不在枚举 ${field.options.join('、')} 内`, switchTo: [] };
  }
  return { ok: true };
}
