import { hash } from "./project.mjs";

export const digest = (value) => hash(JSON.stringify(value));
export const draftKey = (g, i) => g.key || g.existingGoal || "D" + (i + 1);
export const goalDrafts = (r) =>
  (r.director?.goals || []).map((g, i) => ({ ...g, key: draftKey(g, i) }));
export function questions(r) {
  const batch =
    r.directorBatch ||
    Object.values(r.jobs || {})
      .filter((j) => j.kind === "director" && j.status === "done")
      .at(-1)?.key ||
    "legacy";
  return (r.director?.questions || []).map((message, i) => {
    const id = "Q-" + hash(batch + "\n" + i + "\n" + message).slice(0, 16);
    const link = r.director.links?.[i] || {};
    return {
      id,
      message,
      goals: link.goals || [],
      intakes: link.intakes || [],
      criterion: link.criterion || "",
      status: "open",
      ...r.questionDecisions?.[id],
    };
  });
}
export const openQuestions = (r) =>
  questions(r).filter((q) => q.status === "open");
export const holds = (q, key) =>
  q.status !== "answered" && (!q.goals.length || q.goals.includes(key));
export function heldIntakes(r, g) {
  return g.intakes.filter((id) =>
    ["dismissed", "deferred"].includes(r.decisions[id]),
  );
}
export function goalStamp(r, src, v) {
  return digest([
    r.director || null,
    questions(r),
    r.approvedDrafts || {},
    r.decisions,
    goalDrafts(r)
      .filter((g) => g.existingGoal)
      .map((g) => {
        const item = v.goals.find((x) => x.id === g.existingGoal);
        return item ? digest(src.read(item.ref)) : null;
      }),
  ]);
}
export function needsTick(r) {
  if (!r || ["closed", "rolled"].includes(r.phase)) return false;
  return !!(
    r.pendingSources?.length ||
    r.phase === "build" ||
    (["director", "pm", "architect", "test"].includes(r.phase) &&
      ["queued", "running"].includes(r.jobs[r.current]?.status)) ||
    (r.phase === "clarify" && r.relays.some((x) => x.state === "queued"))
  );
}
export function members(r, v) {
  return v.cards.filter(
    (c) =>
      r.tasks.includes(c.id) ||
      (r.goals.includes(c.goal) && c.iteration === "ITER-" + r.number),
  );
}
export function dependencyWaits(r, v, c, shared = r) {
  const done = (id) =>
    v.cards.some((x) => x.id === id && x.accepted) ||
    shared.jobs[shared.work[id]]?.status === "done";
  return [
    ...new Set([
      ...c.dependencies,
      ...(r.implementation?.[c.id]?.depends || []),
    ]),
  ].filter((id) => {
    if (done(id)) return false;
    const children = id.startsWith("STORY-")
      ? v.cards.filter((x) => x.story === id)
      : [];
    return !children.length || !children.every((x) => done(x.id));
  });
}
export function commitment(src, r, v) {
  const rows = [],
    planned = new Set(
      (r.plan || []).map((t) => t.existingTask).filter(Boolean),
    );
  for (const t of r.plan || []) {
    const story = r.stories?.find((s) => s.key === t.story);
    const id = t.existingTask || t.key;
    const old = t.existingTask
      ? v.cards.find((c) => c.id === t.existingTask)
      : null;
    const include = !t.existingTask || r.selectedCarry?.includes(id);
    rows.push({
      id,
      title: t.title,
      goal: story?.goal || "",
      role: t.role,
      include,
      source: t.existingTask ? "结转再细化" : "本轮拆分",
      dispatch: include ? "按依赖派工" : "本次不派工",
      work: t.work,
      method: t.method,
      depends: t.depends,
      evidence: t.evidence,
      handoff: t.handoff,
      criteria: story ? [story.ac] : [],
      sourceHash: digest([
        story || null,
        old ? src.read(old.ref) : null,
        (old?.storyRef && src.read(old.storyRef)) || null,
      ]),
    });
  }
  for (const id of [...(r.carried || [])].sort()) {
    if (planned.has(id)) continue;
    const c = v.cards.find((x) => x.id === id);
    const goal = c?.goal || "",
      included =
        !!c &&
        r.selectedCarry?.includes(id) &&
        !c.accepted &&
        !["accepted", "carry"].includes(r.outcomes[goal]);
    rows.push({
      id,
      title: c?.title || id,
      goal,
      role: c?.role || c?.owner || "待指派",
      include: included,
      source: "结转",
      dispatch: !included
        ? "本次不派工"
        : r.jobs[r.work[id]]
          ? "沿用原派工"
          : c.stage === 3 && !c.gaps.length
            ? "已有工程证据，进入回归"
            : "按依赖派工",
      work: c?.ref || "",
      method: c?.handoffPlan || "",
      criteria: c?.acs || [],
      depends: c?.dependencies || [],
      handoff: c?.handoffPlan || "",
      evidence: c?.requiredEvidence || [],
      sourceHash: digest([
        c ? src.read(c.ref) : null,
        (c?.storyRef && src.read(c.storyRef)) || null,
        c?.blockers || [],
        c?.accepted || false,
      ]),
    });
  }
  const goals = (r.goals || [])
    .map((id) => {
      const g = v.goals.find((g) => g.id === id);
      return [id, g ? digest(src.read(g.ref)) : null];
    })
    .sort();
  const signature = digest([
    r.number,
    r.plan || [],
    r.stories || [],
    [...(r.selectedCarry || [])].sort(),
    rows,
    goals,
    r.outcomes || {},
  ]);
  return { rows, signature };
}
export function standup(r, v, qrows, shared = r) {
  const items = [];
  if (["closed", "rolled"].includes(r.phase)) return items;
  for (const g of goalDrafts(r)) {
    if (
      !["clarify", "goals"].includes(r.phase) ||
      r.approvedDrafts?.[g.key] ||
      qrows.some((q) => holds(q, g.key)) ||
      r.lanes?.[g.existingGoal]
    )
      continue;
    items.push({
      kind: "decision",
      id: g.key,
      goal: g.title,
      who: "Goal Owner",
      action: "核对 " + g.title + " 的范围和验收条件",
    });
  }
  for (const scope of Object.values(r.lanes || {})) {
    const id = scope.goals[0];
    if (["accepted", "carry"].includes(scope.outcomes[id])) continue;
    const action = {
      plan: "核对构建承诺",
      built: "决定是否启动回归",
      review: "核对 Review 指南并决定验收或结转",
    }[scope.phase];
    if (action)
      items.push({
        kind: "decision",
        id,
        goal: id,
        who: v.goals.find((g) => g.id === id)?.owner || "Goal Owner",
        action,
      });
  }
  for (const q of qrows.filter((q) => q.status === "open"))
    items.push({
      kind: "decision",
      id: q.id,
      goal: q.goals.join("、"),
      who: "Goal Owner",
      action: q.message,
    });
  for (const c of members(r, v)) {
    if (c.accepted) continue;
    const handoff = c.handoffs?.at(-1);
    const who = c.owner || "任务负责人";
    const waiting = dependencyWaits(r, v, c, shared);
    for (const dep of waiting) {
      const prev = v.cards.find((t) => t.id === dep);
      items.push({
        kind: "handoff",
        id: c.id,
        goal: c.goal,
        priorityAttention: false,
        who: prev?.owner || "前置项负责人",
        action: "完成 " + dep + "，供 " + who + " 接手 " + c.title,
      });
    }
    for (const reason of c.blockers)
      items.push({
        kind: "handoff",
        id: c.id,
        goal: c.goal,
        who,
        action: "解除 " + reason + "，推进 " + c.title,
      });
    if (
      handoff &&
      !(
        c.run?.actor === handoff.who &&
        Date.parse(c.run.time) >= Date.parse(handoff.time)
      ) &&
      !c.blockers.length
    )
      items.push({
        kind: "handoff",
        id: c.id,
        goal: c.goal,
        who: handoff.who || who,
        action:
          "核对 " + (handoff.fromRole || "上游") + " 的交付并接手 " + c.title,
      });
    if (c.stage >= 2 || handoff || c.run || shared.work[c.id]) {
      const missing = c.gaps.filter(Boolean);
      if (missing.length)
        items.push({
          kind: "evidence",
          priorityAttention: !waiting.length && (c.stage >= 3 || !!handoff),
          id: c.id,
          goal: c.goal,
          who,
          action:
            "补齐 " +
            missing.join("、") +
            (handoff?.who ? "，交 " + handoff.who + " 复核" : ""),
        });
    }
  }
  return items;
}
