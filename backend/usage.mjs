// Usage belongs to a Host thread. Re-reading a receipt or the same thread must never add its tokens twice.
export function analysisKey(packet) {
  return packet.goalKey || packet.sources?.[0] || "";
}

export function analysisCount(round, packet) {
  const key = analysisKey(packet);
  return [...(round.teamHistory || []), round.team].filter(t => t && key && analysisKey(t.packet) === key).length;
}

export function usageRows(round, goals) {
  const rows = new Map(), jobs = new Map(), targets = new Map(), threadMeters = new Map();
  const shared = "@iteration", teams = [...(round.teamHistory || []), round.team].filter(Boolean);
  const adopted = new Map(teams.filter(t => t.selected?.goal).map(t => [analysisKey(t.packet),t.selected.goal]));
  function row(goal, title) {
    if (!rows.has(goal)) rows.set(goal, { goal, title: title || goals.find(g => g.id === goal)?.title || goal,
      runs:0, retries:0, analyses:0, totalTokens:null, tokenCoverage:0, billedUsd:null, costCoverage:0 });
    return rows.get(goal);
  }
  function assign(j, goal) {
    jobs.set(j.key,j);
    if (!targets.has(j.key)) targets.set(j.key,new Set());
    targets.get(j.key).add(goal);
  }
  function meter(id, goal, usage) {
    if (!id) return;
    usage = {...usage,...round.measuredUsage?.[id]};
    if (!threadMeters.has(id)) threadMeters.set(id,{goals:new Set()});
    const saved = threadMeters.get(id);
    saved.goals.add(goal);
    if (Number.isSafeInteger(usage?.totalTokens) && usage.totalTokens >= 0)
      saved.totalTokens = Math.max(saved.totalTokens ?? 0,usage.totalTokens);
    if (Number.isFinite(usage?.billedUsd) && usage.billedUsd >= 0)
      saved.billedUsd = Math.max(saved.billedUsd ?? 0,usage.billedUsd);
  }
  for (const id of round.goals) row(id);
  for (const lane of Object.values(round.lanes || {})) {
    const goal = lane.goals[0];
    row(goal);
    for (const job of Object.values(lane.jobs || {})) assign(job,goal);
  }
  const versionGoals = new Map();
  for (const team of teams) {
    const key = analysisKey(team.packet), goal = adopted.get(key) || round.approvedDrafts?.[key] || key || shared;
    const name = goals.find(g => g.id === goal)?.title || team.packet.originalDraft?.title || team.result?.goal?.title || team.packet.request;
    row(goal,name).analyses++;
    versionGoals.set(team.revision,goal);
    for (const key of [team.triageJob, ...team.members.map(m=>m.key), team.director].filter(Boolean)) if (round.jobs[key]) assign(round.jobs[key],goal);
  }
  for (const job of Object.values(round.jobs || {})) {
    if (targets.has(job.key)) continue;
    // Earlier ANS releases kept replaced adviser jobs in the parent round with the generated revision in the title.
    const rev = job.analysisRevision ?? (["triage","adviser","synthesis"].includes(job.kind) ? Number(/^方案 (\d+) · /.exec(job.title)?.[1]) : null);
    assign(job,versionGoals.get(rev) || (round.goals.length === 1 ? round.goals[0] : shared));
  }
  if (round.main?.thread) meter(round.main.thread,shared,round.main.usage);
  for (const [key, job] of jobs) {
    const scopes = targets.get(key), goal = scopes.size === 1 ? [...scopes][0] : shared;
    row(goal,goal===shared ? "迭代共享" : undefined).retries += job.retryCount || 0;
    meter(job.thread,goal,job.usage);
  }
  for (const m of threadMeters.values()) {
    const goal = m.goals.size === 1 ? [...m.goals][0] : shared;
    const r = row(goal,goal === shared ? "迭代共享" : undefined);
    r.runs++;
    if (m.totalTokens !== undefined) { r.tokenCoverage++; r.totalTokens = (r.totalTokens ?? 0) + m.totalTokens; }
    if (m.billedUsd !== undefined) { r.costCoverage++; r.billedUsd = (r.billedUsd ?? 0) + m.billedUsd; }
  }
  return [...rows.values()];
}
