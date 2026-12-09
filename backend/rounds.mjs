import {deskMode,deskState,deskNeedsPoll,deskView,receiptView,resolveCommand,legacyItem,legacyOption,relayFor,classify,needsAck,bindNativeQuestions} from "./decisions.mjs";
import { readBindings, resolveRoleBinding, resolveSeatHandle, codexhostDataDir, listHostRoles } from "./harness.mjs";
import {
  sanitizeNoticeText,
  stripGroupMentionLinks,
  stripLeadingAt,
  formatMemberLabel,
  formatMemberMentionLink,
  getRoomLeader,
  resolveMemberRef,
  listGroupRoomsSync,
} from "./group-bridge.mjs";
import { analysisCount, usageRows } from "./usage.mjs";
import { readMeters } from "./meters.mjs";
import { directDependencies, reviewCoverage } from "./coverage.mjs";
import { observeReady, firstAttempt, timing, queueSummary } from "./queue.mjs";
import { advisers, queueTeam, addTeamRole, readPolicyContext, teamRoleName, teamPending, advanceTeam, teamView, teamStamp, selectedGoal, contractRule, checkContractReply, waitingFor } from "./team.mjs";
import {
  replySuggestions,
  nextAction,
  guidanceInstruction,
} from "./replies.mjs";
import {
  draftKey,
  goalDrafts,
  questions,
  openQuestions,
  holds,
  heldIntakes,
  goalStamp,
  commitment,
  dependencyWaits,
  standup,
  members,
  needsTick,
  digest,
} from "./agile.mjs";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { commit } from "./transaction.mjs";
import {
  materializeDecisionRecord,
  retrofillDecisionOutcomes,
  recallRoleLessons,
  formatConfirmedDecisionsBlock,
  formatContractAnchorBlock,
  recordLessonReuse,
} from "./evolution.mjs";
import { projectView, hash, section, safeRef } from "./project.mjs";
import {
  text,
  roles,
  parseReply,
  directorDraft,
  pmStories,
  techTasks,
  goalFiles,
  taskFiles,
  regressionReport,
  guideFiles,
} from "./round-plan.mjs";
import {
  mainPrompt, intakeGuidance, decisionGuidance,
  directorPrompt,
  pmPrompt,
  architectPrompt,
  buildPrompt,
  regressionPrompt,
} from "./prompts.mjs";

const unique = (xs) => [...new Set(xs)];
const now = () => new Date().toISOString();
const folder = "wiki/iterations";
const ref = (n) => folder + "/ITER-" + n + ".json";
const intakeRef = (n) => "intake/active/ITER-" + n + "-conversation.json";
const original = Symbol("source");
const parent = Symbol("parent round");
const lanes = (r) => Object.values(r.lanes || {});
function joined(r) {
  if (!lanes(r).length) return r;
  const result = { ...r };
  for (const k of ["tasks", "goals", "selectedCarry"])
    result[k] = unique([...r[k], ...lanes(r).flatMap((l) => l[k])]);
  for (const k of ["jobs", "work", "outcomes", "implementation"])
    result[k] = Object.assign({}, r[k], ...lanes(r).map((l) => l[k]));
  return result;
}
function laneOf(r, id) {
  const l =
    /^GOAL-\d{3,}$/.test(id) && Object.hasOwn(r.lanes || {}, id)
      ? r.lanes[id]
      : null;
  if (!l) throw Error("Goal 工作流不存在，请刷新。");
  l[parent] = r;
  return l;
}
export function automatic(r) {
  return (
    !!r && !terminal(r.phase) && (deskNeedsPoll(r) || teamPending(r) || needsTick(r) || lanes(r).some(needsTick))
  );
}
const json = (o) => JSON.stringify(o, null, 2) + "\n";
const terminal = (p) => ["closed", "rolled"].includes(p);
function get(src, n) {
  if (!Number.isSafeInteger(n) || n < 1) throw Error("迭代编号无效");
  const raw = src.read(ref(n));
  if (!raw) return null;
  const r = JSON.parse(raw);
  if (r.number !== n || r.schema !== "ans-iteration/v2")
    throw Error("迭代记录不兼容：" + n);
  r[original] = raw;
  return r;
}
function all(src) {
  return src
    .list(folder)
    .flatMap((p) => {
      const m = /\/ITER-([1-9]\d*)\.json$/.exec(p);
      return m ? [get(src, +m[1])] : [];
    })
    .sort((a, b) => b.number - a.number);
}
function save(src, r, journal, extra = []) {
  if (r[parent]) r = r[parent];
  for (const j of Object.values(joined(r).jobs)) {
    if (Buffer.byteLength(j.prompt, "utf8") <= 160000) continue;
    const input = "wiki/iterations/inputs/" + j.requestId + ".md",
      before = src.read(input);
    if (before !== null && before !== j.prompt)
      throw Error("派工输入快照发生冲突。");
    if (before === null)
      extra.push({ path: input, before: null, after: j.prompt });
    j.prompt =
      "请完整读取本项目内的工作单 " +
      input +
      "，遵守其中的阶段、授权范围和交付格式。工作单 SHA-256 " +
      hash(j.prompt);
  }
  const after = json(r);
  commit(
    src,
    [...extra, { path: ref(r.number), before: r[original] ?? null, after }],
    journal,
  );
  r[original] = after;
}
function conversation(src, n) {
  return JSON.parse(src.read(intakeRef(n)) || '{"turns":[],"total":0}');
}
function intake(src, r) {
  const ns = unique([
    r.number,
    ...r.inherited.map((x) => Number(x.split(":")[1])),
  ]);
  const allowed = new Set(r.inherited);
  return ns.flatMap((n) => {
    const items = [];
    let preceding = "";
    const transcript = conversation(src, n);
    for (const t of transcript.turns) {
      const reply =
        t.messages.filter((m) => m.role === "agent").at(-1)?.text || "";
      for (const m of t.messages.filter(
        (m) => m.role === "user" && !m.service && !m.decision,
      )) {
        if (n === r.number || allowed.has(m.key))
          items.push({
            id: m.key,
            text: m.text,
            thread: m.thread,
            turn: t.turnNumber,
            ...(t.turnId !== undefined ? { turnId: t.turnId } : {}),
            source: intakeRef(n),
            preceding,
            reply,
          });
      }
      if (reply) preceding = reply;
    }
    return [
      ...items,
      ...(transcript.decisions || []).filter(
        (e) => n === r.number || allowed.has(e.id),
      ),
    ];
  });
}
const jobsOf = (r) => Object.values(r.jobs);
function setJob(r, kind, title, prompt, task = "", parent = "", submittedAt = null) {
  const job = {
    key: randomUUID(),
    requestId: randomUUID(),
    kind,
    title,
    prompt,
    task,
    parent,
    status: "queued", thread: "", timingVersion:1, submittedAt, created:now(),
  };
  if (kind !== "build") observeReady(job, [], job.created);
  r.jobs[job.key] = job;
  return job;
}
function phase(r, ...allowed) {
  if (!allowed.includes(r.phase)) throw Error("当前阶段已变化，请刷新面板。");
}
const taskSet = members;
function fresh(row, src) {
  return (
    row?.result === "PASS" &&
    Object.entries(row.digests || {}).length > 0 &&
    Object.entries(row.digests).every(
      ([p, h]) => src.exists(p) && src.digest(p) === h,
    )
  );
}
function reviewable(row, v, src) {
  const cards = v.cards.filter((c) => c.goal === row?.id);
  const proof = row && reviewCoverage(v.goals.find(g=>g.id===row.id)?.coverage,row,src);
  return (
    proof?.total > 0 && proof.valid === proof.total && fresh(row, src) &&
    cards.length > 0 &&
    cards.every((c) => c.accepted && !c.blockers.length)
  );
}
const isGroupMain = (r) => !!(r?.main?.kind === "group" && r?.main?.roomId);
const hasMain = (r) => !!(r?.main?.thread || isGroupMain(r));
const mainRef = (r) =>
  isGroupMain(r) ? r.main.roomId : r?.main?.thread || "";
const jobRoleId = (j) => {
  if (j?.kind === "triage") return "triage";
  if (j?.role) return j.role;
  if (j?.kind === "pm") return "product_agent";
  if (j?.kind === "architect") return "architect_agent";
  if (j?.kind === "test") return "test_agent";
  if (j?.kind === "director" || j?.kind === "synthesis") return "director";
  return "";
};
async function postGroupNotice(src, r, host, text) {
  const master = r?.[parent] || r;
  if (
    !isGroupMain(master) ||
    master.main.autoNotice === false ||
    typeof host.groupPost !== "function"
  )
    return false;
  try {
    const clean = sanitizeNoticeText("[ANS 迭代 " + master.number + "] " + text).slice(0, 1950);
    await host.groupPost(src.root, master.main.roomId, {
      message: clean,
      notice: true,
    });
    delete master.main.lastNoticeError;
    return true;
  } catch (e) {
    master.main.lastNoticeError = String(e?.message || e).slice(0, 300);
    return false;
  }
}
async function rebindGroupSeat(src, r, j, host) {
  const master = r?.[parent] || r;
  if (
    !j?.thread ||
    !isGroupMain(master) ||
    master.main.autoRebind === false ||
    typeof host.groupRebind !== "function"
  )
    return;
  const roleId = jobRoleId(j);
  if (!roleId) return;
  const seat = resolveSeatHandle(src, master, roleId);
  if (!seat) return;
  master.main.rebinds ??= {};
  try {
    await host.groupRebind(src.root, master.main.roomId, {
      member: seat,
      threadId: j.thread,
      note: j.title,
    });
    master.main.rebinds[roleId] = {
      seat,
      threadId: j.thread,
      title: j.title,
      at: now(),
    };
  } catch (e) {
    master.main.rebinds[roleId] = {
      seat,
      threadId: j.thread,
      title: j.title,
      at: now(),
      error: String(e?.message || e).slice(0, 300),
    };
  }
}
function resolveLocalAnsSourceDir(dataDir) {
  if (!dataDir) return "";
  try {
    const raw = fs.readFileSync(path.join(dataDir, "ans-source.json"), "utf8");
    const cfg = JSON.parse(raw);
    if (cfg?.mode === "local" && typeof cfg.localPath === "string" && cfg.localPath.trim() && fs.existsSync(cfg.localPath.trim())) {
      return cfg.localPath.trim();
    }
  } catch { /* ignore */ }
  return "";
}
function detectLocalPlaywrightCore() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE_PATH,
    "/opt/homebrew/lib/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core",
    "/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core",
    "/usr/local/lib/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core",
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch { /* ignore */ }
  }
  return "";
}
const THINKING_RANK = { "": 0, none: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 };
const WARM_REUSE_MAX_DEPTH = 3; // Up to 4 sequential slices on 1 warm thread (depth 0..3)
export const WARM_REUSE_MAX_PRIOR_TOKENS = 2_000_000; // V2.2 circuit breaker against quadratic KV snowballing
export const ESCALATION_STRIKE_THRESHOLD = 2; // V2.2 auto-escalate after 2 consecutive execution failures

function thinkingRank(value) {
  return THINKING_RANK[String(value || "").trim().toLowerCase()] ?? 0;
}
function hasConfiguredBinding(b) {
  return !!(b && (b.hostRole || b.harness || b.model || b.thinking));
}
function isHigherTierBinding(candidateBinding, currentBinding, hostRoles) {
  if (!hasConfiguredBinding(candidateBinding)) return false;
  const profileOf = (b) => {
    const meta = b?.hostRole ? hostRoles.find((h) => h.slug === b.hostRole) : null;
    return {
      harness: b?.harness || meta?.harnessId || "codex",
      model: b?.model || meta?.model || "",
      thinking: b?.thinking || meta?.thinkingOptionId || "",
    };
  };
  const curProf = profileOf(currentBinding);
  const candProf = profileOf(candidateBinding);
  if (
    curProf.harness === candProf.harness &&
    curProf.model === candProf.model &&
    curProf.thinking === candProf.thinking
  ) {
    return false;
  }
  const candRank = thinkingRank(candProf.thinking);
  const curRank = thinkingRank(curProf.thinking);
  return (
    (candProf.model && curProf.model && candProf.model !== curProf.model && candRank >= curRank) ||
    (candProf.model === curProf.model && candRank > curRank) ||
    (!curProf.model && !!candProf.model)
  );
}
export function isUiGoalRound(round) {
  const rootRound = round?.[parent] || round;
  const req = String(rootRound?.team?.packet?.request || "").trim();
  const signals = Array.isArray(rootRound?.team?.triage?.signals)
    ? rootRound.team.triage.signals
    : [];
  return (
    signals.includes("ui_flow") ||
    /(2\.5D|canvas|浏览器|前端|界面|页面|视觉|游戏|UI|Web|HTML|视口)/i.test(req)
  );
}
export function isUiFoundationTask(r, j) {
  if (!r || !j || j.kind !== "build" || j.role !== "developer_agent" || !j.task)
    return false;
  if (!isUiGoalRound(r)) return false;
  const orderedTasks = Array.isArray(r.tasks) && r.tasks.length
    ? r.tasks
    : Object.keys(r.work || {});
  const devRoleOf = (tid) => {
    const specRole = r.implementation?.[tid]?.role;
    if (specRole) return specRole;
    const job = r.jobs?.[r.work?.[tid]];
    return job?.role || "";
  };
  const firstDevTask = orderedTasks.find((tid) => devRoleOf(tid) === "developer_agent");
  if (!firstDevTask || firstDevTask !== j.task) return false;
  const deps = Array.isArray(r.implementation?.[j.task]?.depends)
    ? r.implementation[j.task].depends
    : [];
  return !deps.some((d) => devRoleOf(d) === "developer_agent");
}
export function resolveBuildRuntimeBinding(src, r, j, roleId, hostRolesOverride = null) {
  const baseBinding = resolveRoleBinding(src, roleId);
  if (!isUiFoundationTask(r, j)) {
    return { binding: baseBinding, routedFromRole: "", routeReason: "" };
  }
  const archBinding = resolveRoleBinding(src, "architect_agent");
  const hostRoles = Array.isArray(hostRolesOverride) ? hostRolesOverride : listHostRoles();
  if (!isHigherTierBinding(archBinding, baseBinding, hostRoles)) {
    return { binding: baseBinding, routedFromRole: "", routeReason: "" };
  }
  return {
    binding: archBinding,
    routedFromRole: "architect_agent",
    routeReason: "ui_visual_foundation",
  };
}
export function resolveEscalatedRetryBinding(src, r, failedJob, hostRolesOverride = null) {
  if (
    !r ||
    !failedJob ||
    failedJob.kind !== "build" ||
    !failedJob.task ||
    !["developer_agent", "database_agent"].includes(failedJob.role) ||
    failedJob.routedFromRole
  ) {
    return { escalate: false, priorStrikes: 0 };
  }
  const priorStrikes = Object.values(r.jobs || {}).filter(
    (x) =>
      x &&
      x.kind === "build" &&
      x.task === failedJob.task &&
      x.status === "error" &&
      !x.routedFromRole &&
      (x.hostRole || "") === (failedJob.hostRole || "") &&
      (x.model || "") === (failedJob.model || "") &&
      (x.thinking || "") === (failedJob.thinking || ""),
  ).length;
  if (priorStrikes < ESCALATION_STRIKE_THRESHOLD) {
    return { escalate: false, priorStrikes };
  }
  const currentBinding = {
    hostRole: failedJob.hostRole || "",
    harness: failedJob.harness || "",
    model: failedJob.model || "",
    thinking: failedJob.thinking || "",
  };
  const hostRoles = Array.isArray(hostRolesOverride) ? hostRolesOverride : listHostRoles();
  for (const targetRole of ["architect_agent", "director"]) {
    const cand = resolveRoleBinding(src, targetRole);
    if (isHigherTierBinding(cand, currentBinding, hostRoles)) {
      return {
        escalate: true,
        binding: cand,
        routedFromRole: targetRole,
        routeReason: "two_strike_escalation",
        priorStrikes,
      };
    }
  }
  return { escalate: false, priorStrikes };
}
export function evaluateWarmBuildCandidate(r, j, maxPriorTokens = WARM_REUSE_MAX_PRIOR_TOKENS) {
  if (!r || !j || j.kind !== "build" || j.worktree)
    return { candidate: null, skippedReason: "", skippedTask: "", skippedTokens: 0 };
  if (!["developer_agent", "database_agent"].includes(j.role))
    return { candidate: null, skippedReason: "", skippedTask: "", skippedTokens: 0 };
  const all = Object.values(r.jobs || {});
  const rootRound = r?.[parent] || r;
  const busyThreads = new Set(
    all
      .filter((x) => x && x.key !== j.key && x.thread && (x.status === "running" || x.dispatching))
      .map((x) => x.thread),
  );
  // Group jobs by thread to find the latest job on each thread; never reuse a thread whose latest turn errored.
  const latestByThread = new Map();
  for (const x of all) {
    if (!x || x.key === j.key || !x.thread) continue;
    const prev = latestByThread.get(x.thread);
    const xStamp = String(x.finished || x.startedAt || x.created || "");
    const pStamp = prev ? String(prev.finished || prev.startedAt || prev.created || "") : "";
    if (!prev || xStamp >= pStamp) latestByThread.set(x.thread, x);
  }
  const candidates = [];
  let overBudget = null;
  for (const latest of latestByThread.values()) {
    if (latest.kind !== "build" || latest.status !== "done" || latest.worktree) continue;
    if (busyThreads.has(latest.thread)) continue;
    if ((latest.reuseDepth || 0) >= WARM_REUSE_MAX_DEPTH) continue;
    if (latest.role !== j.role) continue;
    if ((latest.hostRole || "") !== (j.hostRole || "")) continue;
    if ((latest.harness || "") !== (j.harness || "")) continue;
    if ((latest.model || "") !== (j.model || "")) continue;
    if ((latest.thinking || "") !== (j.thinking || "")) continue;
    const measured = rootRound?.measuredUsage?.[latest.thread]?.totalTokens;
    const jobTok = latest.usage?.totalTokens;
    const priorTokens = Math.max(
      Number.isFinite(measured) ? measured : 0,
      Number.isFinite(jobTok) ? jobTok : 0,
    );
    if (Number.isFinite(maxPriorTokens) && maxPriorTokens > 0 && priorTokens >= maxPriorTokens) {
      if (
        !overBudget ||
        String(latest.finished || "").localeCompare(String(overBudget.latest.finished || "")) > 0
      ) {
        overBudget = { latest, priorTokens };
      }
      continue;
    }
    candidates.push(latest);
  }
  candidates.sort((a, b) =>
    String(b.finished || b.created || "").localeCompare(String(a.finished || a.created || "")),
  );
  if (candidates[0]) {
    return { candidate: candidates[0], skippedReason: "", skippedTask: "", skippedTokens: 0 };
  }
  if (overBudget) {
    return {
      candidate: null,
      skippedReason: "prior_tokens_exceeded",
      skippedTask: overBudget.latest.task || "",
      skippedTokens: overBudget.priorTokens,
    };
  }
  return { candidate: null, skippedReason: "", skippedTask: "", skippedTokens: 0 };
}
export function findWarmBuildCandidate(r, j, maxPriorTokens = WARM_REUSE_MAX_PRIOR_TOKENS) {
  return evaluateWarmBuildCandidate(r, j, maxPriorTokens).candidate;
}
export function formatOriginalIntentBlock(round, maxChars = 1500) {
  const rootRound = round?.[parent] || round;
  const req = String(rootRound?.team?.packet?.request || "").trim();
  if (!req) return "";
  const clipped = req.length > maxChars ? req.slice(0, maxChars) + "…(已截断，完整原文见迭代记录)" : req;
  const isUiGoal = isUiGoalRound(round);
  const lines = [
    "[ANS V2 用户原始诉求与体验防稀释锚点]",
    "以下为用户原始需求原文，所有拆解、开发与测试必须直接对标其中每项核心体验与视觉标准，严禁在多层转译中降级或偷换概念：",
    clipped,
  ];
  if (isUiGoal) {
    const pw = detectLocalPlaywrightCore();
    lines.push(
      "[ANS V2 前端视觉与真实浏览器门禁]",
      "- 禁止仅交付后台孤立函数或空白/扁平 2D 占位框；前端页面必须真实接线全部核心规则、HUD 状态、交互按钮与持久化闭环。",
      "- 浏览器真实 E2E 须启动项目真实静态/HTTP 服务，在 1280×800 与 1440×900 视口校验非空渲染画面、真实交互状态变化与零 console.error / pageerror。" +
        (pw ? `（本机检测到可用 playwright-core：${pw}，测试可通过 createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE_PATH || "${pw}") 启动 Headless Chrome 执行真浏览器校验。）` : ""),
    );
  }
  return lines.join("\n");
}
function injectPromptContext(prompt, block) {
  if (!block || typeof prompt !== "string") return prompt;
  const idx = prompt.lastIndexOf("\n");
  const tail = idx > 0 ? prompt.slice(idx + 1).trimStart() : "";
  if (idx > 0 && (tail.startsWith("{") || tail.startsWith("["))) {
    return `${prompt.slice(0, idx)}\n${block}${prompt.slice(idx)}`;
  }
  return `${prompt}\n${block}`;
}
async function launch(src, r, j, journal, host, ansSourceDir = "") {
  if (j.thread) return;
  const roleId = jobRoleId(j);
  if (roleId && !j.role) j.role = roleId;
  if (roleId && !j.runtimeBound) {
    const resolved =
      j.kind === "build"
        ? resolveBuildRuntimeBinding(src, r, j, roleId)
        : { binding: resolveRoleBinding(src, roleId), routedFromRole: "", routeReason: "" };
    const binding = resolved.binding;
    if (resolved.routedFromRole) {
      j.routedFromRole = resolved.routedFromRole;
      j.routeReason = resolved.routeReason;
    }
    if (binding.hostRole) j.hostRole = binding.hostRole;
    if (binding.harness) j.harness = binding.harness;
    if (binding.model) j.model = binding.model;
    if (binding.thinking) j.thinking = binding.thinking;
    if (binding.worktree && j.kind === "build" && j.task) {
      const iterNum = (r[parent] || r).number;
      j.worktree =
        "ans/iter-" +
        iterNum +
        "-" +
        j.task.toLowerCase().replace(/[^a-z0-9-]+/g, "-") +
        "-" +
        j.requestId.slice(0, 6);
    }
    j.runtimeBound = true;
  }
  if (
    j.routedFromRole === "architect_agent" &&
    j.routeReason === "ui_visual_foundation" &&
    !j.uiFoundationHintInjected &&
    typeof j.prompt === "string"
  ) {
    j.prompt = injectPromptContext(
      j.prompt,
      [
        "[ANS V2.1 UI 视觉基座升级路由]",
        "本任务为前端/视觉可玩基座（首个垂直切片），工作台已自动路由至架构级高档位模型执行。",
        "请一次交付高完成度视觉美学、真实立体/层次渲染与清晰的模块化分层（例如将渲染引擎、核心规则、关卡/数据与存储分离），使后续切片的经济模型开发角色只需沿既定接口扩充内容即可保持同等视觉品质。",
      ].join("\n"),
    );
    j.uiFoundationHintInjected = true;
  }
  if (
    ["pm", "architect", "build", "test"].includes(j.kind) &&
    !j.originalIntentInjected &&
    typeof j.prompt === "string"
  ) {
    try {
      const intentBlock = formatOriginalIntentBlock(r, 1500);
      if (intentBlock) {
        j.prompt = injectPromptContext(j.prompt, intentBlock);
        j.originalIntentInjected = true;
      }
    } catch { /* Non-fatal original intent injection. */ }
  }
  if (
    ["pm", "architect", "build", "test"].includes(j.kind) &&
    !j.decisionContextInjected &&
    typeof j.prompt === "string"
  ) {
    try {
      const decBlock = formatConfirmedDecisionsBlock(src.root, 900);
      if (decBlock) {
        j.prompt = injectPromptContext(j.prompt, decBlock);
        j.decisionContextInjected = true;
      }
    } catch { /* Non-fatal decision context injection. */ }
  }
  if (
    ["build", "test"].includes(j.kind) &&
    !j.contractAnchorInjected &&
    typeof j.prompt === "string"
  ) {
    try {
      const anchorBlock = formatContractAnchorBlock(src.root, 650);
      if (anchorBlock) {
        j.prompt = injectPromptContext(j.prompt, anchorBlock);
        j.contractAnchorInjected = true;
      }
    } catch { /* Non-fatal contract anchor injection. */ }
  }
  if (
    j.kind === "build" &&
    !j.buildAuthContextInjected &&
    typeof j.prompt === "string"
  ) {
    try {
      const doneJobs = Object.values(r.jobs || {}).filter(
        (x) => x.kind === "build" && x.status === "done" && x.task,
      );
      const doneTasks = [...new Set(doneJobs.map((x) => x.task))];
      const hasDoneTest = doneJobs.some((x) => x.role === "test_agent");
      const lines = [
        "[ANS 工作台构建授权与交付口径]",
        "1) Owner 已通过工作台拍板授权本轮构建，严禁因 TASK md 缺少独立授权字段而拒工。",
        `2) 工作台已核验交付的前置任务：${doneTasks.length ? doneTasks.join("、") : "暂无（本任务为起始前置任务）"}（以工作台交付态为准，即使前置 TASK md 仍标 in_progress/review 也不得据此阻塞）。`,
        "3) TASK required_evidence 所列路径为本任务需产出的真实核验报告文件（工作台授权创建，非待人工上传附件）。",
      ];
      if (j.role === "test_agent") {
        lines.push(
          `4) 请使用与项目主技术栈一致的原生测试框架（Node.js 零依赖项目须用内置 node --test 与 .test.mjs/.test.js，禁止 pytest/Python）。前置 TDD 任务用 evidence.py run --task ${j.task || "TASK-XXX"} --phase red；若对应业务实现已由前置 developer_agent 交付导致新测试直接全绿，请改用 \`python3 .ai/tools/evidence.py run --task ${j.task || "TASK-XXX"} --phase verify ...\` 留存绑定验证证据，并调用 \`python3 .ai/tools/transition_task.py ${j.task || "TASK-XXX"} --to in_progress --role test --actor Codex --ref <evidence>\` 更新状态后返回 delivered，严禁因 RED_DID_NOT_FAIL 自锁。`,
        );
      } else {
        lines.push(
          hasDoneTest
            ? `4) Node.js 零依赖项目须用内置 node --test（.test.mjs）并统一复用已冻结单一 CLI 入口与共享存储层；若有上游 RED 请跑 \`evidence.py run --task ${j.task || "TASK-XXX"} --phase green\`，否则跑 \`--phase verify\` 留存绑定证据；交付前运行 \`python3 .ai/tools/transition_task.py ${j.task || "TASK-XXX"} --to review --role dev --actor Codex --ref <evidence>\` 推进状态（不要手改 Status History），并在最终 JSON 的 reusedLessons 字段上报引用的 LRN 编号。`
            : `4) Node.js 零依赖项目须用内置 node --test（.test.mjs）并统一冻结/复用单一 CLI 入口与共享存储层；当前依赖链尚无上游 test_agent RED，工作台授权直接实现并自跑真实测试（用 \`evidence.py run --task ${j.task || "TASK-XXX"} --phase verify\` 或前置契约结构校验留存证据），运行 \`python3 .ai/tools/transition_task.py ${j.task || "TASK-XXX"} --to review --role dev --actor Codex --ref <evidence>\` 后返回 delivered，严禁等待下游测试导致死锁。`,
        );
      }
      j.prompt = injectPromptContext(j.prompt, lines.join("\n"));
      j.buildAuthContextInjected = true;
    } catch { /* Non-fatal build context injection. */ }
  }
  if (roleId && !j.recalledLessons && typeof j.prompt === "string") {
    try {
      const rootRound = r[parent] || r;
      const recalled = recallRoleLessons({
        projectDir: src.root,
        ansSourceDir,
        role: roleId,
        signals: rootRound.team?.triage?.signals || [],
        queryText: `${j.title || ""} ${j.task || ""} ${rootRound.team?.packet?.request || ""}`,
        maxItems: 3,
        maxChars: 650,
      });
      if (recalled.items.length && recalled.block) {
        j.recalledLessons = recalled.items;
        j.prompt = injectPromptContext(j.prompt, recalled.block);
      }
    } catch { /* Non-fatal recall failure must never block job dispatch. */ }
  }
  const warmEval =
    typeof host.continue === "function"
      ? evaluateWarmBuildCandidate(r, j)
      : { candidate: null, skippedReason: "", skippedTask: "", skippedTokens: 0 };
  const warmPrev = warmEval.candidate;
  if (warmPrev && !j.warmContextInjected && typeof j.prompt === "string") {
    j.prompt = injectPromptContext(
      j.prompt,
      [
        "[ANS V2.1 热会话接续]",
        `你已在当前会话中完成前置切片 ${warmPrev.task || "前序任务"}，仓库目录结构、已写源码与契约背景均保留在上下文中。`,
        `请勿从头全量重读未变更的历史文件；仅增量读取本任务（${j.task || "当前任务"}）要求及上游新增变更（如测试角色刚落盘的黑盒验收套件），直接接续编码、运行真实测试并按要求留存证据与推进任务状态。`,
      ].join("\n"),
    );
    j.warmContextInjected = true;
  } else if (
    warmEval.skippedReason === "prior_tokens_exceeded" &&
    !j.warmContextInjected &&
    typeof j.prompt === "string"
  ) {
    j.warmReuseSkippedReason = warmEval.skippedReason;
    j.warmReuseSkippedTokens = warmEval.skippedTokens;
    j.prompt = injectPromptContext(
      j.prompt,
      [
        "[ANS V2.2 热会话阈值换新]",
        `前置切片 ${warmEval.skippedTask || "前序任务"} 已交付但累计上下文达 ${warmEval.skippedTokens.toLocaleString("en-US")} tokens（超过 2,000,000 阈值），工作台已自动切换全新精简会话以避免多轮上下文雪球膨胀。`,
        `请仅读取本任务（${j.task || "当前任务"}）直接相关的源码与验收测试，快速增量实现并跑通验证。`,
      ].join("\n"),
    );
    j.warmContextInjected = true;
  }
  firstAttempt(j,now());
  j.dispatching = true;
  save(src, r, journal); // Store the request ID and exact payload before calling the Host.
  try {
    if (warmPrev && typeof host.continue === "function") {
      try {
        const cont = await host.continue(src.root, warmPrev.thread, {
          ...j,
          previousTurnId: warmPrev.completedTurnId || "",
        });
        j.thread = cont?.threadId || warmPrev.thread;
        j.reusedThread = true;
        j.reusedFromJob = warmPrev.key;
        j.reusedFromTask = warmPrev.task || "";
        j.reuseDepth = (warmPrev.reuseDepth || 0) + 1;
        j.previousTurnId = cont?.previousTurnId || warmPrev.completedTurnId || "";
        if (cont?.turnId) j.expectedTurnId = cont.turnId;
      } catch (contErr) {
        j.warmReuseFallback = String(contErr?.message || contErr).slice(0, 240);
        delete j.reusedThread;
        delete j.reusedFromJob;
        delete j.reusedFromTask;
        delete j.previousTurnId;
        delete j.expectedTurnId;
        j.thread = await host.start(src.root, j, j.parent || undefined);
      }
    } else {
      j.thread = await host.start(src.root, j, j.parent || undefined);
    }
    j.status = "running";
    if (j.timingVersion) j.startedAt ||= now();
    delete j.error;
    await rebindGroupSeat(src, r, j, host);
  } catch (e) {
    j.status = "dispatch-error";
    j.error = e.message;
  }
  delete j.dispatching;
  save(src, r, journal);
}
async function syncMain(src, r, journal, host) {
  if (!hasMain(r) || r.archived) return conversation(src, r.number);
  const p = intakeRef(r.number),
    before = src.read(p),
    c = conversation(src, r.number);
  if (isGroupMain(r)) {
    if (typeof host.groupRead !== "function") return c;
    const roomId = r.main.roomId;
    let fromSeq = Math.max(1, (c.groupLastSeq || 0) + 1);
    const turns = new Map(c.turns.map((t) => [t.turnNumber, t]));
    let maxSeq = c.groupLastSeq || 0;
    for (let page = 0; page < 5; page++) {
      const snap = await host.groupRead(src.root, roomId, fromSeq, 200);
      const msgs = Array.isArray(snap?.messages) ? snap.messages : [];
      if (!msgs.length) break;
      for (const m of msgs) {
        const seq = Number(m.seq || 0);
        if (!Number.isSafeInteger(seq) || seq < 1) continue;
        if (seq > maxSeq) maxSeq = seq;
        const role =
          m.senderType === "user"
            ? "user"
            : m.senderType === "system"
              ? "system"
              : "agent";
        const rawContent = String(m.content || "");
        const content = stripGroupMentionLinks(rawContent);
        const attachments = Array.isArray(m.attachments)
          ? m.attachments
              .filter((a) => a && typeof a === "object" && typeof a.path === "string" && a.path.trim())
              .slice(0, 12)
              .map((a) => ({
                kind: a.kind === "image" ? "image" : "file",
                name: String(a.name || a.path.split(/[\\/]/).pop() || "attachment"),
                path: a.path.trim(),
              }))
          : [];
        const key = "G:" + r.number + ":" + seq;
        const prior = turns
          .get(seq)
          ?.messages.find((row) => row.key === key && row.text === content);
        const decision =
          prior?.decision ||
          (role === "user" ? classify(r, { role: "user", text: content }, seq) : null);
        turns.set(seq, {
          turnNumber: seq,
          status: "completed",
          messages: [
            {
              ...(decision ? { decision } : {}),
              key,
              seq,
              role,
              sender:
                m.senderDisplayName ||
                m.senderName ||
                m.senderHandle ||
                (role === "user" ? "你" : role === "system" ? "系统" : "成员"),
              senderHandle: m.senderHandle || "",
              senderMemberId: m.senderMemberId || "",
              text: content,
              ...(attachments.length ? { attachments } : {}),
              thread: m.senderThreadId || roomId,
              service:
                role === "system" ||
                decision?.kind === "service" ||
                (r.relays || []).some((x) => x.text === content || x.text === rawContent),
            },
          ],
        });
      }
      if (!snap?.hasMore || maxSeq < fromSeq) break;
      fromSeq = maxSeq + 1;
    }
    c.groupLastSeq = maxSeq;
    c.total = Math.max(c.total || 0, maxSeq);
    c.turns = [...turns.values()].sort((a, b) => a.turnNumber - b.turnNumber);
    const after = json(c);
    const changes = after === before ? [] : [{ path: p, before, after }];
    if (deskMode(r) === "decisions" && r.decisionDeskState?.pending?.length) {
      const state = deskState(r),
        old = digest([state.cursor, state.candidates]);
      const last = c.turns.at(-1);
      state.cursor = {
        thread: "group:" + roomId,
        turn: c.total,
        item: last?.messages.at(-1)?.key || "",
        turnId: "",
      };
      state.candidates ??= {};
      for (const t of c.turns.filter((x) => x.turnNumber > (state.scannedTurn || 0)))
        for (const m of t.messages) {
          const d = m.decision;
          if (
            d?.kind === "candidate" &&
            state.pending.some((p) => p.id === d.decisionId && p.version === d.version)
          )
            state.candidates[d.decisionId] = {
              version: d.version,
              option: d.option,
              text: d.answer,
              sourceId: m.key,
              turn: t.turnNumber,
            };
          if (
            d?.kind === "withdrawal" &&
            state.candidates[d.decisionId]?.version === d.version
          )
            delete state.candidates[d.decisionId];
        }
      state.scannedTurn = c.total;
      if (old !== digest([state.cursor, state.candidates])) {
        save(src, r, journal, changes);
        return c;
      }
    }
    if (changes.length) commit(src, changes, journal);
    return c;
  }
  if (!r.main?.thread) return c;
  // Re-read the last turn since a running turn can acquire its final response or a steering message.
  let from = Math.max(1, c.total), total = 0, boundCard = false, rewound = false;
  const turns = new Map(c.turns.map((t) => [t.turnNumber, t]));
  const wires = new Map(
    Object.values(r.sends || {})
      .filter((s) => s.wire)
      .map((s) => [s.wire, s.text]),
  );
  do {
    const snap = await host.messages(src.root, r.main.thread, from, from + 49);
    if (snap.threadId !== r.main.thread || !Array.isArray(snap.turns))
      throw Error("主会话读取结果不匹配");
    if (deskMode(r)==="decisions" && bindNativeQuestions(deskState(r),snap.pendingQuestions)) boundCard=true;
    total = snap.totalTurns;
    if (!Number.isSafeInteger(total) || total < 0)
      throw Error("无效主会话轮数。");
    if (
      from > 1 &&
      (total < c.total ||
        snap.turns.some(
          (t) =>
            turns.get(t.turnNumber)?.turnId &&
            t.turnId &&
            turns.get(t.turnNumber).turnId !== t.turnId,
        ))
    ) {
      turns.clear();rewound=true;
      c.total = 0;
      from = 1;
      if (total) continue;
    }
    for (const t of snap.turns) {
      const msgs = t.messages.map((m) => {
        const key="I:" + r.number + ":" + t.turnNumber + ":" + m.id;
        const prior=turns.get(t.turnNumber)?.messages.find(row=>row.key===key && row.text===m.text);
        const decision = prior?.decision || classify(r,m,t.turnNumber);
        return {
        ...(decision ? {decision} : {}),
        key,
        role: m.role,
        text:
          m.role === "user" && wires.has(m.text) ? wires.get(m.text) : m.text,
        thread: r.main.thread,
        service:
          m.role === "user" &&
          ((decision?.kind==="service") || (t.turnNumber === 1 && m.text === r.main.prompt) ||
            m.text === r.main.guidanceRelay?.text ||
            (r.relays || []).some((x) => x.text === m.text)),
      }; });
      turns.set(t.turnNumber, {
        turnNumber: t.turnNumber,
        ...(t.turnId !== undefined ? { turnId: t.turnId } : {}),
        status: t.status,
        messages: msgs,
      });
    }
    from += 50;
  } while (from <= total);
  c.total = total;
  c.turns = [...turns.values()]
    .filter((t) => t.turnNumber <= total)
    .sort((a, b) => a.turnNumber - b.turnNumber);
  const after = json(c);
  const changes = after === before ? [] : [{path:p,before,after}];
  if (deskMode(r)==="decisions" && r.decisionDeskState?.pending?.length) {
    const state=deskState(r), old=digest([state.cursor,state.candidates]);
    const last=c.turns.at(-1);
    if(rewound) {state.candidates={};state.scannedTurn=0;}
    state.cursor={thread:r.main.thread,turn:c.total,item:last?.messages.at(-1)?.key || "",turnId:last?.turnId || ""};
    state.candidates??={};
    for (const t of c.turns.slice(Math.max(0,(state.scannedTurn||0)-1))) for(const m of t.messages) {
      const d=m.decision;
      if(d?.kind==="candidate" && state.pending.some(p=>p.id===d.decisionId && p.version===d.version))
        state.candidates[d.decisionId]={version:d.version,option:d.option,text:d.answer,sourceId:m.key,turn:t.turnNumber,
          ...(d.nativeQuestionId?{nativeQuestionId:d.nativeQuestionId,cardObserved:!!d.cardObserved}:{})};
      if(d?.kind==="withdrawal" && state.candidates[d.decisionId]?.version===d.version) delete state.candidates[d.decisionId];
    }
    state.scannedTurn=c.total;
    if (boundCard || old!==digest([state.cursor,state.candidates])) {save(src,r,journal,changes);return c;}
  }
  if (changes.length) commit(src, changes, journal);
  return c;
}
function retroDue(r, v) {
  return (
    !!r.followUp &&
    !r.followUp.result &&
    ((r.followUp.trigger === "交接" &&
      (members(joined(r), v).some((c) =>
        c.handoffs.some(
          (h) => h.time && Date.parse(h.time) >= Date.parse(r.created),
        ),
      ) ||
        Object.values(joined(r).jobs).some(
          (j) =>
            j.kind === "build" &&
            j.status === "done" &&
            j.finished >= r.created,
        ))) ||
      (r.followUp.trigger === "回归" &&
        [r, ...lanes(r)].some((l) =>
          ["built", "test", "review"].includes(l.phase),
        )) ||
      (r.followUp.trigger === "Review" &&
        [r, ...lanes(r)].some((l) => l.phase === "review")))
  );
}
function teamContext(src, r, v, goalKey) {
  const draft = goalKey ? goalDrafts(r).find(g => g.key === goalKey) : null;
  if (goalKey && !draft) throw Error("Goal 草案已变化，请重新选择。");
  const existing = draft?.existingGoal ? v.goals.find(g => g.id === draft.existingGoal) : null;
  const document = existing ? src.read(existing.ref) : null;
  if (draft?.existingGoal && (!existing?.approved || !document))
    throw Error("请先核对结转 Goal 的 ANS 正本和批准记录，再请团队分析。");
  const approvedContract = existing ? { id: existing.id, ref: existing.ref, markdown: document, sha256: hash(document), rule: contractRule } : null;
  const records = intake(src, r).filter(i =>
    !["dismissed", "deferred"].includes(r.decisions[i.id]) &&
    (!Array.isArray(r.decisions[i.id]) || draft?.intakes.includes(i.id))
  );
  // A staged panel entry can precede inherited entries on the next read.
  const stamp = (entries = records) => digest([
    draft, r.decisionHistory || [], document,
    entries.map(i => [i.id, i.text]).sort((a, b) => a[0].localeCompare(b[0])),
  ]);
  return { draft, records, stamp, approvedContract, owner: r.manager || existing?.owner || "" };
}
function dependencyReasons(r, job, v, shared) {
  if (job.kind !== "build" || job.status !== "queued") return [];
  const card = v.cards.find(c => c.id === job.task);
  if (!card) return ["任务正本不可用"];
  return unique([...card.blockers, ...dependencyWaits(r,v,card,shared)].map(String));
}
function updateBuildReadiness(r,v) {
  const shared = joined(r[parent] || r), at = now();
  for (const key of Object.values(r.work)) {
    const j = r.jobs[key];
    if (j?.kind === "build" && j.status === "queued") observeReady(j,dependencyReasons(r,j,v,shared),at);
  }
}
function jobRecords(r,v,shared,at) {
  const active = new Set();
  if (r.phase === "build") {
    for (const [task,key] of Object.entries(r.work)) {
      const card = v.cards.find(c => c.id === task);
      if (eligibleScope(r,{id:task}) && !card?.accepted && !["accepted","carry"].includes(r.outcomes[card?.goal]))
        active.add(key);
    }
  } else if (r.jobs[r.current]?.kind === r.phase) active.add(r.current);
  const teamKeys = new Set();
  if (r.team && !r.team.pending && ["triage","analysis","synthesis"].includes(r.team.phase)) {
    if (r.team.triageJob) teamKeys.add(r.team.triageJob);
    for (const m of r.team.members) teamKeys.add(m.key);
    if (r.team.director) teamKeys.add(r.team.director);
  }
  return jobsOf(r).map(job => {
    const superseded =
      (job.kind === "build" && job.task && r.work[job.task] && r.work[job.task] !== job.key) ||
      (job.kind !== "build" && !teamKeys.has(job.key) && r.current && r.current !== job.key && r.jobs[r.current]?.kind === job.kind && ["error", "dispatch-error"].includes(job.status));
    return {
      job,
      superseded: Boolean(superseded),
      goal: (job.task && v.cards.find(c => c.id === job.task)?.goal) ||
        (teamKeys.has(job.key) && r.team.packet.goalKey) || (r.goals.length === 1 ? r.goals[0] : ""),
      active: !terminal(r.phase) && (active.has(job.key) || teamKeys.has(job.key)),
      view:timing(job,dependencyReasons(r,job,v,shared),at),
    };
  });
}
function publicRound(src, r, v, child = false, shared = joined(r), at = Date.parse(r.ended) || Date.now(), closed = terminal(r.phase)) {
  const records = jobRecords(r,v,shared,at);
  const allRecords = !child ? records.concat(lanes(r).flatMap(l => jobRecords(l,v,shared,at))) : records;
  const queue = queueSummary(new Map(allRecords.filter(row => row.active && !closed).map(row => [row.job.key,row])));
  const entries = child ? [] : intake(src, r),
    guide = r.regression || [];
  const suggestions = child
    ? []
    : replySuggestions(r, conversation(src, r.number));
  const promise = r.phase === "plan" && r.plan ? commitment(src, r, v) : null;
  const bindings = readBindings(src);
  const plannedBinding = (roleId) => {
    if (roleId === "triage") {
      const tb = bindings.triage;
      if (tb && (tb.hostRole || tb.harness || tb.model || tb.thinking)) return tb;
      return bindings.director;
    }
    return roleId === "director" ? bindings.director : bindings.roleBindings?.[roleId];
  };
  const storedRoom = isGroupMain(r)
    ? listGroupRoomsSync(codexhostDataDir()).find((x) => x.roomId === r.main.roomId) || null
    : null;
  const groupMembers =
    storedRoom?.members?.length ? storedRoom.members : r.main?.members || [];
  return {
    number: r.number,
    phase: r.phase,
    main: isGroupMain(r) ? "group:" + r.main.roomId : r.main?.thread || "",
    mainKind: r.main?.kind || "thread",
    mainGroup: isGroupMain(r)
      ? {
          roomId: r.main.roomId,
          roomTitle: storedRoom?.title || r.main.roomTitle || "",
          mode: storedRoom?.mode || "peer",
          leaderMemberId: storedRoom?.leaderMemberId || null,
          leaderDisplayName: storedRoom?.leaderDisplayName || null,
          leaderMuted: !!storedRoom?.leaderMuted,
          relayPaused: !!storedRoom?.relayPaused,
          memoryVersion: storedRoom?.memoryVersion || 0,
          memoryMaxBytes: storedRoom?.memoryMaxBytes || 4096,
          lastSeq: storedRoom?.lastSeq || 0,
          members: groupMembers,
          autoNotice: r.main.autoNotice !== false,
          autoRebind: r.main.autoRebind !== false,
          seatMap: r.main.seatMap || {},
          rebinds: r.main.rebinds || {},
          lastNoticeError: r.main.lastNoticeError || "",
        }
      : null,
    agentNotes: Array.isArray(r.agentNotes) ? r.agentNotes : [],
    mainError: r.main?.error || "",
    usage: child ? [] : usageRows(r,v.goals), usagePolicy:{reanalysisLimit:r.reanalysisLimit || 0},
    adviserRoles: child ? [] : advisers(src).map((role) => ({ id: role, name: teamRoleName(role) })),
    teamDispatchMode: child ? "" : bindings.teamDispatchMode || "triage",
    team: child ? null : teamView(r, at, (roleId) => plannedBinding(roleId)?.hostRole || ""), manager: r.manager || "", queue,
    archived: !!r.archived,
    from: r.from,
    goals: r.goals,
    tasks: joined(r).tasks,
    intakes: entries.map(({ preceding, reply, ...x }) => ({
      ...x,
      decision: r.decisions[x.id] || "open",
    })),
    late: entries.filter((x) => !(r.snapshot || []).includes(x.id)).length,
    director: r.director || null,
    stories: r.stories || [],
    plan: r.plan || [],
    ...(promise ? { commitment: promise } : {}),
    signedCommitment: r.approvedCommitment || null,
    planHash: promise?.signature || "",
    goalHash: r.director ? goalStamp(r, src, v) : "",
    outcomes: joined(r).outcomes,
    guide: guide.map((row) => ({
      ...row,
      current: fresh(row, src),
      coverage: reviewCoverage(v.goals.find(g=>g.id===row.id)?.coverage,row,src),
      canAccept: reviewable(row, v, src),
    })),
    jobs: records.map(({job,view,active,goal,superseded}) => {
      const cardOwner = job.task ? v.cards.find((c) => c.id === job.task)?.owner : "";
      const roleId = jobRoleId(job) || (cardOwner && /^[a-z0-9_]+$/i.test(cardOwner) ? cardOwner : "");
      const planned = !job.runtimeBound && roleId ? plannedBinding(roleId) : null;
      const effectiveHostRole = job.hostRole || planned?.hostRole || "";
      const effectiveWorktree =
        job.worktree || (planned?.worktree && job.kind === "build" ? "planned" : "");
      return {
        active,goal,
        ...(superseded ? {superseded:true} : {}),
        key:job.key,kind:job.kind,title:job.title,task:job.task,thread:job.thread,status:job.status,...view,
        ...(roleId ? {role:roleId} : {}),
        ...(effectiveHostRole ? {hostRole:effectiveHostRole} : {}),
        ...(effectiveWorktree ? {worktree:effectiveWorktree} : {}),
        ...(job.reusedThread ? {reusedThread:true, reusedFromTask:job.reusedFromTask || ""} : {}),
        ...(job.warmReuseSkippedReason ? {warmReuseSkippedReason:job.warmReuseSkippedReason, warmReuseSkippedTokens:job.warmReuseSkippedTokens || 0} : {}),
        ...(job.routedFromRole ? {routedFromRole:job.routedFromRole, routeReason:job.routeReason || "", ...(job.escalatedAfterStrikes ? {escalatedAfterStrikes:job.escalatedAfterStrikes} : {})} : {}),
        ...(job.error !== undefined ? {error:job.error} : {}),
        ...(job.summary !== undefined ? {summary:job.summary} : {}),
        ...(job.evidence !== undefined ? {evidence:job.evidence} : {}),
      };
    }),
    pendingCarry: !!r.pendingSources?.length,
    lastError: r.lastError || "",
    questions: openQuestions(r).map((q) => q.message),
    ...(child
      ? {}
      : {
          replySuggestions: suggestions,
          nextAction: nextAction(r, suggestions),
          issueRows: questions(r),
          draftRows: goalDrafts(r).map((g) => ({
            ...g,
            canonicalCriteria: (
              v.goals.find((x) => x.id === g.existingGoal)?.criteria || []
            ).map((id) => ({
              id,
              text: section(
                src.read(v.goals.find((x) => x.id === g.existingGoal).ref),
                id,
              ),
            })),
            approved: r.approvedDrafts?.[g.key] || "",
            heldIntakes: heldIntakes(r, g),
            held: questions(r)
              .filter((q) => holds(q, g.key))
              .map((q) => q.id),
          })),
          lanes: lanes(r).map((l) => ({
            ...publicRound(src, l, v, true, shared, at, closed),
            id: l.goals[0],
          })),
          standup: standup(joined(r), v, questions(r), joined(r)),
          decisionHistory: r.decisionHistory || [],
          followDue: retroDue(r, v),
          retroAction: r.retroAction || null,
          retroHash: digest(r.retroAction || null),
          followUp: r.followUp || null,
          followHash: digest(r.followUp || null),
        }),
    history: r.history || null,
    carried: r.carried || [],
    selectedCarry: r.selectedCarry || [],
  };
}
export function roundView(src, v, which) {
  const list = all(src),
    legacy = unique(v.goals.map((g) => g.number).filter(Boolean)).filter(
      (n) => !list.some((r) => r.number === n),
    );
  const choices = [
    ...list.map((r) => ({ number: r.number, phase: r.phase, legacy: false })),
    ...legacy.map((number) => ({ number, phase: "历史", legacy: true })),
  ].sort((a, b) => b.number - a.number);
  const number = choices.some((c) => c.number === which)
    ? which
    : choices[0]?.number;
  const r = list.find((x) => x.number === number);
  if(r) {
    const active=joined(r);
    const completed=new Set(Object.entries(active.work).filter(([,key])=>active.jobs[key]?.status==="done").map(([id])=>id));
    directDependencies(v.cards,v.stories,completed,active.implementation);
    const reports=[...(r.regression||[]),...lanes(r).flatMap(l=>l.regression||[])];
    for(const report of reports){
      const goal=v.goals.find(g=>g.id===report.id);
      if(goal) goal.coverage=reviewCoverage(goal.coverage,report,src);
    }
  }
  const round = r ? publicRound(src,r,v) : null;
  if (round) round.decisionDesk=deskView(src.root,r,round,v);
  return {
    rounds: choices,
    selectedNumber: number || 0,
    nextNumber: Math.max(0, ...choices.map((x) => x.number)) + 1,
    round,
  };
}

const STAGE_NAMES = ["待细化", "就绪", "进行中", "待验收", "完成"];
const PHASE_LABELS = {
  intake: "收集诉求",
  director: "导演分析中",
  clarify: "等待澄清",
  goals: "核对 Goal",
  pm: "产品拆解中",
  architect: "架构拆解中",
  plan: "核对任务拆分",
  build: "构建中",
  built: "待手动回归",
  test: "回归测试中",
  review: "人工 Review",
  closed: "已结束",
  rolled: "已结转",
};

/**
 * Generate a compact, strictly `@`-free Markdown engineering status brief for an ANS iteration.
 * Safe to quote or post into CodexHost Group Chat without accidentally waking teammates.
 */
export function formatIterationBrief(view, round, room = null, options = {}) {
  const compact = options.compact === true;
  const projectName = sanitizeNoticeText(view?.project || "ANS 项目");
  if (!round) {
    return `### ANS 看板 · ${projectName}\n_(当前尚未开启活跃迭代)_`;
  }
  const leader = room ? getRoomLeader(room) : null;
  const modeTags = [];
  if (leader) {
    modeTags.push(`领队: ${formatMemberLabel(leader)}${leader.status === "muted" ? " [静音]" : ""}`);
  }
  if (room?.relayPaused) modeTags.push("接力已暂停");
  const tagSeg = modeTags.length ? ` [${modeTags.join(" · ")}]` : "";
  const phaseLabel = PHASE_LABELS[round.phase] || round.phase;
  const pendingDecisions = (round.decisionDesk?.items || []).filter(
    (d) => !d.status || ["open", "pending"].includes(d.status),
  );
  const allJobs = [
    ...(round.jobs || []),
    ...(round.lanes || []).flatMap((l) => l.jobs || []),
  ];
  const runningJobs = allJobs.filter((j) => j.active && j.status === "running");
  const failedJobs = allJobs.filter(
    (j) => j.active && (j.status === "error" || j.status === "dispatch-error"),
  );
  const sprintCards = (view?.cards || []).filter(
    (c) =>
      (round.tasks || []).includes(c.id) ||
      ((round.goals || []).includes(c.goal) && c.iteration === "ITER-" + round.number),
  );
  const blockedCards = sprintCards.filter((c) => c.blockers?.length > 0);
  const doneCards = sprintCards.filter((c) => c.stage === 4 || c.accepted);

  const lines = [
    sanitizeNoticeText(
      `### ANS ITER-${round.number} · ${projectName}${tagSeg} · ${phaseLabel} (任务 ${sprintCards.length}，完成 ${doneCards.length}，阻塞 ${blockedCards.length}，待决 ${pendingDecisions.length}，运行中 ${runningJobs.length})`,
    ),
  ];

  if (pendingDecisions.length) {
    lines.push("", "**等人类拍板（未批准前不得推进）**");
    for (const item of pendingDecisions.slice(0, compact ? 3 : 6)) {
      lines.push(
        sanitizeNoticeText(`- [${item.kind}] ${item.title}${item.goal ? ` (${item.goal})` : ""}`),
      );
    }
  }

  if (failedJobs.length) {
    lines.push("", "**运行异常待处理**");
    for (const j of failedJobs.slice(0, compact ? 2 : 5)) {
      lines.push(
        sanitizeNoticeText(`- ${j.title || j.task || j.role} · ${j.error || "派工或执行出错"}`),
      );
    }
  }

  if (runningJobs.length) {
    lines.push("", "**当前在岗运行**");
    for (const j of runningJobs.slice(0, compact ? 4 : 8)) {
      const roleLabel = j.role ? teamRoleName(j.role) : j.kind;
      const waitTag =
        j.pendingKind === "approval" || j.pendingKind === "question"
          ? ` [等人工:${j.pendingKind}]`
          : j.waitingFor
            ? " [等人工答复]"
            : " [运行中]";
      lines.push(
        sanitizeNoticeText(`- ${roleLabel}${waitTag}: ${j.title || j.task || j.kind}`),
      );
    }
  }

  const openCards = sprintCards.filter((c) => c.stage < 4);
  if (openCards.length) {
    lines.push("", "**本轮活跃任务**");
    for (const c of openCards.slice(0, compact ? 6 : 14)) {
      const flags = [];
      if (c.blockers?.length) flags.push("阻塞");
      if (c.gaps?.length) flags.push("缺证据");
      const owner = stripLeadingAt(c.owner || "未指派");
      lines.push(
        sanitizeNoticeText(
          `- **${c.id}** [${STAGE_NAMES[c.stage] || c.stage}] ${c.title} (${owner})${flags.length ? ` [${flags.join("/")}]` : ""}`,
        ),
      );
    }
  }

  const notes = (round.agentNotes || []).filter((n) => n.needsHuman || n.note);
  if (!compact && notes.length) {
    lines.push("", "**近期 Agent 过程备注（非正式验收）**");
    for (const n of notes.slice(-5)) {
      lines.push(
        sanitizeNoticeText(
          `- ${n.taskId || "本轮"} (${stripLeadingAt(n.actor || n.role || "agent")})${n.needsHuman ? " [NEEDS_HUMAN]" : ""}: ${n.note}`,
        ),
      );
    }
  }
  return lines.join("\n");
}
function carry(src, prev, v) {
  const goals = prev
    ? prev.goals
    : v.goals
        .filter(
          (g) => g.number === Math.max(0, ...v.goals.map((x) => x.number || 0)),
        )
        .map((g) => g.id);
  const tasks = prev
    ? taskSet(prev, v)
    : v.cards.filter((c) => goals.includes(c.goal));
  const complete = (id) => {
    const cs = tasks.filter((c) => c.goal === id);
    return (
      prev?.outcomes[id] === "accepted" ||
      (!prev && cs.length && cs.every((c) => c.accepted))
    );
  };
  const carryGoals = goals.filter((id) => !complete(id)),
    carryTasks = tasks
      .filter((c) => !c.accepted && !complete(c.goal))
      .map((c) => c.id);
  const inherited = prev
    ? intake(src, prev)
        .filter((i) => {
          const d = prev.decisions[i.id];
          return (
            d !== "dismissed" &&
            (!Array.isArray(d) || d.some((g) => carryGoals.includes(g)))
          );
        })
        .map((i) => i.id)
    : [];
  return { goals: carryGoals, tasks: carryTasks, inherited };
}
function normalizeRole(c) {
  if (roles.includes(c.role)) return c.role;
  if (/DBA|数据[库]/i.test(c.owner)) return "database_agent";
  if (/test|测试/i.test(c.owner)) return "test_agent";
  return "developer_agent";
}
function buildJobs(r, v, repairIds, submittedAt = r.buildSubmittedAt || null) {
  const cards = taskSet(r, v).filter(
    (c) =>
      eligibleBuild(r, c) &&
      !c.accepted &&
      r.outcomes[c.goal] !== "carry" &&
      r.outcomes[c.goal] !== "accepted",
  );
  for (const c of cards) {
    if (repairIds && !repairIds.includes(c.id)) continue;
    if (!repairIds && c.stage === 3 && !c.gaps.length && !r.work[c.id])
      continue;
    const previous = r.jobs[r.work[c.id]];
    if (previous && !repairIds) continue;
    const spec = r.implementation?.[c.id],
      role = spec?.role || normalizeRole(c);
    const job = setJob(
      r,
      "build",
      c.id + " · " + role,
      buildPrompt({
        role,
        approvedSpecification: spec,
        retroFollowUp:
          (r[parent] || r).followUp?.trigger === "交接"
            ? (r[parent] || r).followUp
            : null,
        task: c.id,
        ref: c.ref,
        story: c.storyRef,
        acceptance: c.acs,
        dependencies: c.dependencies,
        gaps: c.gaps,
        findings: r.repairs?.[c.id] || "",
        previousThread: previous?.thread || null,
      }),
      c.id,
      previous?.thread || r.main?.thread,
      submittedAt,
    );
    if(r.buildDecisionReceipt && submittedAt===r.buildSubmittedAt) job.decisionReceipt=r.buildDecisionReceipt;
    job.role = role;
    r.work[c.id] = job.key;
  }
  updateBuildReadiness(r,v);
}
function extractReusedLessons(obj) {
  if (!Array.isArray(obj?.reusedLessons)) return [];
  const out = [];
  for (const item of obj.reusedLessons.slice(0, 10)) {
    if (typeof item === "string" && item.trim()) {
      out.push({ id: item.trim().replace(/^ANS-/i, ""), outcome: "helped", note: "" });
    } else if (item && typeof item === "object" && typeof item.id === "string" && item.id.trim()) {
      out.push({
        id: item.id.trim().replace(/^ANS-/i, ""),
        outcome: String(item.outcome || item.attribution || "helped").trim(),
        note: String(item.note || "").trim().slice(0, 240),
      });
    }
  }
  return out;
}
function parseDelivered(src, raw) {
  const obj = parseReply(raw);
  const summary = text(obj.summary, "交付说明", 8000);
  if (obj.outcome !== "delivered") throw Error(summary);
  if (
    !Array.isArray(obj.evidence) ||
    !obj.evidence.length ||
    obj.evidence.some((p) => !src.exists(safeRef(p)))
  )
    throw Error("交付缺少真实文件：" + summary);
  const reusedLessons = extractReusedLessons(obj);
  return { summary, evidence: obj.evidence, ...(reusedLessons.length ? { reusedLessons } : {}) };
}
function eligibleScope(r, c) {
  return !r.carried?.includes(c.id) || r.selectedCarry?.includes(c.id);
}
function eligibleBuild(r, card) {
  if (!eligibleScope(r, card)) return false;
  // A later edit to a project can add Tasks to the same Goal. Only signed rows
  // belong to this build. Old iterations without a saved commitment keep their original scope.
  const rows = r.approvedCommitment?.rows;
  return (
    r.phase !== "build" ||
    !Array.isArray(rows) ||
    rows.some((row) => typeof row.include !== "boolean") ||
    rows.some((row) => row.include && (row.taskId || row.id) === card.id)
  );
}
function activeGoalIds(r, v) {
  return r.goals.filter(
    (id) =>
      !["accepted", "carry"].includes(r.outcomes[id]) &&
      taskSet(r, v).some((c) => c.goal === id && eligibleScope(r, c)),
  );
}
function snapshot(cards) {
  return cards.map(
    ({
      id,
      title,
      stage,
      goal,
      priority,
      owner,
      blockers,
      gaps,
      accepted,
    }) => ({
      id,
      title,
      stage,
      goal,
      priority,
      owner,
      blockers,
      gaps,
      accepted,
    }),
  );
}

async function catchUp(src, r, journal, host) {
  for (const n of [...(r.pendingSources || [])]) {
    const prior = get(src, n);
    if (!prior) throw Error("找不到结转来源：迭代 " + n);
    await syncMain(src, prior, journal, host);
    for (const item of intake(src, prior)) {
      const d = prior.decisions[item.id];
      if (
        d === "dismissed" ||
        (Array.isArray(d) && !d.some((id) => r.goals.includes(id)))
      )
        continue;
      if (!r.inherited.includes(item.id)) {
        r.inherited.push(item.id);
        if (d === "deferred" || Array.isArray(d)) r.decisions[item.id] = d;
      }
    }
    r.pendingSources = r.pendingSources.filter((x) => x !== n);
    save(src, r, journal);
  }
}
export function roundService(host, extensionDir, dataDir = "") {
  const launchWithRecall = (src, r, j, journal) =>
    launch(src, r, j, journal, host, resolveLocalAnsSourceDir(dataDir));
  async function execute(src, v, p, journal, submittedAt, decision) {
    const actionJob = (round,kind,title,prompt,task = "",parent = "") => {
      const job=setJob(round,kind,title,prompt,task,parent,submittedAt);
      if (decision) job.decisionReceipt=decision.id;
      return job;
    };
    if (p.expectedRoot !== src.root)
      throw Error("项目已切换，请重新打开操作。");
    const number = p.number;
    if (!Number.isSafeInteger(number) || number < 1) throw Error("无效迭代");
    const allRounds = all(src);
    let r = get(src, number);
    const saveR = (files = []) => save(src,r,journal,files);
    const saveDecision = (files = []) => {
      if (decision && !decision.saved) {
        const root=r[parent] || r, state=deskState(root);
        const resultGoal = decision.kind==="goal" && decision.option!=="__custom" ? root.team?.selected?.goal : null;
        const {saved,...record}=decision;
        state.receipts??=[];
        state.receipts.push({...record,resultGoal:resultGoal||null});
        state.pending=(state.pending||[]).filter(x=>x.id!==decision.decisionId || x.version!==decision.version);
        decision.saved=true;
        if (decision.kind==="build" && decision.option==="start") r.buildDecisionReceipt=decision.id;
      }
      saveR(files);
    };
    const readMain = () => syncMain(src, r, journal, host);
    if (p.op === "open") {
      if (r) return { number };
      const max = Math.max(
        v.nextNumber - 1,
        0,
        ...allRounds.map((x) => x.number),
      );
      if (number !== max + 1) throw Error("迭代编号已变化，请刷新。");
      const prev = allRounds[0];

      const c = carry(src, prev ? joined(prev) : null, v),
        extra = [];
      r = {
        schema: "ans-iteration/v2", decisionDeskState:{mode:"decisions",pending:[],receipts:[],deliveries:{},candidates:{}},
        manager:prev?.manager||"", reanalysisLimit:prev?.reanalysisLimit || 0,
        number,
        created: now(),
        from: max || null,
        phase: "intake",
        ...c,
        carried: [...c.tasks],
        selectedCarry: [],
        pendingSources: unique([
          ...(prev?.pendingSources || []),
          ...(prev?.main?.thread && !prev.archived ? [prev.number] : []),
        ]),
        decisions: {},
        work: {},
        jobs: {},
        outcomes: {},
        relays: [],
      };
      const projectBindings = readBindings(src);
      if (projectBindings.groupChat?.defaultRoomId) {
        r.main = {
          kind: "group",
          roomId: projectBindings.groupChat.defaultRoomId,
          roomTitle: "",
          members: [],
          autoNotice: projectBindings.groupChat.autoNotice !== false,
          autoRebind: projectBindings.groupChat.autoRebind !== false,
          seatMap: { ...(projectBindings.groupChat.seatMap || {}) },
          rebinds: {},
        };
      }
      if (prev?.retroAction)
        r.followUp = { ...prev.retroAction, from: prev.number, result: null };
      else if (prev?.followUp && !prev.followUp.result)
        r.followUp = { ...prev.followUp };
      if (prev) {
        const prior = joined(prev);
        for (const id of c.tasks) {
          const j = prior.jobs[prior.work[id]];
          if (j) {
            r.jobs[j.key] = { ...j };
            r.work[id] = j.key;
          }
        }
        for (const id of c.inherited) {
          const old = prev.decisions[id];
          if (old === "deferred") r.decisions[id] = "deferred";
          else if (Array.isArray(old))
            r.decisions[id] = old.filter((g) => c.goals.includes(g));
        }
        if (!terminal(prev.phase)) {
          prev.history = snapshot(taskSet(joined(prev), v));
          prev.phase = "rolled";
          prev.ended = now();
          extra.push({
            path: ref(prev.number),
            before: prev[original],
            after: json(prev),
          });
        }
      }
      saveR(extra);
      return { number };
    }
    if (!r) throw Error("请先开启本轮迭代。");
    if (p.op === "setUsagePolicy") {
      if (terminal(r.phase) || p.lane || !Number.isSafeInteger(p.reanalysisLimit) || p.reanalysisLimit < 0 || p.reanalysisLimit > 50)
        throw Error("请在当前迭代设置 0 至 50 之间的分析版本数。");
      r.reanalysisLimit = p.reanalysisLimit;
      saveR();
      return {number};
    }
    if (p.op === "measureUsage") {
      if (p.lane) throw Error("请从本轮用量读取会话计量。");
      const ids=[...new Set([r.main?.thread,...[r,...lanes(r)].flatMap(l=>Object.values(l.jobs).map(j=>j.thread))].filter(Boolean))];
      const fresh=await readMeters(src.root,ids);
      if (Object.keys(fresh).length) {
        r.measuredUsage={...r.measuredUsage,...fresh};
        saveR();
      }
      return {number,measured:Object.keys(fresh).length,runs:ids.length};
    }
    const rootRound = r;
    if (p.lane) {
      if (terminal(r.phase)) throw Error("历史迭代只读。");
      if (
        ![
          "carrySelection",
          "revise",
          "build",
          "test",
          "review",
          "retry",
          "refineCarry",
        ].includes(p.op)
      )
        throw Error("该操作属于迭代，而非单个 Goal");
      r = laneOf(r, p.lane);
    } else if (
      lanes(r).length &&
      [
        "approveGoals",
        "build",
        "test",
        "review",
        "revise",
        "carrySelection",
      ].includes(p.op)
    )
      throw Error("请选择具体 Goal 后操作。");
    async function ensureMain() {
      if (isGroupMain(r)) {
        if (!r.main.members?.length && typeof host.groupList === "function") {
          try {
            const listed = await host.groupList(src.root);
            const found = listed?.rooms?.find((x) => x.roomId === r.main.roomId);
            if (found) {
              r.main.roomTitle = found.title || r.main.roomTitle || "";
              r.main.members = found.members || [];
              saveR();
            }
          } catch {
            /* Keep existing group binding even if room list refresh fails. */
          }
        }
        return;
      }
      if (!r.main && !terminal(r.phase)) {
        r.main = {
          kind: "thread",
          requestId: randomUUID(),
          title: "迭代 " + number + " · 主会话",
          prompt:
            mainPrompt + (deskMode(r)==="decisions" ? decisionGuidance : intakeGuidance) + guidanceInstruction(extensionDir, src.root, number),
          guidanceVersion: 1,
        };
        saveR();
      }
      if (r.main && !r.main.thread && !terminal(r.phase)) {
        try {
          r.main.thread = await host.start(src.root, r.main);
          delete r.main.error;
          saveR();
        } catch (e) {
          r.main.error = e.message;
          saveR();
          throw e;
        }
      }
    }
    if (p.op === "listGroups") {
      if (typeof host.groupList !== "function")
        return { cliSupported: false, rooms: [] };
      return host.groupList(src.root);
    }
    if (p.op === "bindGroup") {
      if (terminal(r.phase)) throw Error("历史迭代不能切换主会话群聊。");
      const roomId = String(p.roomId || "").trim();
      if (!roomId) {
        if (r.main?.kind === "group") {
          r.main = r.main.previousThread
            ? {
                kind: "thread",
                thread: r.main.previousThread,
                guidanceVersion: 1,
              }
            : null;
          saveR();
        }
        return { number, mainKind: r.main?.kind || "thread" };
      }
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          roomId,
        )
      )
        throw Error("群聊编号格式无效：" + roomId);
      let roomTitle = String(p.roomTitle || "").trim();
      let members = Array.isArray(p.members) ? p.members : [];
      if (typeof host.groupList === "function") {
        try {
          const listed = await host.groupList(src.root);
          const found = listed?.rooms?.find((x) => x.roomId === roomId);
          if (found) {
            roomTitle = found.title || roomTitle;
            members = found.members || members;
          }
        } catch {
          /* Allow binding with explicit roomId even if listing fails. */
        }
      }
      const prevThread =
        r.main?.kind === "group" ? r.main.previousThread || "" : r.main?.thread || "";
      const projectBindings = readBindings(src);
      r.main = {
        kind: "group",
        roomId,
        roomTitle: roomTitle || "迭代群聊",
        members,
        autoNotice:
          p.autoNotice !== undefined
            ? !!p.autoNotice
            : projectBindings.groupChat?.autoNotice !== false,
        autoRebind:
          p.autoRebind !== undefined
            ? !!p.autoRebind
            : projectBindings.groupChat?.autoRebind !== false,
        seatMap:
          p.seatMap && typeof p.seatMap === "object"
            ? p.seatMap
            : { ...(projectBindings.groupChat?.seatMap || {}) },
        rebinds: r.main?.rebinds || {},
        ...(prevThread ? { previousThread: prevThread } : {}),
      };
      saveR();
      await readMain();
      return { number, mainKind: "group", roomId, roomTitle: r.main.roomTitle };
    }
    if (p.op === "enableDecisions") {
      if (terminal(r.phase)) throw Error("历史迭代不能切换会话模式。");
      deskState(r).mode="decisions";
      await ensureMain(); saveR(); return {number};
    }
    if (p.op === "chat") {
      await ensureMain();
      const c = r.archived ? conversation(src, number) : await readMain();
      const pub = publicRound(src, r, v);
      return {
        thread: r.main?.thread || "",
        mainKind: r.main?.kind || "thread",
        group: pub.mainGroup,
        archived: !!r.archived,
        total: c.total,
        nextAction: nextAction(r, replySuggestions(r, c)),
        guidanceBound: isGroupMain(r) ? true : r.main?.guidanceVersion === 1,
        panelDecisions: c.decisions || [],
        decisionDesk:deskView(src.root,r,pub,v),
        turns: c.turns.slice(-100),
      };
    }
    if (p.op === "agentProgressNote") {
      if (terminal(r.phase)) throw Error("历史迭代只读，不能写入过程备注。");
      const taskId = String(p.taskId || "").trim().slice(0, 64);
      const role = String(p.role || "").trim().slice(0, 64);
      const actor = stripLeadingAt(String(p.actor || role || "agent")).slice(0, 80) || "agent";
      const note = sanitizeNoticeText(String(p.note || "").trim()).slice(0, 500);
      const needsHuman = p.needsHuman === true;
      const candidateEvidence = Array.isArray(p.candidateEvidence)
        ? p.candidateEvidence.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 12)
        : [];
      const skillsUsed = Array.isArray(p.skillsUsed)
        ? [...new Set(p.skillsUsed.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 16)
        : [];
      if (!note && !needsHuman && !candidateEvidence.length && !skillsUsed.length) {
        throw Error("请至少提供一条进展说明、待人类确认标记、候选证据路径或已用 Skill。");
      }
      r.agentNotes ??= [];
      const entry = {
        id: randomUUID(),
        taskId,
        role,
        actor,
        note,
        needsHuman,
        candidateEvidence,
        skillsUsed,
        at: now(),
      };
      r.agentNotes.push(entry);
      if (r.agentNotes.length > 100) r.agentNotes = r.agentNotes.slice(-100);
      saveR();
      return {
        number,
        entry,
        governanceNotice:
          "已记录为非权威过程备注（wiki/iterations/ITER-" +
          number +
          ".json#agentNotes）。正式交付证据与业务验收仍须通过 ANS 门禁与人类 Owner 签收。",
      };
    }
    if (p.op === "groupPostBrief") {
      if (!isGroupMain(r)) throw Error("本轮尚未绑定群聊主会话。");
      const pub = publicRound(src, r, v);
      const brief = formatIterationBrief(v, pub, pub.mainGroup, { compact: p.compact !== false });
      const content = sanitizeNoticeText(String(p.content || "").trim() || brief).slice(0, 1950);
      if (typeof host.groupPost !== "function") throw Error("当前 Host 暂不支持发送群聊战报。");
      const res = await host.groupPost(src.root, r.main.roomId, { message: content, notice: true });
      return { number, roomId: r.main.roomId, seq: res?.message?.seq ?? res?.seq ?? null, brief: content };
    }
    if (p.op === "groupFollowUp") {
      if (!isGroupMain(r)) throw Error("本轮尚未绑定群聊主会话。");
      const pub = publicRound(src, r, v);
      const room = pub.mainGroup;
      let target = null;
      if (p.targetMode === "leader") {
        target = getRoomLeader(room);
      } else if (p.targetMemberId) {
        target = (room?.members || []).find((m) => m.memberId === String(p.targetMemberId).trim()) || null;
      } else if (p.target) {
        target = resolveMemberRef(room, String(p.target));
      }
      if (!target) target = getRoomLeader(room);
      const leader = getRoomLeader(room);
      const taskId = String(p.taskId || "").trim();
      const card = taskId ? (v.cards || []).find((c) => c.id === taskId) : null;
      const custom = String(p.message || "").trim();
      const mentionChip = target ? formatMemberMentionLink(target) : "";
      const body =
        custom ||
        (card
          ? `请跟进 ${card.id}「${sanitizeNoticeText(card.title)}」`
          : `请核对 ITER-${number} 当前进展与阻塞`);
      const tail =
        leader && target && target.memberId !== leader.memberId
          ? `，完成后请向领队 ${formatMemberLabel(leader)} 汇报并留存 ANS 证据。`
          : "，请在 ANS 工作台同步最新进展。";
      const content = `${mentionChip ? mentionChip + " " : ""}${body}${custom ? "" : tail}`;
      if (typeof host.groupPost !== "function") throw Error("当前 Host 暂不支持向群聊发送跟进。");
      const to = target ? [target.handle || target.displayName] : [];
      const res = await host.groupPost(src.root, r.main.roomId, {
        message: content,
        to,
        targetMemberIds: target?.memberId ? [target.memberId] : undefined,
        notice: false,
      });
      return {
        number,
        roomId: r.main.roomId,
        seq: res?.message?.seq ?? res?.seq ?? null,
        targetName: target ? formatMemberLabel(target) : null,
        targetMuted: target?.status === "muted",
      };
    }
    if (p.op === "sync") {
      await catchUp(src, r, journal, host);
      await readMain();
      return { number };
    }
    if (p.op === "archive") {
      phase(r, "closed", "rolled");
      if (r.archived) return { number };
      if (!hasMain(r)) throw Error("本轮没有主会话可归档。");
      if (isGroupMain(r)) {
        await readMain();
        if (r.main.previousThread)
          await host.archive(src.root, r.main.previousThread);
        r.archived = now();
        delete r.archivePending;
        saveR();
        return { number };
      }
      if (!r.archivePending) {
        const c = await readMain();
        if (c.turns.at(-1)?.status === "running")
          throw Error("主会话仍在回复，请稍后归档。");
        r.archivePending = true;
        saveR();
      }
      await host.archive(src.root, r.main.thread);
      r.archived = now();
      delete r.archivePending;
      saveR();
      return { number };
    }
    if (terminal(r.phase)) throw Error("历史迭代只读。");
    if (p.op === "nativeGuidance") {
      if (isGroupMain(r)) return { number };
      if (!r.main?.thread) throw Error("先进入本轮主会话。");
      if (r.main.guidanceVersion === 1) return { number };
      const c = await readMain(),
        prior = r.main.guidanceRelay;
      if (
        prior &&
        c.turns.some((t) =>
          t.messages.some((m) => m.role === "user" && m.text === prior.text),
        )
      ) {
        r.main.guidanceVersion = 1;
        saveR();
        return { number };
      }
      if (prior?.state === "sending")
        throw Error("实时状态说明正在核对，请稍后重试。");
      if (c.turns.at(-1)?.status === "running")
        throw Error("主会话正在回复，请稍后连接。");
      const relay = {
        state: "sending",
        text:
          "连接本轮面板的实时状态查询。" +
          guidanceInstruction(extensionDir, src.root, number),
      };
      r.main.guidanceRelay = relay;
      saveR();
      try {
        await host.send(src.root, r.main.thread, relay.text);
      } catch (err) {
        if (/THREAD_BUSY/.test(err.message)) {
          delete r.main.guidanceRelay;
          saveR();
        }
        throw err;
      }
      relay.state = "sent";
      r.main.guidanceVersion = 1;
      saveR();
      return { number };
    }
    const team = r.team;
    const selectingTeamOption = p.op === "teamPick";
    if (team && ["triage", "analysis", "synthesis", "choice"].includes(team.phase) &&
        (["plan", "approveGoals"].includes(p.op) ||
          (p.op === "approveOne" && p.goalKey === team.packet.goalKey))) {
      throw Error("这个 Goal 正在进行团队分析，请在团队方案中确认方向。");
    }
    if (["teamRequest", "teamRevise", "teamRetry", "teamAddRole", "teamPick"].includes(p.op)) {
      phase(r, "intake", "clarify", "goals", "plan");
      if (p.op === "teamAddRole") {
        const roleId = text(p.role, "补充岗位", 80);
        const roster = advisers(src);
        addTeamRole(r, roleId, roster, setJob);
        saveR();
        await postGroupNotice(
          src,
          r,
          host,
          "已补充唤醒岗位：" + teamRoleName(roleId) + "，完成后将刷新三方案。",
        );
        return { number };
      }
      if (p.op === "teamRetry") {
        const job = r.jobs[p.key];
        const member = team?.members.find(m => m.key === p.key);
        const isTriage = team?.triageJob === p.key;
        if (!team || team.pending || !["triage", "analysis", "synthesis"].includes(team.phase) ||
          !job || (!member && !isTriage && team.director !== p.key) || !["error", "dispatch-error"].includes(job.status))
          throw Error("没有可重试的本版运行。");
        job.retryCount = (job.retryCount || 0) + 1;
        if (job.status === "dispatch-error" || job.readFailures) {
          job.status = job.thread ? "running" : "queued";
          delete job.readFailures;
          delete job.error;
        } else {
          const retry = actionJob(r, job.kind, job.title, job.prompt + "\n请纠正上次错误：" + job.error, "", job.thread);
          retry.role = isTriage ? "triage" : job.role || (member ? member.role : "director");
          if (job.hostRole) retry.hostRole = job.hostRole;
          if (job.harness) retry.harness = job.harness;
          if (job.model) retry.model = job.model;
          if (job.thinking) retry.thinking = job.thinking;
          if (job.runtimeBound) retry.runtimeBound = job.runtimeBound;
          if (member) member.key = retry.key;
          else if (isTriage) team.triageJob = retry.key;
          else team.director = retry.key;
        }
        saveR();
        return { number };
      }
      if (p.op === "teamRequest" || p.op === "teamRevise") {
        const token = text(p.token, "提交编号", 100);
        const receipt = "T:" + token;
        const intakeId = p.intakeId === undefined ? "" : text(p.intakeId, "已有 Intake 编号", 600);
        if (intakeId && (p.op !== "teamRequest" || p.text || p.goalKey || p.chatToken || p.hash || p.option || p.reanalyze || p.replace))
          throw Error("请从已同步的 Intake 直接发起团队分析。");
        const dispatchMode = ["triage", "manual", "all"].includes(p.dispatchMode)
          ? p.dispatchMode
          : "";
        const selectedRolesParam = Array.isArray(p.roles)
          ? p.roles.map((x) => String(x || "").trim()).filter(Boolean)
          : null;
        const requestKey = digest([p.op, p.goalKey || "", p.option || "", p.text || "", p.chatToken || "", p.hash || "", !!p.replace, !!p.reanalyze,
          ...(intakeId ? [intakeId] : []),
          ...(dispatchMode ? [dispatchMode] : []),
          ...(selectedRolesParam ? [selectedRolesParam] : [])]);
        if (Object.hasOwn(r.teamReceipts || {}, receipt)) {
          if (r.teamReceipts[receipt] !== requestKey) throw Error("重复编号对应不同的诉求。");
          return { number };
        }
        const busy = team && ["triage", "analysis", "synthesis"].includes(team.phase);
        const revise = p.op === "teamRevise";
        const refresh = p.op === "teamRequest" && p.reanalyze === true;
        if (refresh && (!team || team.phase !== "choice" || team.pending || p.hash !== teamStamp(team) || p.text || p.goalKey || p.chatToken))
          throw Error("当前方案版本已变化，请刷新后重算。");
        const continueChoice = team?.phase === "choice" &&
          (p.chatToken || (p.goalKey && p.goalKey === team.packet.goalKey));
        if (busy && p.goalKey && p.goalKey !== team.packet.goalKey) throw Error("该迭代正在分析另一个 Goal。");
        if (revise && (!team || team.phase !== "choice" || team.pending || p.hash !== teamStamp(team)))
          throw Error("方案已变化，请刷新再补充。");
        let sourceGoal = "";
        if (intakeId) {
          if ((r.decisions[intakeId] || "open") !== "open" || !intake(src, r).some(i => i.id === intakeId))
            throw Error("这条 Intake 已不在本轮开放诉求中，请刷新。");
          if (busy || team?.phase === "choice") {
            if ((team.pending || team.packet).sources.includes(intakeId)) return { number };
            throw Error("团队正在处理另一条诉求。请先选定当前方案，或从当前方案下补充意见。");
          }
          const drafts = goalDrafts(r).filter(g => g.intakes.includes(intakeId) && !r.approvedDrafts?.[g.key]);
          if (drafts.length > 1) throw Error("此诉求关联多个 Goal，请从对应 Goal 发起团队分析。");
          sourceGoal = drafts[0]?.key || "";
        }
        const continuation = refresh || revise || busy || continueChoice;
        const goalKey = continuation ? team.packet.goalKey : p.goalKey || sourceGoal;
        const supplied = p.text ? text(p.text, "补充或诉求", 5000) : "";
        if (!intakeId && !refresh && !supplied && (!goalKey || revise)) throw Error("请填写本次诉求或补充意见。");
        if (team?.phase === "choice" && !continuation && !p.replace && goalKey !== team.packet.goalKey)
          throw Error("请先处理当前方案，或明确重新分析。");
        const roster = advisers(src);
        if (!roster.length) throw Error("当前项目没有启用分析岗位。");
        if (goalKey && !goalDrafts(r).some(g => g.key === goalKey && !r.approvedDrafts?.[goalKey]))
          throw Error("此目标已变化或已经交付拆分。");
        await ensureMain();
        await catchUp(src, r, journal, host);
        await readMain();
        const { draft, records, owner, stamp, approvedContract } = teamContext(src, r, v, goalKey);
        if (draft && r.lanes?.[draft.existingGoal]) throw Error("此目标已经交付拆分。");
        if (!refresh && team && goalKey && goalKey === team.packet.goalKey && !supplied &&
            (busy || (team.phase === "choice" && team.contextStamp === stamp()))) return { number };
        const existing = intakeId ? records.find(i => i.id === intakeId) : null;
        if (intakeId && !existing) throw Error("这条已有 Intake 的来源已变化，请刷新。");
        const original = existing?.text || supplied || draft?.outcome || team.packet.request;
        const fromChat = p.chatToken ? r.sends?.[p.chatToken] : null;
        const mainId = mainRef(r);
        const utterance = existing || (fromChat && records.find(i => i.thread === mainId && i.turn > fromChat.after && i.text === supplied));
        if (p.chatToken && !utterance) throw Error("主会话发言尚未同步，可重试本次提交。");
        const base = revise && p.option ? team.result.options.find(o => o.id === p.option) : null;
        if (revise && p.option && !base) throw Error("原方案编号不存在。");

        const file = intakeRef(number), before = src.read(file);
        const transcript = conversation(src, number);
        const source = utterance?.id || (supplied ? "I:" + number + ":team:" + randomUUID() : "");
        const allRecords = [...records];
        let transcriptChange = [];
        if (source && !utterance) {
          const entry = { id: source, text: supplied, kind: "request", thread: mainId, turn: 0, source: file, at: now(), by: "项目管理者" };
          (transcript.decisions ??= []).push(entry);
          allRecords.push(entry);
          transcriptChange = [{ path: file, before, after: json(transcript) }];
        }
        const prior = continuation ? team.pending || team.packet : null;
        const decisions = (r.decisionHistory || []).filter(d => !draft || d.goals?.includes(goalKey));
        const sources = unique([...(draft?.intakes || []), ...decisions.filter(d => draft && d.answerRef).map(d => d.answerRef),
          ...(prior?.sources || []), ...(source ? [source] : [])]);
        const relevant = draft ? allRecords.filter(i => sources.includes(i.id)) : allRecords;
        const packet = {
          goalKey, owner, submittedAt, ...(decision?{decisionReceipt:decision.id}:{}),request: prior?.request || original, originalDraft: draft, decisions,
          ...(approvedContract ? { approvedContract } : {}),
          feedback: [prior?.feedback, prior && supplied].filter(Boolean).join("\n"),
          base: revise ? base : prior?.base || null,
          sources, intakes: relevant.map(i => ({ id: i.id, text: i.text })),
          previous: (refresh || revise || continueChoice) ? team.result : prior?.previous || null,
        };
        const priorAnalyses = analysisCount(r,packet);
        const limit = r.reanalysisLimit || 0;
        if (limit && priorAnalyses >= limit) {
          const hash = digest([number, goalKey, priorAnalyses, limit, token, requestKey, teamStamp(team)]);
          if (p.usageConfirmation !== hash) return {number,analysisConfirmation:{hash,priorAnalyses,limit,token,chatToken:p.chatToken || ""}};
        }
        const resolvedMode =
          dispatchMode ||
          (revise && team?.mode === "manual" && !selectedRolesParam
            ? "manual"
            : readBindings(src).teamDispatchMode || "all");
        const resolvedRoles =
          resolvedMode === "manual"
            ? selectedRolesParam ?? (team?.members?.map((m) => m.role) || [])
            : roster;
        const queueOptions = {
          dispatchMode: resolvedMode,
          selectedRoles: resolvedRoles,
          policySignals: readPolicyContext(src, roster).signals,
        };
        if (busy) {
          team.pending = packet;
          team.pendingRoles = roster;
          team.pendingOptions = queueOptions;
          team.pendingStamp = stamp(allRecords);
        } else queueTeam(r, packet, roster, setJob, stamp(allRecords), queueOptions);
        (r.teamReceipts ??= {})[receipt] = requestKey;
        saveDecision(transcriptChange);
        return { number };
      }
      const lastChoice = [team, ...(r.teamHistory || []).slice().reverse()].find(t =>
        t?.phase === "adopted" && t.selected?.hash === p.hash);
      if (lastChoice) {
        if (lastChoice.selected.option !== p.option || (p.owner && lastChoice.selected.by !== p.owner.trim()))
          throw Error("此版本已经采用其他选择，请刷新。");
        return { number, goal: lastChoice.selected.goal };
      }
      if (!team || team.pending || team.phase !== "choice" || p.hash !== teamStamp(team))
        throw Error("方案已变化，请重新核对。");
      await readMain();
      if (team.contextStamp !== teamContext(src, r, v, team.packet.goalKey).stamp())
        throw Error("原始诉求已变化，请重新分析后再确认。");
      const opt = team.result.options.find(o => o.id === p.option);
      if (!opt) throw Error("请选择团队给出的方案。");
      const old = team.packet.originalDraft;
      if (old?.existingGoal && !team.packet.approvedContract) throw Error("请根据最新的已批准 Goal 正本重新分析，再选定本轮实施方案。");
      if (old && (r.approvedDrafts?.[old.key] || questions(r).some(q => holds(q,old.key)) || heldIntakes(r,old).length))
        throw Error("请先处理这个 Goal 待澄清或暂缓的问题。");
      const g = selectedGoal(team.packet, team.result, opt, old?.key || "TEAM-" + team.revision);
      r.director ??= { goals: [], questions: [], deferred: [] };
      const idx = goalDrafts(r).findIndex(x => x.key === g.key);
      if (idx < 0) r.director.goals.push(g);
      else r.director.goals[idx] = g;
      r.phase = openQuestions(r).length ? "clarify" : "goals";
      const owner = text(p.owner || team.packet.owner || r.manager || "本轮项目管理者", "负责人", 100);
      r.manager = owner;
      team.selected = { option: opt.id, title: opt.title, by: owner, at: now(), revision: team.revision, hash: p.hash, feedback: team.packet.feedback || "" };
      team.phase = "adopted";
      p = { ...p, op: "approveOne", goalKey: g.key, owner,
        reason: "在面板选定第 " + team.revision + " 版「" + opt.title + "」，选择记录 " + team.id + " / " + p.hash.slice(0, 12),
        hash: goalStamp(r, src, v) };
    }
    if (p.op === "say") {
      if (!hasMain(r)) throw Error("先进入本轮主会话。");
      const msg = text(p.text, "发言", 60000),
        token = text(p.token, "消息编号", 100);
      const c = await readMain();
      r.sends ??= {};
      const sent = r.sends[token];
      if (sent) {
        if (sent.text !== msg) throw Error("消息编号冲突");
        if (
          sent.done ||
          c.turns.some(
            (t) =>
              t.turnNumber > sent.after &&
              t.messages.some((m) => m.role === "user" && m.text === msg),
          )
        )
          return { number };
        throw Error("上次发送结果待核对，请刷新主会话后检查原消息。");
      }
      if (isGroupMain(r)) {
        if (typeof host.groupPost !== "function")
          throw Error("当前 Host 暂不支持向群聊发言。");
        const to = Array.isArray(p.to)
          ? p.to.map((x) => String(x || "").trim()).filter(Boolean)
          : [];
        r.sends[token] = { text: msg, after: c.groupLastSeq || c.total || 0, to };
        saveR();
        try {
          await host.groupPost(src.root, r.main.roomId, { message: msg, to });
        } catch (e) {
          delete r.sends[token];
          saveR();
          throw e;
        }
        r.sends[token].done = true;
        saveR();
        await readMain();
        return { number };
      }
      if (c.turns.at(-1)?.status === "running")
        throw Error("主会话正在回复，请稍后发送。");
      const wire =
        r.main.guidanceVersion === 1
          ? msg
          : guidanceInstruction(extensionDir, src.root, number) +
            "\n以下是用户的原话：\n" +
            msg;
      r.sends[token] = {
        text: msg,
        after: c.total,
        ...(wire !== msg ? { wire } : {}),
      };
      saveR();
      try {
        await host.send(src.root, r.main.thread, wire);
      } catch (e) {
        if (/THREAD_BUSY/.test(e.message)) {
          delete r.sends[token];
          saveR();
        }
        throw e;
      }
      r.sends[token].done = true;
      r.main.guidanceVersion = 1;
      saveR();
      await readMain();
      return { number };
    }
    let proposalRequest = "";
    if (p.op === "applyReply") {
      proposalRequest = digest([
        p.token,
        p.question,
        p.mode || "answer",
        p.edits || null,
      ]);
      const recorded = r.questionDecisions?.[p.question];
      if (recorded?.proposalRequest === proposalRequest)
        return {
          number,
          nextAction: nextAction(
            r,
            replySuggestions(r, conversation(src, r.number)),
          ),
        };
      phase(r, "clarify", "goals");
      if (p.hash !== goalStamp(r, src, v))
        throw Error("Goal 或问题已变化，请重新核对。");
      const c = await readMain(),
        suggestion = replySuggestions(r, c).find((x) => x.id === p.question);
      if (!suggestion || p.token !== suggestion.token)
        throw Error("会话答复已变化，请重新核对。");
      const edits = p.edits;
      if (
        suggestion.mode !== "ready" &&
        (!edits?.source || !edits.goals?.length)
      )
        throw Error("请先调整并核对答复和目标。");
      const source = edits?.source || suggestion.source,
        targets = edits?.goals || suggestion.goals;
      if (!suggestion.evidence.some((a) => a.id === source)) {
        const original = intake(src, r).find(
          (i) =>
            i.id === source &&
            i.thread === r.main?.thread &&
            i.turn >= suggestion.evidence[0].turn,
        );
        if (
          !edits ||
          !original ||
          original.text !== edits.sourceText ||
          original.text.length > 2000 ||
          Array.isArray(r.decisions[source]) ||
          ["deferred", "dismissed"].includes(r.decisions[source])
        )
          throw Error("所选主会话原话已变化，请重新核对。");
      }
      if (!["answer", "defer"].includes(p.mode || "answer"))
        throw Error("无效的候选决定。");
      const question = questions(r).find((q) => q.id === p.question);
      p = {
        ...p,
        op: "question",
        action: p.mode || "answer",
        by: "面板用户",
        sourceAnswer: source,
        boundGoals: targets,
        boundIntakes: unique([
          ...(question.intakes.length ? question.intakes : suggestion.intakes),
          source,
        ]),
        criteria: edits?.criteria || suggestion.criteria,
        reason: edits?.reason || "用户选择暂缓本项口径",
      };
    }
    if (p.op === "question") {
      phase(r, "clarify", "goals", "intake");
      if (!r.director || p.hash !== goalStamp(r, src, v))
        throw Error("澄清范围或 Goal 草案已变化，请刷新。");
      const q = questions(r).find((q) => q.id === p.question);
      if (!q || q.status === "answered") throw Error("该问题已处理或不存在。");
      const by = text(p.by, "记录人", 100),
        drafts = goalDrafts(r),
        known = new Set(intake(src, r).map((i) => i.id));
      const targets = proposalRequest
          ? p.boundGoals
          : p.action === "scope"
            ? p.goals
            : q.goals,
        sources = proposalRequest
          ? p.boundIntakes
          : p.action === "scope"
            ? p.intakes
            : q.intakes;
      if (proposalRequest && !Array.isArray(targets))
        throw Error("请选择候选 Goal。");
      if (
        proposalRequest &&
        q.goals.length &&
        (targets.length !== q.goals.length ||
          targets.some((k) => !q.goals.includes(k)))
      )
        throw Error("候选目标超出已确认的问题范围。");
      if (
        !Array.isArray(targets) ||
        !targets.length ||
        targets.some(
          (key) =>
            !drafts.some((g) => g.key === key) ||
            r.approvedDrafts?.[key] ||
            r.lanes?.[drafts.find((g) => g.key === key)?.existingGoal],
        ) ||
        new Set(targets).size !== targets.length
      )
        throw Error("请选择尚未批准的受影响 Goal。");
      if (
        !Array.isArray(sources) ||
        sources.some((i) => !known.has(i)) ||
        (!sources.length &&
          targets.some(
            (key) => !drafts.find((g) => g.key === key).existingGoal,
          ))
      )
        throw Error("请关联有效来源 Intake。");
      const at = now(),
        saved = {
          ...q,
          goals: targets,
          intakes: sources,
          at,
          by,
          ...(proposalRequest
            ? { proposalRequest, criterion: q.criterion || q.message }
            : {}),
        };
      if (!proposalRequest) delete saved.proposalRequest;
      const files = [];
      let event = {
        id: q.id,
        question: q.message,
        goals: targets,
        intakes: sources,
        at,
        by,
        action: p.action,
      };
      if (p.action === "scope") {
        if (q.status === "deferred") throw Error("暂缓问题请通过回答恢复。");
        saved.criterion = text(p.criterion, "受影响验收条件");
        saved.status = "open";
        event.criterion = saved.criterion;
      } else if (p.action === "defer") {
        saved.status = "deferred";
        saved.reason = text(p.reason, "暂缓原因");
        event.reason = saved.reason;
        saved.pausedIntakes = [];
        for (const id of sources) {
          if (
            !["deferred", "dismissed"].includes(r.decisions[id]) &&
            !Array.isArray(r.decisions[id]) &&
            !drafts.some(
              (g) => !targets.includes(g.key) && g.intakes.includes(id),
            )
          ) {
            r.decisions[id] = "deferred";
            saved.pausedIntakes.push(id);
          }
        }
      } else if (p.action === "answer") {
        const sourceAnswer = p.sourceAnswer
          ? intake(src, r).find((i) => i.id === p.sourceAnswer)
          : null;
        if (p.sourceAnswer && !sourceAnswer)
          throw Error("未找到该主会话 Intake。");
        const answer = text(
          sourceAnswer ? sourceAnswer.text : p.answer,
          "用户答复",
          2000,
        );
        const updates = p.criteria;
        if (
          !Array.isArray(updates) ||
          updates.length !== targets.length ||
          targets.some((key) => !updates.find((x) => x.goal === key))
        )
          throw Error("请逐项核对受影响的验收条件。");
        const answerId =
          sourceAnswer?.id || "I:" + number + ":decision:" + randomUUID();
        const refPath = intakeRef(number),
          before = src.read(refPath),
          transcript = conversation(src, number);
        const changes = [];
        for (const entry of updates) {
          const idx = drafts.findIndex((g) => g.key === entry.goal),
            g = r.director.goals[idx],
            after = text(entry.after, "确认后的验收条件");
          if (
            g.existingGoal &&
            after !==
              (v.goals.find((x) => x.id === g.existingGoal)?.success ||
                g.success)
          )
            throw Error(
              "已有 Goal 的验收条件变更请先走 ANS 变更批准，再引用正本。",
            );
          const change = { goal: entry.goal, before: g.success, after };
          changes.push(change);
          g.success = after;
          g.intakes = unique([...g.intakes, ...sources, answerId]);
          (g.clarifications ??= []).push({
            id: q.id,
            question: q.message,
            answer,
            ref: answerId,
            ...change,
          });
        }
        if (!sourceAnswer)
          (transcript.decisions ??= []).push({
            id: answerId,
            text: answer,
            source: refPath,
            thread: r.main?.thread || "",
            turn: 0,
            by,
            at,
            question: q.id,
          });
        if (!sourceAnswer)
          files.push({ path: refPath, before, after: json(transcript) });
        r.snapshot = unique([...(r.snapshot || []), answerId]);
        saved.status = "answered";
        saved.answer = answer;
        saved.answerRef = answerId;
        event = { ...event, answer, answerRef: answerId, changes };
        for (const id of q.pausedIntakes || [])
          if (
            r.decisions[id] === "deferred" &&
            !questions(r).some(
              (other) =>
                other.id !== q.id &&
                other.status === "deferred" &&
                other.intakes.includes(id),
            )
          )
            r.decisions[id] = "open";
      } else throw Error("未知澄清操作");
      (r.questionDecisions ??= {})[q.id] = saved;
      (r.decisionHistory ??= []).push(event);
      r.phase = openQuestions(r).length ? "clarify" : "goals";
      saveDecision(files);
      return {
        number,
        nextAction: nextAction(
          r,
          replySuggestions(r, conversation(src, number)),
        ),
      };
    }
    if (p.op === "approveOne") {
      phase(r, "goals", "clarify");
      if (p.hash !== goalStamp(r, src, v))
        throw Error("Goal 草案已变化，请重新核对。");
      const g = goalDrafts(r).find((g) => g.key === p.goalKey);
      if (
        !g ||
        r.approvedDrafts?.[g.key] ||
        heldIntakes(r, g).length ||
        questions(r).some((q) => holds(q, g.key))
      )
        throw Error("此 Goal 尚有待澄清或暂缓的问题，或已确认。");
      const owner = text(p.owner, "Goal Owner", 100),
        reason = text(p.reason, "确认依据");
      if (
        g.existingGoal &&
        !v.goals.find((x) => x.id === g.existingGoal)?.approved
      )
        throw Error("请先在 ANS 正本中确认此结转 Goal 的批准记录。");
      const pack = goalFiles(
        src,
        { ...r, director: { goals: [g] } },
        owner,
        "迭代 " + number + " 单 Goal 确认：" + reason,
      );
      const id = pack.ids[0];
      if (selectingTeamOption) team.selected.goal = id;
      if (r.lanes?.[id]) throw Error("此 Goal 已有独立进度。");
      const carried = (r.carried || []).filter((t) =>
        v.cards.some((c) => c.id === t && c.goal === id),
      );
      const iterationPlan = selectingTeamOption && team.packet.approvedContract ? {
        approvedContract: team.packet.approvedContract,
        choice: team.result.options.find(option => option.id === team.selected.option),
        revision: team.revision,
      } : null;
      const triageContext =
        selectingTeamOption && (team.triage || team.skipped?.length)
          ? {
              summary: team.triage?.summary || "",
              signals: team.triage?.signals || [],
              skipped: (team.skipped || []).map(({ role, reason }) => ({
                role,
                reason,
              })),
            }
          : null;
      const lane = {
        number,
        from: r.from ?? null,
        phase: "plan",
        goals: [id],
        newGoals: [id],
        tasks: carried,
        carried,
        selectedCarry: (r.selectedCarry || []).filter((t) =>
          carried.includes(t),
        ),
        inherited: [],
        decisions: {},
        jobs: {},
        work: {},
        outcomes: {},
        relays: [],
        plan: [],
        stories: [],
        main: isGroupMain(r)
          ? { kind: "group", roomId: r.main.roomId }
          : r.main?.thread
            ? { thread: r.main.thread }
            : null,
        approvedGoal: {
          by: owner,
          at: now(),
          ref: reason,
          source: g,
          ...(iterationPlan ? { iterationPlan } : {}),
          ...(triageContext ? { triage: triageContext } : {}),
        },
      };
      for (const t of carried)
        if (r.work[t] && r.jobs[r.work[t]]) {
          lane.work[t] = r.work[t];
          lane.jobs[r.work[t]] = r.jobs[r.work[t]];
        }
      if (selectingTeamOption || !g.existingGoal || g.intakes.length || !carried.length) {
        const job = actionJob(
          lane,
          "pm",
          id + " · 产品经理",
          (iterationPlan ? contractRule + "\n" : "") + pmPrompt([{ id, goal: g, ...(iterationPlan ? { iterationPlan } : {}) }]),
          "",
          r.main?.thread,
        );
        lane.current = job.key;
        lane.phase = "pm";
      }
      (r.lanes ??= {})[id] = lane;
      (r.approvedDrafts ??= {})[g.key] = id;
      r.goals = unique([...r.goals, id]);
      for (const i of g.intakes)
        r.decisions[i] = unique([
          ...(Array.isArray(r.decisions[i]) ? r.decisions[i] : []),
          id,
        ]);
      saveDecision(pack.changes);
      await postGroupNotice(
        src,
        r,
        host,
        "Goal 已确认：" + id + " · " + g.title + "（负责人：" + owner + "），开始拆解 Story / Task。",
      );
      return { number, goal: id };
    }
    if (p.op === "refineCarry") {
      phase(r, "plan");
      if (!p.lane || r.plan?.length) throw Error("请选择尚未细化的结转 Goal。");
      const job = actionJob(
        r,
        "pm",
        p.lane + " · 产品经理",
        pmPrompt([{ id: p.lane, goal: r.approvedGoal.source }]),
        "",
        r.main?.thread,
      );
      r.current = job.key;
      r.phase = "pm";
      saveR();
      return { number };
    }
    if (p.op === "retroAction") {
      if (p.hash !== digest(r.retroAction || null))
        throw Error("Retro 已被更新，请重新核对。");
      if (!["交接", "回归", "Review"].includes(p.trigger))
        throw Error("请选择验证时机。");
      r.retroAction = {
        action: text(p.action, "一条改进"),
        owner: text(p.owner, "负责人", 100),
        trigger: p.trigger,
        check: text(p.check, "检查方法"),
      };
      saveR();
      return { number };
    }
    if (p.op === "verifyRetro") {
      const f = r.followUp;
      if (!f || f.result || p.hash !== digest(f))
        throw Error("本轮跟进记录已变化。");
      if (!retroDue(r, v)) throw Error("尚未到约定的验证时机。");
      if (!["applied", "missed"].includes(p.result))
        throw Error("请选择实际结果。");
      const observation = text(p.observation, "实际观察"),
        by = text(p.by, "记录人", 100),
        ref = p.evidence ? safeRef(p.evidence) : "";
      if ((p.result === "applied" && !ref) || (ref && !src.exists(ref)))
        throw Error("已落实需要可回查的项目内证据文件。");
      f.result = {
        value: p.result,
        observation,
        by,
        at: now(),
        evidence: ref,
        ...(ref ? { digest: src.digest(ref) } : {}),
      };
      saveR();
      return { number };
    }
    if (p.op === "disposition") {
      if (
        !intake(src, r).some((i) => i.id === p.id) ||
        !["open", "deferred", "dismissed"].includes(p.value)
      )
        throw Error("无效 Intake 决定。");
      if (
        (r.snapshot || []).includes(p.id) &&
        !["clarify", "intake", "goals"].includes(r.phase)
      )
        throw Error("此 Intake 已进入规划快照。");
      if (Array.isArray(r.decisions[p.id]))
        throw Error("该 Intake 已关联获批 Goal，修改范围请走 ANS 变更流程。");
      r.decisions[p.id] = p.value;
      saveR();
      return { number };
    }
    if (p.op === "plan") {
      phase(r, "intake", "clarify", "goals", "plan");
      if (
        r.phase === "clarify" &&
        goalDrafts(r).length &&
        openQuestions(r).length
      )
        throw Error(
          "请在待决定的问题中关联答复或暂缓，以保留验收条件的前后变化。",
        );
      await catchUp(src, r, journal, host);
      await readMain();
      const entries = intake(src,r);
      const clarificationChanges=[];
      if (decision?.kind==="clarify" && p.clarification) {
        if(!openQuestions(r).some(q=>q.id===p.clarification.id)) throw Error("澄清问题已变化。");
        const file=intakeRef(number), before=src.read(file), transcript=conversation(src,number);
        const entry={id:"I:"+number+":decision:"+decision.id,text:text(p.clarification.text,"澄清原话",2000),
          thread:r.main?.thread||"",turn:0,kind:"clarification",source:file,by:"项目管理者",at:now()};
        (transcript.decisions??=[]).push(entry); entries.push(entry);
        clarificationChanges.push({path:file,before,after:json(transcript)});
      }
      const active = entries.filter(
        (i) =>
          !["deferred", "dismissed"].includes(r.decisions[i.id]) &&
          !Array.isArray(r.decisions[i.id]),
      );
      if (!active.length && !r.tasks.length && !r.plan?.length)
        throw Error("先在主会话补充诉求，或将待澄清事项选回本轮。");
      r.snapshot = entries.map((i) => i.id);
      r.candidates = active.map((i) => i.id);
      if (!active.length && !r.tasks.length) {
        r.phase = "plan";
        r.plan ??= [];
        r.stories ??= [];
        saveDecision(clarificationChanges);
        return { number };
      }
      const j = actionJob(
        r,
        "director",
        "迭代 " + number + " · 导演",
        directorPrompt({
          active,
          previous: r.director || null,
          decisions: r.decisionHistory || [],
          alreadyInProgress: Object.keys(r.lanes || {}),
          carryGoals: v.goals.filter(
            (g) => r.goals.includes(g.id) && !r.lanes?.[g.id],
          ),
          carryTasks: taskSet(r, v).map((c) => ({
            id: c.id,
            title: c.title,
            ac: c.acs,
            blockers: c.blockers,
            ref: c.ref,
          })),
          other: entries
            .filter((i) => !r.candidates.includes(i.id))
            .map((i) => ({ ...i, decision: r.decisions[i.id] })),
        }),
        "",
        r.main?.thread,
      );
      r.current = j.key;
      r.phase = "director";
      saveDecision(clarificationChanges);
      return { number };
    }
    if (p.op === "approveGoals") {
      if (
        goalDrafts(r).some((g) => heldIntakes(r, g).length) ||
        questions(r).some((q) => q.status !== "answered")
      )
        throw Error("请按 Goal 分别确认。");
      phase(r, "goals");
      if (p.hash !== goalStamp(r, src, v)) throw Error("Goal 草案已变化。");
      const owner = text(p.owner, "Goal Owner", 100),
        approval =
          "迭代 " + number + " 面板确认：" + text(p.reason, "确认依据");
      const pack = goalFiles(src, r, owner, approval);
      r.goals = unique([...r.goals, ...pack.ids]);
      r.newGoals = unique([...(r.newGoals || []), ...pack.ids]);
      r.director.goals.forEach((g, i) =>
        g.intakes.forEach((id) => {
          r.decisions[id] = unique([
            ...(Array.isArray(r.decisions[id]) ? r.decisions[id] : []),
            pack.ids[i],
          ]);
        }),
      );
      for (const d of r.director.deferred) r.decisions[d.id] = "deferred";
      const j = actionJob(
        r,
        "pm",
        "迭代 " + number + " · 产品经理",
        pmPrompt(
          r.newGoals.map((id) => ({
            id,
            goal: pack.ids.includes(id)
              ? r.director.goals[pack.ids.indexOf(id)]
              : v.goals.find((g) => g.id === id),
          })),
        ),
        "",
        r.main?.thread,
      );
      r.current = j.key;
      r.phase = "pm";
      saveR(pack.changes);
      return { number };
    }
    if (p.op === "carrySelection") {
      phase(r, "intake", "clarify", "goals", "plan");
      if (!r.carried?.includes(p.task) || typeof p.include !== "boolean")
        throw Error("无效的结转任务。");
      const c = v.cards.find((x) => x.id === p.task);
      if (
        p.include &&
        (!c ||
          c.blockers.length ||
          (!c.acs.length && !r.plan?.some((t) => t.existingTask === c.id)))
      )
        throw Error("请先补齐原 Task 的验收条件并解除阻塞。");
      r.selectedCarry = unique([
        ...r.selectedCarry.filter((id) => id !== p.task),
        ...(p.include ? [p.task] : []),
      ]);
      saveR();
      return { number };
    }
    if (p.op === "revise") {
      phase(r, "plan");
      const reason = text(p.reason, "调整要求", 2000);
      if (!r.stories?.length) throw Error("本轮仅结转既有任务。");
      const j = actionJob(
        r,
        "architect",
        "迭代 " + number + " · 修订拆分",
        (r.approvedGoal?.iterationPlan ? contractRule + "\n" : "") + architectPrompt({
          ...(r.approvedGoal?.iterationPlan ? { iterationPlan: r.approvedGoal.iterationPlan } : {}),
          stories: r.stories,
          existingTasks: taskSet(r, v).map((c) => ({
            id: c.id,
            goal: c.goal,
            title: c.title,
            story: c.story,
            criteria: c.acs,
          })),
          previous: r.plan,
          reason,
        }),
        "",
        r.main?.thread,
      );
      r.current = j.key;
      r.phase = "architect";
      saveR();
      return { number };
    }
    if (p.op === "build") {
      phase(r, "plan");
      const scope = commitment(src, r, v);
      if (p.hash !== scope.signature) {
        const was = Array.isArray(p.included) ? p.included : [],
          current = scope.rows.filter((x) => x.include).map((x) => x.id);
        const added = current.filter((x) => !was.includes(x)),
          removed = was.filter((x) => !current.includes(x));
        throw Error(
          "本轮承诺已变化，请重新核对。" +
            (added.length ? " 新增：" + added.join("、") : "") +
            (removed.length ? " 移除：" + removed.join("、") : "") +
            (!added.length && !removed.length
              ? " 验收、交付、分工或依赖已变化。"
              : ""),
        );
      }
      const omitted = new Map(
        r.plan
          .filter(
            (t) => t.existingTask && !r.selectedCarry.includes(t.existingTask),
          )
          .map((t) => [t.key, t.existingTask]),
      );
      const plan = r.plan
        .filter((t) => !omitted.has(t.key))
        .map((t) => ({
          ...t,
          depends: t.depends.map((id) => omitted.get(id) || id),
        }));
      if (!plan.length && !r.selectedCarry.length)
        throw Error("请先明确要执行的结转任务；也可以结束并结转。");
      const pack = taskFiles(src, { ...r, plan }, v);
      r.tasks = unique([...r.tasks, ...pack.ids]);
      r.implementation = Object.fromEntries(
        plan.map((t, i) => [
          pack.ids[i],
          {
            role: t.role,
            work: t.work,
            method: t.method,
            handoff: t.handoff,
            evidence: t.evidence,
            depends: t.depends.map(
              (d) => pack.ids[plan.findIndex((row) => row.key === d)] || d,
            ),
          },
        ]),
      );
      const revised = plan
        .filter((t) => t.existingTask)
        .map((t) => t.existingTask);
      for (const id of revised) {
        const old = r.jobs[r.work[id]];
        if (old?.status === "dispatch-error" && !old.thread)
          throw Error("先核对原派工结果：" + id);
        if (old?.thread && old.status === "running") {
          const snapshot = await host.result(src.root, old.thread);
          if (snapshot.status === "running")
            throw Error("原 Task 仍在执行，待结束后再提交新的分工：" + id);
        }
      }
      r.buildSubmittedAt = submittedAt;
      if (revised.length) buildJobs(r, v, revised);
      r.phase = "build";
      r.buildApproved = now();
      r.approvedCommitment = {
        at: r.buildApproved,
        rows: scope.rows.map((row) => ({
          ...row,
          taskId:
            pack.ids[
              plan.findIndex((t) => (t.existingTask || t.key) === row.id)
            ] || row.id,
        })),
        signature: scope.signature,
      };
      saveDecision(pack.changes);
      await postGroupNotice(
        src,
        r,
        host,
        "已启动构建，共纳入 " +
          scope.rows.filter((x) => x.include).length +
          " 项任务。",
      );
      return { number };
    }
    if (p.op === "test") {
      phase(r, "built", "review");
      const ids = activeGoalIds(r, v);
      const cards = taskSet(r, v).filter(
        (c) => ids.includes(c.goal) && eligibleScope(r, c),
      );
      if (!ids.length || !cards.length)
        throw Error("没有待回归的 Goal 或 Task。");
      r.testAttempt = (r.testAttempt || 0) + 1;
      const j = actionJob(
        r,
        "test",
        "迭代 " + number + " · 回归 " + r.testAttempt,
        regressionPrompt({
          goals: ids,
          tasks: cards.map((c) => ({
            id: c.id,
            goal: c.goal,
            ref: c.ref,
            ac: c.acs,
            criteria: c.coverage.items.map(item=>item.id),
            evidence: c.evidence,
          })),
          previous: r.regression || null,
          retroFollowUp:
            rootRound.followUp?.trigger === "Review" ||
            rootRound.followUp?.trigger === "回归"
              ? rootRound.followUp
              : null,
        }),
        "",
        r.main?.thread,
      );
      r.current = j.key;
      r.phase = "test";
      saveDecision();
      await postGroupNotice(
        src,
        r,
        host,
        "已启动独立回归测试（第 " + r.testAttempt + " 轮），目标：" + ids.join("、"),
      );
      return { number };
    }
    if (p.op === "review") {
      phase(r, "review");
      const row = r.regression?.find((g) => g.id === p.goal);
      if (!row || !["accept", "carry", "repair"].includes(p.decision))
        throw Error("无效 Review 决定。");
      if (r.outcomes[row.id] === "accepted") throw Error("此 Goal 已处理。");
      const proofChecks=[];
      if (p.decision === "accept") {
        const canonical=v.goals.find(g=>g.id===row.id);
        if (!canonical) throw Error("找不到 Goal 的批准和签收正本。");
        const signedRecord=src.read(canonical.ref);
        const currentView=projectView(src);
        if (!reviewable(row, currentView, src))
          throw Error(
            "需要当前回归证据和原 ANS 中覆盖本 Goal 各项的 Owner 验收记录。",
          );
        // The Owner record must still be the same version when the iteration outcome is written.
        proofChecks.push({path:canonical.ref,before:signedRecord,after:signedRecord});
        r.outcomes[row.id] = "accepted";
      } else if (p.decision === "carry") {
        r.outcomes[row.id] = "carry";
      } else {
        const reason = text(p.reason, "退回原因", 2000);
        const possible = taskSet(r, v)
          .filter(
            (c) => c.goal === row.id && !c.accepted && eligibleScope(r, c),
          )
          .map((c) => c.id);
        const ids = p.tasks ?? possible;
        if (!Array.isArray(ids) || ids.some((id) => !possible.includes(id)))
          throw Error("退回的 Task 不属于本 Goal 的当前交付。");
        if (!ids.length) throw Error("没有可退回的未验收任务。");
        r.repairs ??= {};
        for (const id of ids) r.repairs[id] = reason;
        r.outcomes[row.id] = "repair";
        buildJobs(r, v, ids, submittedAt);
        r.phase = "build";
      }
      saveDecision(proofChecks);
      try {
        retrofillDecisionOutcomes(src.root, (r[parent] || r).number, row.id, {
          stage: "owner-review",
          decision: p.decision,
          ref: row.ref || "",
          summary: (p.reason || `Owner Review 结论：${p.decision}`).slice(0, 200),
        });
      } catch { /* Non-fatal decision outcome retrofill. */ }
      await postGroupNotice(
        src,
        r,
        host,
        "人工 Review 已记录：" + row.id + " -> " + p.decision,
      );
      return { number };
    }
    if (p.op === "finish") {
      r.outcomes = { ...joined(r).outcomes };
      if (p.carryRemaining === true)
        for (const id of r.goals)
          if (r.outcomes[id] !== "accepted") r.outcomes[id] = "carry";
      if (r.goals.some((id) => !["accepted", "carry"].includes(r.outcomes[id])))
        throw Error("先逐项处理 Goal 的验收或结转。");
      phase(r, "review", "intake", "clarify", "goals", "plan", "built");
      if (
        lanes(r).some((l) =>
          ["pm", "architect", "build", "test"].includes(l.phase),
        )
      )
        throw Error("有 Goal 正在执行，请先完成当前工作。");
      if (
        p.carryRemaining !== true &&
        lanes(r).some(
          (l) => !["carry", "accepted"].includes(l.outcomes[l.goals[0]]),
        )
      )
        throw Error("仍有 Goal 待处理。");
      for (const l of lanes(r))
        if (l.outcomes[l.goals[0]] !== "accepted")
          l.outcomes[l.goals[0]] = "carry";
      r.phase = "closed";
      r.ended = now();
      r.history = snapshot(taskSet(joined(r), v));
      saveR();
      await postGroupNotice(src, r, host, "本轮迭代已结束。");
      return { number };
    }
    if (p.op === "retry") {
      const j = r.jobs[p.key];
      if (!j || !["dispatch-error", "error"].includes(j.status))
        throw Error("没有待重试的运行。");
      if (j.key !== r.current && r.work[j.task] !== j.key)
        throw Error("已有更新的运行。");
      j.retryCount = (j.retryCount || 0) + 1;
      if (j.status === "dispatch-error") {
        j.status = "queued";
        delete j.error;
      } else {
        const archHint =
          j.kind === "architect"
            ? '\n[契约硬约束] 每个 Task 的 role 仅限 "developer_agent" | "database_agent" | "test_agent"（架构契约任务请指派 "developer_agent"，严禁填 "architect_agent"）；story 仅限单个 Story key（如 "S1"），严禁逗号拼接；depends 仅限前置 Task key。'
            : j.kind === "build" && j.role === "test_agent"
              ? '\n[测试交付补充] 若所测实现已由前置 developer_agent 交付导致测试直接全绿（evidence.py --phase red 返回 RED_DID_NOT_FAIL），请勿自锁为 blocked，直接运行 --phase green 并把真实全绿输出写入 required_evidence，摘要如实注明「前置实现已交付，完成原生测试与 GREEN 验证」后返回 {"outcome":"delivered"}。'
              : j.kind === "build"
                ? '\n[构建交付补充] 请务必读取 [ANS 已锁定决策边界] 与 wiki/decisions/INDEX.md 直接采用 Owner 已确认规则；若本任务是无上游测试的前置契约/接口定义任务，请将真实契约与核验摘要写入 required_evidence 指定路径并返回 {"outcome":"delivered"}，不要因下游 test_agent 尚未执行而自锁为 blocked。'
                : "";
        const esc =
          j.kind === "build" ? resolveEscalatedRetryBinding(src, r, j) : { escalate: false, priorStrikes: 0 };
        const escalationHint = esc.escalate
          ? `\n[ANS V2.2 两败自动升档破局（2-Strike Escalation）]\n前置经济档位模型已在本任务连续失败 ${esc.priorStrikes} 次（最近失败原因：${j.error}）。\n工作台已自动将本次重试升档至高阶绑定（${esc.routedFromRole}）执行：请直接定位源码与真实测试（含无头浏览器 E2E）的根本缺陷，不要重复盲试，一次修复、留存当前绑定证据并推进任务状态后返回 {"outcome":"delivered"}。`
          : "";
        const dedupArchHint = archHint && !j.prompt.includes(archHint.trim()) ? archHint : "";
        const nextPrompt = esc.escalate
          ? injectPromptContext(j.prompt, escalationHint.trim())
          : j.prompt + "\n上次失败原因：" + j.error + dedupArchHint;
        const next = actionJob(
          r,
          j.kind,
          j.title,
          nextPrompt,
          j.task,
          j.thread || j.parent,
        );
        if (j.role) next.role = j.role;
        if (esc.escalate) {
          if (esc.binding.hostRole) next.hostRole = esc.binding.hostRole;
          if (esc.binding.harness) next.harness = esc.binding.harness;
          if (esc.binding.model) next.model = esc.binding.model;
          if (esc.binding.thinking) next.thinking = esc.binding.thinking;
          next.routedFromRole = esc.routedFromRole;
          next.routeReason = esc.routeReason;
          next.escalatedAfterStrikes = esc.priorStrikes;
          next.runtimeBound = true;
        } else {
          if (j.hostRole) next.hostRole = j.hostRole;
          if (j.harness) next.harness = j.harness;
          if (j.model) next.model = j.model;
          if (j.thinking) next.thinking = j.thinking;
          if (j.runtimeBound) next.runtimeBound = j.runtimeBound;
        }
        if (j.worktree) next.worktree = j.worktree;
        if (j.decisionContextInjected) next.decisionContextInjected = true;
        if (j.originalIntentInjected) next.originalIntentInjected = true;
        if (j.contractAnchorInjected) next.contractAnchorInjected = true;
        if (j.buildAuthContextInjected) next.buildAuthContextInjected = true;
        if (j.key === r.current) r.current = next.key;
        else r.work[j.task] = next.key;
      }
      saveR();
      return { number };
    }
    throw Error("未知迭代操作。");
  }
  async function action(src,v,p,journal,submittedAt=null,operationId=null) {
    const isNew=p.op==="resolveDecision";
    const isLegacy=["question","applyReply","teamPick","teamRevise","build","test","review"].includes(p.op);
    if(!isNew && !isLegacy) return execute(src,v,p,journal,submittedAt,null);
    if (p.expectedRoot!==src.root) throw Error("项目已切换，请回到原项目。");
    const r=get(src,p.number);
    if (!r || terminal(r.phase)) throw Error("请选择当前活动迭代。");
    if(isNew && (!["chat","panel"].includes(p.channel) || p.lane || (p.thread && p.thread!==r.main?.thread)))
      throw Error("待办入口、线程或 Goal 范围无效。");
    if(isNew && p.channel==="chat" && (deskMode(r)!=="decisions" || !r.main?.thread)) throw Error("主会话目前仅收集 Intake，请先启用决策模式。");
    const fingerprint = digest([p.option,p.text||"",p.baseOption||"",p.criteria||[],p.goals||[],p.intakes||[],p.tasks||[]]);
    const prior=isNew && r.decisionDeskState?.receipts?.find(x=>x.decisionId===p.decisionId && x.version===p.version);
    if(prior) {
      const originalOwner=prior.signedOwner || prior.owner;
      if(p.owner && originalOwner && String(p.owner).trim()!==originalOwner) throw Error("本版已记录不同的负责人或签收人。");
      if(prior.option!==p.option || prior.fingerprint && fingerprint!==prior.fingerprint) throw Error("该版本已记录其他决定，请刷新。");
      return {number:p.number,...(prior.resultGoal?{goal:prior.resultGoal}:{}),receipt:receiptView(r,prior)};
    }
    if(isNew && p.sourceId) {
      await syncMain(src,r,journal,host);
      v=projectView(src);
    }
    const view=publicRound(src,r,v), desk=deskView(src.root,r,view,v);
    const item=isNew?desk.items.find(i=>i.id===p.decisionId && i.version===p.version):legacyItem(desk.items,p);
    if(!item) {
      if(isNew) throw Error("待办已处理、过期或不属于本轮，请重新核对。");
      return execute(src,v,p,journal,submittedAt,null);
    }
    if (isNew && p.sourceId && (item.candidate?.sourceId!==p.sourceId || item.candidate.option!==p.option))
      throw Error("关联原话或候选选项已变化，请刷新。");
    const opt=isNew?p.option:legacyOption(p);
    const validStance = typeof p.stance === "string" && ["conservative", "balanced", "aggressive"].includes(p.stance) ? p.stance : "";
    const stanceLabelMap = { conservative: "保守", balanced: "均衡", aggressive: "积极" };
    const cleanQaNotes = Array.isArray(p.qaNotes)
      ? p.qaNotes
          .filter((x) => x && typeof x.question === "string" && typeof x.answer === "string" && x.answer.trim())
          .slice(0, 6)
          .map((x) => ({
            question: x.question.trim().slice(0, 200),
            answer: x.answer.trim().slice(0, 400),
          }))
      : [];
    const entryPoint = p.entryPoint === "sidebar" ? "sidebar" : isNew && p.channel === "chat" ? "chat" : "panel";
    const record={id:"R-"+digest([item.id,item.version]).slice(0,24),decisionId:item.id,version:item.version,
      kind:item.kind,title:item.title,lane:item.lane,goal:item.goal,option:opt,label:item.options.find(o=>o.id===opt)?.label||opt,
      channel:isNew?p.channel:"panel",
      by:entryPoint==="sidebar" ? "群聊侧栏决策引导" : isNew && p.channel==="chat" ? "插件主会话显式操作":"工作台显式操作",
      at:now(),operationId:operationId||null,
      scope:item.scope, ...(item.context.revision?{revision:item.context.revision}:{}),
      ...(validStance?{stance:validStance,stanceLabel:stanceLabelMap[validStance]}:{}),
      ...(cleanQaNotes.length?{qaNotes:cleanQaNotes}:{}),
      ...(item.kind==="build"?{taskIds:item.context.commitment.rows.filter(x=>x.include).map(x=>x.id)}:{}),
      ...(["test","review"].includes(item.kind)?{taskIds:item.context.tasks.map(x=>x.id)}:{}),
      ...(item.kind==="review" && item.context.guide.ref?{evidenceRef:item.context.guide.ref}:{}),
      ...(item.kind==="clarify"?{questionId:item.context.question.id}:{}),
      ...(item.kind==="goal" && opt!=="__custom"?{owner:p.owner || item.context.owner || "本轮项目管理者"}:{}),
      ...((p.text||p.answer||p.reason)?{text:String(p.text||p.answer||p.reason).slice(0,5000)}:{}),
      ...(isNew?{fingerprint}:{}),...(p.sourceId?{sourceId:p.sourceId,sourceThread:r.main?.thread||"",sourceTurn:item.candidate.turn,
        ...(item.candidate.nativeQuestionId?{nativeQuestionId:item.candidate.nativeQuestionId,cardObserved:item.candidate.cardObserved}:{} )}:{}),
      ...(item.kind==="review" && opt==="accept"?{signedOwner:item.context.owner}:{}),saved:false};
    let command=p;
    if(isNew) {
      if(item.kind==="review" && opt==="accept" && p.owner && p.owner!==item.context.owner) throw Error("所填姓名与 Goal 正本签收人不一致。");
      command={...resolveCommand(item,{...p,token:"decision-"+item.version.slice(0,42)}),expectedRoot:src.root,number:r.number};
      if(item.kind==="clarify") command.hash=view.goalHash;
    }
    const result=await execute(src,v,command,journal,submittedAt,record);
    if(!record.saved) return result;
    const persisted=get(src,r.number), rec=persisted.decisionDeskState.receipts.find(x=>x.id===record.id);
    try {
      materializeDecisionRecord(src.root, persisted, item, rec);
    } catch { /* Non-fatal ADR materialization must not mask persisted receipt. */ }
    return {...result,receipt:receiptView(persisted,rec)};
  }
  async function tick(src, r, journal) {
    if (!r || terminal(r.phase)) return;
    const saveR = (files = []) => save(src, r, journal, files);
    if (r.pendingSources?.length) {
      try {
        await catchUp(src, r, journal, host);
      } catch (e) {
        r.lastError = "正在等候上轮会话同步：" + e.message;
        saveR();
      }
      return;
    }
    if (r.phase === "clarify") {
      const relay = r.relays.find(
        (x) => x.state === "queued" || x.state === "sending",
      );
      if (!relay || !hasMain(r)) return;
      try {
        const c = await syncMain(src, r, journal, host);
        if (
          c.turns.some((t) => t.messages.some((m) => m.text === relay.text))
        ) {
          relay.state = "sent";
          saveR();
          return;
        }
        if (
          (!isGroupMain(r) && c.turns.at(-1)?.status === "running") ||
          relay.state === "sending"
        )
          return;
        relay.state = "sending";
        saveR();
        if (isGroupMain(r)) {
          await host.groupPost(src.root, r.main.roomId, {
            message: relay.text,
            notice: true,
          });
        } else {
          await host.send(src.root, r.main.thread, relay.text);
        }
        relay.state = "sent";
        saveR();
      } catch (e) {
        r.lastError = "导演问题已显示在面板主会话。" + e.message;
        if (/THREAD_BUSY/.test(e.message)) relay.state = "queued";
        saveR();
      }
      return;
    }
    if (!["build", "director", "pm", "architect", "test"].includes(r.phase))
      return;
    const v = projectView(src);
    let j;
    if (r.phase === "build") {
      buildJobs(r, v, null);
      const work = Object.values(r.work)
        .map((k) => r.jobs[k])
        .filter(
          (j) =>
            j &&
            eligibleBuild(r, { id: j.task }) &&
            !["accepted", "carry"].includes(
              r.outcomes[v.cards.find((c) => c.id === j.task)?.goal],
            ),
        );
      if (
        (work.length || taskSet(r, v).some((c) => eligibleBuild(r, c))) &&
        work.every((j) => j.status === "done")
      ) {
        r.phase = "built";
        saveR();
        return;
      }
      const shared = joined(r[parent] || r);
      const eligible = job => !dependencyReasons(r,job,v,shared).length;
      j =
        work.find((q) => q.status === "running") ||
        work.find((q) => q.status === "queued" && eligible(q));
      if (!j) {
        r.lastError = work.some(
          (q) => q.status === "error" || q.status === "dispatch-error",
        )
          ? "任务运行失败，修复后可重试。"
          : "等待未完成的依赖、解除阻塞或补齐执行任务。";
        saveR();
        return;
      }
    } else if (["director", "pm", "architect", "test"].includes(r.phase))
      j = r.jobs[r.current];
    else return;
    if (!j || ["dispatch-error", "error", "done"].includes(j.status)) return;
    if (!j.thread) {
      await launchWithRecall(src, r, j, journal);
      return;
    }
    let snap;
    try {
      snap = await host.result(src.root, j.thread);
    } catch (e) {
      r.lastError = e.message;
      saveR();
      return;
    }
    const turnId = snap.turn?.turnId || "";
    const waitingNewTurn =
      !!j.reusedThread &&
      ((!!j.previousTurnId && turnId === j.previousTurnId) ||
        (!!j.expectedTurnId &&
          !!turnId &&
          turnId !== j.expectedTurnId &&
          !["failed", "cancelled", "canceled", "interrupted"].includes(snap.status)));
    if (snap.usage && !waitingNewTurn) j.usage = snap.usage;
    j.checked = Date.now();
    r.lastError = "";
    j.waitingFor = waitingFor(snap);
    if (
      waitingNewTurn ||
      (((j.waitingFor && !["failed","cancelled","canceled","completed","interrupted"].includes(snap.status)) ||
        ["running", "pending", "idle"].includes(snap.status)) &&
      snap.result?.availability !== "available")
    ) {
      saveR();
      return;
    }
    try {
      if (
        snap.status !== "completed" ||
        snap.result?.availability !== "available"
      )
        throw Error(
          snap.result?.message || "运行结束但未交付有效结果：" + snap.status,
        );
      const raw = snap.result.text;
      let extra = [];
      if (j.kind === "director") {
        r.directorBatch = j.key;
        r.approvedDrafts = {};
        r.director = directorDraft(
          parseReply(raw),
          r.candidates,
          r.goals.filter((id) => !r.lanes?.[id]),
        );
        r.phase = r.director.questions.length
          ? "clarify"
          : r.director.goals.length
            ? "goals"
            : r.tasks.length
              ? "plan"
              : "intake";
        if (r.director.questions.length && r.main?.thread && deskMode(r)!=="decisions")
          r.relays.push({
            state: "queued",
            text:
              "[ANS 导演 " +
              j.requestId +
              "] 请向用户逐项澄清：\n" +
              r.director.questions.join("\n"),
          });
        if (r.phase === "plan") {
          r.plan ??= [];
          r.stories ??= [];
        }
        if (!r.director.questions.length)
          for (const d of r.director.deferred) r.decisions[d.id] = "deferred";
      } else if (j.kind === "pm") {
        r.stories = pmStories(checkContractReply(parseReply(raw)), r.newGoals);
        const next = setJob(
          r,
          "architect",
          "迭代 " + r.number + " · 技术架构师",
          (r.approvedGoal?.iterationPlan ? contractRule + "\n" : "") + architectPrompt({
            ...(r.approvedGoal?.iterationPlan ? { iterationPlan: r.approvedGoal.iterationPlan } : {}),
            ...(r.approvedGoal?.triage ? { triageContext: r.approvedGoal.triage } : {}),
            stories: r.stories,
            existingTasks: taskSet(r, v).map((c) => ({
              id: c.id,
              goal: c.goal,
              title: c.title,
              story: c.story,
              criteria: c.acs,
            })),
          }),
          "",
          r.main?.thread,
        );
        r.phase = "architect";
        r.current = next.key;
      } else if (j.kind === "architect") {
        r.plan = techTasks(checkContractReply(parseReply(raw)), r.stories, v.cards, r.carried);
        r.phase = "plan";
      } else if (j.kind === "build") {
        Object.assign(j, parseDelivered(src, raw));
        for (const rec of j.reusedLessons || []) {
          try {
            recordLessonReuse(src.root, {
              lessonId: rec.id,
              taskId: j.task || "",
              role: j.role || "",
              outcome: rec.outcome || "helped",
              evidence: j.evidence?.[0] || j.task || "",
              note: rec.note || (j.summary || "").slice(0, 180),
            });
          } catch { /* Non-fatal lesson reuse recording. */ }
        }
      } else if (j.kind === "test") {
        const ids = activeGoalIds(r, v),
          cards = taskSet(r, v).filter(
            (c) => ids.includes(c.goal) && eligibleScope(r, c),
          );
        const parsedReg = parseReply(raw);
        const testReused = extractReusedLessons(parsedReg);
        if (testReused.length) j.reusedLessons = testReused;
        const allowedByGoal = Object.fromEntries(
          ids.map((id) => {
            const acItems = v.goals.find((g) => g.id === id)?.coverage.items.map((i) => i.id) || [];
            const goalDoc = src.read("raw/goals/" + id + ".md") || "";
            const gscItems = [...goalDoc.matchAll(/^#{2,4}[ \t]+(GSC-\d+)\b/gm)].map((m) => `${id}#${m[1]}`);
            return [id, [...new Set([...acItems, ...gscItems, `${id}#GSC-01`])]];
          }),
        );
        const rows = regressionReport(
          src,
          parsedReg,
          ids,
          cards.map((c) => c.id),
          allowedByGoal,
        );
        for (const rec of j.reusedLessons || []) {
          try {
            recordLessonReuse(src.root, {
              lessonId: rec.id,
              taskId: ids[0] || "REGRESSION",
              role: "test_agent",
              outcome: rec.outcome || "helped",
              evidence: rows[0]?.checks?.[0]?.evidence?.[0] || "",
              note: rec.note || "独立回归复用",
            });
          } catch { /* Non-fatal lesson reuse recording. */ }
        }
        for (const row of rows) {
          if(j.thread) row.runRef="codex://threads/"+encodeURIComponent(j.thread);
          const expected = cards.filter((c) => c.goal === row.id);
          if (
            !expected.length ||
            expected.some((c) => !row.tasks.includes(c.id)) ||
            row.tasks.some((id) => !expected.some((c) => c.id === id))
          )
            throw Error("回归未完整覆盖 " + row.id + " 的实际 Task");
          if (
            row.result === "PASS" &&
            expected.some((c) => c.gaps.length || c.blockers.length)
          ) {
            row.result = "BLOCKED";
            row.gaps.push("ANS Work Graph 尚有缺失、过期证据或阻塞");
          }
        }
        extra = guideFiles(src, r.number, r.testAttempt, rows);
        rows.forEach((row, i) => (row.ref = extra[i].path));
        r.regression = [
          ...(r.regression || []).filter((g) => !ids.includes(g.id)),
          ...rows,
        ];
        r.phase = "review";
      }
      if (snap.turn?.turnId) j.completedTurnId = snap.turn.turnId;
      j.status = "done";
      j.finished = now();
      delete j.waitingFor;
      if (j.kind === "build") updateBuildReadiness(r,v);
      saveR(extra);
      if (j.kind === "build") {
        await postGroupNotice(
          src,
          r,
          host,
          "任务交付完成：" + j.task + "（" + (j.summary || "已提交证据").slice(0, 120) + "）",
        );
        return {number:r.number, completedTask:j.task, completedKey:j.key};
      }
      if (j.kind === "test") {
        for (const row of r.regression || []) {
          try {
            retrofillDecisionOutcomes(src.root, (r[parent] || r).number, row.id, {
              stage: "independent-regression",
              result: row.result,
              ref: row.ref || "",
              summary: (row.gaps?.[0] || `独立回归结论：${row.result}`).slice(0, 200),
            });
          } catch { /* Non-fatal outcome retrofill. */ }
        }
        const summary = (r.regression || [])
          .map((row) => row.id + ":" + row.result)
          .join("，");
        await postGroupNotice(src, r, host, "独立回归完成：" + summary);
      }
    } catch (e) {
      const parentRound = get(src, r.number);
      const saved = r[parent] ? laneOf(parentRound, r.goals[0]) : parentRound;
      const failedJob = saved.jobs[j.key];
      failedJob.status = "error";
      failedJob.error = e.message;
      // 1-shot self-healing schema-repair retry for architect / regression slips on economical models
      if (
        (j.kind === "architect" || j.kind === "test") &&
        saved.current === j.key &&
        (failedJob.autoRepairCount || 0) < 1
      ) {
        const repairHint =
          j.kind === "architect"
            ? `[工作台自动校验纠错] 上次输出未通过契约校验：${e.message}。请仅修复对应问题后重新输出完整严格 JSON（ANS V2 约束：总任务数收敛为 3–6 个端到端垂直可玩切片，严禁超过 8 项或出现连续 3 个以上 test_agent 水平红测墙；role 仅限 developer_agent / database_agent / test_agent；story 仅限单个 Story key；depends 仅限前置 key）。`
            : `[工作台自动校验纠错] 上次独立回归 JSON 未通过契约校验：${e.message}。无需重复删改代码，请基于已运行结果修正 JSON 字段（criteria 须取自本 Goal 的 STORY-XXX#AC-* 或 GOAL-XXX#GSC-*，tasks 须与本轮全部 Task 一致）并重新输出完整严格 JSON。`;
        const repairPrompt = injectPromptContext(failedJob.prompt, repairHint);
        const next = setJob(
          saved,
          failedJob.kind,
          failedJob.title,
          repairPrompt,
          failedJob.task,
          failedJob.thread || failedJob.parent,
        );
        next.autoRepairCount = (failedJob.autoRepairCount || 0) + 1;
        if (failedJob.role) next.role = failedJob.role;
        if (failedJob.hostRole) next.hostRole = failedJob.hostRole;
        if (failedJob.harness) next.harness = failedJob.harness;
        if (failedJob.model) next.model = failedJob.model;
        if (failedJob.thinking) next.thinking = failedJob.thinking;
        if (failedJob.runtimeBound) next.runtimeBound = failedJob.runtimeBound;
        saved.current = next.key;
      }
      save(src, saved, journal);
    }
  }
  const deskChecks = new Map();
  async function advanceDesk(src,r,journal) {
    const state=deskState(r), v=projectView(src);
    const items=deskView(src.root,r,publicRound(src,r,v),v).items;
    const pending=items.map(({id,version})=>({id,version}));
    if(digest(pending)!==digest(state.pending||[])) {state.pending=pending;save(src,r,journal);}
    const log=await syncMain(src,r,journal,host);
    const deliveries=state.deliveries??={};
    const seen = d => log.turns.some(t=>t.turnNumber>d.after && t.messages.some(m=>(m.role==="user" || (isGroupMain(r) && m.role==="system")) && m.text===d.text));
    let changed=false;
    function received(d) {
      d.state="sent"; d.sentAt=now(); changed=true;
      if(d.type==="receipt") {
        const record=state.receipts.find(x=>x.id===d.id);
        if(record){record.acknowledged=true;record.lastAckStage=d.stage;}
      }
    }
    for(const d of Object.values(deliveries)) if(d.state!=="sent" && seen(d)) received(d);
    const candidates=[];
    for (const rec of state.receipts||[]) if(needsAck(r,rec)) {
      const receipt=receiptView(r,rec), key=rec.id+"@"+receipt.stage;
      const status=({recorded:"已记录",queued:"等待派工",running:"Host 已接手",done:"对应运行已交付",attention:"对应运行需处理"})[receipt.stage];
      candidates.push([key,{type:"receipt",kind:rec.kind,id:rec.id,stage:receipt.stage,
        text:"[ANS 决策回执 "+rec.id+"@"+receipt.stage+"] "+rec.title+" · "+rec.label+" · "+status+
        (receipt.job?" · "+receipt.job.title+" · "+receipt.job.requestId:"")+"。这是工作台已核验的记录，请向用户简短报告。"}]);
    }
    for(const item of items) candidates.push([item.id+"@"+item.version,{type:"question",kind:item.kind,id:item.id,version:item.version,
      options:item.options.filter(o=>!o.disabledReason).map(({id,label})=>({id,label})),text:relayFor(item)}]);
    const selected=candidates.find(([key])=>{
      const d=deliveries[key];
      return !d || d.state==="queued" || (d.state==="sending" && Date.now()-Date.parse(d.at)>90000 && d.attempts<2);
    });
    if(!selected || (!isGroupMain(r) && log.turns.at(-1)?.status==="running")) { if(changed)save(src,r,journal);return; }
    const [key,card]=selected;
    const d=deliveries[key]??={...card,after:log.total,attempts:0};
    d.state="sending";d.at=now();d.attempts++;
    save(src,r,journal);
    try {
      if (isGroupMain(r)) {
        if (typeof host.groupPost !== "function") throw Error("当前 Host 暂不支持群聊通知。");
        await host.groupPost(src.root, r.main.roomId, { message: d.text, notice: true });
      } else {
        await host.send(src.root, r.main.thread, d.text);
      }
      received(d);delete d.error;
    }
    catch(e){d.error=String(e.message||e);if(/THREAD_BUSY/.test(d.error))d.state="queued";}
    save(src,r,journal);
  }
  const cursors = new Map();
  async function advance(src, r, journal) {
    if (!r || terminal(r.phase)) return;
    const pool = [r, ...lanes(r).map((l) => laneOf(r, l.goals[0]))].filter(
      needsTick,
    );
    const writer = (l) => l.phase === "build" || l.phase === "test";
    const writing = pool.find(
      (l) =>
        writer(l) &&
        (l.jobs[l.current]?.status === "running" ||
          Object.values(l.work).some(
            (key) => l.jobs[key]?.status === "running",
          )),
    );
    const available = pool.filter(
      (l) => !writing || l === writing || !writer(l),
    );
    if (teamPending(r)) available.push(null);
    const deskKey=src.root+"/"+r.number;
    if(deskNeedsPoll(r) && Date.now()>=(deskChecks.get(deskKey)||0)) available.push("decision");
    if (!available.length) return;
    const i = cursors.get(src.root) || 0;
    cursors.set(src.root, i + 1);
    const current = available[i % available.length];
    if(current==="decision") {
      deskChecks.set(deskKey,Date.now()+10000);
      try { await advanceDesk(src,r,journal); }
      catch(e){r.lastError="主会话决策同步待重试："+String(e.message||e);save(src,r,journal);}
      return;
    }
    if (current) return tick(src, current, journal);
    else {
      const prevTeamPhase = r.team?.phase;
      await advanceTeam(src, r, host, { setJob, save: () => save(src, r, journal), launch: j => launchWithRecall(src, r, j, journal) });
      if (prevTeamPhase === "triage" && r.team?.phase !== "triage") {
        const activeNames = (r.team.members || []).map((m) => teamRoleName(m.role));
        const skippedCount = (r.team.skipped || []).length;
        await postGroupNotice(
          src,
          r,
          host,
          activeNames.length
            ? "主管分诊完成：已按需唤醒 " + activeNames.join("、") + "，跳过 " + skippedCount + " 个无关岗位。"
            : "主管分诊完成：无需拉起子岗位，已直接生成三方案。",
        );
      }
      if (prevTeamPhase !== "choice" && r.team?.phase === "choice") {
        await postGroupNotice(
          src,
          r,
          host,
          "团队已完成方案评估（第 " + r.team.revision + " 版），请前往工作台决策卡对比三个方案。",
        );
      }
    }
  }
  // This is a targeted scheduling hint. Recheck the same committed run and all live
  // prerequisites in the single writer queue. Ordinary polling also covers a lost hint.
  async function startUnblocked(src, hint, journal) {
    const root = all(src)[0];
    if (!root || root.number !== hint.number || terminal(root.phase)) return;
    const state = joined(root);
    if (
      state.work[hint.completedTask] !== hint.completedKey ||
      state.jobs[hint.completedKey]?.status !== "done"
    )
      return;
    const pool = [root, ...lanes(root).map((l) => laneOf(root, l.goals[0]))];
    if (
      pool.some(
        (l) =>
          ["build", "test"].includes(l.phase) &&
          (l.jobs[l.current]?.status === "running" ||
            Object.values(l.work).some(
              (key) => l.jobs[key]?.status === "running",
            )),
      )
    )
      return;
    const active = pool.filter(
      (l) =>
        l.phase === "build" &&
        l.approvedCommitment?.rows?.some((row) => row.include),
    );
    if (!active.length) return;
    const v = projectView(src);
    const source = v.cards.find((c) => c.id === hint.completedTask);
    if (!source) return;
    for (const lane of active) {
      const committed = new Set(
        lane.approvedCommitment.rows
          .filter((row) => row.include)
          .map((row) => row.taskId || row.id),
      );
      for (const card of taskSet(lane, v)) {
        if (
          !committed.has(card.id) ||
          card.accepted ||
          ["accepted", "carry"].includes(lane.outcomes[card.goal]) ||
          !eligibleScope(lane, card) ||
          card.blockers.length
        )
          continue;
        const deps = [
          ...card.dependencies,
          ...(lane.implementation?.[card.id]?.depends || []),
        ];
        if (
          !deps.includes(source.id) &&
          !(source.story && deps.includes(source.story))
        )
          continue;
        if (dependencyWaits(lane, v, card, state).length) continue;
        const existing = lane.jobs[lane.work[card.id]];
        if (
          existing &&
          (existing.kind !== "build" ||
            existing.status !== "queued" ||
            existing.thread ||
            existing.firstAttemptAt)
        )
          continue;
        if (!existing) {
          if (card.stage === 3 && !card.gaps.length) continue;
          buildJobs(lane, v, [card.id]);
        }
        const job = lane.jobs[lane.work[card.id]];
        if (job) {
          observeReady(job, []);
          await launchWithRecall(src, lane, job, journal);
          return;
        }
      }
    }
  }
  async function startApprovedPM(src,number,goal,journal) {
    const root = get(src,number);
    if (!root || terminal(root.phase) || !root.lanes?.[goal]) return;
    const lane = laneOf(root,goal), job = lane.jobs[lane.current];
    if (lane.phase === "pm" && job?.kind === "pm" && job.status === "queued" && !job.thread && !job.firstAttemptAt)
      await launchWithRecall(src,lane,job,journal);
  }
  return { action, tick: advance, startApprovedPM, startUnblocked, all };
}
