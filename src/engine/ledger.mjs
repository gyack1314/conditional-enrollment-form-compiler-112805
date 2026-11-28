// 提交台账：每次处置都固化路径、有效证据、工件哈希，支持从结果回溯。
import { createHash } from 'node:crypto';
import { activeBranch, canSubmit, effectiveAnswer, evaluateScore, fieldStates } from './evaluate.mjs';

export class SubmissionLedger {
  constructor() {
    this.records = new Map();
  }

  ingestHistorical(entry, registry, hosts = null) {
    // 历史提交按其声明版本固化，不随新版规则改判
    const artifact = registry.getArtifact('spring', entry.revision);
    const record = this.freeze({
      id: entry.id,
      artifact,
      answers: stripMeta(entry),
      hostId: 'historical',
      hosts,
      historical: true,
      declaredScore: entry.score ?? null,
    });
    this.records.set(entry.id, record);
    return record;
  }

  submit({ id, artifact, answers, hostId, hosts }) {
    const host = hosts[hostId];
    const decision = canSubmit(artifact, answers, host);
    if (!decision.submittable) {
      const error = new Error(`报名 ${id} 暂不能提交：${JSON.stringify(decision.missing)} ${JSON.stringify(decision.staleOrUnsupported)}`);
      error.code = 'NOT_SUBMITTABLE';
      error.decision = decision;
      throw error;
    }
    const record = this.freeze({ id, artifact, answers, hostId, hosts, historical: false });
    this.records.set(id, record);
    return record;
  }

  freeze({ id, artifact, answers, hostId, hosts = null, historical, declaredScore = null }) {
    const host = hosts?.[hostId] ?? null;
    const ctx = { artifact, answers, host };
    const branch = activeBranch(artifact, answers, host);
    const score = evaluateScore(artifact, answers, host);
    const evidence = [];
    for (const field of artifact.fields) {
      const answer = effectiveAnswer(ctx, field.id);
      if (answer) {
        evidence.push({
          fieldId: field.id,
          value: answer.value,
          way: answer.way,
          type: field.type,
          declaredWay: field.way,
        });
      }
    }
    const states = fieldStates(artifact, answers, host);
    const payload = {
      id,
      formName: artifact.formName,
      revision: artifact.revision,
      artifactHash: artifact.artifactHash,
      hostId,
      historical,
      branch: branch ? branch.id : null,
      score: historical && declaredScore !== null ? declaredScore : score.score,
      evaluatedScore: score.score,
      declaredScore,
      evidence,
      states: [...states.entries()].map(([fieldId, state]) => ({ fieldId, state })),
      path: artifact.branches
        .map((b) => ({ branch: b.id, matched: b.id === (branch ? branch.id : null) })),
      answers: cloneAnswers(answers),
    };
    payload.recordHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    return Object.freeze(payload);
  }

  lookup(id) {
    const record = this.records.get(id);
    if (!record) throw new Error(`台账中没有报名 ${id} 的处置记录`);
    return record;
  }

  explain(id) {
    const r = this.lookup(id);
    return {
      id: r.id,
      formName: r.formName,
      revision: r.revision,
      form: `${r.formName}@${r.revision}`,
      artifactHash: r.artifactHash,
      branch: r.branch,
      score: r.score,
      hostId: r.hostId,
      evidence: r.evidence,
      path: r.path,
      recordHash: r.recordHash,
    };
  }
}

function stripMeta(entry) {
  const { id, revision, score, ...answers } = entry;
  return answers;
}

function cloneAnswers(answers) {
  return Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, { ...v }]));
}
