import { iterationNumbers } from "./iterations.mjs";
import path from "node:path";
import { fm, block, section, safeRef } from "./project.mjs";
const json = (v) => JSON.stringify(v, null, 2);
function field(obj, k, required = true) {
  const v = obj?.[k] ?? "";
  if (
    typeof v !== "string" ||
    (required && !v.trim()) ||
    v.length > 600 ||
    /[\x00-\x1f]/.test(v) ||
    (["owner", "goalId", "storyId", "approvedAt"].includes(k) && /[`|]/.test(v))
  )
    throw Error("请检查字段：" + k);
  return v.trim();
}
function day(v) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
    !Number.isFinite(Date.parse(v)) ||
    new Date(v).toISOString().slice(0, 10) !== v
  )
    throw Error("请填写有效日期。");
  return v;
}
function header(fields) {
  const scalar = (v) =>
    typeof v === "string" && /^[a-zA-Z0-9_-]+$/.test(v) ? v : JSON.stringify(v);
  const lines = Object.entries(fields).map(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v))
      return (
        k +
        ":\n" +
        Object.entries(v)
          .map(([a, b]) => "  " + a + ": " + JSON.stringify(b))
          .join("\n")
      );
    return k + ": " + scalar(v);
  });
  return "---\n" + lines.join("\n") + "\n---\n";
}
const fence = (name, obj) => "```json " + name + "\n" + json(obj) + "\n```\n";
function inventory(src, prefix) {
  const dir = prefix === "GOAL" ? "raw/goals" : "wiki/workitems",
    items = new Map();
  for (const ref of src
    .list(dir)
    .filter(
      (r) => r.startsWith(dir + "/" + prefix + "-") && r.endsWith(".md"),
    )) {
    const doc = src.read(ref),
      f = fm(doc),
      id = f.id || path.basename(ref, ".md");
    if (items.has(id)) throw Error("重复编号：" + id);
    items.set(id, { doc, f, ref });
  }
  return items;
}
function next(prefix, items) {
  let max = 0;
  for (const id of items.keys())
    if (new RegExp("^" + prefix + "-\\d+$").test(id))
      max = Math.max(max, Number(id.split("-")[1]));
  return prefix + "-" + String(max + 1).padStart(3, "0");
}
export function preview(src, args, roundNumber) {
  const goals = inventory(src, "GOAL"),
    stories = inventory(src, "STORY"),
    tasks = inventory(src, "TASK");
  const start = args.start ? day(field(args, "start")) : "",
    end = args.end ? day(field(args, "end")) : "";
  if (start && end && start > end) throw Error("结束日期不能早于开始日期。");
  const existing = field(args, "goalId", false);
  const gid = existing || next("GOAL", goals);
  const numbering = iterationNumbers(
    [...goals].map(([id, g]) => ({ id, ...block(g.doc, "sprint") })),
  );
  const established = numbering.numbers.get(gid);
  const number = roundNumber ?? established ?? numbering.next;
  if (
    args.nextNumber != null &&
    (established || args.nextNumber !== numbering.next)
  )
    throw Error("迭代已变化，请重新打开启动会。");
  let ready = false,
    iteration = "ITER-" + number,
    criterion = "GSC-01";
  const changes = [];
  if (existing) {
    if (!goals.has(gid)) throw Error("目标已变更，请刷新。");
    const { ref, doc, f } = goals.get(gid);
    ready =
      f.status === "approved" &&
      !!(f.approval?.by && f.approval.at && f.approval.ref);
    criterion = field(args, "criterion", false) || "GSC-01";
    if (!/^GSC-\d+$/.test(criterion) || !section(doc, criterion))
      throw Error("请在目标正本中补齐所选成功标准。");
    const sprint = block(doc, "sprint");
    if (!roundNumber) iteration = sprint.iteration || iteration;
    const marker = fence("sprint", {
      ...sprint,
      iteration,
      number,
      start,
      end,
    });
    const after = Object.keys(sprint).length
      ? doc.replace(/^```json sprint[ \t]*\r?\n[\s\S]*?\r?\n```/m, () =>
          marker.trimEnd(),
        )
      : doc.trimEnd() + "\n\n## Sprint\n" + marker;
    const unchanged =
      sprint.iteration === iteration &&
      sprint.start === start &&
      sprint.end === end;
    changes.push({
      path: ref,
      before: doc,
      after: roundNumber || unchanged ? doc : after,
    });
  } else {
    const title = field(args, "title"),
      owner = field(args, "owner"),
      approval = field(args, "approval", false);
    if ([...goals.values()].some((g) => g.f.title === title))
      throw Error("同名目标已存在，请沿用已有 Goal。");
    ready = !!approval;
    let text = header({
      id: gid,
      type: "goal",
      title,
      status: ready ? "approved" : "draft",
      revision: 1,
      goal_owner: owner,
      approval: {
        by: ready ? owner : "",
        at: ready ? day(field(args, "approvedAt")) : "",
        ref: approval,
      },
      acceptance: { status: "not_accepted", by: "", at: "", ref: "" },
    });
    for (const [label, k] of [
      ["Goal / Objective", "outcome"],
      ["Scope", "scope"],
      ["Protected Constraints", "constraints"],
      ["GSC-01", "success"],
    ])
      text += "\n## " + label + "\n" + field(args, k) + "\n";
    text +=
      "\n## Sprint\n" +
      fence("sprint", {
        iteration,
        number,
        ...(roundNumber ? {} : { start, end }),
      }) +
      "\n## Acceptance Record\n\n| At | Scope | Decision | By | Ref | Review |\n|---|---|---|---|---|---|\n";
    changes.push({
      path: "raw/goals/" + gid + ".md",
      before: null,
      after: text,
    });
  }
  const include = args.include || [];
  if (!Array.isArray(include) || include.length > 100)
    throw Error("纳入本轮的卡片清单无效。");
  for (const id of new Set(include)) {
    const task = tasks.get(id),
      parent = stories.get(task?.f.parent_story);
    const goals = [
      ...(task?.f.goal_success_criteria || []),
      ...(parent?.f.goal_success_criteria || []),
    ];
    if (
      !existing ||
      !task ||
      !goals.some((r) => r.startsWith(gid + "#")) ||
      task.f.iteration ||
      parent?.f.iteration
    )
      throw Error("待纳入卡片的状态已变化：" + id);
    const close = /^---\r?\n([\s\S]*?)\r?\n---/.exec(task.doc);
    if (!close) throw Error("卡片缺少 ANS frontmatter：" + id);
    const line = "iteration: " + JSON.stringify(iteration);
    const head = /^iteration:[^\n]*$/m.test(close[1])
      ? close[1].replace(/^iteration:[^\n]*$/m, () => line)
      : close[1] + "\n" + line;
    const after = task.doc.replace(close[0], () => "---\n" + head + "\n---");
    changes.push({ path: task.ref, before: task.doc, after });
  }
  const entries = args.deliveries;
  if (
    !Array.isArray(entries) ||
    entries.length > 16 ||
    (!roundNumber && !existing && !entries.length)
  )
    throw Error("请准备至少一项交付，每次最多 16 项。");
  for (const e of entries) {
    const title = field(e, "title"),
      dev = field(e, "dev"),
      tester = field(e, "tester"),
      priority = field(e, "priority");
    const ac = field(e, "ac"),
      positive = field(e, "positive"),
      negative = field(e, "negative"),
      work = field(e, "work"),
      method = field(e, "method"),
      blocked = field(e, "blocker", false);
    if (!["P0", "P1", "P2", "P3"].includes(priority))
      throw Error("优先级范围为 P0–P3。");
    if (
      !e.storyId &&
      [...stories.values()].some(
        (s) =>
          s.f.title === title &&
          s.f.goal_success_criteria?.includes(gid + "#" + criterion),
      )
    )
      throw Error("该交付项已有 Story，请沿用原卡：" + title);
    const sid = field(e, "storyId", false) || next("STORY", stories),
      tid = next("TASK", tasks);
    const reused = e.storyId ? stories.get(sid) : null;
    if (
      e.storyId &&
      (!reused?.doc ||
        !reused.f.goal_success_criteria?.includes(gid + "#" + criterion))
    )
      throw Error("关联 Story 不属于所选目标标准。");
    if (
      reused &&
      [...tasks.values()].some(
        (t) => t.f.parent_story === sid && t.f.title === title,
      )
    )
      throw Error("此 Story 已有同名 Task，请沿用原卡。");
    const depends = e.depends || [],
      evidence = e.evidence || [];
    if (
      !Array.isArray(depends) ||
      !Array.isArray(evidence) ||
      evidence.length > 32
    )
      throw Error("依赖或证据清单格式错误。");
    for (const k of depends)
      if (!tasks.has(k) && !stories.has(k)) throw Error("未知依赖：" + k);
    for (const k of evidence) safeRef(k);
    let acId = "AC-01",
      testIds = ["TC-P-01", "TC-N-01"];
    if (reused) {
      acId = field(e, "acId");
      const link = block(reused.doc, "requirement-contract").links?.[acId];
      if (
        !link?.goal?.includes(gid + "#" + criterion) ||
        !Array.isArray(link.tests) ||
        !link.tests.length ||
        link.tests.some((t) => !section(reused.doc, t))
      )
        throw Error("该 Story 的 AC、目标或测试引用需要先在正本中补齐。");
      testIds = link.tests;
    }
    const canStart =
      ready &&
      !blocked &&
      (!reused ||
        [
          "ready",
          "ready_for_task_decomposition",
          "planned",
          "in_progress",
          "review",
          "done",
        ].includes(reused.f.status));
    const sr = reused?.ref || "wiki/workitems/" + sid + ".md",
      tr = "wiki/workitems/" + tid + ".md";
    if (!reused) {
      const story = {
        id: sid,
        type: "work_item",
        work_type: "story",
        title,
        status: canStart ? "ready" : "refining",
        iteration,
        priority,
        goal_success_criteria: [gid + "#" + criterion],
        depends_on: [],
      };
      const views = Object.fromEntries(
        Object.entries({
          architecture: "ARCH-01",
          acceptance: "AC-01",
          user_story: "UJ-01",
          description: "DEV-01",
          business_logic: "BR-01",
        }).map(([k, id]) => [k, { applicable: true, items: [id] }]),
      );
      const surface = field(e, "surface");
      views.prototype = e.prototype
        ? { applicable: true, items: ["UI-01"] }
        : { applicable: false, reason: surface };
      const links = {
        "AC-01": {
          goal: [gid + "#" + criterion],
          rules: ["BR-01"],
          tests: ["TC-P-01", "TC-N-01"],
          verification: "automated",
        },
      };
      if (e.prototype) links["UI-01"] = { acceptance: ["AC-01"] };
      const contract = {
        contract: "requirement-contract/v1",
        revision: 1,
        change_type: "feature",
        views,
        links,
        decisions: [],
        open_questions: blocked
          ? [{ id: "Q-01", blocking: true, text: blocked }]
          : [],
      };
      const parts = [
        ["ARCH-01", field(e, "area")],
        ["UJ-01", title],
        ["DEV-01", work],
        ["BR-01", ac],
        ["AC-01", ac],
        ["TC-P-01", positive],
        ["TC-N-01", negative],
      ];
      if (e.prototype) parts.push(["UI-01", surface]);
      const after =
        header(story) +
        parts.map(([k, v]) => "\n## " + k + "\n" + v + "\n").join("") +
        "\n## 追踪关系\n" +
        fence("requirement-contract", contract);
      stories.set(sid, { f: story });
      changes.push({ path: sr, before: null, after });
    } else if (!changes.some((c) => c.path === sr))
      changes.push({ path: sr, before: reused.doc, after: reused.doc });
    const task = {
      id: tid,
      type: "work_item",
      work_type: "task",
      title: e.taskTitle ? field(e, "taskTitle") : title,
      ...(e.role ? { agent_role: e.role } : {}),
      parent_story: sid,
      assignee: dev,
      priority,
      iteration,
      status: canStart ? "ready" : "proposed",
      goal_success_criteria: [gid + "#" + criterion],
      depends_on: depends,
      blocked_by: blocked ? [blocked] : [],
      acceptance_criteria: [acId],
      required_evidence: evidence,
    };
    const tf =
      header(task) +
      "\n# " +
      title +
      "\n\n## Goal\n" +
      work +
      "\n\n## Acceptance\n" +
      sid +
      "#" +
      acId +
      " · " +
      (reused ? section(reused.doc, acId) : ac) +
      "\n\n## Verification\n" +
      method +
      "\n\n- " +
      testIds
        .map(
          (t, i) =>
            sid +
            "#" +
            t +
            " · " +
            (reused ? section(reused.doc, t) : i === 0 ? positive : negative),
        )
        .join("\n- ") +
      "\n\n## Handoff Plan\n" +
      dev +
      " → " +
      tester +
      "\n\n输入：" +
      sr +
      "；交付：" +
      field(e, "handoff") +
      "\n复核：" +
      method +
      "\n\n## Execution Evidence\n\n## Status History\n\n| at | from | to | role | actor | ref |\n|---|---|---|---|---|---|\n" +
      (canStart
        ? "| " + (start || new Date().toISOString().slice(0, 10)) + " | proposed | ready | tech | ans-workbench | " + iteration + " |\n"
        : "");
    tasks.set(tid, { f: task });
    changes.push({ path: tr, before: null, after: tf });
  }
  return { goal: gid, changes, newNumber: established ? null : number };
}
export function retro(src, args) {
  const gid = field(args, "goalId");
  if (!inventory(src, "GOAL").has(gid)) throw Error("目标不存在。");
  const existing = src
    .list("wiki/reviews")
    .filter(
      (r) =>
        r.startsWith("wiki/reviews/REV-" + gid + "-") &&
        r.endsWith(".md") &&
        fm(src.read(r)).goal === gid,
    )
    .at(-1);
  const ref = existing || "wiki/reviews/REV-" + gid + "-01.md";
  const before = src.read(ref),
    line = field(args, "improvement");
  if (before !== null && fm(before).goal !== gid)
    throw Error("复盘文件归属不一致。");
  const doc =
    before ??
    header({ id: path.basename(ref, ".md"), type: "review", goal: gid }) +
      "\n# Review\n";
  const body = "## Retro\n" + line + "\n\n";
  const after = /^## Retro[ \t]*$/m.test(doc)
    ? doc.replace(
        /^## Retro[ \t]*\r?\n[\s\S]*?(?=^#{1,2} |(?![\s\S]))/m,
        () => body,
      )
    : doc.trimEnd() + "\n\n" + body;
  return { goal: gid, changes: [{ path: ref, before, after }] };
}
