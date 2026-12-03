import { el } from "../shared/ui.mjs";

const labels = {
  ready: "等待首次派工", dependency: "等待依赖", dispatching: "正在派工",
  running: "Agent 运行中", human: "等待人工答复", retry: "等待重试",
  done: "已交付", superseded: "已被新版替代",
};
const legacy = {
  queued: "已入队", running: "Agent 运行中", done: "已交付",
  "dispatch-error": "派工待重试", error: "需要处理", superseded: "已被新版替代",
};
export function jobStatus(job) {
  if (job.waitingFor && job.status === "running") return labels.human;
  if (job.queueState === "ready" && job.firstAttemptAt) return "等待再次派工";
  return labels[job.queueState] || legacy[job.status] || "状态未记录";
}

function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return Math.floor(ms) + " 毫秒";
  if (ms < 10000) return (Math.floor(ms / 100) / 10) + " 秒";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + " 秒";
  if (seconds < 3600) return Math.floor(seconds / 60) + " 分 " + seconds % 60 + " 秒";
  return Math.floor(seconds / 3600) + " 小时 " + Math.floor(seconds % 3600 / 60) + " 分";
}

export function jobRow(job, live, title = job.title) {
  const working = ["queued", "running"].includes(job.status);
  const awaiting = job.queueState === "human" || (job.status === "running" && !!job.waitingFor);
  const row = el("article", { class: "job-line" }, el("strong", {}, title),
    job.hostRole && el("span", { class: "pill" }, "Role: " + job.hostRole),
    job.worktree && el("span", { class: "pill" }, "Worktree"),
    el("span", {}, (!live && working ? "最后记录 · " : "") + jobStatus(job)));
  const metric = (label, ms) => {
    const time = duration(ms);
    if (time) row.append(el("small", {}, label + " " + time));
  };
  if (live && job.queueState === "ready" && !job.firstAttemptAt) metric("就绪后已等", job.queueWaitMs);
  if (job.firstAttemptAt) {
    metric("就绪至首次派工", job.queueWaitMs);
    metric("提交至首次派工", job.submitToAttemptMs);
    if (job.startedAt) metric("首次派工至会话启动", Date.parse(job.startedAt) - Date.parse(job.firstAttemptAt));
  } else if (live && working && job.submittedAt) {
    metric("提交至今", Date.now() - Date.parse(job.submittedAt));
  }
  if (live && working && job.queueState === "running" && job.startedAt)
    metric("会话启动至今", Date.now() - Date.parse(job.startedAt));
  if (job.queueState === "dependency" && job.dependencyReasons?.length)
    row.append(el("p", {}, "等待条件 · " + job.dependencyReasons.join("、")));
  if (job.waitingFor && awaiting) row.append(el("p", {}, job.waitingFor));
  if (job.thread) row.append(el("a", { href: "codex://threads/" + encodeURIComponent(job.thread) },
    live && awaiting ? "进入" + title + "会话答复" : "会话记录"));
  const age = Date.now() - Date.parse(job.startedAt || job.queuedAt);
  if (live && working && age >= 300000 && (job.thread || job.checkedAt)) {
    const checked = new Date(job.checkedAt);
    const observed = Number.isFinite(checked.getTime()) && job.checkedAt > 0
      ? checked.toLocaleString("zh-CN", {month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}) : "";
    row.append(el("small", {}, observed ? "Host 最近核对 · " + observed : "尚无 Host 核对时间"));
  }
  return row;
}

export function queueSummary(queue, scope) {
  if (!queue || !Number.isSafeInteger(queue.readyCount)) return "";
  const parts = [scope + "待派工 " + queue.readyCount];
  if (queue.dispatchingCount) parts.push("正在派工 " + queue.dispatchingCount);
  if (queue.dependencyCount) parts.push("等待依赖 " + queue.dependencyCount);
  if (queue.humanCount) parts.push("等待答复 " + queue.humanCount);
  const oldest = queue.oldestReady;
  if (oldest && queue.readyCount) {
    const time = duration(oldest.waitMs);
    const title = oldest.goal && !oldest.title.includes(oldest.goal) ? oldest.goal + " · " + oldest.title : oldest.title;
    parts.push("最久等待" + (time ? " " + time : "") + " · " + title);
  }
  return parts.join("　");
}

export function phaseStatus(round, phaseNames) {
  const phase = phaseNames[round.phase] || round.phase;
  if (!["director", "pm", "architect", "test"].includes(round.phase)) return phase;
  const job = round.jobs?.findLast((j) => j.kind === round.phase && ["queued", "running", "dispatch-error", "error"].includes(j.status));
  if (!job || job.queueState === "running" || (!job.queueState && job.status === "running" && !job.waitingFor)) return phase;
  return ({director:"导演分析", pm:"产品经理拆分", architect:"架构师拆分", test:"回归测试"})[round.phase] + " · " + jobStatus(job);
}
