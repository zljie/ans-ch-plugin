import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { activate } from "../backend/index.mjs";
import {
  replySuggestions,
  nextAction,
  guidanceInstruction,
  statusAt,
} from "../backend/replies.mjs";

const base = fileURLToPath(new URL("../", import.meta.url)),
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ans-replies-"))),
  root = path.join(tmp, "工程's data");
const put = (ref, o) => {
  const f = path.join(root, ref);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof o === "string" ? o : JSON.stringify(o));
};
const get = (ref) => JSON.parse(fs.readFileSync(path.join(root, ref), "utf8"));
for (const [f, s] of Object.entries(
  JSON.parse(fs.readFileSync(path.join(base, "assets/equipment.json"))),
))
  put(f, s);
for (const t of ["work_graph", "agent_handoff", "evidence"])
  put(
    ".ai/tools/" + t + ".py",
    fs.readFileSync(path.join(process.argv[2], ".ai/tools", t + ".py"), "utf8"),
  );
const roundRef = "wiki/iterations/ITER-2.json",
  intakeRef = "intake/active/ITER-2-conversation.json";
const message =
  "在列表里查找数据集时，按数据集名称搜索就够了，还是也需要支持按数据集编码搜索？";
const relay = "[ANS 导演 request-director] 请向用户逐项澄清：\n" + message;
const make = (n, u, a = "", service = false) => ({
  turnNumber: n,
  turnId: "turn-" + n,
  status: "completed",
  messages: [
    {
      key: "I:2:" + n + ":u" + n,
      id: "u" + n,
      role: "user",
      text: u,
      thread: "main-2",
      service,
    },
    ...(a
      ? [
          {
            key: "I:2:" + n + ":a" + n,
            id: "a" + n,
            role: "agent",
            text: a,
            thread: "main-2",
            service: false,
          },
        ]
      : []),
  ],
});
const turns = [
  make(1, "主会话引导", "欢迎", true),
  make(2, "新增数据集的展示列表和配置页"),
  make(3, "列表页增加排序和搜索能力"),
  make(4, "上次规划", "能否编辑配置？", true),
  make(5, "界面上配置"),
  make(
    6,
    relay,
    "在列表里查找数据集时，按名称搜索就够了，还是也需要支持按数据集编码搜索？",
    true,
  ),
  make(
    7,
    "按名称就够了",
    "已记入本轮 Intake，数据集列表只需支持按名称搜索。\n\n排序方面，你希望用户可以按哪些字段排序，例如数据集名称、最后更新时间，还是两者都需要？",
  ),
  make(
    8,
    "两者都需要",
    "首次打开列表时，你希望默认按哪种顺序展示：最近更新的排在前面，还是按名称升序排列？",
  ),
  make(9, "是的，按照更新时间排序。", "已记录。"),
  make(10, "现在是什么状态了", "回面板核对。"),
];
const draft = {
  title: "在列表中找到数据集，并在页面配置",
  outcome: "搜索结果定位到目标数据集",
  scope: "数据集列表和配置",
  success: "能搜索数据集、切换排序并保存配置。",
  constraints: "保护编辑权限",
  existingGoal: "",
  intakes: [2, 3, 5].map((n) => "I:2:" + n + ":u" + n),
};
const other = {
  ...draft,
  title: "企业本体与宽表映射",
  outcome: "按版本核对企业本体",
  scope: "映射验证",
  success: "可追溯",
  existingGoal: "GOAL-001",
  intakes: [],
};
const round = {
  schema: "ans-iteration/v2",
  number: 2,
  from: 1,
  phase: "clarify",
  created: "2026-11-29T00:00:00Z",
  goals: ["GOAL-001"],
  tasks: [],
  selectedCarry: [],
  carried: [],
  inherited: [],
  outcomes: {},
  decisions: {},
  work: {},
  jobs: {
    d: {
      key: "d",
      requestId: "request-director",
      kind: "director",
      title: "导演",
      task: "",
      prompt: "setup",
      status: "done",
      thread: "director",
    },
  },
  current: "d",
  relays: [{ state: "sent", text: relay }],
  director: { questions: [message], goals: [draft, other], deferred: [] },
  snapshot: draft.intakes,
  main: { thread: "main-2", prompt: "主会话引导" },
};
const transcript = { turns, total: turns.length };
let starts = 0,
  sends = 0,
  live = structuredClone(turns),
  offline = false;
const host = {
  async messages(_r, id, from, to) {
    if (offline) throw Error("测试：暂时无法读到主会话");
    return {
      threadId: id,
      totalTurns: live.length,
      turns: live
        .filter((t) => t.turnNumber >= from && t.turnNumber <= to)
        .map((t) => ({
          ...t,
          messages: t.messages.map(({ id, role, text }) => ({
            id,
            role,
            text,
          })),
        })),
    };
  },
  async start() {
    starts++;
    throw Error("测试中禁止派工");
  },
  async send(_r, _id, msg) {
    sends++;
    live.push(make(live.length + 1, msg, "已记录。"));
  },
};
const handlers = new Map();
const stop = activate(
  {
    dataDir: path.join(tmp, "data"),
    extensionDir: base,
    readSettings: async () => ({ projectDir: root }),
    handle: (k, h) => handlers.set(k, h),
  },
  async () => [],
  host,
);
const rpc = async (m, p) => {
  const out = await handlers.get(m)(p);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, "IPC " + m);
  return out;
};
const act = (op, p = {}) =>
  rpc("roundAction", { op, number: 2, expectedRoot: root, ...p });
const view = async () => (await rpc("read", { number: 2 })).round;
const request = (v) => ({
  hash: v.goalHash,
  question: v.issueRows[0].id,
  token: v.replySuggestions[0].token,
  mode: "answer",
});
try {
  put(roundRef, round);
  put(intakeRef, { turns: turns.slice(0, 6), total: 6 });
  assert.equal((await view()).replySuggestions.length, 0);
  const initial = fs.readFileSync(path.join(root, roundRef));
  await act("sync");
  let v = await view(),
    p = v.replySuggestions[0];
  assert.equal(p.mode, "ready");
  assert.equal(p.turn, 7);
  assert.deepEqual(p.goals, ["D1"]);
  assert.deepEqual(
    p.related.map((r) => r.turn),
    [8, 9],
  );
  assert.match(p.clause, /仅要求.*名称搜索/);
  assert.ok(!p.clause.includes("编码"));
  assert.equal(p.answer, "按名称就够了");
  const negated = structuredClone(transcript);
  negated.turns[6].messages[0].text = "不能只按名称搜索";
  const negative = replySuggestions(round, negated)[0];
  assert.equal(negative.answer, "不能只按名称搜索");
  assert.ok(negative.clause.includes("不能只按名称搜索"));
  assert.ok(!negative.clause.includes("验收时仅要求"));
  const team = { phase: "analysis", members: [{ key: "d" }] };
  assert.equal(nextAction({ ...round, team }, [p]).code, "teamWorking");
  assert.equal(nextAction({ ...round, team, jobs: { d: { status: "dispatch-error" } } }, []).code, "teamRetry");
  assert.equal(nextAction({ ...round, team: { phase: "choice" } }, [p]).code, "teamClarify");
  assert.equal(nextAction({ ...round, director: { ...round.director, questions: [] }, team: { phase: "choice" } }, []).code, "teamChoice");
  assert.equal(nextAction({ ...round, team: { phase: "choice", pending: {} } }, [p]).code, "teamRevision");
  assert.equal(nextAction(round, [p]).code, "confirmReply");
  assert.deepEqual(statusAt(root, 2).nextAction, v.nextAction);
  assert.ok(initial.equals(fs.readFileSync(path.join(root, roundRef))));
  const cmd = guidanceInstruction(base, root, 2).split("\n").at(-1);
  assert.deepEqual(
    JSON.parse(execFileSync("/bin/sh", ["-c", cmd], { encoding: "utf8" }))
      .nextAction,
    v.nextAction,
  );
  const token = request(v);
  const prior = live;
  live = [...turns.slice(0, 7), make(8, "我收回刚才的回答，先不决定。", "已记录。")];
  put(intakeRef, { turns: live.slice(0, 7), total: 7 });
  await assert.rejects(act("applyReply", token), /答复已变化/);
  assert.equal((await view()).replySuggestions.length, 0);
  assert.equal((await view()).issueRows[0].status, "open");
  const renewed = [...live, make(9, "重新问我", message), make(10, "两种搜索都需要")];
  const replacement = replySuggestions(round, { turns: renewed, total: renewed.length })[0];
  assert.equal(replacement.turn, 10);
  assert.equal(replacement.mode, "ready");
  live = prior;
  put(intakeRef, transcript);
  offline = true;
  await assert.rejects(act("applyReply", token), /无法读到/);
  offline = false;
  live.push(make(11, "更正：需要按编码搜索", "收到。"));
  await assert.rejects(act("applyReply", token), /答复已变化/);
  v = await view();
  assert.equal(v.replySuggestions[0].mode, "choice");
  assert.equal(v.replySuggestions[0].evidence.length, 2);
  assert.equal(v.issueRows[0].status, "open");
  await assert.rejects(act("applyReply", request(v)), /调整/);
  live.pop();
  put(intakeRef, transcript);
  v = await view();
  await act("applyReply", request(v));
  let done = await view();
  assert.equal(done.phase, "goals");
  assert.equal(done.nextAction.code, "reviewGoal");
  assert.equal(done.replySuggestions.length, 0);
  assert.equal(done.issueRows[0].answerRef, p.source);
  assert.equal(done.decisionHistory.length, 1);
  assert.equal(done.draftRows[0].success, p.criteria[0].after);
  assert.equal(done.draftRows[1].success, other.success);
  assert.equal(done.draftRows[0].clarifications.length, 1);
  assert.ok(!done.draftRows[0].intakes.includes("I:2:8:u8"));
  const saved = fs.readFileSync(path.join(root, roundRef));
  await act("applyReply", token);
  await act("sync");
  assert.ok(saved.equals(fs.readFileSync(path.join(root, roundRef))));
  assert.equal(starts, 0);
  assert.equal(sends, 0);
  const ambiguous = structuredClone(round);
  ambiguous.director.goals[1] = {
    ...draft,
    title: "另一数据集列表方案",
    intakes: [...draft.intakes],
  };
  assert.equal(replySuggestions(ambiguous, transcript)[0].mode, "choice");
  const wrong = structuredClone(transcript);
  wrong.turns[5].messages[1].text = "排序是按名称还是按修改时间？";
  assert.equal(replySuggestions(round, wrong).length, 0);
  put(roundRef, round);
  put(intakeRef, transcript);
  v = await view();
  await act("applyReply", {
    ...request(v),
    mode: "defer",
    edits: { source: p.source, goals: p.goals, reason: "下一轮再定" },
  });
  assert.equal((await view()).issueRows[0].status, "deferred");
  const q = await act("chat");
  assert.equal(q.guidanceBound, false);
  await act("say", { text: "现在到哪一步了？", token: "panel-status" });
  assert.ok(live.at(-1).messages[0].text.includes("syncedThrough"));
  assert.equal((await view()).intakes.at(-1).text, "现在到哪一步了？");
  await act("nativeGuidance");
  assert.equal(sends, 1);
  put(roundRef,round);put(intakeRef,transcript);live=structuredClone(turns);
  await Promise.all([act("nativeGuidance"),act("nativeGuidance")]);await act("sync");
  assert.equal(sends,2);assert.equal((await view()).intakes.some(i=>i.text.includes("ANS 工作台状态约定")),false);
  assert.equal((await act("chat")).nextAction.code,"confirmReply");
  assert.equal(starts, 0);
  console.log(
    "PASS " +
      process.version +
      " · turns 7/8/9, unique and ambiguous scope, live stale reply guard, one atomic confirmation, exact source, deduplication, defer, shared status, legacy main instructions",
  );
} finally {
  stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
