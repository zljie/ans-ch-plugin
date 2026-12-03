import { el, btn, dialog } from "../shared/ui.mjs";

const closed = (r) => !r || r.archived || ["closed", "rolled"].includes(r.phase);
const finished = (r, goal) => ["accepted", "carry"].includes(r.outcomes?.[goal]);
const sectionOf = { clarify: "plan", goal: "plan", build: "runs", test: "runs", review: "review" };
function subject(text, ...refs) {
  const title = text || "查看详情";
  return [...new Set(refs.filter((id) => id && !title.includes(id))), title].join(" · ");
}

export function attentionBar(round, navigate, openCard) {
  if (closed(round)) return null;
  const groups = [
    { label: "运行需处理", items: new Map() },
    { label: "等待答复", items: new Map() },
    { label: "待我决定", items: new Map() },
    { label: "待处理任务", items: new Map() },
  ];
  const [failures, questions, decisions, tasks] = groups;
  const claimedTasks = new Set();
  const lanes = (round.lanes || []).filter((lane) => !closed(lane) && !finished(round, lane.id));
  const laneIds = new Set(lanes.map((l) => l.id));
  const team = round.team;
  const liveTeam = new Set(team && !team.pending && ["triage", "analysis", "synthesis"].includes(team.phase)
    ? [team.triageJob?.key, ...(team.members || []).map((m) => m.key), team.director?.key].filter(Boolean) : []);
  const activeJobs = new Map();
  for (const scope of [round, ...lanes]) {
    const rows = scope.jobs || [];
    const current = new Map();
    // Older read projections lack the active flag. In that case only the latest
    // attempt for the current phase/task or a named current team member is eligible.
    for (const j of rows) if (scope.phase === j.kind) current.set(j.task || j.kind, j.key);
    for (const j of rows) {
      if (!j.key || j.active === false || (j.active !== true && !liveTeam.has(j.key) && current.get(j.task || j.kind) !== j.key)) continue;
      if (finished(round, j.goal) || j.status === "superseded") continue;
      const goal = scope.id || (laneIds.has(j.goal) ? j.goal : "");
      activeJobs.set(j.key, { j, goal });
    }
  }
  for (const {j, goal} of activeJobs.values()) {
    const target = () => navigate("runs", {goal, target:"jobs", key:j.key});
    const title = subject(j.title || j.task, goal, j.task);
    if (j.status === "error" || j.status === "dispatch-error") {
      failures.items.set(j.key, {title, target});
      if (j.task) claimedTasks.add(j.task);
    } else if (j.status === "running" && (j.waitingFor || j.queueState === "human")) {
      questions.items.set(j.key, {title:j.waitingFor ? subject(j.waitingFor, goal, j.title) : title, target});
      if (j.task) claimedTasks.add(j.task);

    }
  }
  const currentDecisions = new Map((round.decisionDesk?.items || []).map((item) => [item.id, item]));
  for (const item of currentDecisions.values()) {
    if (!item.id || (item.status && !["open", "pending"].includes(item.status))) continue;
    const section = sectionOf[item.kind];
    if (!section || finished(round, item.lane || item.goal)) continue;
    if (Array.isArray(item.options) && !item.options.some((o) => !o.disabledReason)) continue;
    decisions.items.set(item.id, {title:subject(item.title, item.lane || item.goal), target:() =>
      navigate(section, {goal:item.lane || "", target:"decisions", key:item.id})});
  }
  for (const row of round.standup || []) {
    if (!row.id || row.priorityAttention === false || finished(round, row.goal)) continue;
    if (row.kind === "handoff" || row.kind === "evidence") {
      if (!tasks.items.has(row.id)) tasks.items.set(row.id, {title:subject(row.action, row.id), target:() => openCard(row.id)});
    } else if (row.kind === "decision" && !round.decisionDesk) {
      const lane = lanes.find((l) => l.id === row.id);
      const section = lane?.phase === "review" ? "review" : ["plan","built"].includes(lane?.phase) ? "runs" : "plan";
      const target = section === "review" ? "guides" : section === "runs" ? "commitments" : "goals";
      decisions.items.set(row.id, {title:row.action || row.id, target:() => navigate(section, {goal:lane?.id || "", target})});
    }
  }
  for (const id of claimedTasks) tasks.items.delete(id);
  const present = groups.filter((g) => g.items.size);
  if (!present.length) return null;
  const bar = el("section", {class:"attention-bar", "aria-label":"优先处理", "data-urgent": present[0] === failures ? "failure" : "attention"});
  function showList(groups, origin) {
    const {d, content} = dialog(bar.closest(".ans") || bar.parentElement, "选择待处理事项");
    let navigating = false;
    for (const group of groups) {
      const section = el("section", {class:"attention-list"}, el("h3", {}, group.label + " · " + group.items.size));
      for (const item of group.items.values()) section.append(btn(item.title, () => {
        navigating = true;
        d.close();
        item.target();
      }));
      content.append(section);
    }
    d.addEventListener("close", () => {
      if (!navigating && origin.isConnected) origin.focus();
    }, {once:true});
  }
  for (const group of present) {
    const item = group.items.values().next().value;
    const primary = group === present[0];
    const label = group.label + " " + group.items.size;
    const direct = primary || group.items.size === 1;
    bar.append(el("button", {
      type:"button", class:primary ? "attention-primary" : "attention-link",
      "aria-label": direct ? label + "，" + item.title : label + "，选择事项",
      onclick: event => direct ? item.target() : showList([group], event.currentTarget),
    }, el("strong", {}, label), primary && el("span", {}, item.title)));
  }
  if (present.some(group => group.items.size > 1))
    bar.append(btn("查看全部", event => showList(present, event.currentTarget), "attention-link"));
  return bar;
}
