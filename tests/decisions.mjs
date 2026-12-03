import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { randomUUID, createHash } from "node:crypto";
import { fixture } from "./team.mjs";

const harness = process.argv[2];
if (!harness)
  throw Error("Usage: node tests/decisions.mjs /path/to/ANS-project");
const quote = (item, option, more = {}) => ({
  decisionId: item.id,
  version: item.version,
  option,
  channel: "chat",
  ...more,
});
const stored = (f, n = 1) =>
  JSON.parse(f.read("wiki/iterations/ITER-" + n + ".json"));
const wait = async (predicate, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.fail(
    "background thread did not reach expected state within " + ms + " ms",
  );
};
async function choice(f) {
  await f.act("open");
  await f.act("teamRequest", {
    text: "设备新增和编辑需要审计记录",
    token: "start",
  });
  const r = await f.until((s) => s.team?.phase === "choice");
  return r.decisionDesk.items.find((i) => i.kind === "goal");
}

await test("one pending choice on both surfaces; off-panel native discussion is never approval; restart delivers receipt and starts exactly one PM", async () => {
  const f = fixture(harness);
  try {
    const item = await choice(f),
      r = await f.state(),
      thread = r.main;
    const delivered = await wait(() =>
      Object.values(stored(f).decisionDeskState.deliveries).find(
        (d) => d.id === item.id && d.state === "sent",
      ),
    );
    assert.ok(delivered.text.includes(item.version));
    await f.host.send(f.root, thread, "B 比 A 多交付什么？");
    const questionItemId = "test-host-card-B";
    const realMessages = f.host.messages;
    f.host.messages = async (...args) => ({
      ...(await realMessages(...args)),
      pendingQuestions: [
        {
          kind: "requestUserInputAsync",
          interactionId: "host-opaque",
          request: {
            questionItemId,
            title: "请选择 " + delivered.text.split("]")[0] + "]",
          },
        },
      ],
    });
    await f.host.send(
      f.root,
      thread,
      "<send_user_message_question_reply>\n" +
        JSON.stringify([
          {
            questionItemId,
            question: "请选择 " + delivered.text.split("]")[0] + "]",
            answer: "B",
          },
        ]) +
        "\n</send_user_message_question_reply>",
    );
    // No UI action or sync RPC while the native user is talking. Inspect only the fixture's durable records.
    const c = await wait(() => stored(f).decisionDeskState.candidates[item.id]);
    assert.equal(c.option, "B");
    assert.equal(c.nativeQuestionId, questionItemId);
    assert.equal(c.cardObserved, true);
    assert.ok(stored(f).decisionDeskState.cursor.turn >= 3);
    assert.ok(!f.calls.some((j) => j.kind === "pm"));
    f.boot();
    const chat = await f.act("chat");
    const panel = await f.state();
    assert.deepEqual(chat.decisionDesk, panel.decisionDesk);
    assert.equal(panel.intakes.length, 1);
    assert.ok(
      !panel.intakes.some(
        (i) => i.text.includes("ANS 决策") || i.text.includes("比 A"),
      ),
    );
    await assert.rejects(
      f.act("resolveDecision", quote(item, "B", { channel: "native" })),
    );
    const receiptId = randomUUID(),
      panelReceiptId = randomUUID();
    const [one, two] = await Promise.all([
      f.act("resolveDecision", {
        ...quote(item, "B", { sourceId: c.sourceId }),
        _ansId: receiptId,
      }),
      f.act("resolveDecision", {
        ...quote(item, "B", { channel: "panel", sourceId: c.sourceId }),
        _ansId: panelReceiptId,
      }),
    ]);
    assert.equal(one.receipt.id, two.receipt.id);
    assert.equal(one.goal, two.goal);
    assert.ok(one.goal);
    assert.equal(
      one.receipt.operationId,
      one.receipt.channel === "chat" ? receiptId : panelReceiptId,
    );
    assert.equal(one.receipt.nativeQuestionId, questionItemId);
    assert.equal(one.receipt.sourceThread, thread);
    const after = await f.until((s) => s.lanes[0]?.phase === "plan");
    assert.equal(f.calls.filter((j) => j.kind === "pm").length, 1);
    assert.equal(
      after.decisionDesk.receipts.filter((x) => x.decisionId === item.id)
        .length,
      1,
    );
    const rec = after.decisionDesk.receipts.find(
      (x) => x.id === one.receipt.id,
    );
    assert.ok(rec.job.requestId && rec.job.thread);
    assert.equal(rec.stage, "done");
    const reopened = (await f.act("chat")).decisionDesk;
    assert.deepEqual(
      reopened.items.map((i) => [i.id, i.version]),
      after.decisionDesk.items.map((i) => [i.id, i.version]),
    );
    assert.equal(
      reopened.receipts.find((r) => r.id === rec.id).job.requestId,
      rec.job.requestId,
    );
    await wait(() =>
      Object.values(stored(f).decisionDeskState.deliveries).some(
        (d) => d.id === rec.id && d.type === "receipt" && d.state === "sent",
      ),
    );
    const build = (await f.state()).decisionDesk.items.find(
      (i) => i.kind === "build",
    );
    assert.ok(build.context.commitment.rows.length);
    await assert.rejects(
      f.act(
        "resolveDecision",
        quote(build, "start", { version: item.version }),
      ),
    );
    assert.ok(!f.calls.some((j) => j.kind === "build"));
    const start = await f.act("resolveDecision", quote(build, "start"));
    assert.equal(start.receipt.kind, "build");
    assert.ok(
      !(await f.state()).decisionDesk.items.some((i) => i.kind === "test"),
    );
  } finally {
    f.close();
  }
});

await test("custom direction supersedes old option, other round rejects it; Intake-only sessions explicitly opt in", async () => {
  const f = fixture(harness);
  try {
    const first = await choice(f);
    const orig = stored(f);
    delete orig.decisionDeskState;
    f.put("wiki/iterations/ITER-1.json", orig);
    f.boot();
    const legacy = (await f.act("chat")).decisionDesk;
    assert.equal(legacy.mode, "intake");
    await assert.rejects(f.act("resolveDecision", quote(first, "A")), /启用/);
    const thread = (await f.state()).main;
    await f.act("enableDecisions");
    assert.equal((await f.state()).main, thread);
    const custom = await f.act(
      "resolveDecision",
      quote(first, "__custom", {
        text: "保留审计历史，首版只支持设备详情，不做导出",
        baseOption: "B",
      }),
    );
    assert.equal(custom.receipt.option, "__custom");
    const next = (
      await f.until((s) => s.team.phase === "choice" && s.team.revision === 2)
    ).decisionDesk.items.find((i) => i.kind === "goal");
    assert.equal(next.id, first.id);
    assert.notEqual(next.version, first.version);
    await assert.rejects(f.act("resolveDecision", quote(first, "B")));
    await assert.rejects(
      f.act("resolveDecision", { ...quote(next, "B"), expectedRoot: "wrong" }),
    );
    assert.ok(!f.calls.some((j) => j.kind === "pm"));
  } finally {
    f.close();
  }
});

await test("review rechecks real ANS owner signatures and exact evidence for chat and panel, recording only an already signed acceptance", async () => {
  const f = fixture(harness, {}, 2),
    files = JSON.parse(
      fs.readFileSync(
        new URL("../assets/equipment.json", import.meta.url),
        "utf8",
      ),
    );
  const goalRef = "raw/goals/GOAL-001.md",
    proof = "raw/attachments/edit-audit.json";
  try {
    for (const [name, content] of Object.entries(files))
      if (!/TASK-00[24]\.md$/.test(name)) f.put(name, content);
    await f.act("open");
    await f.act("chat");
    const ref = "wiki/iterations/ITER-2.json",
      r = stored(f, 2);
    r.phase = "review";
    r.goals = ["GOAL-001"];
    r.tasks = ["TASK-001", "TASK-003"];
    r.selectedCarry = [...r.tasks];
    r.regression = [
      {
        id: "GOAL-001",
        ref: "wiki/reviews/REV-GOAL-001-01.md",
        result: "PASS",
        tasks: [...r.tasks],
        gaps: [],
        checks: [
          {
            step: "核对新增记录",
            criteria: ["STORY-001#AC-01"],
            evidence: ["raw/attachments/create-audit.json"],
          },
          {
            step: "核对编辑记录",
            criteria: ["STORY-001#AC-02"],
            evidence: [proof],
          },
        ],
        digests: Object.fromEntries(
          [proof, "raw/attachments/create-audit.json"].map((ref) => [
            ref,
            createHash("sha256").update(files[ref]).digest("hex"),
          ]),
        ),
      },
    ];
    f.put(ref, r);
    let review = (await f.state()).decisionDesk.items.find(
      (i) => i.kind === "review",
    );
    assert.ok(review.options.find((o) => o.id === "accept").disabledReason);
    await assert.rejects(
      f.act(
        "resolveDecision",
        quote(review, "accept", { owner: "演示 Owner" }),
      ),
    );
    const greenTimes = Object.entries(files)
      .filter(([name]) => name.endsWith("-green.json"))
      .map(([, data]) => {
        const record = JSON.parse(data);
        return Date.parse(record.completed_at || record.started_at);
      })
      .filter(Number.isFinite);
    assert.ok(greenTimes.length > 0);
    const signedAt = new Date(Math.max(...greenTimes) + 1000).toISOString();
    f.put(
      goalRef,
      files[goalRef] +
        ["AC-01", "AC-02"]
          .map(
            (ac) =>
              "\n| " +
              signedAt +
              " | STORY-001#" +
              ac +
              " | accepted | 演示 Owner | 核对审计测试 | wiki/reviews/REV-GOAL-001-01.md |\n",
          )
          .join(""),
    );
    review = (await f.state()).decisionDesk.items.find(
      (i) => i.kind === "review",
    );
    assert.ok(
      review.context.guide.canAccept,
      "signed fixture and all required evidence should allow the authorized record",
    );
    const signed = f.read(goalRef);
    fs.unlinkSync(path.join(f.root, proof));
    for (const channel of ["chat", "panel"])
      await assert.rejects(
        f.act("resolveDecision", quote(review, "accept", { channel })),
      );
    const blocked = (await f.state()).decisionDesk.items.find(
      (i) => i.kind === "review",
    );
    assert.ok(blocked.options.find((o) => o.id === "accept").disabledReason);
    assert.equal(f.read(goalRef), signed);
    f.put(proof, files[proof]);
    const restored = (await f.state()).decisionDesk.items.find(
      (i) => i.kind === "review",
    );
    await assert.rejects(
      f.act("resolveDecision", quote(restored, "accept", { owner: "其他人" })),
      /签收人/,
    );
    const accepted = await f.act("resolveDecision", quote(restored, "accept"));
    assert.equal(accepted.receipt.signedOwner, "演示 Owner");
    assert.equal((await f.state()).outcomes["GOAL-001"], "accepted");
    assert.equal(f.read(goalRef), signed);
  } finally {
    f.close();
  }
});

await test("one clarification updates just the selected Goal and both surfaces; explicit regression has a separate decision", async () => {
  const f = fixture(harness);
  try {
    await f.act("open");
    await f.act("chat");
    await f.act("say", { token: "a1", text: "审计需要保留编辑前值" });
    await f.act("say", { token: "a2", text: "备件列表需要排序" });
    const [a, b] = (await f.state()).intakes,
      src = stored(f),
      ref = "wiki/iterations/ITER-1.json";
    const goal = (key, id, title) => ({
      key,
      existingGoal: "",
      title,
      outcome: title,
      scope: title,
      constraints: "保留原权限",
      success: title,
      intakes: [id],
    });
    src.phase = "clarify";
    src.director = {
      goals: [goal("D1", a.id, "编辑审计"), goal("D2", b.id, "备件排序")],
      questions: ["保留编辑前值吗？"],
      links: [
        { goals: ["D1"], intakes: [a.id], criterion: "编辑前值是否可见" },
      ],
      deferred: [],
    };
    f.put(ref, src);
    const item = (await f.act("chat")).decisionDesk.items.find(
      (d) => d.kind === "clarify",
    );
    assert.ok(item);
    const confirmed = await f.act(
      "resolveDecision",
      quote(item, "answer", {
        text: "仅审计员可核对修改前值",
        criteria: [{ goal: "D1", after: "审计员能核对字段前后的值。" }],
      }),
    );
    assert.equal(confirmed.receipt.kind, "clarify");
    const updated = await f.state();
    assert.equal(updated.draftRows[0].success, "审计员能核对字段前后的值。");
    assert.equal(updated.draftRows[1].success, "备件排序");
    assert.ok(!updated.decisionDesk.items.some((d) => d.id === item.id));
    assert.equal(
      updated.decisionDesk.receipts[0].operationId,
      confirmed.receipt.operationId,
    );
    assert.equal(f.calls.filter((j) => j.kind === "pm").length, 0);
  } finally {
    f.close();
  }
  const seeded = fixture(harness, {}, 2);
  try {
    const files = JSON.parse(
      fs.readFileSync(
        new URL("../assets/equipment.json", import.meta.url),
        "utf8",
      ),
    );
    for (const [name, value] of Object.entries(files)) seeded.put(name, value);
    await seeded.act("open");
    await seeded.act("chat");
    const ref = "wiki/iterations/ITER-2.json",
      original = stored(seeded, 2);
    original.phase = "built";
    original.selectedCarry = original.carried.slice();
    seeded.put(ref, original);
    const check = (await seeded.state()).decisionDesk.items.find(
      (d) => d.kind === "test",
    );
    assert.ok(check.context.tasks.length);
    let res = await seeded.act("resolveDecision", quote(check, "start"));
    assert.equal(res.receipt.kind, "test");
    assert.ok(res.receipt.job.requestId);
    res = await seeded.act(
      "resolveDecision",
      quote(check, "start", { channel: "panel" }),
    );
    assert.ok(res.receipt.id);
    assert.equal(
      Object.values(stored(seeded, 2).jobs).filter((j) => j.kind === "test")
        .length,
      1,
    );
  } finally {
    seeded.close();
  }
});
