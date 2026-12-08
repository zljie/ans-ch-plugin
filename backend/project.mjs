import { taskCriteria, goalCoverage, directDependencies } from "./coverage.mjs";
import { iterationNumbers } from "./iterations.mjs";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { load, JSON_SCHEMA } from "./lib/yaml.mjs";

export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function safeRef(ref) {
  if (
    typeof ref !== "string" ||
    !ref.length ||
    ref.length > 1024 ||
    /[\\:\x00-\x1f]/.test(ref) ||
    ref.split("/").some((p) => !p || p === ".." || p === ".")
  )
    throw Error("无效的项目相对路径：" + ref);
  return ref;
}
export function disk(project) {
  if (!path.isAbsolute(project)) throw Error("请选择 Host 上的绝对项目路径。");
  const root = fs.realpathSync(project);
  function file(ref) {
    safeRef(ref);
    let p = root;
    for (const part of ref.split("/")) {
      p = path.join(p, part);
      if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink())
        throw Error("项目路径含符号链接：" + ref);
    }
    return p;
  }
  const exists = (r) =>
    fs.statSync(file(r), { throwIfNoEntry: false })?.isFile() === true;
  function read(r) {
    if (!exists(r)) return null;
    if (fs.statSync(file(r)).size > 24 * 1024 * 1024)
      throw Error("文件过大：" + r);
    return fs.readFileSync(file(r), "utf8");
  }
  function list(r) {
    const p = file(r);
    return fs.existsSync(p)
      ? fs
          .readdirSync(p)
          .sort()
          .map((n) => r + "/" + n)
      : [];
  }
  if (
    !["raw/goals", "wiki/workitems"].every((k) =>
      fs.statSync(file(k), { throwIfNoEntry: false })?.isDirectory(),
    )
  )
    throw Error("项目缺少 raw/goals 或 wiki/workitems。");
  const generator = ".ai/tools/work_graph.py";
  return {
    root,
    file,
    exists,
    read,
    list,
    digest: (r) => {
      if (!exists(r)) return "";
      const fd = fs.openSync(file(r), "r"),
        h = createHash("sha256"),
        buf = Buffer.alloc(65536);
      try {
        let n;
        while ((n = fs.readSync(fd, buf, 0, buf.length, null)))
          h.update(buf.subarray(0, n));
        return h.digest("hex");
      } finally {
        fs.closeSync(fd);
      }
    },
    writeable: exists(generator),
    graph() {
      if (!exists(generator))
        return JSON.parse(read("generated/work-graph.json") || "null");
      // The Host setting explicitly selects a trusted ANS installation. Never run commands from cards or evidence.
      const env = Object.fromEntries(
        ["PATH", "SystemRoot", "LANG", "TMPDIR", "TEMP"]
          .filter((k) => process.env[k])
          .map((k) => [k, process.env[k]]),
      );
      const runner =
        "import runpy,sys;p=sys.argv.pop(1);sys.path.insert(0,sys.argv.pop(1));sys.argv[0]=p;runpy.run_path(p,run_name='__main__')";
      const data = execFileSync(
        "python3",
        [
          "-I",
          "-B",
          "-c",
          runner,
          file(generator),
          path.dirname(file(generator)),
          "--root",
          root,
          "--format",
          "json",
        ],
        {
          cwd: root,
          env,
          timeout: 35000,
          maxBuffer: 24 * 1024 * 1024,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      return JSON.parse(data);
    },
  };
}
export function sample(dir, phase = "review") {
  const files = JSON.parse(
    fs.readFileSync(path.join(dir, "assets/equipment.json"), "utf8"),
  );
  if (!["handoff", "review", "accepted", "missing"].includes(phase))
    throw Error("未知回放阶段");
  const evidence = "raw/attachments/edit-audit.json",
    goal = "raw/goals/GOAL-001.md";
  if (phase === "accepted" || phase === "missing") {
    for (const criterion of ["AC-01","AC-02"]) files[goal] +=
      "| 2026-12-03T02:26:46Z | STORY-001#" + criterion + " | accepted | 演示 Owner | 样例回放，非业务签收 | wiki/reviews/REV-GOAL-001-01.md |\n";
  }
  if (phase === "missing" || phase === "handoff") delete files[evidence];
  if (phase === "handoff")
    for (const key of Object.keys(files))
      if (key.startsWith("raw/evidence/")) delete files[key];
  return {
    root: "设备新增与编辑审计 · 隔离样例",
    writeable: false,
    sample: true,
    exists: (r) => Object.hasOwn(files, safeRef(r)),
    read: (r) => files[safeRef(r)] ?? null,
    digest: (r) => (Object.hasOwn(files, safeRef(r)) ? hash(files[r]) : ""),
    list: (r) =>
      Object.keys(files)
        .filter(
          (k) => k.startsWith(r + "/") && !k.slice(r.length + 1).includes("/"),
        )
        .sort(),
    graph: () => JSON.parse(files["generated/work-graph.json"]),
  };
}
export function fm(doc = "") {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(doc);
  return header ? load(header[1], { schema: JSON_SCHEMA }) || {} : {};
}
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function section(doc, key) {
  const m = new RegExp(
    "^#{2,4} " +
      literal(key) +
      "(?:[ \\t][^\\n]*)?\\r?\\n([\\s\\S]*?)(?=^#{1,4} |(?![\\s\\S]))",
    "m",
  ).exec(doc);
  return m?.[1].trim() || "";
}
export function block(doc, name) {
  const m = new RegExp(
    "^```json " + name + "[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n```",
    "m",
  ).exec(doc);
  return m ? JSON.parse(m[1]) : {};
}
const array = (x) =>
  Array.isArray(x)
    ? x.filter((y) => typeof y === "string" && y)
    : typeof x === "string" && x
      ? [x]
      : [];
const unique = (xs) => [...new Set(xs)];
const byTime = (a, b) =>
  String(a.time || "").localeCompare(String(b.time || ""));
const DECISION_ADR_RE = /^wiki\/decisions\/DEC-[^/]+\.md$/;
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---(\n|$)/;
const RETROFILL_FM_LINE_RE = /^(?:outcome_status|updated_at)[ \t]*:.*$/;
const RETROFILL_SECTION_RE = /(?:^|\n)## Outcome Retrofill[ \t]*(?:\n[\s\S]*?)?(?=\n#+[ \t]+|$)/g;

export function canonicalDecisionText(ref, raw) {
  if (!DECISION_ADR_RE.test(ref) || typeof raw !== "string") return raw;
  let text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const match = FRONTMATTER_RE.exec(text);
  if (match) {
    const header = match[1]
      .split("\n")
      .filter((line) => !RETROFILL_FM_LINE_RE.test(line))
      .join("\n");
    const body = text.slice(match[0].length);
    text = `---\n${header}\n---${match[2]}${body}`;
  }
  text = text.replace(RETROFILL_SECTION_RE, "");
  text = text.replace(/\n{3,}/g, "\n\n").trim();
  return text ? text + "\n" : "";
}

function inputHashMatches(src, ref, expected) {
  if (src.digest(ref) === expected) return true;
  if (DECISION_ADR_RE.test(ref)) {
    const raw = src.read(ref);
    if (typeof raw === "string" && hash(canonicalDecisionText(ref, raw)) === expected) {
      return true;
    }
  }
  return false;
}

function validGreenRun(src, task, g) {
  return (
    g.task === task &&
    (g.phase === "green" || g.phase === "verify") &&
    g.valid === true &&
    g.result === "PASS" &&
    g.exit_code === 0 &&
    typeof g.log === "string" &&
    src.exists(g.log) &&
    Array.isArray(g.inputs) && g.inputs.length > 0 &&
    Array.isArray(g.tests) && g.tests.length > 0 &&
    [...g.inputs, ...g.tests].every(
      (i) =>
        i && typeof i.path === "string" && typeof i.sha256 === "string" &&
        /^[a-f0-9]{64}$/.test(i.sha256) &&
        inputHashMatches(src, i.path, i.sha256),
    )
  );
}
export function projectView(src) {
  const graph = src.graph();
  if (
    graph?.schema !== "work-graph/v1" ||
    graph.human_acceptance_inferred !== false ||
    !Array.isArray(graph.nodes) ||
    !Array.isArray(graph.edges)
  )
    throw Error("需要 ANS work-graph/v1 JSON。");
  const nodes = new Map(graph.nodes.map((n) => [n.id, n])),
    edges = new Map();
  for (const e of graph.edges) {
    const k = e.source + "/" + e.relation;
    if (!edges.has(k)) edges.set(k, []);
    if (nodes.has(e.target)) edges.get(k).push(nodes.get(e.target));
  }
  const linked = (n, rel) => edges.get(n.id + "/" + rel) || [];
  const source = (n, dir, end) =>
    n.ref?.startsWith(dir + "/") && n.ref.endsWith(end)
      ? src.read(n.ref) || ""
      : "";
  const goals = new Map(),
    stories = new Map(),
    decisions = new Map(),
    cards = [];
  for (const n of nodes.values()) {
    const id = n.id.split(":")[1];
    if (n.kind === "goal" && n.ref) {
      const doc = source(n, "raw/goals", ".md"),
        f = fm(doc),
        s = block(doc, "sprint");
      const goal = {
        id,
        title: f.title || id,
        ref: n.ref,
        owner: f.goal_owner || "",
        acceptanceStatus: f.acceptance?.status || "",
        start: s.start || "",
        end: s.end || "",
        iteration: s.iteration || "",
        number: s.number,
        outcome: section(doc, "Goal / Objective"),
        success: section(doc, "GSC-01"),
        criteria: [...doc.matchAll(/^#{2,4} (GSC-\d+)\b/gm)].map((m) => m[1]),
        approved:
          f.status === "approved" &&
          !!(f.approval?.by && f.approval.at && f.approval.ref),
        retro: "",
        reviewRef: "",
      };
      goal.criterionText = Object.fromEntries(goal.criteria.map(key => [key,section(doc,key)]));
      decisions.set(
        id,
        section(doc, "Acceptance Record")
          .split("\n")
          .map((l) =>
            l
              .trim()
              .replace(/^\||\|$/g, "")
              .split("|")
              .map((c) => c.trim()),
          )
          .filter((r) => r.length >= 5),
      );
      for (const ref of src
        .list("wiki/reviews")
        .filter(
          (ref) =>
            ref.startsWith("wiki/reviews/REV-" + id + "-") &&
            ref.endsWith(".md"),
        )) {
        const rev = src.read(ref);
        if (fm(rev).goal === id) {
          goal.reviewRef = ref;
          goal.retro = section(rev, "Retro") || goal.retro;
        }
      }
      goals.set(id, goal);
    } else if (n.kind === "workitem" && id.startsWith("STORY-")) {
      const doc = source(n, "wiki/workitems", ".md");
      stories.set(id, {
        f: fm(doc),
        contract: block(doc, "requirement-contract"),
        doc,
        ref: n.ref,
      });
    }
  }
  for (const n of nodes.values()) {
    const id = n.id.split(":")[1];
    if (n.kind !== "workitem" || !/^TASK-\d{3,}$/.test(id) || !n.ref) continue;
    const doc = source(n, "wiki/workitems", ".md"),
      f = fm(doc);
    if (!doc || ["deprecated", "cancelled"].includes(f.status)) continue;
    const story = f.parent_story || "",
      s = stories.get(story) || { f: {}, contract: {}, doc: "" };
    const gid =
      [...array(f.goal_success_criteria), ...array(s.f.goal_success_criteria)]
        .map((x) => x.split("#")[0])
        .find((x) => goals.has(x)) || "";
    const goal = goals.get(gid),
      links = s.contract.links || {};
    const acs = f.acceptance_criteria
      ? array(f.acceptance_criteria)
      : Object.keys(links).filter((k) => /^AC-/.test(k));
    const cases = unique(
      acs.flatMap((a) => array(links[a]?.tests).map((t) => story + "#" + t)),
    );
    const gaps = [];
    if (
      !acs.length ||
      acs.some(
        (a) =>
          !array(links[a]?.tests).length ||
          !array(links[a]?.goal).some((r) => r.startsWith(gid + "#")),
      )
    )
      gaps.push("验收条件与测试用例的关联");
    const records = linked(n, "proved_by")
      .map((e) => [
        e.ref,
        JSON.parse(source(e, "raw/evidence/" + id, ".json") || "null"),
      ])
      .filter(([, o]) => o?.task === id);
    const greens = records
      .map(([, o]) => o)
      .filter((o) => o.phase === "green" || o.phase === "verify")
      .sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
    const green = greens.at(-1) || {};
    const current = !!validGreenRun(src,id,green);
    if (!(current && cases.length && cases.every(c=>array(green.covers).includes(c)))) {
      gaps.push(
        "当前有效的 GREEN 测试记录和日志",
        ...cases.filter((c) => !array(green.covers).includes(c)),
      );
    }
    const required = array(f.required_evidence);
    const missing = required.filter(r => !src.exists(r));
    gaps.push(...missing);
    const evidence = [
      ...required,
      ...records.flatMap(([r, o]) => [r, ...array(o.log)]),
      ...(section(doc, "Execution Evidence").match(
        /https?:\/\/[^\s<>()[\]，。]+/g,
      ) || []),
    ];
    const handoffs = linked(n, "has_handoff")
      .flatMap((hn) => {
        const h = JSON.parse(source(hn, "wiki/handoffs", ".json") || "null");
        if (!h || !array(h.story_or_task_ids).includes(id)) return [];
        evidence.push(...array(h.evidence_refs), ...array(h.output_refs));
        return [
          {
            who: h.to_role,
            fromRole: h.from_role,
            what: h.story_or_task_ids,
            input: h.input_refs,
            output: h.output_refs,
            ref: hn.ref,
            time: h.timestamp,
          },
        ];
      })
      .sort(byTime);
    const runs = linked(n, "executed_by")
      .flatMap((rn) => {
        const r = JSON.parse(source(rn, "wiki/runs", ".json") || "null");
        if (r?.task_id !== id) return [];
        evidence.push(...array(r.artifact_refs));
        return [
          {
            id: r.run_id,
            actor: r.role,
            provider: r.provider,
            result: r.result,
            time: r.completed_at || r.started_at,
            missing: array(r.missing_artifact_refs),
            exit: r.exit_code,
            ref: rn.ref,
          },
        ];
      })
      .sort(byTime);
    const blockers = array(f.blocked_by);
    if (f.status === "blocked" && !blockers.length)
      blockers.push("ANS 已标记阻塞");
    let status = f.status === "blocked" ? f.resume_state : f.status;
    const signed = [], signedCriteria = new Set(),
      acceptanceNotes = [];
    for (const ac of acs) {
      const scope = story + "#" + ac,
        row = (decisions.get(gid) || []).filter((r) => r[1] === scope).at(-1);
      if (
        row &&
        row[2].toLowerCase() === "accepted" &&
        row[3] &&
        row[3] === goal?.owner &&
        row[0] &&
        row[4]
      ) {
        const start = Date.parse(green.completed_at || green.started_at);
        const at = Date.parse(row[0]);
        if (Number.isFinite(at) && at >= start) {
          signed.push([scope, row[3], row[0], row[4]].join(" · "));
          if (goal.approved) signedCriteria.add(ac);
        } else
          acceptanceNotes.push(
            scope +
              " 的通过记录尚不能证明覆盖本次 GREEN，请核对验收时间和依据。",
          );
      }
    }
    const accepted = !!(
      acs.length &&
      signed.length === acs.length &&
      goal?.approved &&
      !gaps.length &&
      !blockers.length
    );
    let stage = ["in_progress", "review", "done"].includes(status)
      ? 2
      : ["ready", "planned", "ready_for_task_decomposition"].includes(status)
        ? 1
        : 0;
    if (f.status === "blocked" && status === "review") stage = 3;
    else if (stage === 2 && !gaps.length && f.status !== "blocked") stage = 3;
    if (accepted) stage = 4;
    cards.push({
      id,
      title: f.title || id,
      stage,
      goal: gid,
      story,
      ref: n.ref,
      storyRef: s.ref || "",
      iteration: f.iteration || s.f.iteration || "",
      owner: f.assignee || f.owner || "待指派",
      role: f.agent_role || "",
      priority: f.priority || s.f.priority || "—",
      blockers,
      gaps,
      acs: acs.map(
        (a) =>
          a +
          " · " +
          (section(s.doc, a) || section(doc, "Acceptance") || "未填写"),
      ),
      dependencies: [...array(f.depends_on), ...array(s.f.depends_on)],
      handoffs,
      handoffPlan: section(doc, "Handoff Plan"),
      run: runs.at(-1) || null,
      requiredEvidence: required,
      coverage: taskCriteria({id,story,criteria:unique(acs),text:a=>section(s.doc,a)||section(doc,"Acceptance")||a,
        links,goal,green,greenRef:records.find(([,row])=>row===green)?.[0],current,required,missing,signed:signedCriteria,runs:runs.map(r=>r.ref)}),
      evidence: unique(evidence),
      signed,
      acceptanceNotes,
      accepted,
    });
  }
  const numbering = iterationNumbers([...goals.values()]);
  for (const g of goals.values())
    g.number = numbering.numbers.get(g.id) || null;
  const today = new Date().toISOString().slice(0, 10);
  const rank = (g) =>
    [
      g.start && g.start <= today && today <= g.end ? "1" : "0",
      g.start,
      g.id,
    ].join("/");
  const reusable = [...stories].map(([id, s]) => ({
    id,
    title: s.f.title || id,
    goals: array(s.f.goal_success_criteria),
    acs: unique([...Object.keys(s.contract.links||{}),...array(s.contract.views?.acceptance?.items),
      ...cards.filter(c=>c.story===id).flatMap(c=>c.coverage.items.map(i=>i.id.split("#")[1])),
      ...Array.from(s.doc.matchAll(/^#{2,4} (AC-\d+)\b/gm),m=>m[1])]).filter(key=>/^AC-\d+$/.test(key)).map(key=>({
        id:key,text:section(s.doc,key)||key,cases:array(s.contract.links?.[key]?.tests),goals:array(s.contract.links?.[key]?.goal),
      })),
  }));
  directDependencies(cards,reusable);
  for(const goal of goals.values())goal.coverage=goalCoverage(goal,reusable,cards);
  return {
    stories: reusable,
    goals: [...goals.values()].sort(
      (a, b) =>
        (b.number || 0) - (a.number || 0) || rank(b).localeCompare(rank(a)),
    ),
    nextNumber: numbering.next,
    cards,
    sample: !!src.sample,
    project: path.basename(src.root),
    writeable: src.writeable,
    findings: graph.findings?.length || 0,
    generated: graph.generated_at,
  };
}
