import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { fixture } from "./team.mjs";
import { sample, projectView } from "../backend/project.mjs";
import { directDependencies } from "../backend/coverage.mjs";
import { fileURLToPath } from "node:url";
const harness = process.argv[2];
if (!harness)
  throw Error("Usage: node tests/evidence-flow.mjs /path/to/ANS-project");
const files = JSON.parse(
  fs.readFileSync(new URL("../assets/equipment.json", import.meta.url)),
);
const sha = (text) => createHash("sha256").update(text).digest("hex");

await test("direct links cross Goals without inventing transitive edges or resolving unknown dependencies", () => {
  const cards = [
    {
      id: "TASK-001",
      goal: "GOAL-001",
      title: "定义表",
      story: "STORY-001",
      stage: 2,
      dependencies: [],
      accepted: false,
    },
    {
      id: "TASK-002",
      goal: "GOAL-002",
      title: "接口",
      story: "STORY-002",
      stage: 2,
      dependencies: ["TASK-001", "TASK-001"],
      accepted: false,
    },
    {
      id: "TASK-003",
      goal: "GOAL-002",
      title: "复核",
      story: "STORY-002",
      stage: 2,
      dependencies: ["TASK-002", "TASK-999"],
      accepted: false,
    },
  ];
  directDependencies(cards, [], new Set(["TASK-001"]));
  assert.deepEqual(
    cards[0].downstream.map((i) => i.id),
    ["TASK-002"],
  );
  assert.equal(cards[1].upstream[0].goal, "GOAL-001");
  assert.equal(cards[1].upstream[0].blocking, false);
  assert.equal(
    cards[2].upstream.find((i) => i.id === "TASK-999").kind,
    "unknown",
  );
  assert.ok(cards[2].upstream.every((i) => i.blocking));
});
await test("equipment replay shows the independent create/edit evidence", () => {
  const base = fileURLToPath(new URL("../", import.meta.url));
  for (const [phase, count] of [
    ["review", 2],
    ["missing", 1],
    ["accepted", 2],
  ]) {
    const model = projectView(sample(base, phase)),
      coverage = model.goals[0].coverage;
    assert.equal(coverage.total, 2);
    assert.equal(coverage.valid, count);
    assert.equal(
      coverage.items.find((i) => i.id === "STORY-001#AC-01").status,
      "valid",
    );
    assert.equal(
      coverage.items.find((i) => i.id === "STORY-001#AC-02").status,
      phase === "missing" ? "missing" : "valid",
    );
    assert.equal(
      model.cards.find((c) => c.id === "TASK-001").accepted,
      phase === "accepted",
    );
  }
});

await test("project-scoped reverse links, criterion coverage and signed Review are verified against current files", async () => {
  const f = fixture(harness, {}, 2);
  try {
    for (const [ref, data] of Object.entries(files))
      if (!/TASK-00[24]\.md$/.test(ref)) f.put(ref, data);
    const story = "wiki/workitems/STORY-001.md",
      task = "wiki/workitems/TASK-001.md",
      goal = "raw/goals/GOAL-001.md";
    const create = "raw/attachments/create-audit.json",
      edit = "raw/attachments/edit-audit.json";
    const independent = "raw/attachments/independent-regression.txt";
    f.put(independent, "checked edit");
    const edited = f.read(edit),
      created = f.read(create);
    f.put(
      task,
      f.read(task).replace("depends_on: []", 'depends_on: ["TASK-003"]'),
    );
    const current = () => f.rpc("read", { number: 2 });
    await f.act("open");
    const rnd = "wiki/iterations/ITER-2.json",
      r = JSON.parse(f.read(rnd));
    const checks = [
      {
        step: "查新增",
        expected: "登记操作人",
        observed: "已登记",
        evidence: [create],
      },
      {
        step: "查编辑",
        expected: "登记前后值",
        observed: "已登记",
        criteria: ["STORY-001#AC-02"],
        evidence: [edit, independent],
      },
    ];
    f.put(rnd, {
      ...r,
      phase: "review",
      regression: [
        {
          id: "GOAL-001",
          result: "PASS",
          checks,
          gaps: [],
          tasks: ["TASK-001", "TASK-003"],
          digests: {
            [create]: sha(created),
            [edit]: sha(edited),
            [independent]: sha("checked edit"),
          },
          runRef: "codex://threads/isolated-regression",
        },
      ],
    });
    const row = (await current()).round.guide[0];
    assert.equal(row.coverage.total, 2);
    assert.equal(row.coverage.valid, 2);
    assert.equal(row.canAccept, false);
    const model = await current(),
      one = model.cards.find((c) => c.id === "TASK-003"),
      two = model.cards.find((c) => c.id === "TASK-001");
    assert.equal(one.downstream[0].id, two.id);
    assert.equal(two.upstream[0].id, one.id);
    assert.equal(two.upstream[0].blocking, true);
    const sign = (ac, by) =>
      "| 2030-01-01T00:00:00Z | STORY-001#" +
      ac +
      " | accepted | " +
      by +
      " | 复核原始日志 | 图例 |\n";
    f.put(
      goal,
      f.read(goal) + sign("AC-01", "演示 Owner") + sign("AC-02", "无权的代理"),
    );
    assert.equal((await current()).round.guide[0].canAccept, false);
    f.put(goal, f.read(goal) + sign("AC-02", "演示 Owner"));
    assert.equal((await current()).round.guide[0].canAccept, true);
    f.put(independent, "changed without a matching regression");
    let checkOnly = (await current()).round.guide[0];
    assert.equal(checkOnly.coverage.valid, 1);
    assert.equal(checkOnly.canAccept, false);
    assert.ok(
      checkOnly.coverage.items
        .find((i) => i.id === "STORY-001#AC-02")
        .runs.includes("codex://threads/isolated-regression"),
    );
    f.put(independent, "checked edit");
    fs.unlinkSync(path.join(f.root, edit));
    let report = (await current()).round.guide[0];
    assert.equal(report.coverage.valid, 1);
    assert.equal(report.coverage.total, 2);
    assert.equal(report.canAccept, false);
    const valid = report.coverage.items.find((i) => i.status === "valid"),
      missing = report.coverage.items.find((i) => i.status === "missing");
    assert.equal(valid.id, "STORY-001#AC-01");
    assert.ok(valid.evidence.includes(create));
    assert.ok(
      report.coverage.items
        .find((i) => i.id === "STORY-001#AC-02")
        .runs.includes("wiki/runs/RUN-001.json"),
    );
    assert.equal(missing.id, "STORY-001#AC-02");
    assert.ok(!missing.evidence.includes(edit));
    assert.match(missing.reasons.join(" "), /edit-audit/);
    await assert.rejects(
      f.act("review", { goal: "GOAL-001", decision: "accept" }),
    );
    f.put(edit, "replaced after review");
    report = (await current()).round.guide[0];
    assert.equal(report.coverage.valid, 1);
    assert.equal(report.canAccept, false);
    f.put(edit, edited);
    f.put("audit.py", f.read("audit.py") + "\n# later untested revision\n");
    report = (await current()).round.guide[0];
    assert.equal(report.coverage.valid, 0);
    assert.equal(report.canAccept, false);
    // New GSC or AC declarations may not disappear from the denominator before any Task is linked.
    f.put(goal, f.read(goal) + "\n### GSC-02\n新增约束尚未拆分\n");
    f.put(story, f.read(story) + "\n## AC-03\n待关联的验收项\n");
    const proof = (await current()).goals.find(
      (g) => g.id === "GOAL-001",
    ).coverage;
    assert.ok(
      proof.items.find(
        (i) => i.id === "GOAL-001#GSC-02" && i.status === "missing",
      ),
    );
    assert.ok(
      proof.items.find(
        (i) => i.id === "STORY-001#AC-03" && i.status === "missing",
      ),
    );
  } finally {
    f.close();
  }
});

await test("last of two build prerequisites wakes exactly one approved successor before the next five-second sweep", async () => {
  const f = fixture(harness),
    start = f.host.start.bind(f.host),
    result = f.host.result.bind(f.host);
  const builds = new Map(),
    delivered = new Set();
  f.host.start = async (root, job, parent) => {
    if (job.kind !== "build") return start(root, job, parent);
    const id = job.requestId;
    assert.ok(!builds.has(id), "duplicate native dispatch");
    builds.set(id, { task: job.task, at: Date.now() });
    return id;
  };
  f.host.result = async (root, id) => {
    if (!builds.has(id)) {
      const answer = await result(root, id);
      const obj = JSON.parse(answer.result.text);
      if (obj.tasks) {
        obj.tasks[1].depends = [];
        obj.tasks[2].depends = ["T0", "T1"];
        obj.tasks.push({ ...obj.tasks[2], key: "T3" });
        answer.result.text = JSON.stringify(obj);
      }
      return answer;
    }
    const item = builds.get(id);
    if (!delivered.has(item.task))
      return { status: "running", result: { availability: "pending" } };
    return {
      status: "completed",
      result: {
        availability: "available",
        text: JSON.stringify({
          outcome: "delivered",
          summary: "隔离构建结果",
          evidence: ["raw/attachments/run.log"],
        }),
      },
    };
  };
  try {
    await f.act("open");
    await f.act("teamRequest", {
      text: "设备新增与编辑留痕",
      token: "request",
    });
    let r = await f.until((s) => s.team.phase === "choice");
    const { goal } = await f.act("teamPick", {
      hash: r.team.hash,
      option: "A",
      owner: "设备负责人",
    });
    r = await f.until((s) => s.lanes[0]?.phase === "plan");
    const plan = r.lanes[0];
    assert.equal(plan.plan.length, 4);
    f.put("raw/attachments/run.log", "isolated result");
    await f.act("build", {
      lane: goal,
      hash: plan.planHash,
      included: plan.plan.map((t) => t.key),
    });
    await f.tick();
    assert.deepEqual(
      [...builds.values()].map((i) => i.task),
      ["TASK-001"],
    );
    delivered.add("TASK-001");
    await f.tick();
    await sleep(90);
    assert.deepEqual(
      [...builds.values()].map((i) => i.task),
      ["TASK-001"],
    );
    await f.tick();
    assert.deepEqual(
      [...builds.values()].map((i) => i.task),
      ["TASK-001", "TASK-002"],
    );
    f.boot(); // Reset the real background interval. Only the completion callback can dispatch promptly.
    const unapproved = f
      .read("wiki/workitems/TASK-003.md")
      .replaceAll("TASK-003", "TASK-000");
    f.put("wiki/workitems/TASK-000.md", unapproved);
    delivered.add("TASK-002");
    const before = Date.now();
    await f.tick();
    while (builds.size < 3 && Date.now() - before < 1700) await sleep(25);
    assert.equal(
      builds.size,
      3,
      "the next Job must start without another roundTick",
    );
    const woke = [...builds.values()][2];
    assert.equal(woke.task, "TASK-003");
    assert.ok(woke.at - before < 1700);
    console.log(
      "signed build dependency wake · " +
        (woke.at - before) +
        "ms from processing final predecessor to Host.start",
    );
    await f.tick();
    await f.tick();
    assert.equal(builds.size, 3);
    r = await f.state();
    assert.equal(r.lanes[0].phase, "build");
    assert.ok(!r.lanes[0].jobs.some((j) => j.kind === "test"));
    const fourth = "wiki/workitems/TASK-004.md",
      originalFourth = f.read(fourth);
    f.put(
      fourth,
      originalFourth.replace(
        "blocked_by: []",
        'blocked_by: ["等待负责人确认"]',
      ),
    );
    delivered.add("TASK-003");
    await f.tick();
    f.boot();
    await f.tick();
    assert.equal(
      builds.size,
      3,
      "a human blocker or an unsigned Task must not trigger a run",
    );
    f.put(fourth, originalFourth);
    await f.tick();
    assert.deepEqual(
      [...builds.values()].map((i) => i.task),
      ["TASK-001", "TASK-002", "TASK-003", "TASK-004"],
    );
  } finally {
    f.close();
  }
});
