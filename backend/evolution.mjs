// Decision lineage (ADR + outcome retrofill), role-scoped learning store, context-budgeted recall,
// iteration ROI metrics, and cross-project ANS organizational evolution engine (zero external deps).
import fs from "node:fs";
import path from "node:path";
import { load, dump, JSON_SCHEMA } from "./lib/yaml.mjs";

export const VALID_ROLES = [
  "director",
  "product_agent",
  "architect_agent",
  "developer_agent",
  "database_agent",
  "test_agent",
  "ops_agent",
  "cross_role",
];

export const ROLE_LABELS = {
  director: "迭代导演",
  product_agent: "产品",
  architect_agent: "架构",
  developer_agent: "开发",
  database_agent: "DBA",
  test_agent: "测试",
  ops_agent: "运维",
  cross_role: "跨岗位通用",
};

export const VALID_TARGETS = ["none", "role_playbook", "skill", "policy", "check_script"];
export const TARGET_LABELS = {
  none: "仅项目内保留",
  role_playbook: "角色经验卡 (Role Playbook)",
  skill: "Skill 方法论补丁",
  policy: "分诊与协作护栏 (policy.json)",
  check_script: "自动化检查脚本 (0-Token 门禁)",
};

const STANCE_LABELS = {
  conservative: "保守",
  balanced: "均衡",
  aggressive: "积极",
};

const STOP_WORDS = new Set([
  "的", "了", "和", "与", "在", "是", "对", "中", "按", "或", "及", "由", "到", "为", "并", "等",
  "the", "and", "for", "with", "from", "that", "this", "when", "only", "must", "not", "use", "using",
]);

function safeWriteAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(text || ""));
  if (!m) return { data: {}, body: String(text || "") };
  let data = {};
  try {
    const parsed = load(m[1], { schema: JSON_SCHEMA });
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed;
  } catch {
    data = {};
  }
  return { data, body: m[2] || "" };
}

function renderFrontmatter(data, body) {
  const yamlText = dump(data, { lineWidth: 120, noRefs: true, sortKeys: false }).trimEnd();
  return `---\n${yamlText}\n---\n${body.startsWith("\n") ? body.slice(1) : body}`;
}

function extractSection(body, headingRegex) {
  const lines = String(body || "").split(/\r?\n/);
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const hm = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[i]);
    if (!hm) continue;
    if (start === -1) {
      if (headingRegex.test(hm[2])) {
        start = i + 1;
        level = hm[1].length;
      }
    } else if (hm[1].length <= level) {
      return lines.slice(start, i).join("\n").trim();
    }
  }
  return start === -1 ? "" : lines.slice(start).join("\n").trim();
}

function slugifyTitle(title) {
  return String(title || "lesson")
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "lesson";
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function tokenize(text) {
  const raw = String(text || "").toLowerCase();
  const words = raw.match(/[a-z0-9_-]{2,}|[\u4e00-\u9fff]{2,}/g) || [];
  const out = new Set();
  for (const w of words) {
    if (STOP_WORDS.has(w)) continue;
    out.add(w);
    // For Chinese phrases >= 4 chars, also index 2-char bigrams for reliable recall matching
    if (/^[\u4e00-\u9fff]{4,}$/.test(w)) {
      for (let i = 0; i < w.length - 1; i++) {
        const bi = w.slice(i, i + 2);
        if (!STOP_WORDS.has(bi)) out.add(bi);
      }
    }
  }
  return out;
}

function normalizeStringList(val) {
  if (Array.isArray(val)) return val.map((x) => String(x || "").trim()).filter(Boolean);
  if (typeof val === "string" && val.trim()) {
    return val.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

// =============================================================================
// 1. Decision Lineage Materializer (wiki/decisions/DEC-*.md + INDEX.md + Retrofill)
// =============================================================================

function decisionSlugId(roundNumber, receipt) {
  const short = String(receipt?.id || receipt?.decisionId || "0000")
    .replace(/^R-|^D-/, "")
    .slice(0, 8)
    .toUpperCase();
  return `DEC-ITER-${Number(roundNumber) || 1}-${short}`;
}

export function parseHumanQuestions(projectDir) {
  const file = path.join(projectDir, "wiki", "decisions", "HUMAN_DECISIONS.md");
  const raw = readTextSafe(file);
  if (!raw) return [];
  const cleaned = raw.replace(/^(```|~~~)[\s\S]*?^\1[^\n]*$/gm, "");
  const parts = cleaned.split(/^##[ \t]+(Q-\d+)[ \t]+/m);
  const out = [];
  for (let i = 1; i < parts.length; i += 2) {
    const id = parts[i];
    const block = parts[i + 1] || "";
    const firstLine = (block.split(/\r?\n/)[0] || "").trim();
    const field = (name) => {
      const m = new RegExp(`^-[ \\t]*${name}:[ \\t]*(.*)$`, "m").exec(block);
      return m ? m[1].trim() : "";
    };
    out.push({
      id,
      type: "question",
      title: firstLine,
      status: field("status") || "open",
      askedBy: field("asked_by"),
      askedAt: field("asked_at"),
      context: field("context"),
      options: field("options"),
      recommended: field("recommended"),
      answer: field("answer"),
      answeredBy: field("answered_by"),
      answeredAt: field("answered_at"),
      ref: "wiki/decisions/HUMAN_DECISIONS.md",
    });
  }
  return out;
}

export function readDecisionLineage(projectDir) {
  const dir = path.join(projectDir, "wiki", "decisions");
  const decisions = [];
  if (fs.existsSync(dir)) {
    const files = fs
      .readdirSync(dir)
      .filter((n) => /^(?:DEC|ADR)-.*\.md$/i.test(n))
      .sort();
    for (const name of files) {
      const full = path.join(dir, name);
      const { data, body } = parseFrontmatter(readTextSafe(full));
      decisions.push({
        id: String(data.id || name.replace(/\.md$/i, "")),
        type: "decision",
        file: name,
        ref: `wiki/decisions/${name}`,
        title: String(data.title || name),
        status: String(data.status || "accepted"),
        iteration: String(data.iteration || ""),
        decisionId: String(data.decision_id || ""),
        kind: String(data.kind || ""),
        goal: String(data.goal || ""),
        stance: String(data.stance || ""),
        stanceLabel: STANCE_LABELS[data.stance] || String(data.stance || ""),
        outcomeStatus: String(data.outcome_status || "pending"),
        createdAt: String(data.created_at || ""),
        updatedAt: String(data.updated_at || ""),
        summary: extractSection(body, /^Decision$/i).slice(0, 300),
        alternatives: extractSection(body, /^Alternatives$/i).slice(0, 400),
        qaConfirmation: extractSection(body, /^Guided Q&A Confirmation$/i).slice(0, 400),
        outcomeRetrofill: extractSection(body, /^Outcome Retrofill$/i).slice(0, 400),
      });
    }
  }
  const questions = parseHumanQuestions(projectDir);
  return {
    decisions,
    questions,
    counts: {
      totalDecisions: decisions.length,
      validated: decisions.filter((d) => d.outcomeStatus === "validated").length,
      reworkNeeded: decisions.filter((d) => d.outcomeStatus === "rework_needed").length,
      pendingOutcome: decisions.filter((d) => d.outcomeStatus === "pending").length,
      humanQuestions: questions.length,
      answeredQuestions: questions.filter((q) => q.status === "answered").length,
    },
  };
}

export function formatConfirmedDecisionsBlock(projectDir, maxChars = 900) {
  if (!projectDir) return "";
  const { decisions, questions } = readDecisionLineage(projectDir);
  const accepted = decisions.filter((d) => d.status === "accepted");
  const answered = questions.filter((q) => q.status === "answered" && q.answer);
  if (!accepted.length && !answered.length) return "";
  const header =
    "[ANS 已锁定决策边界（Owner 已通过工作台拍板确认，请直接严格执行，不得再标记为“待人工确认”或据此阻塞任务）]";
  const lines = [header];
  let len = header.length;
  for (const d of accepted) {
    const qa = (d.qaConfirmation || "")
      .replace(/\r?\n+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/\*\*/g, "")
      .trim()
      .slice(0, 360);
    const sum = (d.summary || "")
      .replace(/\r?\n+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/\*\*/g, "")
      .trim()
      .slice(0, 140);
    const detail = qa || sum;
    if (!detail) continue;
    const line = `- ${d.id}[${d.stanceLabel || d.kind || "已定"}] ${d.title}：${detail}`;
    if (len + line.length + 1 > maxChars && lines.length > 1) break;
    lines.push(line);
    len += line.length + 1;
  }
  for (const q of answered) {
    const line = `- ${q.id} ${q.title} => ${q.answer.replace(/\s+/g, " ").slice(0, 160)}`;
    if (len + line.length + 1 > maxChars) break;
    lines.push(line);
    len += line.length + 1;
  }
  return lines.length > 1 ? lines.join("\n") : "";
}

export function formatContractAnchorBlock(projectDir, maxChars = 650) {
  if (!projectDir) return "";
  const parts = [];
  const contractsDir = path.join(projectDir, "contracts");
  const archDir = path.join(projectDir, "docs", "architecture");
  const entryHints = new Set();
  const schemaKeys = new Set();
  const docFiles = [];

  if (fs.existsSync(contractsDir)) {
    for (const name of fs.readdirSync(contractsDir).sort()) {
      const full = path.join(contractsDir, name);
      if (!fs.statSync(full).isFile()) continue;
      docFiles.push(`contracts/${name}`);
      const raw = readTextSafe(full);
      if (name.endsWith(".json")) {
        try {
          const obj = JSON.parse(raw);
          for (const k of Object.keys(obj.properties || {})) schemaKeys.add(k);
          for (const k of obj.required || []) schemaKeys.add(String(k));
        } catch { /* ignore */ }
      }
      for (const m of raw.matchAll(/\b(?:src|bin)\/[A-Za-z0-9._/-]+\.(?:mjs|js|ts|py)\b/g)) {
        entryHints.add(m[0]);
      }
    }
  }
  if (fs.existsSync(archDir)) {
    for (const name of fs.readdirSync(archDir).sort()) {
      const full = path.join(archDir, name);
      if (!fs.statSync(full).isFile()) continue;
      docFiles.push(`docs/architecture/${name}`);
      const raw = readTextSafe(full);
      for (const m of raw.matchAll(/\b(?:src|bin)\/[A-Za-z0-9._/-]+\.(?:mjs|js|ts|py)\b/g)) {
        entryHints.add(m[0]);
      }
    }
  }
  if (!docFiles.length) return "";

  const header =
    "[ANS 已冻结契约锚点（严禁私自新建分散 CLI 入口文件或绕过共享账本模块，须统一复用以下基线）]";
  parts.push(header);
  parts.push(`- 契约文件：${docFiles.slice(0, 6).join("、")}`);
  if (entryHints.size) {
    parts.push(`- 约定源码/入口路径：${[...entryHints].slice(0, 6).join("、")}`);
  }
  if (schemaKeys.size) {
    parts.push(`- 账本顶层字段：${[...schemaKeys].slice(0, 10).join("、")}`);
  }
  const block = parts.join("\n");
  return block.length > maxChars ? block.slice(0, maxChars - 1) + "…" : block;
}

export function rebuildDecisionIndex(projectDir) {
  const { decisions, questions } = readDecisionLineage(projectDir);
  const lines = [
    "# 项目决策谱系（Decision Lineage）",
    "",
    "> 由 ANS 迭代工作台自动维护，统一索引本项目的里程碑拍板（`DEC-*.md`）与执行期人工决策（`HUMAN_DECISIONS.md`），用于回溯「项目是如何一步步决策出来的」及校验历史决策的实际结果。",
    "",
    "## 1. 里程碑决策记录（Workbench ADR）",
    "",
    "| 编号 | 迭代 | 类型 | 标题 | 立场 | 后续结果 | 文件 |",
    "|---|---|---|---|---|---|---|",
  ];
  if (!decisions.length) {
    lines.push("| - | - | - | 尚无已落盘决策 | - | - | - |");
  } else {
    for (const d of decisions) {
      lines.push(
        `| ${d.id} | ${d.iteration || "-"} | ${d.kind || "-"} | ${d.title.replace(/\|/g, "／")} | ${d.stanceLabel || "-"} | ${d.outcomeStatus} | [${d.file}](${d.file}) |`,
      );
    }
  }
  lines.push(
    "",
    "## 2. 执行期人工决策（HUMAN_DECISIONS）",
    "",
    "| 编号 | 状态 | 提问方 | 问题 | 结论摘要 |",
    "|---|---|---|---|---|",
  );
  if (!questions.length) {
    lines.push("| - | - | - | 暂无执行期人工决策 | - |");
  } else {
    for (const q of questions) {
      lines.push(
        `| ${q.id} | ${q.status} | ${q.askedBy || "-"} | ${q.title.replace(/\|/g, "／")} | ${(q.answer || "待答复").replace(/\|/g, "／").slice(0, 100)} |`,
      );
    }
  }
  lines.push("");
  const idxPath = path.join(projectDir, "wiki", "decisions", "INDEX.md");
  safeWriteAtomic(idxPath, lines.join("\n"));
  return "wiki/decisions/INDEX.md";
}

export function materializeDecisionRecord(projectDir, round, item, record) {
  if (!projectDir || !record) return null;
  const num = Number(round?.number) || 1;
  const id = decisionSlugId(num, record);
  const filePath = path.join(projectDir, "wiki", "decisions", `${id}.md`);

  // Preserve any existing Outcome Retrofill when re-materializing idempotently
  let existingOutcomeStatus = "pending";
  let existingRetrofill = "待本目标完成独立回归与 Review 后自动回填实际结果。";
  if (fs.existsSync(filePath)) {
    const prev = parseFrontmatter(readTextSafe(filePath));
    if (prev.data?.outcome_status) existingOutcomeStatus = String(prev.data.outcome_status);
    const prevRetro = extractSection(prev.body, /^Outcome Retrofill$/i);
    if (prevRetro && !prevRetro.includes("待本目标完成独立回归")) existingRetrofill = prevRetro;
  }

  const nowDate = String(record.at || new Date().toISOString()).slice(0, 10);
  const goalRef = record.resultGoal || record.goal || item?.goal || "";
  const stance = record.stance || "";
  const stanceLabel = record.stanceLabel || STANCE_LABELS[stance] || "";

  // Build alternatives section (preserving rejected options & tradeoffs!)
  const altLines = [];
  const rawOptions = item?.kind === "goal" && Array.isArray(item?.context?.options)
    ? item.context.options
    : Array.isArray(item?.options)
      ? item.options
      : [];
  if (rawOptions.length) {
    for (const o of rawOptions) {
      const optId = o.id || "";
      const chosen = optId === record.option;
      const optTitle = o.title || o.label || optId;
      const st = o.stance ? `[${STANCE_LABELS[o.stance] || o.stance}] ` : "";
      const detail = [
        o.outcome || o.description,
        o.tradeoff ? `取舍：${o.tradeoff}` : "",
        o.disabledReason ? `门禁状态：${o.disabledReason}` : "",
      ]
        .filter(Boolean)
        .join("；");
      altLines.push(`- ${chosen ? "**[已选]**" : "[未选]"} ${st}${optId} · ${optTitle}${detail ? ` — ${detail}` : ""}`);
    }
  } else {
    altLines.push(`- **[已选]** ${record.option} · ${record.label || record.option}`);
  }

  const qaLines = Array.isArray(record.qaNotes) && record.qaNotes.length
    ? record.qaNotes.map((x) => `- **Q:** ${x.question}\n  - **A:** ${x.answer}`)
    : ["- 本次决策直接通过工作台确认，未附加额外问答补充。"];

  const related = [];
  if (goalRef) related.push(`- Goal: \`${goalRef}\``);
  if (Array.isArray(record.taskIds) && record.taskIds.length) {
    related.push(`- Tasks: ${record.taskIds.map((t) => `\`${t}\``).join("、")}`);
  }
  if (!related.length) related.push("- 见迭代记录");

  const evidence = [
    `- 迭代回执：\`wiki/iterations/ITER-${num}.json\`（Receipt \`${record.id}\`）`,
  ];
  if (record.evidenceRef) evidence.push(`- 回归/评审依据：\`${record.evidenceRef}\``);

  const fm = {
    id,
    type: "adr",
    title: record.title || item?.title || record.label || id,
    status: "accepted",
    iteration: `ITER-${num}`,
    decision_id: record.decisionId || item?.id || "",
    kind: record.kind || item?.kind || "",
    goal: goalRef,
    stance: stance || "unmarked",
    outcome_status: existingOutcomeStatus,
    created_at: nowDate,
    updated_at: todayIso(),
  };

  const body = [
    "",
    "# Context",
    "",
    record.scope || item?.scope || "工作台迭代里程碑决策。",
    "",
    "# Decision",
    "",
    `- **采纳选项**：\`${record.option}\` · ${record.label || record.option}${stanceLabel ? `（策略立场：**${stanceLabel}**）` : ""}`,
    `- **确认入口**：${record.by || "工作台显式操作"}（渠道：\`${record.channel || "panel"}\`，时间：${record.at || nowDate}）`,
    ...(record.owner ? [`- **指定负责人**：${record.owner}`] : []),
    ...(record.signedOwner ? [`- **正本签收人**：${record.signedOwner}`] : []),
    ...(record.text ? [`- **说明 / 理由**：${record.text}`] : []),
    "",
    "# Alternatives",
    "",
    ...altLines,
    "",
    "## Guided Q&A Confirmation",
    "",
    ...qaLines,
    "",
    "# Consequences",
    "",
    `- 后续迭代派工与独立验收须严格遵守本次确认边界；若后续发现原假设不成立，将在下方 Outcome Retrofill 如实回填，不篡改原决定。`,
    "",
    "## Outcome Retrofill",
    "",
    existingRetrofill,
    "",
    "# Related WorkItems",
    "",
    ...related,
    "",
    "# Evidence",
    "",
    ...evidence,
    "",
  ].join("\n");

  safeWriteAtomic(filePath, renderFrontmatter(fm, body));
  rebuildDecisionIndex(projectDir);
  return { id, ref: `wiki/decisions/${id}.md` };
}

export function retrofillDecisionOutcomes(projectDir, roundNumber, goalId, outcome) {
  const dir = path.join(projectDir, "wiki", "decisions");
  if (!fs.existsSync(dir)) return [];
  const iterTag = `ITER-${Number(roundNumber) || 1}`;
  const files = fs
    .readdirSync(dir)
    .filter((n) => n.startsWith(`DEC-${iterTag}-`) && n.endsWith(".md"));
  const updated = [];
  const statusMap = {
    PASS: "validated",
    accepted: "validated",
    FAIL: "rework_needed",
    repair: "rework_needed",
    BLOCKED: "rework_needed",
    carry: "carried",
  };
  const nextStatus = statusMap[outcome?.result || outcome?.decision] || "pending";
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const line = `- [${stamp}Z] 阶段 \`${outcome?.stage || "review"}\` · 实测结论：**${outcome?.result || outcome?.decision || "unknown"}**${
    outcome?.ref ? `（证据：\`${outcome.ref}\`）` : ""
  }${outcome?.summary ? ` — ${outcome.summary}` : ""}`;

  for (const name of files) {
    const full = path.join(dir, name);
    const raw = readTextSafe(full);
    const { data, body } = parseFrontmatter(raw);
    if (goalId && data.goal && data.goal !== goalId) continue;
    if (body.includes(line)) continue;
    data.outcome_status = nextStatus;
    data.updated_at = todayIso();
    let nextBody = body;
    const marker = "## Outcome Retrofill";
    const idx = nextBody.indexOf(marker);
    if (idx !== -1) {
      const after = nextBody.slice(idx + marker.length);
      const nextHeading = after.search(/\r?\n#+\s+/);
      const currentBlock = (nextHeading === -1 ? after : after.slice(0, nextHeading)).trim();
      const cleaned = currentBlock.includes("待本目标完成独立回归") ? "" : currentBlock;
      const merged = cleaned ? `${cleaned}\n${line}` : line;
      nextBody =
        nextBody.slice(0, idx + marker.length) +
        `\n\n${merged}\n` +
        (nextHeading === -1 ? "" : after.slice(nextHeading));
    } else {
      nextBody = `${nextBody.trimEnd()}\n\n${marker}\n\n${line}\n`;
    }
    safeWriteAtomic(full, renderFrontmatter(data, nextBody));
    updated.push(`wiki/decisions/${name}`);
  }
  if (updated.length) rebuildDecisionIndex(projectDir);
  return updated;
}

export function syncDecisionLedger(projectDir, roundObj) {
  if (!projectDir || !roundObj) return { materialized: [], retrofilled: [], indexRef: "" };
  const materialized = [];
  const receipts = roundObj.decisionDeskState?.receipts || [];
  const teamOpts = roundObj.team?.result?.options || [];
  for (const rec of receipts) {
    const syntheticItem = {
      id: rec.decisionId,
      kind: rec.kind,
      title: rec.title,
      goal: rec.resultGoal || rec.goal || "",
      scope: rec.scope || "",
      context: rec.kind === "goal" ? { options: teamOpts } : {},
      options: [],
    };
    const res = materializeDecisionRecord(projectDir, roundObj, syntheticItem, rec);
    if (res) materialized.push(res.ref);
  }
  const retrofilled = [];
  const flows = [roundObj, ...Object.values(roundObj.lanes || {})];
  for (const l of flows) {
    for (const g of l.regression || []) {
      const gapNote = Array.isArray(g.gaps) && g.gaps.length ? g.gaps[0].slice(0, 180) : "";
      const list = retrofillDecisionOutcomes(projectDir, roundObj.number, g.id, {
        stage: "independent-regression",
        result: g.result,
        ref: g.ref || "",
        summary: gapNote || `独立回归结论 ${g.result}`,
      });
      retrofilled.push(...list);
    }
    for (const [gid, dec] of Object.entries(l.outcomes || {})) {
      if (!dec) continue;
      const list = retrofillDecisionOutcomes(projectDir, roundObj.number, gid, {
        stage: "owner-review",
        decision: dec,
        summary: `Owner Review 处置：${dec}`,
      });
      retrofilled.push(...list);
    }
  }
  const indexRef = rebuildDecisionIndex(projectDir);
  return { materialized, retrofilled: [...new Set(retrofilled)], indexRef };
}

// =============================================================================
// 2. Role-Scoped Learning Store & Context-Budgeted Recall (<= 3 items, <= 650 chars)
// =============================================================================

function parseLessonFile(filePath, relPath, source = "project") {
  const raw = readTextSafe(filePath);
  if (!raw) return null;
  const { data, body } = parseFrontmatter(raw);
  const id = String(data.id || path.basename(filePath, ".md").split("_")[0]);
  const role = VALID_ROLES.includes(String(data.role || "")) ? String(data.role) : "cross_role";
  const status = ["candidate", "validated", "deprecated"].includes(String(data.status || ""))
    ? String(data.status)
    : "candidate";
  const category = ["pattern", "pitfall"].includes(String(data.category || ""))
    ? String(data.category)
    : "pitfall";
  const evolutionTarget = VALID_TARGETS.includes(String(data.evolution_target || ""))
    ? String(data.evolution_target)
    : "none";
  const reuseEvidence = normalizeStringList(data.reuse_evidence);
  const historyRows = extractSection(body, /^(?:Reuse History|复用记录)$/i)
    .split(/\r?\n/)
    .filter((l) => /^\|[^-]/.test(l.trim()) && !/Date|日期/.test(l));
  const method = extractSection(body, /^(?:Root Cause \/ Reusable Method|根因与可复用方法|Root Cause)/i);
  const prevention = extractSection(body, /^(?:Prevention and Verification|预防与校验|可执行资产)/i);
  const observation = extractSection(body, /^(?:Observation and Evidence|观察与证据)/i);

  return {
    id,
    file: path.basename(filePath),
    relPath,
    source,
    title: String(data.title || id),
    category,
    status,
    role,
    roleLabel: ROLE_LABELS[role] || role,
    decisionRefs: normalizeStringList(data.decision_refs),
    signals: normalizeStringList(data.signals),
    evolutionTarget,
    evolutionTargetLabel: TARGET_LABELS[evolutionTarget] || evolutionTarget,
    derivedFrom: normalizeStringList(data.derived_from),
    evidence: normalizeStringList(data.evidence),
    attribution: String(data.attribution || "confounded"),
    confidence: String(data.confidence || "low"),
    appliesWhen: String(data.applies_when || "").trim(),
    doNotApplyWhen: String(data.do_not_apply_when || "").trim(),
    createdAt: String(data.created_at || ""),
    lastVerifiedAt: String(data.last_verified_at || ""),
    reuseEvidence,
    reuseCount: Math.max(reuseEvidence.length, historyRows.length),
    humanConfirmation: String(data.human_confirmation || "").trim(),
    assets: normalizeStringList(data.assets),
    reuseBenefitStatus: String(data.reuse_benefit_status || "unmeasured"),
    method: method.slice(0, 400),
    prevention: prevention.slice(0, 400),
    observation: observation.slice(0, 400),
  };
}

export function listLessons(rootDir, source = "project") {
  if (!rootDir) return [];
  const dirs = [path.join(rootDir, "wiki", "learning")];
  const orgSub = path.join(rootDir, "wiki", "learning", "org");
  if (fs.existsSync(orgSub)) dirs.push(orgSub);
  const out = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      if (!name.endsWith(".md") || name.toLowerCase() === "readme.md") continue;
      const full = path.join(dir, name);
      if (!fs.statSync(full).isFile()) continue;
      const relPath = path.relative(rootDir, full).replace(/\\/g, "/");
      const item = parseLessonFile(full, relPath, source);
      if (item) out.push(item);
    }
  }
  return out;
}

/**
 * Context-budgeted role-scoped recall: strictly <= maxItems (default 3) & <= maxChars (default 650)
 * so economical models get sharp, non-bloated actionable pitfalls/patterns!
 */
export function recallRoleLessons({
  projectDir = "",
  ansSourceDir = "",
  role = "cross_role",
  signals = [],
  queryText = "",
  maxItems = 3,
  maxChars = 650,
} = {}) {
  const projectLessons = projectDir ? listLessons(projectDir, "project") : [];
  const orgLessons =
    ansSourceDir && path.resolve(ansSourceDir) !== path.resolve(projectDir || "")
      ? listLessons(ansSourceDir, "ans-org").filter((l) => l.status === "validated")
      : [];

  // Deduplicate preferring project lesson over org lesson with same title/id
  const seen = new Set();
  const pool = [];
  for (const l of [...projectLessons, ...orgLessons]) {
    if (l.status === "deprecated") continue;
    const dedupKey = `${l.role}:${l.title.toLowerCase()}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    pool.push(l);
  }

  const wantedRole = VALID_ROLES.includes(role) ? role : "cross_role";
  const sigSet = new Set(normalizeStringList(signals).map((s) => s.toLowerCase()));
  const queryTokens = tokenize(queryText);

  const scored = [];
  for (const l of pool) {
    // Hard role boundary: only exact role or cross_role
    if (l.role !== wantedRole && l.role !== "cross_role") continue;
    let score = l.role === wantedRole ? 28 : 10;
    if (l.status === "validated") score += 18;
    else score += 6;
    if (l.attribution === "helped") score += 14;
    else if (l.attribution === "hurt") score -= 45;

    let signalHits = 0;
    for (const s of l.signals) {
      if (sigSet.has(s.toLowerCase())) signalHits++;
    }
    score += signalHits * 18;

    const lessonTokens = tokenize(`${l.title} ${l.appliesWhen} ${l.method} ${l.prevention}`);
    let kwHits = 0;
    for (const t of queryTokens) {
      if (lessonTokens.has(t)) kwHits++;
    }
    score += Math.min(kwHits, 6) * 5;

    // Require either exact role match with real signal/keyword overlap OR strong validated exact role match
    const hasMatch = signalHits > 0 || kwHits > 0 || (l.role === wantedRole && l.source === "project");
    if (!hasMatch || score < 14) continue;
    scored.push({ lesson: l, score, signalHits, kwHits });
  }

  scored.sort((a, b) => b.score - a.score || b.lesson.reuseCount - a.lesson.reuseCount);
  const picked = scored.slice(0, Math.max(1, Math.min(3, maxItems))).map((x) => x.lesson);

  if (!picked.length) return { items: [], block: "" };

  const header = "[ANS 角色历史经验（仅满足 applies_when 且不违背当前源码/契约时参考；若复用请在交接或 MCP 上报 reusedLessons）]";
  const lines = [header];
  let len = header.length;
  const kept = [];
  for (const l of picked) {
    const recallId = l.source === "ans-org" && !/^ANS-/i.test(l.id) ? `ANS-${l.id}` : l.id;
    const action = (l.prevention || l.method || l.title).replace(/\s+/g, " ").slice(0, 110);
    const when = (l.appliesWhen || l.title).replace(/\s+/g, " ").slice(0, 80);
    const line = `- ${recallId}[${l.status}|${l.roleLabel}] 适用:${when} => 要点:${action}`;
    if (len + line.length + 1 > maxChars && kept.length > 0) break;
    lines.push(line);
    len += line.length + 1;
    kept.push({
      id: recallId,
      rawId: l.id,
      title: l.title,
      role: l.role,
      status: l.status,
      source: l.source,
      relPath: l.relPath,
    });
  }
  return { items: kept, block: lines.join("\n") };
}

function nextLessonId(projectDir) {
  const existing = listLessons(projectDir, "project");
  let max = 0;
  for (const l of existing) {
    const m = /^LRN-(\d+)$/i.exec(l.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `LRN-${String(max + 1).padStart(3, "0")}`;
}

export function saveRoleLesson(projectDir, input) {
  if (!projectDir) throw Error("缺少项目目录。");
  const title = String(input?.title || "").trim();
  if (!title) throw Error("经验标题不能为空。");
  const appliesWhen = String(input?.appliesWhen || "").trim();
  if (!appliesWhen) throw Error("请填写适用条件（applies_when）。");
  const role = VALID_ROLES.includes(input?.role) ? input.role : "cross_role";
  const category = ["pattern", "pitfall"].includes(input?.category) ? input.category : "pitfall";
  const evolutionTarget = VALID_TARGETS.includes(input?.evolutionTarget) ? input.evolutionTarget : "none";
  const id = input?.id && /^LRN-\d{3,}$/i.test(String(input.id)) ? String(input.id).toUpperCase() : nextLessonId(projectDir);
  const existing = listLessons(projectDir, "project").find((l) => l.id === id);
  const fileName = existing ? existing.file : `${id}_${slugifyTitle(title)}.md`;
  const filePath = path.join(projectDir, "wiki", "learning", fileName);

  const today = todayIso();
  const fm = {
    id,
    type: "learning",
    title,
    category,
    status: "candidate", // Always start as candidate per ANS policy
    role,
    decision_refs: normalizeStringList(input?.decisionRefs),
    signals: normalizeStringList(input?.signals),
    evolution_target: evolutionTarget,
    derived_from: normalizeStringList(input?.derivedFrom),
    evidence: normalizeStringList(input?.evidence),
    attribution: ["helped", "hurt", "no_observed_effect", "confounded"].includes(input?.attribution)
      ? input.attribution
      : "confounded",
    confidence: ["high", "medium", "low"].includes(input?.confidence) ? input.confidence : "medium",
    applies_when: appliesWhen,
    do_not_apply_when: String(input?.doNotApplyWhen || "当前源码、已批准契约或用户指令明确要求其他行为时").trim(),
    created_at: existing?.createdAt || today,
    last_verified_at: today,
    reuse_evidence: existing?.reuseEvidence || [],
    human_confirmation: existing?.humanConfirmation || "",
    assets: normalizeStringList(input?.assets),
    reuse_benefit_status: "unmeasured",
    supersedes: [],
  };

  const body = [
    "",
    `# ${title}`,
    "",
    "## Observation and Evidence",
    "",
    String(input?.observation || "来源于本轮迭代真实执行/回归记录。").trim(),
    "",
    "## Root Cause / Reusable Method",
    "",
    String(input?.method || appliesWhen).trim(),
    "",
    "## Prevention and Verification",
    "",
    String(input?.prevention || "下次遇到相同场景时优先核对适用条件并补充定向断言。").trim(),
    "",
    "## Reusable Asset (if justified)",
    "",
    fm.assets.length ? fm.assets.map((a) => `- \`${a}\``).join("\n") : "暂无独立脚本资产，作为角色经验卡按场景召回。",
    "",
    "## Reuse History",
    "",
    "| Date | Later Task / Evidence | Asset / Reused Steps | Adaptation | Verification | Effort / Rework / Maintenance | Change to Lesson |",
    "|---|---|---|---|---|---|---|",
    "",
  ].join("\n");

  safeWriteAtomic(filePath, renderFrontmatter(fm, body));
  return parseLessonFile(filePath, `wiki/learning/${fileName}`, "project");
}

export function recordLessonReuse(projectDir, { lessonId, taskId = "", role = "", outcome = "helped", evidence = "", note = "" }) {
  if (!projectDir || !lessonId) return null;
  const target = listLessons(projectDir, "project").find((l) => l.id === String(lessonId).toUpperCase());
  if (!target) return null;
  const full = path.join(projectDir, target.relPath);
  const { data, body } = parseFrontmatter(readTextSafe(full));
  const cleanOutcome = ["helped", "hurt", "no_observed_effect", "confounded"].includes(outcome) ? outcome : "confounded";
  const evList = normalizeStringList(data.reuse_evidence);
  const evRef = String(evidence || taskId || todayIso()).trim();
  if (evRef && !evList.includes(evRef)) evList.push(evRef);
  data.reuse_evidence = evList;
  data.last_verified_at = todayIso();
  if (cleanOutcome === "hurt") {
    data.attribution = "hurt";
  } else if (cleanOutcome === "helped" && data.attribution === "confounded" && evList.length >= 1) {
    data.attribution = "helped";
  }
  const row = `| ${todayIso()} | ${String(taskId || "-").replace(/\|/g, "／")} (${evRef.replace(/\|/g, "／")}) | ${role || target.role} 召回复用 | ${(note || "-").replace(/\|/g, "／").slice(0, 120)} | ${cleanOutcome} | 未测量基线 | 保留并追加证据 |`;
  const nextBody = body.includes("## Reuse History")
    ? `${body.trimEnd()}\n${row}\n`
    : `${body.trimEnd()}\n\n## Reuse History\n\n| Date | Later Task / Evidence | Asset / Reused Steps | Adaptation | Verification | Effort / Rework / Maintenance | Change to Lesson |\n|---|---|---|---|---|---|---|\n${row}\n`;
  safeWriteAtomic(full, renderFrontmatter(data, nextBody));
  return parseLessonFile(full, target.relPath, "project");
}

export function updateLessonStatus(projectDir, lessonId, { status, humanConfirmation = "", note = "" }) {
  const target = listLessons(projectDir, "project").find((l) => l.id === String(lessonId).toUpperCase());
  if (!target) throw Error(`未找到经验记录：${lessonId}`);
  if (!["candidate", "validated", "deprecated"].includes(status)) throw Error("无效的经验状态。");
  // Enforce schema/policies.yaml: confounded lessons require reuse evidence before validation
  if (status === "validated" && target.attribution === "confounded" && target.reuseCount === 0) {
    throw Error("归因为 confounded 的单次经验须先在后续任务中产生真实复用证据，方可晋升为 validated。");
  }
  const full = path.join(projectDir, target.relPath);
  const { data, body } = parseFrontmatter(readTextSafe(full));
  data.status = status;
  data.last_verified_at = todayIso();
  if (humanConfirmation) data.human_confirmation = String(humanConfirmation).trim();
  const nextBody = note
    ? `${body.trimEnd()}\n\n- [${todayIso()}] 状态变更 → \`${status}\`：${String(note).trim()}\n`
    : body;
  safeWriteAtomic(full, renderFrontmatter(data, nextBody));
  return parseLessonFile(full, target.relPath, "project");
}

// =============================================================================
// 3. Iteration ROI Metrics & Role Retro Signal Extractor
// =============================================================================

export function computeIterationMetrics(projectDir, roundObj) {
  const jobs = [];
  if (roundObj) {
    for (const j of Object.values(roundObj.jobs || {})) jobs.push(j);
    for (const l of Object.values(roundObj.lanes || {})) {
      for (const j of Object.values(l.jobs || {})) jobs.push(j);
    }
  }
  let totalTokens = 0;
  let retryCount = 0;
  let recalledCount = 0;
  let warmReusedJobs = 0;
  let escalatedJobs = 0;
  const byRoleTokens = {};
  const threadMaxTokens = new Map();
  const threadRole = new Map();
  for (const j of jobs) {
    const tok = Number(j?.usage?.totalTokens || 0);
    const role = j?.role || "director";
    if (j?.thread) {
      threadMaxTokens.set(j.thread, Math.max(threadMaxTokens.get(j.thread) || 0, tok));
      if (!threadRole.has(j.thread)) threadRole.set(j.thread, role);
    } else if (tok > 0) {
      totalTokens += tok;
      byRoleTokens[role] = (byRoleTokens[role] || 0) + tok;
    }
    if (j?.reusedThread) warmReusedJobs += 1;
    if (j?.routeReason === "two_strike_escalation") escalatedJobs += 1;
    if (Number(j?.retryCount || 0) > 0) retryCount += Number(j.retryCount);
    if (Array.isArray(j?.recalledLessons)) recalledCount += j.recalledLessons.length;
  }
  for (const [tid, tok] of threadMaxTokens.entries()) {
    totalTokens += tok;
    const role = threadRole.get(tid) || "director";
    byRoleTokens[role] = (byRoleTokens[role] || 0) + tok;
  }
  const regressions = [
    ...(roundObj?.regression || []),
    ...Object.values(roundObj?.lanes || {}).flatMap((l) => l.regression || []),
  ];
  const firstPassRegression = regressions.length
    ? regressions.every((g) => g.result === "PASS")
      ? "PASS"
      : regressions.some((g) => g.result === "FAIL")
        ? "FAIL"
        : "BLOCKED"
    : "NOT_RUN";

  const questions = projectDir ? parseHumanQuestions(projectDir) : [];
  const lessons = projectDir ? listLessons(projectDir, "project") : [];
  const reusedHelped = lessons.filter((l) => l.attribution === "helped" && l.reuseCount > 0).length;
  const reusedHurt = lessons.filter((l) => l.attribution === "hurt").length;

  return {
    iterationNumber: Number(roundObj?.number || 0),
    phase: roundObj?.phase || "idle",
    totalTokens,
    byRoleTokens,
    jobCount: jobs.length,
    warmReusedJobs,
    escalatedJobs,
    retryCount,
    humanQuestionsCount: questions.length,
    firstPassRegression,
    recalledCount,
    lessonsTotal: lessons.length,
    lessonsValidated: lessons.filter((l) => l.status === "validated").length,
    reusedHelped,
    reusedHurt,
    benefitStatus: "unmeasured",
  };
}

export function buildRoleRetroSuggestions(projectDir, roundObj) {
  const suggestions = [];
  if (!projectDir || !roundObj) return suggestions;
  const existingTitles = new Set(listLessons(projectDir, "project").map((l) => l.title.toLowerCase()));
  const questions = parseHumanQuestions(projectDir);

  // Signal 1: Answered Q-NNN during execution -> product_agent or architect_agent boundary gap
  for (const q of questions) {
    if (q.status !== "answered") continue;
    const isContractOrRule = /借期|逾期|上限|默认|接口|契约/.test(`${q.title} ${q.context} ${q.answer}`);
    const isCircularDep = /循环依赖|依赖|测试/.test(`${q.title} ${q.context} ${q.answer}`);
    const role = isCircularDep ? "architect_agent" : isContractOrRule ? "product_agent" : "cross_role";
    const title = isCircularDep
      ? "拆分底层存储任务与跨命令并发测试时避免循环依赖"
      : isContractOrRule
        ? "期限与配额类业务在 Story 精炼阶段先行定界"
        : `前置澄清执行期高频人工决定（${q.id}）`;
    if (existingTitles.has(title.toLowerCase())) continue;
    existingTitles.add(title.toLowerCase());
    suggestions.push({
      role,
      roleLabel: ROLE_LABELS[role],
      category: "pitfall",
      evolutionTarget: isCircularDep ? "skill" : isContractOrRule ? "skill" : "role_playbook",
      title,
      decisionRefs: [q.id],
      signals: isCircularDep ? ["cross_module", "api_contract"] : ["business_rule"],
      appliesWhen: isCircularDep
        ? "架构拆解底层存储/锁任务与端到端并发用例，且并发用例需调用尚未实现的业务命令时"
        : isContractOrRule
          ? "需求涉及周期期限、边界等时点归属或个人默认配额，容易导致开发停工等待人工决策时"
          : `出现与 ${q.id} 类似的前置规则缺失导致任务阻塞时`,
      observation: `本轮执行中由 ${q.askedBy || "Agent"} 触发人工决定 ${q.id}（${q.title}），答复：${q.answer.slice(0, 180)}`,
      method: isCircularDep
        ? "底层存储任务绑定独立的存储层契约 RED/GREEN，端到端多命令并发测试挂在所有业务命令汇合节点之后。"
        : "产品 Story 精炼阶段强制补齐默认周期、边界等号归属、默认限额三要素，避免开发切片开工后再阻塞。",
      prevention: "拆解前用 checklist 逐项核对前置边界条件与测试依赖有向无环。",
      evidence: ["wiki/decisions/HUMAN_DECISIONS.md"],
    });
  }

  // Signal 2: Independent regression FAIL -> developer_agent + test_agent adversarial catch
  const regressions = [
    ...(roundObj.regression || []),
    ...Object.values(roundObj.lanes || {}).flatMap((l) => l.regression || []),
  ];
  for (const g of regressions) {
    if (g.result !== "FAIL") continue;
    const failedChecks = (g.checks || []).filter((ch) => /FAIL/i.test(String(ch.observed || "")));
    for (const ch of failedChecks) {
      const obs = String(ch.observed || "");
      const isPrecision = /微秒|小数秒|精度|截断|\.123/.test(`${ch.step || ""} ${obs}`);
      const devTitle = isPrecision
        ? "时间边界严格比较禁止盲目使用 Date 毫秒截断"
        : `修复独立回归暴露的边界缺陷（${g.id}）`;
      if (!existingTitles.has(devTitle.toLowerCase())) {
        existingTitles.add(devTitle.toLowerCase());
        suggestions.push({
          role: "developer_agent",
          roleLabel: ROLE_LABELS.developer_agent,
          category: "pitfall",
          evolutionTarget: isPrecision ? "role_playbook" : "role_playbook",
          title: devTitle,
          decisionRefs: [],
          signals: ["business_rule", "bugfix"],
          appliesWhen: isPrecision
            ? "业务存在严格时间点比较（如 at > dueAt）且接口允许带小数秒的 ISO 8601 时间输入时"
            : "实现边界判断逻辑并存在未覆盖的极端输入格式时",
          observation: `独立回归 ${g.ref || g.id} 复现失败：${obs.slice(0, 220)}`,
          method: isPrecision
            ? "解析并保存时间点时显式保留亚毫秒精度（或按契约明确拒绝超出毫秒精度并统一精度规范），避免 Date.toISOString() 向下截断导致提前触发边界。"
            : "在边界函数入口显式校验输入精度与规范化误差。",
          prevention: "为时间/数值边界补齐低于主精度 1 单位的负向与等值测试。",
          evidence: [g.ref, ...(ch.evidence || [])].filter(Boolean).slice(0, 4),
        });
      }
      const qaTitle = isPrecision
        ? "独立回归时间边界对抗清单纳入亚毫秒精度用例"
        : `将回归抓出的对抗用例沉淀为测试检查项（${g.id}）`;
      if (!existingTitles.has(qaTitle.toLowerCase())) {
        existingTitles.add(qaTitle.toLowerCase());
        suggestions.push({
          role: "test_agent",
          roleLabel: ROLE_LABELS.test_agent,
          category: "pattern",
          evolutionTarget: "skill",
          title: qaTitle,
          decisionRefs: [],
          signals: ["business_rule", "bugfix"],
          appliesWhen: isPrecision
            ? "测试涉及截止时间、逾期、有效期或时间窗口等严格边界判定功能时"
            : "执行独立回归验证、排查既有单元测试未覆盖的边界假设时",
          observation: `既有单元测试全绿后，独立测试用真实 CLI 构造对抗输入成功复现缺陷：${obs.slice(0, 200)}`,
          method: "在 review-director 独立回归阶段，针对时间/金额/并发边界固定追加“等值点、前 1 最小单位、后 1 最小单位与高精度输入”四组对抗验证。",
          prevention: "保留最小复现脚本并绑定为真实行为 RED 证据，防止后续回归遗漏。",
          evidence: [g.ref, ...(ch.evidence || [])].filter(Boolean).slice(0, 4),
        });
      }
    }
  }
  return suggestions;
}

// =============================================================================
// 4. Desensitization Guard & Cross-Project Org Evolution Aggregator
// =============================================================================

const SECRET_OR_PATH_PATTERNS = [
  { code: "LOCAL_ABS_PATH", label: "包含本机绝对路径", re: /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^\s`"'）)]+/ },
  { code: "CREDENTIAL_PATTERN", label: "疑似令牌或密钥", re: /(?:sk-[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}|Bearer\s+[a-zA-Z0-9._-]{16,}|token\s*[:=]\s*["']?[a-zA-Z0-9._-]{16,})/i },
  { code: "CODEX_THREAD_URI", label: "包含本机会话 URI", re: /codex:\/\/threads\/[a-f0-9-]+/i },
  { code: "RAW_UUID", label: "包含原始 UUID", re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
];

export function checkDesensitization(lesson, projectName = "") {
  const haystack = [
    lesson?.title,
    lesson?.appliesWhen,
    lesson?.doNotApplyWhen,
    lesson?.method,
    lesson?.prevention,
  ]
    .filter(Boolean)
    .join("\n");
  const issues = [];
  for (const rule of SECRET_OR_PATH_PATTERNS) {
    if (rule.re.test(haystack)) {
      issues.push({ code: rule.code, label: rule.label });
    }
  }
  if (projectName && projectName.length >= 4 && haystack.toLowerCase().includes(projectName.toLowerCase())) {
    issues.push({ code: "PROJECT_NAME_LEAK", label: `正文含特定业务项目名（${projectName}）` });
  }
  return { clean: issues.length === 0, issues };
}

export function scanOrgEvolution({ projectDirs = [], ansSourceDir = "" } = {}) {
  const uniqueDirs = [...new Set(projectDirs.map((d) => String(d || "").trim()).filter(Boolean))];
  const projects = [];
  const clusters = new Map();

  for (const dir of uniqueDirs) {
    if (!fs.existsSync(dir)) continue;
    const projectName = path.basename(dir);
    const lessons = listLessons(dir, "project").filter((l) => l.status !== "deprecated");
    const lineage = readDecisionLineage(dir);
    // Read latest iteration file if present
    let latestRound = null;
    const iterDir = path.join(dir, "wiki", "iterations");
    if (fs.existsSync(iterDir)) {
      const iterFiles = fs
        .readdirSync(iterDir)
        .filter((n) => /^ITER-\d+\.json$/i.test(n))
        .sort((a, b) => Number(b.match(/\d+/)?.[0] || 0) - Number(a.match(/\d+/)?.[0] || 0));
      if (iterFiles[0]) {
        try {
          latestRound = JSON.parse(readTextSafe(path.join(iterDir, iterFiles[0])));
        } catch { /* ignore */ }
      }
    }
    const metrics = computeIterationMetrics(dir, latestRound);
    projects.push({
      dir,
      name: projectName,
      lessonsCount: lessons.length,
      validatedLessons: lessons.filter((l) => l.status === "validated").length,
      decisionsCount: lineage.counts.totalDecisions,
      reworkDecisions: lineage.counts.reworkNeeded,
      metrics,
    });

    for (const l of lessons) {
      const sigKey = l.signals.slice().sort().join(",") || slugifyTitle(l.title).toLowerCase().slice(0, 18);
      const clusterKey = `${l.role}::${l.evolutionTarget}::${sigKey}`;
      if (!clusters.has(clusterKey)) {
        clusters.set(clusterKey, {
          clusterId: `EVO-${clusters.size + 1}`,
          role: l.role,
          roleLabel: l.roleLabel,
          evolutionTarget: l.evolutionTarget === "none" ? "role_playbook" : l.evolutionTarget,
          evolutionTargetLabel: TARGET_LABELS[l.evolutionTarget === "none" ? "role_playbook" : l.evolutionTarget],
          title: l.title,
          appliesWhen: l.appliesWhen,
          method: l.method,
          prevention: l.prevention,
          signals: [...l.signals],
          projects: new Set(),
          lessons: [],
          totalReuse: 0,
          hasHighRiskEvidence: false,
          desensitizationIssues: [],
        });
      }
      const c = clusters.get(clusterKey);
      c.projects.add(projectName);
      c.totalReuse += l.reuseCount;
      if (l.evidence.some((e) => /REV-|red\.json/i.test(e)) || l.category === "pitfall") {
        c.hasHighRiskEvidence = true;
      }
      const check = checkDesensitization(l, projectName);
      if (!check.clean) c.desensitizationIssues.push(...check.issues);
      c.lessons.push({
        project: projectName,
        id: l.id,
        title: l.title,
        status: l.status,
        attribution: l.attribution,
        reuseCount: l.reuseCount,
        relPath: l.relPath,
      });
    }
  }

  const candidates = [...clusters.values()].map((c) => {
    const projectCount = c.projects.size;
    const uniqueIssues = [...new Map(c.desensitizationIssues.map((i) => [i.code, i])).values()];
    const crossProjectReady = projectCount >= 2 || c.totalReuse >= 2;
    const eligible = uniqueIssues.length === 0 && (crossProjectReady || c.hasHighRiskEvidence);
    const gateStatus =
      uniqueIssues.length > 0
        ? "blocked_desensitization"
        : crossProjectReady
          ? "ready_cross_project"
          : c.hasHighRiskEvidence
            ? "eligible_high_risk_waiver"
            : "collecting_more_projects";
    const gateLabel =
      gateStatus === "blocked_desensitization"
        ? "需先脱敏"
        : gateStatus === "ready_cross_project"
          ? `可晋升（跨 ${projectCount} 项目 / 复用 ${c.totalReuse} 次）`
          : gateStatus === "eligible_high_risk_waiver"
            ? "单项目高危特批候选（需人工审核）"
            : "继续积累跨项目复用证据";
    return {
      clusterId: c.clusterId,
      role: c.role,
      roleLabel: c.roleLabel,
      evolutionTarget: c.evolutionTarget,
      evolutionTargetLabel: c.evolutionTargetLabel,
      title: c.title,
      appliesWhen: c.appliesWhen,
      method: c.method,
      prevention: c.prevention,
      signals: c.signals,
      projects: [...c.projects],
      projectCount,
      totalReuse: c.totalReuse,
      lessons: c.lessons,
      desensitized: uniqueIssues.length === 0,
      desensitizationIssues: uniqueIssues,
      eligible,
      gateStatus,
      gateLabel,
    };
  });

  candidates.sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.projectCount - a.projectCount || b.totalReuse - a.totalReuse);

  const orgLessons = ansSourceDir ? listLessons(ansSourceDir, "ans-org") : [];
  return {
    scannedProjects: projects,
    candidates,
    ansOrgLessonsCount: orgLessons.length,
    ansSourceDir: ansSourceDir || "",
    policy: {
      promotionMinProjects: 2,
      desensitizationRequired: true,
      upstreamAutoApply: false,
      roleRecallMaxItems: 3,
    },
  };
}

export function buildEvolutionProposal(candidate, stance = "balanced") {
  if (!candidate) throw Error("缺少进化候选条目。");
  const stanceLabel = STANCE_LABELS[stance] || "均衡";
  const targetFileMap = {
    check_script: "initdir.sh（.ai/tools/check_workflow.py 或 scripts/check_bootstrap.py 新增 0-Token 负向检查）",
    policy: "initdir.sh（schema/collaboration/policy.json 调整分诊信号与岗位护栏）",
    skill: `initdir.sh（对应岗位 Skill .ai/skills/*/SKILL.md 增量补充 2–4 行操作约束）`,
    role_playbook: `wiki/learning/org/${candidate.role}.md（随 ANS 源分发的角色经验卡，派工按 signals 召回 ≤3 条）`,
  };
  const targetHint = targetFileMap[candidate.evolutionTarget] || targetFileMap.role_playbook;
  const absorptionNote =
    stance === "conservative"
      ? "保守吸收：先以 `candidate` 角色经验卡（role_playbook）形式入库，待再跨 1 个项目验证 `helped` 后再改写 Skill 或门禁脚本。"
      : stance === "aggressive"
        ? "积极吸收：直接合入目标 Skill / 自动化检查脚本并同步追加 `scripts/check_bootstrap.py` 负向自检用例，让后续所有新项目立即零 Token 拦截。"
        : "均衡吸收：在 `AI-Native-Scrum` 记录脱敏后的 `LRN` 资产并按建议靶点提小步 Diff PR，经隔离 `check_bootstrap.py` 验证后人工合入。";

  const markdown = [
    `# ANS 组织进化提案 · ${candidate.clusterId}`,
    "",
    `- **目标岗位**：\`${candidate.role}\`（${candidate.roleLabel}）`,
    `- **建议进化靶点**：\`${candidate.evolutionTarget}\`（${candidate.evolutionTargetLabel}）`,
    `- **拟变更上游位置**：${targetHint}`,
    `- **治理门禁状态**：${candidate.gateLabel}（脱敏检查：${candidate.desensitized ? "通过" : "未通过"}）`,
    `- **建议吸收立场**：${stanceLabel} — ${absorptionNote}`,
    `- **来源项目覆盖**：${candidate.projects.join("、") || "-"}（累计复用 ${candidate.totalReuse} 次）`,
    "",
    "## 1. 适用场景（applies_when · 已泛化脱敏）",
    "",
    candidate.appliesWhen || candidate.title,
    "",
    "## 2. 建议沉淀的方法 / 预防规则",
    "",
    candidate.method || candidate.prevention || candidate.title,
    "",
    "## 3. 验证与防退化检查",
    "",
    candidate.prevention || "合入上游后须在隔离临时目录运行 `python3 scripts/check_bootstrap.py` 确认全部正反用例通过，并跟踪下一项目的首次回归通过率与 Token 成本变化。",
    "",
    "## 4. 来源证据索引",
    "",
    ...(candidate.lessons || []).map(
      (l) => `- [${l.project}] \`${l.id}\` (${l.status} / ${l.attribution} / 复用 ${l.reuseCount} 次)：${l.title}`,
    ),
    "",
    "> 治理约束：`upstream_auto_apply: false` — 本提案仅供人工审阅后在 `AI-Native-Scrum` 仓库以 PR / 分支形式落地，绝不静默改写治理规则。",
    "",
  ].join("\n");

  return {
    clusterId: candidate.clusterId,
    stance,
    stanceLabel,
    targetHint,
    desensitized: candidate.desensitized,
    desensitizationIssues: candidate.desensitizationIssues || [],
    markdown,
  };
}
