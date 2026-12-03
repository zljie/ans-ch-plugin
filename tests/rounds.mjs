import { taskFiles } from "../backend/round-plan.mjs";
import { disk, projectView } from "../backend/project.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { activate } from "../backend/index.mjs";
import { mainPrompt } from "../backend/prompts.mjs";

const base = fileURLToPath(new URL("../", import.meta.url));
const temp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "ans-rounds-")),
);
const root = path.join(temp, "audit"),
  dataDir = path.join(temp, "host");
function put(ref, value) {
  const p = path.join(root, ref);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, value);
}
function read(ref) {
  return fs.readFileSync(path.join(root, ref), "utf8");
}
const harness = process.argv[2];
if (!harness) throw Error("Usage: node tests/rounds.mjs /path/to/ANS-project");
for (const d of ["raw/goals", "wiki/workitems", ".ai/tools"])
  fs.mkdirSync(path.join(root, d), { recursive: true });
for (const t of [
  "work_graph",
  "agent_handoff",
  "evidence",
  "check_requirements",
])
  fs.copyFileSync(
    path.join(harness, ".ai/tools", t + ".py"),
    path.join(root, ".ai/tools", t + ".py"),
  );
let seq = 0,
  regressions = 0,
  directors = 0,
  activeJobs = 0,
  peakJobs = 0;
const threads = new Map(),
  requests = new Map(),
  history = [];
const generate = (job) => {
  if (job.kind === "director") {
    const payload = JSON.parse(job.prompt.split("\n").at(-1));
    directors++;
    if (directors === 1)
      return { questions: ["编辑是否要有修改前值？"], goals: [], deferred: [] };
    return {
      questions: [],
      goals: ["新增", "编辑"].map((t, i) => ({
        title: t + "审计",
        outcome: t + "操作可追溯",
        scope: t + "设备",
        success: "可核对审计记录",
        constraints: "保留历史",
        intakes: payload.active
          .filter((_, j) => (i === 0 ? j === 0 : j !== 0))
          .map((x) => x.id),
      })),
      deferred: [],
    };
  }
  if (job.kind === "pm")
    return {
      stories: ["新增", "编辑"].map((title, i) => ({
        key: "S" + (i + 1),
        goal: "GOAL-00" + (i + 1),
        title,
        area: "设备",
        ac: "操作成功时保留审计",
        positive: "记录设备和操作者",
        negative: "空设备名不得成功",
        surface: "复用设备表单",
      })),
    };
  if (job.kind === "architect")
    return {
      tasks: ["developer_agent", "database_agent", "test_agent"].map(
        (role, i) => ({
          key: "T" + i,
          story: i === 0 ? "S1" : "S2",
          title: "设备审计 " + role,
          role,
          work: "维护项目内的设备审计行为",
          method: "运行审计测试并保存日志",
          handoff: "交验证记录",
          priority: "P2",
          evidence: ["raw/attachments/task-" + i + ".txt"],
          depends: i ? ["T" + (i - 1)] : [],
        }),
      ),
    };
  if (job.kind === "build") {
    const index = Number(job.task.split("-")[1]) - 1,
      id = job.task,
      story = index ? "STORY-002" : "STORY-001";
    const module = "audit" + index,
      check = "test_" + module + ".py",
      program = module + ".py",
      report = "raw/attachments/task-" + index + ".txt";
    let fixed =
      !!job.parent &&
      history.some(
        (other) =>
          other.kind === "build" &&
          other.task === id &&
          other.requestId !== job.requestId,
      );
    put(
      check,
      "from " +
        module +
        ' import audit\nassert audit("device") == "device"\ntry:\n    audit("")\nexcept ValueError:\n    pass\nelse:\n    raise AssertionError("empty device")\n',
    );
    const cmd = (phase) =>
      execFileSync(
        "python3",
        [
          "-B",
          ".ai/tools/evidence.py",
          "run",
          "--task",
          id,
          "--phase",
          phase,
          "--inputs",
          program,
          "--tests",
          check,
          "--covers",
          story + "#TC-P-01",
          story + "#TC-N-01",
          "--",
          "python3",
          "-B",
          check,
        ],
        { cwd: root, encoding: "utf8" },
      );
    put(program, "def audit(value):\n    return None\n");
    cmd("red");
    put(
      program,
      "def audit(value):\n    if not value" +
        (fixed || index === 0 ? " or not value.strip()" : "") +
        ': raise ValueError("empty")\n    return value\n',
    );
    cmd("green");
    put(report, "Bound tests completed for " + id);
    return {
      outcome: "delivered",
      summary: "测试执行完毕",
      evidence: [report],
    };
  }
  if (job.kind === "test") {
    regressions++;
    const p = JSON.parse(job.prompt.split("\n").at(-1));
    return {
      goals: p.goals.map((id) => {
        const tasks = p.tasks.filter((t) => t.goal === id).map((t) => t.id);
        const program =
          "from audit" +
          (id === "GOAL-001" ? 0 : 1) +
          ' import audit\ntry:\n    audit("   ")\nexcept ValueError:\n    print("PASS")\nelse:\n    raise AssertionError("blank device accepted")';
        const run = spawnSync("python3", ["-B", "-c", program], {
          cwd: root,
          encoding: "utf8",
        });
        const ref =
          "raw/attachments/regression-" + id + "-" + regressions + ".txt";
        put(ref, run.stdout + run.stderr);
        return {
          id,
          tasks,
          result: run.status === 0 ? "PASS" : "FAIL",
          checks: [
            {
              step: "输入仅空格的设备名",
              expected: "拒绝无效设备",
              observed: run.status === 0 ? "已拒绝" : "意外通过",
              evidence: [ref],
            },
          ],
          gaps: run.status === 0 ? [] : ["空格输入没有被拒绝"],
        };
      }),
    };
  }
  throw Error("未知测试角色 " + job.kind);
};
const host = {
  async start(_, job) {
    if (requests.has(job.requestId)) return requests.get(job.requestId);
    const id = "thread-" + ++seq;
    requests.set(job.requestId, id);
    history.push({ ...job });
    const turns = [
      {
        turnNumber: 1,
        status: "completed",
        messages: [
          { id: id + "-1", role: "user", text: job.prompt },
          { id: id + "-2", role: "agent", text: "请说明诉求" },
        ],
      },
    ];
    threads.set(id, { turns, job, archived: false });
    if (job.kind === "build") {
      activeJobs++;
      peakJobs = Math.max(peakJobs, activeJobs);
    }
    return id;
  },
  async messages(_, id, from, to) {
    const t = threads.get(id);
    return {
      threadId: id,
      cwd: root,
      totalTurns: t.turns.length,
      turns: t.turns
        .filter((t) => t.turnNumber >= from && t.turnNumber <= to)
        .reverse(),
    };
  },
  async result(_, id) {
    const t = threads.get(id);
    if (!t.output) {
      t.output = generate(t.job);
      if (t.job.kind === "build") activeJobs--;
    }
    return {
      threadId: id,
      status: "completed",
      result: { availability: "available", text: JSON.stringify(t.output) },
    };
  },
  async send(_, id, text) {
    const t = threads.get(id),
      n = t.turns.length + 1;
    t.turns.push({
      turnNumber: n,
      status: "completed",
      messages: [
        { id: id + "-" + n + "u", role: "user", text },
        { id: id + "-" + n + "a", role: "agent", text: "已记录。" },
      ],
    });
  },
  async archive(_, id) {
    threads.get(id).archived = true;
  },
};
const map = new Map();
let stop;
function boot() {
  stop = activate(
    {
      extensionDir: base,
      dataDir,
      readSettings: async () => ({ projectDir: root }),
      handle: (k, h) => map.set(k, h),
    },
    async () => [],
    host,
  );
}
boot();
let n = 1;
const call = async (method, params) => {
  const value = await map.get(method)(params);
  // Host IPC rejects undefined even when ordinary JSON.stringify would drop the field.
  assert.deepEqual(
    value,
    JSON.parse(JSON.stringify(value)),
    method + " must return plain JSON",
  );
  return value;
};
const act = (op, p = {}) =>
  call("roundAction", { op, number: n, expectedRoot: root, ...p });
const state = async () => (await call("read", { number: n })).round;
const tick = () => call("roundTick", { number: n, expectedRoot: root });
async function until(phase) {
  for (let i = 0; i < 28; i++) {
    const r = await state();
    if (r.phase === phase) return r;
    const bad = r.jobs.find(
      (j) => j.status === "error" || j.status === "dispatch-error",
    );
    assert.ok(!bad, bad?.error);
    await tick();
  }
  assert.fail(
    "phase " +
      phase +
      " not reached: " +
      JSON.stringify(await state()).slice(0, 700),
  );
}
try {
  await Promise.all([act("open"), act("open")]);
  assert.deepEqual(fs.readdirSync(path.join(root, "raw/goals")), []);
  const main = (await act("chat")).thread;
  assert.equal((await act("chat")).thread, main);
  assert.equal(history.length, 1);
  assert.ok(threads.get(main).job.prompt.startsWith(mainPrompt));
  await act("say", { text: "新增设备需要审计", token: "first" });
  await act("say", { text: "新增设备需要审计", token: "first" });
  await host.send(root, main, "修改设备也要保留审计");
  await act("plan");
  await until("clarify");
  await tick();
  await act("say", { text: "是的，保留修改前后的值", token: "clarified" });
  await act("plan");
  let r = await until("goals");
  assert.equal(r.intakes.length, 3);
  assert.equal(r.director.goals.length, 2);
  assert.equal(fs.readdirSync(path.join(root, "raw/goals")).length, 0);
  await act("approveGoals", {
    hash: r.goalHash,
    owner: "测试 Owner",
    reason: "确认两个独立的审计目标",
  });
  r = await until("plan");
  assert.equal(r.plan.length, 3);
  assert.equal(fs.readdirSync(path.join(root, "wiki/workitems")).length, 0);
  stop();
  boot();
  await act("build", { hash: r.planHash });
  await assert.rejects(act("build", { hash: r.planHash }));
  await until("built");
  assert.equal(regressions, 0);
  assert.equal(peakJobs, 1);
  const requirements = execFileSync(
    "python3",
    ["-B", ".ai/tools/check_requirements.py"],
    { cwd: root, encoding: "utf8" },
  );
  assert.match(requirements, /ready=2/);
  await act("test");
  r = await until("review");
  assert.equal(r.guide.find((x) => x.id === "GOAL-002").result, "FAIL");
  assert.equal(r.guide.find((x) => x.id === "GOAL-001").result, "PASS");
  await assert.rejects(act("review", { goal: "GOAL-002", decision: "accept" }));
  await act("review", {
    goal: "GOAL-002",
    decision: "repair",
    reason: "空格名也应拒绝",
  });
  await until("built");
  await act("test");
  r = await until("review");
  assert.ok(r.guide.every((g) => g.result === "PASS"));
  assert.ok(!r.guide[0].canAccept);
  // This represents a scoped decision written by the original ANS owner, outside the workbench.
  const ref = "raw/goals/GOAL-001.md";
  put(
    ref,
    read(ref).replace(
      "## 来源 Intake",
      "| " +
        new Date().toISOString() +
        " | STORY-001#AC-01 | accepted | 测试 Owner | 隔离测试人工决定 | 指南 |\n\n## 来源 Intake",
    ),
  );
  await act("review", { goal: "GOAL-001", decision: "accept" });
  await act("review", { goal: "GOAL-002", decision: "carry" });
  put(
    "wiki/workitems/TASK-004.md",
    "---\nid: TASK-004\ntitle: 批量导入如何审计待讨论\nstatus: proposed\nparent_story: STORY-002\niteration: ITER-1\ngoal_success_criteria: [GOAL-002#GSC-01]\n---\n# 待澄清\n",
  );
  await host.send(root, main, "后来想到批量导入，还没想清楚");
  await act("sync");
  await act("finish");
  await act("archive");
  assert.ok(threads.get(main).archived);
  n = 2;
  await act("open");
  r = await state();
  assert.ok(r.intakes.some((i) => i.text.includes("没想清楚")));
  assert.ok(!r.goals.includes("GOAL-001"));
  assert.ok(r.goals.includes("GOAL-002"));
  assert.equal(r.selectedCarry.length, 0);
  assert.ok(!r.tasks.includes("TASK-001"));
  assert.ok(r.tasks.includes("TASK-002"));
  assert.ok(r.tasks.includes("TASK-004"));
  assert.equal(
    history.some((j) => j.task === "TASK-004"),
    false,
  );
  const secondMain = (await act("chat")).thread;
  assert.notEqual(main, secondMain);
  const original = await call("read", { number: 1 });
  assert.equal(original.round.phase, "closed");
  assert.ok(original.round.archived);
  assert.equal(original.goals.filter((g) => g.number === 1).length, 2);
  // Planning against a carried Goal must preserve its original iteration and schedule.
  const src = disk(root),
    v = projectView(src);
  const oldGoal = read("raw/goals/GOAL-002.md");
  const pack = taskFiles(
    src,
    {
      number: 2,
      selectedCarry: [],
      stories: [
        {
          key: "carry",
          goal: "GOAL-002",
          title: "批量导入验收",
          area: "设备",
          ac: "批量新增可追溯",
          positive: "两个设备都有记录",
          negative: "异常导入不可成功",
          surface: "复用设备界面",
        },
      ],
      plan: [
        {
          key: "T",
          story: "carry",
          title: "实现批量历史审计",
          role: "developer_agent",
          work: "保留批次来源",
          method: "测试导入两个设备",
          handoff: "交接日志",
          priority: "P2",
          depends: [],
          evidence: ["raw/attachments/import.txt"],
        },
      ],
    },
    v,
  );
  assert.ok(!pack.changes.some((f) => f.path === "raw/goals/GOAL-002.md"));
  assert.match(pack.changes.at(-1).after, /iteration: ITER-2/);
  assert.equal(read("raw/goals/GOAL-002.md"), oldGoal);
  const jobs = history.filter((j) => j.kind === "build");
  assert.equal(new Set(jobs.map((j) => j.requestId)).size, jobs.length);
  console.log(
    "PASS " +
      process.version +
      " · simulated Host threads + real ANS evidence, two Goals, three roles, manual test gate, failed regression, rework, passing retest, Owner gate, archive, carry, restart and distinct main threads",
  );
} finally {
  stop();
  if (!process.env.KEEP_ROUND_FIXTURE)
    fs.rmSync(temp, { recursive: true, force: true });
  else console.log("fixture", temp);
}
