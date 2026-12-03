import { taskFiles } from "../../backend/round-plan.mjs";
import { disk, projectView } from "../../backend/project.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { activate } from "../../backend/index.mjs";
import { mainPrompt } from "../../backend/prompts.mjs";

const base = fileURLToPath(new URL("../../", import.meta.url));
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
    return {questions:[{text:"设备编辑是否要保留原值？",goals:["D1"],intakes:payload.active.map(i=>i.id),criterion:"变更审计要能回查"}],deferred:[],goals:[{key:"D1",title:"设备编辑可追溯",outcome:"管理员能检查设备编辑记录",scope:"设备编辑",success:"重放设备变更并核对记录",constraints:"保留历史",intakes:payload.active.map(i=>i.id)}]};
  }
  if (job.kind === "pm")
    return {
      stories: ["编辑"].map((title, i) => ({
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
          story: "S1",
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
      story = "STORY-001";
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
          1 +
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

export {host,base,root,temp,dataDir,put,read,history,threads,regressions,peakJobs};
