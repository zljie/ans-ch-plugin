import { draftKey } from "./agile.mjs";
import { preview } from "./planning.mjs";
import { fm, safeRef } from "./project.mjs";

export const roles = ["developer_agent", "database_agent", "test_agent"];
export function text(s, key = "正文", limit = 600) {
  if (typeof s !== "string" || !s.trim() || s.length > limit)
    throw Error("缺少或过长：" + key);
  return s.trim();
}
function list(x, key, empty = false) {
  if (!Array.isArray(x) || (!empty && !x.length) || x.length > 200)
    throw Error("无效清单：" + key);
  return x;
}
const clean = (obj, keys) =>
  Object.fromEntries(keys.map((k) => [k, text(obj[k], k)]));
function keys(rows) {
  const ids = rows.map((r) => r.key);
  if (new Set(ids).size !== ids.length) throw Error("拆分编号重复");
}
export function parseReply(raw) {
  const s = text(raw, "Agent 最终结果", 240000).replace(
    /^```(?:json)?\s*|\s*```$/g,
    "",
  );
  try {
    return JSON.parse(s);
  } catch {
    throw Error("Agent 最终答复缺少约定的 JSON，需退回重做。");
  }
}
export function directorDraft(obj, ids, carryGoals = []) {
  const inputQuestions = list(obj.questions, "questions", true);
  const questions = inputQuestions.map((q) =>
    text(typeof q === "string" ? q : q?.text, "问题", 2000),
  );
  const goals = list(obj.goals, "goals", true).map((g) => ({
    ...clean(g, ["title", "outcome", "success", "scope", "constraints"]),
    existingGoal: g.existingGoal || "",
    intakes: list(g.intakes, "来源 Intake", !!g.existingGoal).map((i) =>
      text(i),
    ),
  }));
  const deferred = list(obj.deferred, "deferred", true).map((d) =>
    clean(d, ["id", "reason"]),
  );
  if (
    goals.some((g) => g.existingGoal && !carryGoals.includes(g.existingGoal)) ||
    new Set(goals.filter((g) => g.existingGoal).map((g) => g.existingGoal))
      .size !== goals.filter((g) => g.existingGoal).length
  )
    throw Error("重复或无效的结转 Goal 引用");
  goals.forEach((g, i) => {
    g.key = text(obj.goals[i].key || draftKey(g, i), "Goal 草案编号", 100);
  });
  keys(goals);
  if (goals.some((g) => !/^([A-Z][A-Z0-9_-]{0,63})$/.test(g.key)))
    throw Error("Goal key 需使用大写字母开头的编号");
  const links = inputQuestions.map((q) => {
    if (typeof q === "string") return { goals: [], intakes: [], criterion: "" };
    const refs = list(q.goals, "问题影响的 Goal", goals.length === 0),
      sources = list(q.intakes, "问题来源", ids.length === 0);
    if (
      refs.some((id) => !goals.some((g) => g.key === id)) ||
      sources.some((id) => !ids.includes(id))
    )
      throw Error("问题引用了快照外的 Goal 或 Intake");
    return {
      goals: [...new Set(refs)],
      intakes: [...new Set(sources)],
      criterion: text(q.criterion, "受影响验收条件"),
    };
  });
  const used = goals.flatMap((g) => g.intakes),
    held = deferred.map((d) => d.id);
  if (
    [...used, ...held].some((i) => !ids.includes(i)) ||
    held.some((i) => used.includes(i))
  )
    throw Error("导演返回了快照外或互相矛盾的 Intake 引用");
  if (
    !inputQuestions.some((q) => typeof q === "string") &&
    ids.some(
      (i) =>
        !used.includes(i) &&
        !held.includes(i) &&
        !links.some((q) => q.intakes.includes(i)),
    )
  )
    throw Error("导演遗漏了本轮 Intake 的处理意见");
  return { goals, deferred, questions, links };
}
export function pmStories(obj, goals) {
  const rows = list(obj.stories, "stories").map((s) =>
    clean(s, [
      "key",
      "goal",
      "title",
      "area",
      "ac",
      "positive",
      "negative",
      "surface",
    ]),
  );
  keys(rows);
  if (
    rows.some((s) => !goals.includes(s.goal)) ||
    goals.some((g) => !rows.some((s) => s.goal === g))
  )
    throw Error("产品故事没有逐一覆盖获批 Goal");
  return rows;
}
export function techTasks(obj, stories, cards, carried = []) {
  const seen = new Set(),
    rows = list(obj.tasks, "tasks").map((t) => {
      const task = {
        ...clean(t, [
          "key",
          "story",
          "title",
          "role",
          "work",
          "method",
          "handoff",
          "priority",
        ]),
        existingTask: t.existingTask || "",
        depends: list(t.depends, "depends", true),
        evidence: list(t.evidence, "evidence").map(safeRef),
      };
      if (!roles.includes(task.role))
        throw Error(
          `Task ${task.key} 的 role="${task.role}" 无效：仅允许 ${roles.join(" / ")}（架构契约/接口设计类任务请指派 developer_agent，严禁填 architect_agent）`,
        );
      if (!stories.some((s) => s.key === task.story))
        throw Error(
          `Task ${task.key} 的 story="${task.story}" 无效：必须填单个 Story key（可用：${stories.map((s) => s.key).join("、")}），严禁逗号拼接多 Story`,
        );
      if (!["P0", "P1", "P2", "P3"].includes(task.priority))
        throw Error(
          `Task ${task.key} 的 priority="${task.priority}" 无效：仅允许 P0 / P1 / P2 / P3`,
        );
      if (seen.has(task.key))
        throw Error(`Task 编号 ${task.key} 重复`);
      const badDeps = task.depends.filter(
        (d) => !seen.has(d) && !cards.some((c) => c.id === d),
      );
      if (badDeps.length)
        throw Error(
          `Task ${task.key} 的 depends(${badDeps.join(",")}) 引用了未前置定义的任务，请按拓扑先后顺序排列`,
        );
      if (task.existingTask) {
        const c = cards.find((c) => c.id === task.existingTask);
        const story = stories.find((s) => s.key === task.story);
        if (
          !carried.includes(task.existingTask) ||
          !c ||
          c.accepted ||
          c.goal !== story.goal
        )
          throw Error("结转 Task 必须属于同一 Goal，且尚未验收。");
      }
      seen.add(task.key);
      return task;
    });
  const reused = rows.map((t) => t.existingTask).filter(Boolean);
  if (new Set(reused).size !== reused.length)
    throw Error("同一结转 Task 只能拆分一次");
  const uncovered = stories.filter((s) => !rows.some((t) => t.story === s.key)).map((s) => s.key);
  if (uncovered.length)
    throw Error("存在未分解的 Story：" + uncovered.join("、"));
  // ANS V2 guardrails: prevent micro-task explosion and horizontal RED walls
  const goalCount = Math.max(1, new Set(stories.map((s) => s.goal)).size);
  const maxAllowed = Math.max(8 * goalCount, stories.length + 3);
  if (rows.length > maxAllowed) {
    throw Error(
      `任务拆分过碎（当前 ${rows.length} 项，超出 ANS V2 垂直切片上限 ${maxAllowed} 项）：请将细碎步骤合并为 3–6 个端到端垂直可玩切片，避免冷启动开销与跨任务依赖死锁。`,
    );
  }
  const lastDevIdx = rows.findLastIndex((t) => t.role === "developer_agent" || t.role === "database_agent");
  if (rows.length >= 4 && lastDevIdx > 0) {
    let run = 0, maxTestRun = 0;
    for (let i = 0; i < lastDevIdx; i++) {
      if (rows[i].role === "test_agent") {
        run++;
        if (run > maxTestRun) maxTestRun = run;
      } else {
        run = 0;
      }
    }
    if (maxTestRun >= 3) {
      throw Error(
        `禁止水平红测墙（开发实现前存在连续 ${maxTestRun} 个 test_agent 任务）：请按 ANS V2 规范将黑盒/E2E 验收合并为 1–2 个高内聚可执行规格（Executable Spec）任务，避免冷启动税与跨任务红绿循环死锁。`,
      );
    }
  }
  return rows;
}

// Run the same ANS writer against a staged view so all Goals/Stories/Tasks share one atomic confirmation.
function staged(src) {
  const files = new Map();
  const view = {
    ...src,
    read: (r) => (files.has(r) ? files.get(r).after : src.read(r)),
    list: (d) =>
      [
        ...new Set([
          ...src.list(d),
          ...[...files.keys()].filter(
            (k) => k.slice(0, k.lastIndexOf("/")) === d,
          ),
        ]),
      ].sort(),
  };
  return {
    view,
    files,
    add(changes) {
      for (const f of changes)
        files.set(f.path, {
          ...f,
          before: files.has(f.path) ? files.get(f.path).before : f.before,
        });
    },
    changes: () => [...files.values()].filter((f) => f.before !== f.after),
  };
}
export function goalFiles(src, r, owner, approval) {
  const batch = staged(src),
    ids = [];
  for (const g of r.director.goals) {
    if (g.existingGoal) {
      ids.push(g.existingGoal);
      continue;
    }
    const p = preview(
      batch.view,
      {
        ...g,
        goalId: "",
        owner,
        approval,
        approvedAt: new Date().toISOString().slice(0, 10),
        deliveries: [],
      },
      r.number,
    );
    p.changes[0].after +=
      "\n## 来源 Intake\n" + g.intakes.map((id) => "- " + id).join("\n") + "\n";
    for (const a of g.clarifications || []) {
      p.changes[0].after +=
        "\n## 澄清决定 " +
        a.id +
        "\n" +
        a.question +
        "\n\n答复：" +
        a.answer +
        "\n来源：" +
        a.ref +
        "\n原条件：" +
        a.before +
        "\n确认条件：" +
        a.after +
        "\n";
    }
    batch.add(p.changes);
    ids.push(p.goal);
  }
  return { ids, changes: batch.changes() };
}
export function taskFiles(src, r, v) {
  const batch = staged(src),
    byKey = new Map(),
    storyIds = new Map(),
    ids = [];
  for (const t of r.plan) {
    const s = r.stories.find((s) => s.key === t.story);
    const e = {
      ...s,
      ...t,
      title: s.title,
      taskTitle: t.title,
      dev: t.role,
      tester: "test_agent",
      depends: t.depends.map((id) => byKey.get(id) || id),
      ...(storyIds.has(s.key)
        ? { storyId: storyIds.get(s.key), acId: "AC-01" }
        : {}),
    };
    const old = t.existingTask
      ? v.cards.find((c) => c.id === t.existingTask)
      : null;
    if (old) {
      if (
        !r.selectedCarry.includes(old.id) ||
        old.accepted ||
        old.blockers.length
      )
        throw Error("请核对并勾选要执行的结转任务：" + old.id);
      if (
        old.storyRef &&
        v.stories.some((x) => x.id === old.story && x.acs.length)
      ) {
        const before = batch.view.read(old.ref),
          note =
            "\n\n## 迭代 " +
            r.number +
            " 执行澄清\n" +
            t.work +
            "\n\n验证：" +
            t.method +
            "\n交接：" +
            t.handoff +
            "\n";
        batch.add([{ path: old.ref, before, after: before + note }]);
        byKey.set(t.key, old.id);
        ids.push(old.id);
        continue;
      }
    }
    const p = preview(
      batch.view,
      { goalId: s.goal, criterion: "GSC-01", deliveries: [e] },
      r.number,
    );
    if (old) {
      const f = p.changes.find(
        (f) => f.path.startsWith("wiki/workitems/TASK-") && f.before === null,
      );
      const before = batch.view.read(old.ref),
        header = /^---\r?\n([\s\S]*?)\r?\n---/;
      const original = header.exec(before),
        newHeader = header.exec(f.after);
      if (!original || !newHeader) throw Error("缺少 Task 正本头部");
      const keys = [
        "parent_story",
        "acceptance_criteria",
        "required_evidence",
        "depends_on",
        "agent_role",
        "assignee",
      ];
      let body = original[1];
      for (const key of keys) {
        const line = key + ": " + JSON.stringify(fm(f.after)[key]);
        const find = new RegExp(
          "^" + key + ":[^\n]*(?:\n(?:[ \t]+[^\n]+|- [^\n]+))*",
          "m",
        );
        body = find.test(body)
          ? body.replace(find, () => line)
          : body + "\n" + line;
      }
      f.path = old.ref;
      f.before = before;
      f.after =
        before.replace(header, () => "---\n" + body + "\n---") +
        "\n\n## 迭代 " +
        r.number +
        " 执行澄清\n" +
        t.work +
        "\n验证：" +
        t.method +
        "\n交接：" +
        t.handoff +
        "\n";
    }
    batch.add(p.changes);
    const sid = fm(
      p.changes.find((f) => f.path.startsWith("wiki/workitems/STORY-")).after,
    ).id;
    const tid =
      old?.id ||
      fm(
        p.changes.find(
          (f) => f.path.startsWith("wiki/workitems/TASK-") && f.before === null,
        ).after,
      ).id;
    byKey.set(t.key, tid);
    storyIds.set(s.key, sid);
    ids.push(tid);
  }
  return { ids, changes: batch.changes() };
}
export function regressionReport(src, obj, goalIds, taskIds, criterionIds = {}) {
  const rows = list(obj.goals, "回归目标").map((g) => {
    const id = text(g.id);
    if (
      !goalIds.includes(id) ||
      !["PASS", "FAIL", "BLOCKED"].includes(g.result)
    )
      throw Error("回归结果不属于本轮目标");
    const gaps = list(g.gaps, "gaps", true).map((v) => text(v, "缺口", 2000));
    const checks = list(g.checks, "验证步骤").map((c) => {
      const evidence = list(c.evidence, "evidence", true).map(safeRef);
      if (!evidence.length || evidence.some((ref) => !src.exists(ref)))
        gaps.push("缺少可读取的验证证据：" + c.step);
      const criteria = c.criteria === undefined ? [] : list(c.criteria,"验收标准",true);
      const allowedCriteria = criterionIds[id] || [];
      const badCriteria = criteria.filter(key => !allowedCriteria.includes(key));
      if (badCriteria.length)
        throw Error(
          `回归步骤含未绑定到本 Goal 的验收标准：${badCriteria.join("、")}（允许：${allowedCriteria.slice(0, 12).join("、")}）`,
        );
      return { ...clean(c, ["step", "expected", "observed"]), evidence, ...(criteria.length ? {criteria:[...new Set(criteria)]} : {}) };
    });
    const tasks = list(g.tasks, "tasks", true);
    if (tasks.some((x) => !taskIds.includes(x)))
      throw Error("回归结果包含本轮以外的 Task");
    const digests = Object.fromEntries(
      checks
        .flatMap((c) => c.evidence)
        .filter((ref) => src.exists(ref))
        .map((ref) => [ref, src.digest(ref)]),
    );
    return {
      id,
      result: g.result === "PASS" && gaps.length ? "BLOCKED" : g.result,
      checks,
      gaps,
      tasks,
      digests,
    };
  });
  if (
    rows.length !== goalIds.length ||
    goalIds.some((id) => !rows.some((r) => r.id === id))
  )
    throw Error("回归结果遗漏或重复了 Goal");
  return rows;
}
export function guideFiles(src, number, attempt, rows) {
  return rows.map((row) => {
    const ref =
      "wiki/reviews/REV-" + row.id + "-ITER-" + number + "-" + attempt + ".md";
    const body = [
      "---",
      "id: REV-" + row.id + "-ITER-" + number + "-" + attempt,
      "type: review",
      "goal: " + row.id,
      "---",
      "",
      "# " + row.id + " · 用户 Review 指南",
      "",
      "回归结果：" + row.result,
    ];
    for (const [i, c] of row.checks.entries())
      body.push(
        "",
        "## 步骤 " + (i + 1),
        "操作：" + c.step,
        ...(c.criteria?.length ? ["验收标准：" + c.criteria.join("、")] : []),
        "预期：" + c.expected,
        "实际：" + c.observed,
        "证据：" + (c.evidence.join("、") || "缺失"),
      );
    body.push(
      "",
      "## 已知缺口",
      ...(row.gaps.length ? row.gaps : ["未记录缺口"]),
      "",
      "本指南供有权人 Review，业务决定记录在 Goal 的 Acceptance Record。",
      "",
    );
    return { path: ref, before: null, after: body.join("\n") };
  });
}
