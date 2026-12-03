// A v1.2 director snapshot with one ambiguous question and an unrelated carried Goal.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { activate } from "../backend/index.mjs";
import { directorDraft } from "../backend/round-plan.mjs";
const base = fileURLToPath(new URL("../", import.meta.url)),
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ans-agile-"))),
  root = path.join(tmp, "project"),
  store = path.join(tmp, "host");
const put = (n, s) => {
  const f = path.join(root, n);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof s === "string" ? s : JSON.stringify(s));
};
const read = (n) => fs.readFileSync(path.join(root, n), "utf8");
const files = JSON.parse(
  fs.readFileSync(path.join(base, "assets/equipment.json")),
);
for (const [name, body] of Object.entries(files)) put(name, body);
for (const tool of ["work_graph", "agent_handoff", "evidence"])
  put(
    ".ai/tools/" + tool + ".py",
    fs.readFileSync(
      path.join(process.argv[2], ".ai/tools", tool + ".py"),
      "utf8",
    ),
  );
const ids = ["I:2:1:u", "I:2:2:u"];
const draft = {
  title: "查找与配置数据集",
  outcome: "找到数据集并能修改配置",
  scope: "列表及配置页",
  constraints: "保留配置权限",
  success: "用户能找到目标数据集",
  existingGoal: "",
  intakes: [...ids],
};
const director = {
  goals: [
    draft,
    { ...draft, title: "设备审计", existingGoal: "GOAL-001", intakes: [] },
  ],
  questions: ["名称搜索是否还要支持编码？"],
  deferred: [],
};
const legacy = {
  schema: "ans-iteration/v2",
  number: 2,
  created: "2026-11-29T01:00:00Z",
  from: 1,
  phase: "clarify",
  goals: ["GOAL-001"],
  tasks: ["TASK-001", "TASK-002", "TASK-003"],
  inherited: [],
  carried: ["TASK-001", "TASK-002", "TASK-003"],
  selectedCarry: [],
  decisions: {},
  jobs: {},
  work: {},
  outcomes: {},
  relays: [],
  candidates: ids,
  snapshot: ids,
  director,
};
const roundFile = "wiki/iterations/ITER-2.json";
put(roundFile, legacy);
put("intake/active/ITER-2-conversation.json", {
  total: 2,
  turns: ids.map((key, i) => ({
    turnNumber: i + 1,
    status: "completed",
    messages: [
      {
        key,
        role: "user",
        text: ["需要能查找数据集", "能在页面修改配置"][i],
        thread: "main",
        service: false,
      },
    ],
  })),
});
const answers = new Map(),
  calls = [];
const host = {
  async start(_root, j) {
    const data = JSON.parse(j.prompt.split("\n").at(-1));
    const id = "thread-" + calls.length;
    calls.push(j.kind);
    if (j.kind === "pm")
      answers.set(id, {
        stories: [
          {
            key: "S1",
            goal: data[0].id,
            title: "数据集搜索故事",
            area: "列表",
            ac: "按编码搜索",
            positive: "返回匹配数据集",
            negative: "未知编码返回空列表",
            surface: "列表搜索框",
          },
        ],
      });
    else if (j.kind === "architect")
      answers.set(id, {
        tasks: [
          {
            key: "T1",
            story: "S1",
            role: "developer_agent",
            title: "实现编码搜索",
            work: "执行匹配",
            method: "测试存在及不存在的编码",
            priority: "P1",
            handoff: "将日志交测试",
            evidence: ["raw/attachments/search.txt"],
            depends: [],
          },
        ],
      });
    else if (j.kind === "test")
      answers.set(id, {
        goals: data.goals.map((goal) => ({
          id: goal,
          result: "PASS",
          checks: [
            {
              step: "核对审计",
              expected: "可追溯",
              observed: "已核查",
              evidence: ["raw/attachments/edit-audit.json"],
            },
          ],
          tasks: data.tasks.filter((t) => t.goal === goal).map((t) => t.id),
          gaps: [],
        })),
      });
    else if (j.kind === "build") {
      put("raw/attachments/search.txt", "isolated proof");
      answers.set(id, {
        outcome: "delivered",
        summary: "隔离交付",
        evidence: ["raw/attachments/search.txt"],
      });
    }
    return id;
  },
  async result(_root, id) {
    return {
      status: "completed",
      result: {
        availability: "available",
        text: JSON.stringify(answers.get(id)),
      },
    };
  },
};
let stop,
  handlers = new Map();
function boot() {
  stop = activate(
    {
      extensionDir: base,
      dataDir: store,
      readSettings: async () => ({ projectDir: root }),
      handle: (k, h) => handlers.set(k, h),
    },
    async () => [],
    host,
  );
}
const rpc = async (k, p) => {
  const res = await handlers.get(k)(p);
  assert.deepEqual(res, JSON.parse(JSON.stringify(res)), "strict IPC: " + k);
  return res;
};
let n = 2;
const act = (op, more = {}) =>
  rpc("roundAction", { op, expectedRoot: root, number: n, ...more });
const round = async () => (await rpc("read", { number: n })).round;
const lane = async (id) => (await round()).lanes.find((l) => l.id === id);
async function until(id, phase) {
  for (let i = 0; i < 24; i++) {
    const l = await lane(id);
    if (l.phase === phase) return l;
    assert.ok(
      !l.jobs.find((j) => j.status === "error"),
      l.jobs.find((j) => j.status === "error")?.error,
    );
    await rpc("roundTick", { number: n, expectedRoot: root });
  }
  assert.fail("unreached " + id + " " + phase);
}
boot();
try {
  const initial = read(roundFile),
    oldGoal = read("raw/goals/GOAL-001.md");
  let r = await round();
  assert.equal(read(roundFile), initial);
  assert.ok(r.draftRows.every((g) => g.held.length === 1));
  assert.ok(r.standup.some((x) => x.kind === "handoff" && x.id === "TASK-002"));
  assert.ok(
    r.standup.some((x) => x.kind === "evidence" && x.id === "TASK-002"),
  );
  assert.throws(
    () =>
      directorDraft(
        {
          questions: [
            { text: "?", goals: ["D9"], intakes: ids, criterion: "AC" },
          ],
          goals: [draft],
          deferred: [],
        },
        ids,
      ),
    /引用/,
  );
  const parsed = directorDraft(
    {
      questions: [
        { text: "?", goals: ["D1"], intakes: ids, criterion: "搜索" },
      ],
      goals: [draft],
      deferred: [],
    },
    ids,
  );
  assert.deepEqual(parsed.links[0].goals, ["D1"]);
  const q = r.issueRows[0].id;
  const updateQ = async (action, p) =>
    act("question", {
      action,
      question: q,
      hash: (await round()).goalHash,
      by: "测试 Owner",
      ...p,
    });
  await assert.rejects(
    act("approveOne", {
      goalKey: "GOAL-001",
      hash: r.goalHash,
      owner: "测试 Owner",
      reason: "测试",
    }),
    /待澄清/,
  );
  await updateQ("scope", {
    goals: ["D1"],
    intakes: [ids[0]],
    criterion: "GSC-01 搜索匹配规则",
  });
  r = await round();
  assert.equal(r.draftRows[1].held.length, 0);
  assert.equal(r.draftRows[0].held.length, 1);
  await act("approveOne", {
    goalKey: "GOAL-001",
    hash: r.goalHash,
    owner: "测试 Owner",
    reason: "沿用原批准记录",
  });
  assert.equal(read("raw/goals/GOAL-001.md"), oldGoal);
  assert.equal((await round()).phase, "clarify");
  assert.equal((await lane("GOAL-001")).phase, "plan");
  const selected = (task, include) =>
    act("carrySelection", { lane: "GOAL-001", task, include });
  await selected("TASK-001", true);
  let l = await lane("GOAL-001");
  const oldHash = l.planHash;
  await selected("TASK-003", true);
  await assert.rejects(
    act("build", { lane: "GOAL-001", hash: oldHash, included: ["TASK-001"] }),
    /新增：TASK-003/,
  );
  assert.equal(calls.length, 0);
  await selected("TASK-003", false);
  l = await lane("GOAL-001");
  await act("build", {
    lane: "GOAL-001",
    hash: l.planHash,
    included: ["TASK-001"],
  });
  await until("GOAL-001", "built");
  await act("test", { lane: "GOAL-001" });
  await until("GOAL-001", "review");
  assert.equal((await round()).phase, "clarify");
  assert.equal((await round()).issueRows[0].status, "open");
  await updateQ("defer", { reason: "先复核已有交付" });
  assert.equal(
    (await round()).intakes.find((i) => i.id === ids[0]).decision,
    "deferred",
  );
  assert.equal((await round()).intakes.length, 2);
  assert.equal((await lane("GOAL-001")).phase, "review");
  const criterion = "输入名称或编码，返回同一个匹配数据集";
  await updateQ("answer", {
    answer: "名称和编码都要支持",
    criteria: [{ goal: "D1", after: criterion }],
  });
  r = await round();
  assert.equal(r.issueRows[0].status, "answered");
  assert.ok(r.intakes.some((i) => i.id === r.issueRows[0].answerRef));
  assert.equal(r.decisionHistory.at(-1).changes[0].before, draft.success);
  await act("approveOne", {
    goalKey: "D1",
    hash: r.goalHash,
    owner: "测试 Owner",
    reason: "确认搜索验收条件",
  });
  assert.ok(read("raw/goals/GOAL-002.md").includes(criterion));
  assert.ok(read("raw/goals/GOAL-002.md").includes(r.issueRows[0].answerRef));
  stop();
  boot();
  l = await until("GOAL-002", "plan");
  assert.equal(l.plan.length, 1);
  assert.equal((await lane("GOAL-001")).phase, "review");
  await act("build", { lane: "GOAL-002", hash: l.planHash, included: ["T1"] });
  await until("GOAL-002", "built");
  await act("test", { lane: "GOAL-002" });
  l = await until("GOAL-002", "review");
  assert.equal(l.guide[0].result, "BLOCKED");
  assert.ok(!l.guide[0].canAccept);
  const gi = "GOAL-001";
  await act("review", { lane: gi, goal: gi, decision: "carry" });
  assert.equal((await round()).outcomes[gi], "carry");
  r = await round();
  await act("retroAction", {
    hash: r.retroHash,
    action: "交接时附上字段前后值",
    owner: "测试 Agent",
    trigger: "交接",
    check: "核对 edit-audit.json",
  });
  n = 3;
  await act("open");
  r = await round();
  assert.ok(r.followUp);
  assert.equal(r.followUp.from, 2);
  assert.equal(r.followUp.result, null);
  assert.ok(r.tasks.includes("TASK-005")); // original backlog used TASK-004
  await assert.rejects(
    act("verifyRetro", {
      hash: r.followHash,
      result: "applied",
      observation: "尚未到交接",
      by: "测试",
      evidence: "raw/attachments/edit-audit.json",
    }),
    /时机/,
  );
  const prior = read("wiki/handoffs/HND-001.json");
  const handoff = JSON.parse(prior);
  handoff.handoff_id = "HND-002";
  handoff.timestamp = new Date(Date.now() + 1000).toISOString();
  put("wiki/handoffs/HND-002.json", handoff);
  r = await round();
  assert.equal(r.followDue, true);
  await assert.rejects(
    act("verifyRetro", {
      hash: r.followHash,
      result: "applied",
      observation: "已看",
      by: "测试 Agent",
      evidence: "missing.json",
    }),
    /证据/,
  );
  await act("verifyRetro", {
    hash: r.followHash,
    result: "applied",
    observation: "已核对 A 到 B",
    by: "测试 Agent",
    evidence: "raw/attachments/edit-audit.json",
  });
  assert.equal((await round()).followUp.result.value, "applied");
  assert.equal((await round()).followDue, false);
  console.log(
    "PASS " +
      process.version +
      " · legacy question scope, independent Goal lifecycle, stale carry approval, live dependency and evidence needs, decision provenance, carry and Retro evidence",
  );
} finally {
  stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
