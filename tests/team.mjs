import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { activate } from "../backend/index.mjs";
import { choices } from "../backend/team.mjs";

const base = fileURLToPath(new URL("../", import.meta.url));
const roles = [
  "product_agent",
  "architect_agent",
  "developer_agent",
  "database_agent",
  "test_agent",
  "ops_agent",
];
const descriptions = [
  [
    "A",
    "表单内查看",
    "设备管理员在详情中核对每次修改",
    "仅设备详情页",
    "实现快，跨设备追查需要逐个查看",
    "编辑设备后，详情中能看到字段前后值",
  ],
  [
    "B",
    "集中查询审计",
    "审计员可以按设备与操作人筛选",
    "设备页及统一审计列表",
    "需要设计审计索引和查询权限",
    "按操作人筛选时，仅返回该人操作过的设备",
  ],
  [
    "C",
    "订阅异常变更",
    "值班员能订阅异常设备变更",
    "设备变更事件及消息订阅",
    "需要维护告警规则与去重",
    "异常变更触发一次告警，重放事件不重复通知",
  ],
];
function optionsFor(packet, reports) {
  const options = descriptions.map(
    ([id, title, outcome, scope, tradeoff, verify], i) => ({
      id,
      title,
      outcome,
      scope,
      tradeoff,
      verify,
      roles: [reports[i % reports.length].role],
    }),
  );
  return {
    goal: {
      title: "设备新增与编辑审计",
      outcome: "追溯设备操作",
      scope: "设备管理",
      constraints: "保留原有权限",
      success: "可复核操作人和字段值",
    },
    options,
    recommended: "B",
    reason: "集中筛选支持审计员的跨设备复核。",
    revisionNote: packet.feedback || "首次分析",
  };
}
function jobPayload(prompt) {
  const line = prompt
    .split("\n")
    .findLast((s) => s.startsWith("{") || s.startsWith("[{"));
  return JSON.parse(line);
}

// Only native thread I/O is simulated. The fixture uses real RPC handlers, scheduler,
// transaction journal, project reader and ANS Work Graph tooling in a temporary project.
export function fixture(harness, faults = {}, number = 1) {
  const temp = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ans-team-")),
  );
  const root = path.join(temp, "设备审计");
  const handlers = new Map(),
    threads = new Map(),
    calls = [],
    requests = new Map();
  let stop;
  function put(ref, content) {
    const p = path.join(root, ref);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(
      p,
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  const read = (ref) => fs.readFileSync(path.join(root, ref), "utf8");
  for (const dir of [".ai/tools", "raw/goals", "wiki/workitems"])
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const tool of ["agent_handoff", "evidence", "work_graph"]) {
    const name = ".ai/tools/" + tool + ".py";
    fs.copyFileSync(path.join(harness, name), path.join(root, name));
  }
  put("schema/collaboration/registry.json", {
    roles: Object.fromEntries(roles.map((role) => [role, { enabled: true }])),
  });
  const host = {
    async start(project, job, parent) {
      assert.equal(project, root);
      if (requests.has(job.requestId)) return requests.get(job.requestId);
      const id = "fixture-" + (threads.size + 1);
      const record = { ...job, id, parent, turns: [], polls: 0 };
      requests.set(job.requestId, id);
      threads.set(id, record);
      calls.push(record);
      if (!job.kind) await host.send(root, id, job.prompt);
      return id;
    },
    async send(_project, id, text) {
      const turns = threads.get(id).turns,
        n = turns.length + 1;
      turns.push({
        turnNumber: n,
        status: "completed",
        messages: [
          { id: n + "u", role: "user", text },
          { id: n + "a", role: "agent", text: "已记录本轮诉求。" },
        ],
      });
    },
    async messages(_project, id, first, last) {
      const turns = threads.get(id).turns;
      return {
        threadId: id,
        totalTurns: turns.length,
        turns: turns.filter(
          (t) => t.turnNumber >= first && t.turnNumber <= last,
        ),
      };
    },
    async result(_project, id) {
      const job = threads.get(id);
      if (job.polls++ === 0 && faults.delayed)
        return { status: "running", result: { availability: "pending" } };
      let output;
      if (job.kind === "triage") {
        output = {
          signals: ["business_rule", "api_contract"],
          summary: "分诊按需唤醒产品与架构",
          selectedRoles: ["product_agent", "architect_agent"],
          skipped: {
            developer_agent: "首轮先定范围与边界",
            database_agent: "暂不涉及表结构",
            test_agent: "待方案确定后介入",
            ops_agent: "无发布变更",
          },
          directResult: null,
        };
      } else if (job.kind === "adviser") {
        output = {
          finding: job.title + "影响设备审计",
          advice: "保留设备及操作人编号",
          check: "能对照变更记录验证字段变化",
        };
        if (faults.report) {
          faults.report = false;
          delete output.check;
        }
      } else if (job.kind === "synthesis") {
        const { packet, reports } = jobPayload(job.prompt);
        assert.ok(
          reports.every(
            (r) => r.finding && r.advice && r.check && threads.has(r.thread),
          ),
          "director must receive real reports with thread IDs",
        );
        output = optionsFor(packet, reports);
        if (faults.director) {
          faults.director = false;
          output.options[1] = output.options[0];
        }
      } else if (job.kind === "pm") {
        const [g] = jobPayload(job.prompt);
        output = {
          stories: [
            {
              key: "S1",
              goal: g.id,
              title: "审计员核对设备变更",
              area: "设备管理",
              ac: g.goal.success,
              positive: "可核对字段前值",
              negative: "拒绝无权查询",
              surface: "设备审计页",
            },
          ],
        };
      } else if (job.kind === "architect") {
        output = {
          tasks: ["developer_agent", "database_agent", "test_agent"].map(
            (role, i) => ({
              key: "T" + i,
              story: "S1",
              role,
              title: "设备审计 " + role,
              work: "按方案完成" + role + "交付",
              method: "运行设备审计用例",
              handoff: "提交可验证记录",
              priority: "P1",
              evidence: ["raw/attachments/audit-" + i + ".txt"],
              depends: i ? ["T" + (i - 1)] : [],
            }),
          ),
        };
      } else {
        throw Error("unexpected thread kind " + job.kind);
      }
      return {
        status: "completed",
        result: { availability: "available", text: JSON.stringify(output) },
      };
    },
  };
  function boot() {
    stop?.();
    stop = activate(
      {
        extensionDir: base,
        dataDir: path.join(temp, "host"),
        readSettings: async () => ({ projectDir: root }),
        handle: (method, fn) => handlers.set(method, fn),
      },
      async () => [],
      host,
    );
  }
  async function rpc(method, params = {}) {
    const value = await handlers.get(method)(params);
    assert.deepEqual(
      value,
      JSON.parse(JSON.stringify(value)),
      method + " must be valid Host IPC",
    );
    return value;
  }
  const act = (op, p = {}) =>
    rpc("roundAction", { number, expectedRoot: root, op, ...p });
  const state = async () => (await rpc("read", { number })).round;
  const tick = () => rpc("roundTick", { number, expectedRoot: root });
  async function until(condition) {
    for (let i = 0; i < 55; i++) {
      const r = await state();
      if (condition(r)) return r;
      await tick();
    }
    const r = await state();
    assert.fail(
      "did not reach expected state: " +
        JSON.stringify({
          phase: r.phase,
          team: r.team?.phase,
          jobs: r.jobs.map((j) => [j.kind, j.status, j.error]),
          lanes: r.lanes.map((l) => [l.phase, l.jobs]),
        }),
    );
  }
  const close = () => {
    stop();
    fs.rmSync(temp, { recursive: true, force: true });
  };
  boot();
  return {
    root,
    put,
    read,
    rpc,
    act,
    state,
    tick,
    until,
    boot,
    close,
    host,
    calls,
  };
}

async function checkTeam(harness) {
  const f = fixture(harness, { report: true, director: true, delayed: true });
  try {
    await f.act("open");
    assert.equal(f.calls.length, 0);
    const request = { text: "新增与编辑设备都要留下审计", token: "original" };
    await Promise.all([
      f.act("teamRequest", request),
      f.act("teamRequest", request),
    ]);
    await assert.rejects(
      f.act("teamRequest", { ...request, text: "另一项需求" }),
    );
    let r = await f.state();
    assert.equal(r.intakes.filter((i) => i.text === request.text).length, 1);
    assert.equal(r.team.members.length, 6);
    await f.until(
      (s) =>
        s.team.members.filter((m) => m.status === "done").length === 5 &&
        s.team.members.some((m) => m.status === "error"),
    );
    r = await f.state();
    assert.equal(f.calls.filter((j) => j.kind === "synthesis").length, 0);
    const allRoles = r.team.members.map((m) => m.role).sort();
    assert.deepEqual(allRoles, [...roles].sort());
    const main = r.main;
    assert.ok(
      main,
      "first direct request must establish the iteration main thread",
    );
    assert.ok(
      f.calls
        .filter((j) => j.kind === "adviser")
        .every((j) => j.parent === main),
    );
    const bad = r.team.members.find((m) => m.status === "error");
    await f.act("teamRetry", { key: bad.key });
    f.boot();
    r = await f.until((s) => s.team.director?.status === "error");
    assert.equal(
      r.team.result,
      null,
      "invalid director alternatives must not be exposed",
    );
    assert.equal(f.calls.filter((j) => j.kind === "adviser").length, 7);
    await f.act("teamRetry", { key: r.team.director.key });
    r = await f.until((s) => s.team.phase === "choice");
    assert.equal(r.team.result.recommended, "B");
    assert.equal(r.team.result.options.length, 3);
    assert.ok(r.team.result.reason);
    assert.ok(r.team.members.every((m) => m.report && m.thread));
    assert.equal(f.calls.filter((j) => j.kind === "pm").length, 0);
    const initial = r.team,
      [first] = initial.result.options;
    const invalid = structuredClone(initial.result);
    invalid.options[0].roles = ["missing-role"];
    assert.throws(() => choices(JSON.stringify(invalid), roles));
    // Known skipped ANS role cited alongside participating roles is normalized instead of failing synthesis
    const subset = ["product_agent", "architect_agent"];
    const extraKnown = structuredClone(initial.result);
    extraKnown.options[0].roles = ["product_agent", "ops_agent", "director"];
    extraKnown.options[1].roles = ["architect_agent"];
    extraKnown.options[2].roles = ["product_agent", "architect_agent"];
    const normalized = choices(JSON.stringify(extraKnown), subset);
    assert.deepEqual(normalized.options[0].roles, ["product_agent"]);
    // Zero overlap with participating roles must still be rejected
    const noOverlap = structuredClone(extraKnown);
    noOverlap.options[0].roles = ["ops_agent"];
    assert.throws(() => choices(JSON.stringify(noOverlap), subset));
    await assert.rejects(
      f.act("teamPick", { option: "X", hash: initial.hash }),
    );
    const revise = {
      option: first.id,
      hash: initial.hash,
      text: "详情中还要显示申请单号",
      token: "first-feedback",
    };
    await Promise.all([
      f.act("teamRevise", revise),
      f.act("teamRevise", revise),
    ]);
    await assert.rejects(
      f.act("teamPick", { option: first.id, hash: initial.hash }),
    );
    r = await f.until(
      (s) => s.team.phase === "choice" && s.team.revision > initial.revision,
    );
    assert.match(r.team.result.revisionNote, /申请单号/);
    const based = jobPayload(
      f.calls.filter((j) => j.kind === "synthesis").at(-1).prompt,
    ).packet;
    assert.equal(based.base.id, first.id);
    assert.equal(based.request, request.text);
    const second = r.team;
    await f.act("teamRevise", {
      hash: second.hash,
      text: "我更希望审计员每天核对异常变更",
      token: "custom",
    });
    await assert.rejects(
      f.act("teamRevise", {
        hash: second.hash,
        option: "A",
        text: "重复旧修改",
        token: "stale",
      }),
    );
    r = await f.until(
      (s) => s.team.phase === "choice" && s.team.revision > second.revision,
    );
    const custom = jobPayload(
      f.calls.filter((j) => j.kind === "synthesis").at(-1).prompt,
    ).packet;
    assert.ok(!custom.base);
    assert.match(custom.feedback, /每天核对/);
    assert.ok(custom.intakes.some((i) => i.text === revise.text));
    assert.equal(fs.readdirSync(path.join(f.root, "raw/goals")).length, 0);
    const selection = {
      hash: r.team.hash,
      option: "C",
      owner: "设备审计负责人",
    };
    const selected = r.team.result.options.find(
      (o) => o.id === selection.option,
    );
    const { goal } = await f.act("teamPick", selection);
    assert.ok(goal);
    assert.equal((await f.act("teamPick", selection)).goal, goal);
    await assert.rejects(f.act("teamPick", { ...selection, option: "A" }));
    f.boot();
    r = await f.until((s) =>
      s.lanes.some((l) => l.id === goal && l.phase === "plan"),
    );
    assert.equal(r.team.selected.option, "C");
    assert.equal(r.team.selected.by, selection.owner);
    assert.equal(r.lanes.length, 1);
    assert.equal(r.lanes[0].plan.length, 3);
    assert.equal(f.calls.filter((j) => j.kind === "pm").length, 1);
    assert.equal(f.calls.filter((j) => j.kind === "architect").length, 1);
    assert.ok(!f.calls.some((j) => ["build", "test"].includes(j.kind)));
    assert.deepEqual(fs.readdirSync(path.join(f.root, "wiki/workitems")), []);
    const md = f.read("raw/goals/" + goal + ".md");
    for (const field of [selected.outcome, selected.verify, selection.owner])
      assert.ok(md.includes(field), field);
    assert.ok(r.intakes.every((i) => i.decision.includes(goal)));
  } finally {
    f.close();
  }
}

async function checkChat(harness) {
  const f = fixture(harness);
  try {
    await f.act("open");
    const { thread } = await f.act("chat");
    const ask = { token: "chat-entry", text: "设备新增需要审计" };
    await f.act("say", ask);
    await f.act("teamRequest", { ...ask, chatToken: ask.token });
    let r = await f.until((s) => s.team.phase === "choice");
    assert.equal(r.intakes.filter((i) => i.text === ask.text).length, 1);
    assert.equal(r.intakes[0].thread, thread);
    await f.host.send(f.root, thread, "刚刚改变主意了，暂缓设备新增。");
    await assert.rejects(f.act("teamPick", { hash: r.team.hash, option: "A" }));
    r = await f.state();
    assert.equal(r.lanes.length, 0);
    assert.ok(!f.calls.some((j) => j.kind === "pm"));
    const oldHash = r.team.hash;
    const sourceIds = r.intakes.map((i) => i.id);
    const refresh = {
      reanalyze: true,
      hash: oldHash,
      token: "refresh-current-sources",
    };
    await f.act("teamRequest", refresh);
    await f.act("teamRequest", refresh);
    r = await f.until(
      (s) => s.team.phase === "choice" && s.team.hash !== oldHash,
    );
    assert.deepEqual(
      r.intakes.map((i) => i.id),
      sourceIds,
    );
    const packet = jobPayload(
      f.calls.filter((j) => j.kind === "synthesis").at(-1).prompt,
    ).packet;
    assert.ok(packet.intakes.some((i) => i.text.includes("暂缓设备新增")));
    await assert.rejects(f.act("teamPick", { hash: oldHash, option: "A" }));
  } finally {
    f.close();
  }
}

async function checkSyncedIntake(harness) {
  const f = fixture(harness);
  try {
    await f.act("open");
    const { thread } = await f.act("chat");
    const message = "查看设备编辑前后的值。";
    await f.host.send(f.root, thread, message);
    await f.host.send(f.root, thread, "后续再讨论设备导入。");
    await f.act("sync");
    const [source, later] = (await f.state()).intakes;
    assert.equal(source.text, message);
    assert.equal(source.thread, thread);
    await f.act("disposition", { id: later.id, value: "deferred" });
    await assert.rejects(
      f.act("teamRequest", { intakeId: later.id, token: "deferred" }),
    );
    await assert.rejects(
      f.act("teamRequest", { intakeId: "I:7:1:ghost", token: "unknown" }),
    );
    await assert.rejects(
      f.act("teamRequest", {
        intakeId: source.id,
        text: "另一项诉求",
        token: "bad-text",
      }),
    );
    const submit = { intakeId: source.id, token: "synced-origin" };
    await Promise.all([
      f.act("teamRequest", submit),
      f.act("teamRequest", submit),
    ]);
    // A page reload generates a new request token but the synced message is still the same Intake.
    f.boot();
    await f.act("teamRequest", { ...submit, token: "after-page-reload" });
    let r = await f.until((s) => s.team.phase === "choice");
    assert.equal(r.team.request, message);
    assert.deepEqual(
      r.intakes.map((i) => i.id),
      [source.id, later.id],
    );
    const packet = jobPayload(
      f.calls.find((j) => j.kind === "synthesis").prompt,
    ).packet;
    assert.deepEqual(packet.sources, [source.id]);
    assert.deepEqual(packet.intakes, [{ id: source.id, text: source.text }]);
    const hash = r.team.hash;
    await f.act("teamRequest", { ...submit, token: "open-ready-analysis" });
    assert.equal((await f.state()).team.hash, hash);
    assert.equal(f.calls.filter((j) => j.kind === "adviser").length, 6);
    const { goal } = await f.act("teamPick", {
      hash,
      option: "B",
      owner: "审计经理",
    });
    r = await f.state();
    assert.deepEqual(r.intakes.find((i) => i.id === source.id).decision, [
      goal,
    ]);
    assert.equal(r.intakes.find((i) => i.id === later.id).decision, "deferred");
    assert.ok(f.read("raw/goals/" + goal + ".md").includes(source.id));
    await assert.rejects(
      f.act("teamRequest", { ...submit, token: "approved-intake" }),
    );
  } finally {
    f.close();
  }
}

async function checkExistingDraft(harness) {
  const f = fixture(harness);
  try {
    await f.act("open");
    await f.act("chat");
    await f.act("say", { text: "设备编辑需要保留前值", token: "draft" });
    await f.act("say", { text: "查看备件库存", token: "another" });
    let r = await f.state();
    const [audit, stock] = r.intakes;
    const draft = {
      title: "设备编辑审计",
      outcome: audit.text,
      scope: "现有设备详情页",
      constraints: "沿用最小查询权限",
      success: "审计记录必须能核对原值",
      intakes: [audit.id],
    };
    const unrelated = {
      ...draft,
      title: "备件库存查询",
      outcome: stock.text,
      intakes: [stock.id],
    };
    const ref = "wiki/iterations/ITER-1.json";
    f.put(ref, {
      ...JSON.parse(f.read(ref)),
      phase: "goals",
      director: { goals: [draft, unrelated], questions: [], deferred: [] },
    });
    await f.act("teamRequest", { intakeId: audit.id, token: "draft-source" });
    assert.equal((await f.state()).team.goalKey, "D1");
    await f.act("teamRequest", { goalKey: "D1", token: "legacy-draft" });
    r = await f.until((s) => s.team.phase === "choice");
    assert.equal(r.team.revision, 1);
    const p = jobPayload(
      f.calls.find((j) => j.kind === "synthesis").prompt,
    ).packet;
    assert.ok(p.intakes.some((i) => i.id === audit.id));
    assert.ok(!p.intakes.some((i) => i.id === stock.id));
    assert.equal(p.originalDraft.constraints, draft.constraints);
    assert.equal(
      r.intakes.length,
      2,
      "analysing a draft without new user text must not create an Intake",
    );
    const { goal } = await f.act("teamPick", {
      option: "A",
      hash: r.team.hash,
      owner: "审核人",
    });
    r = await f.until((s) =>
      s.lanes.some((l) => l.id === goal && l.phase === "plan"),
    );
    assert.equal(r.draftRows.find((g) => g.key === "D2").approved, "");
    assert.equal(r.intakes.find((i) => i.id === stock.id).decision, "open");
    assert.ok(f.read("raw/goals/" + goal + ".md").includes(draft.success));
  } finally {
    f.close();
  }
}

async function checkApprovedCarry(harness) {
  const seed = JSON.parse(fs.readFileSync(path.join(base, "assets/equipment.json"), "utf8"));
  const ref = "raw/goals/GOAL-001.md";
  const original = seed[ref].replace("## Sprint", "### GSC-02\n历史审计不可删除。\n\n## Sprint");
  for (const withTeam of [false, true]) {
    const f = fixture(harness, {}, 2);
    try {
      for (const [file, data] of Object.entries(seed)) f.put(file, file === ref ? original : data);
      await f.act("open");
      const pathRef = "wiki/iterations/ITER-2.json";
      const round = JSON.parse(f.read(pathRef));
      assert.ok(round.carried.length);
      const draft = { key: "D2", existingGoal: "GOAL-001", intakes: [], title: "设备审计", outcome: "核对设备编辑", scope: "本轮实施",
        success: "编辑记录可追查", constraints: "遵守既有权限" };
      f.put(pathRef, { ...round, phase: "goals", director: { goals: [draft], questions: [], deferred: [] } });
      let r = await f.state();
      if (!withTeam) {
        await f.act("approveOne", { goalKey: draft.key, hash: r.goalHash, owner: "审核人", reason: "沿用结转任务" });
        assert.equal((await f.state()).lanes[0].phase, "plan");
        assert.ok(!f.calls.some(j => j.kind === "pm"));
        continue;
      }
      const result = f.host.result;
      let wait = true, conflict = true;
      f.host.result = async (root, id) => {
        const j = f.calls.find(job => job.id === id);
        if (wait && j.kind === "adviser") {
          wait = false;
          return { status: "waiting", pendingQuestions: [{ questions: [{question:"请核对审计保留期"}] }], result: { availability: "pending" } };
        }
        if (conflict && j.kind === "pm") {
          conflict = false;
          return { status: "completed", result: { availability: "available", text: JSON.stringify({changeRequired:"删除历史审计与 GSC-02 冲突"}) } };
        }
        return result(root, id);
      };
      await f.act("teamRequest", { goalKey: draft.key, token: "team-carry" });
      r = await f.until(s => s.team.members.some(m => m.waitingFor === "请核对审计保留期"));
      const waiting = r.team.members.find(m => m.waitingFor);
      assert.ok(Date.parse(waiting.queuedAt) && waiting.checkedAt > 0 && waiting.thread);
      r = await f.until(s => s.team.phase === "choice");
      assert.equal(r.team.contractRef, ref);
      assert.ok(!r.team.members.find(m => m.thread === waiting.thread).waitingFor);
      assert.equal(f.calls.filter(j => j.kind === "adviser").length, 6);
      assert.ok(r.team.director.queuedAt && r.team.director.checkedAt);
      const contract = jobPayload(f.calls.find(j=>j.kind==="adviser").prompt).approvedContract;
      assert.equal(contract.markdown, original);
      assert.equal(contract.ref, ref);
      assert.match(contract.rule, /变更审批/);
      assert.ok(f.calls.filter(j => j.kind === "adviser").every(j => jobPayload(j.prompt).approvedContract.sha256 === contract.sha256));
      assert.deepEqual(jobPayload(f.calls.find(j=>j.kind==="synthesis").prompt).packet.approvedContract, contract);
      f.put(ref, original.replace("历史审计不可删除。", "历史审计至少保留五年。"));
      await assert.rejects(f.act("teamPick", {option:"A",hash:r.team.hash,owner:"审核人"}), /重新分析/);
      assert.ok(!f.calls.some(j => j.kind === "pm"));
      f.put(ref, original);
      await f.act("teamPick", { option: "A", hash: r.team.hash, owner: "审核人" });
      r = await f.until(s => s.lanes[0]?.jobs.some(j => j.kind === "pm" && j.status === "error"));
      const failed = r.lanes[0].jobs.find(j => j.status === "error");
      assert.match(failed.error, /变更审批.*GSC-02/);
      assert.ok(!f.calls.some(j => j.kind === "architect"));
      await f.act("retry", {lane:"GOAL-001", key:failed.key});
      r = await f.until(s => s.lanes[0]?.phase === "plan");
      const pm = jobPayload(f.calls.find(j => j.kind === "pm").prompt)[0];
      assert.equal(pm.iterationPlan.choice.id, "A");
      assert.deepEqual(pm.iterationPlan.approvedContract, contract);
      assert.deepEqual(jobPayload(f.calls.find(j=>j.kind==="architect").prompt).iterationPlan, pm.iterationPlan);
      assert.ok(r.lanes[0].plan.length && !f.calls.some(j => ["build", "test"].includes(j.kind)));
      assert.equal(f.read(ref), original);
    } finally {
      f.close();
    }
  }
}

async function checkPendingRevision(harness) {
  const f = fixture(harness);
  try {
    f.put("schema/collaboration/registry.json", {
      roles: Object.fromEntries(
        roles.map((role) => [role, { enabled: role !== "ops_agent" }]),
      ),
    });
    await f.act("open");
    await f.act("teamRequest", { text: "编辑设备时留痕", token: "initial" });
    const original = await f.until(
      (r) => r.team.director?.status === "running",
    );
    await f.act("teamRequest", { text: "只让审计员查看", token: "acl" });
    await f.act("teamRequest", {
      text: "设备详情也需要按时间筛选",
      token: "time",
    });
    let r = await f.state();
    assert.equal(r.team.result, null);
    assert.ok(r.team.pending);
    await assert.rejects(
      f.act("teamPick", { hash: original.team.hash, option: "A" }),
    );
    f.boot();
    r = await f.until(
      (s) =>
        s.team.phase === "choice" && s.team.revision > original.team.revision,
    );
    const last = jobPayload(
      f.calls.filter((j) => j.kind === "synthesis").at(-1).prompt,
    );
    assert.ok(!last.reports.some((row) => row.role === "ops_agent"));
    assert.equal(last.reports.length, 5);
    assert.ok(last.packet.feedback.includes("只让审计员查看"));
    assert.ok(last.packet.feedback.includes("按时间筛选"));
    assert.equal(new Set(last.packet.sources).size, 3);
    assert.equal(r.intakes.length, 3);
    assert.equal(r.lanes.length, 0);
  } finally {
    f.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const harness = process.argv[2];
  if (!harness) throw Error("Usage: node tests/team.mjs /path/to/ANS-project");
  await test("direct intake, role retry, three alternatives, feedback, custom plan, manual selection, automatic decomposition and build gate", () =>
    checkTeam(harness));
  await test("main thread messages stay unique and invalidate outdated alternatives", () =>
    checkChat(harness));
  await test("already synced native Intake retains its original ID and text across retries and selection", () =>
    checkSyncedIntake(harness));
  await test("in-flight director superseded by two intakes survives restart and respects enabled roles", () =>
    checkPendingRevision(harness));
  await test("approved carried Goal keeps canonical contract, shows native question, and selected option drives PM and architecture", () =>
    checkApprovedCarry(harness));
  await test("existing Goal preserves confirmed criteria and unrelated Goal scope", () =>
    checkExistingDraft(harness));
}
