import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { activate } from "../backend/index.mjs";
import { fixture } from "./team.mjs";

const base = fileURLToPath(new URL("../", import.meta.url));
const harness = process.argv[2];
if (!harness)
  throw Error("Usage: node tests/dispatch.mjs /path/to/ANS-project");
const record = "wiki/iterations/ITER-1.json";
const gate = () => {
  let resolve;
  return {
    promise: new Promise((done) => (resolve = done)),
    release: () => resolve(),
  };
};
async function waitFor(fn, label, ms = 60000) {
  const deadline = Date.now() + ms;
  do {
    const result = await fn();
    if (result) return result;
    await sleep(30);
  } while (Date.now() < deadline);
  assert.fail("timed out waiting for " + label);
}

await test("a real teamPick dispatches one PM before the rest of a slow background sweep; other watched projects keep advancing", async () => {
  const temp = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ans-multiple-projects-")),
  );
  const paths = Object.fromEntries(
    ["A", "B", "C", "D"].map((key) => [key, path.join(temp, key)]),
  );
  const seed = fixture(harness),
    events = [],
    handlers = new Map(),
    threads = new Map();
  const a = gate(),
    pm = gate(),
    ticks = { A: 0, C: 0, D: 0 },
    delayed = new Set();
  let armed = false,
    aInFlight = false,
    selected = paths.A,
    stopped;
  const event = (root, kind, id = "") =>
    events.push({ root, kind, id, at: Date.now() });
  const find = (root, kind) =>
    events.find((e) => e.root === root && e.kind === kind);
  async function background(root) {
    if (!armed || !(root in ticks)) return;
    ticks[root]++;
    event(root, "poll", ticks[root]);
    if (root === "A" && !aInFlight) {
      aInFlight = true;
      event(root, "started");
      await a.promise;
      event(root, "finished");
      return;
    }
    if (aInFlight && root !== "A" && !delayed.has(root)) {
      delayed.add(root);
      event(root, "started");
      await sleep(1400);
      event(root, "finished");
    }
  }
  const host = {
    async start(dir, job, parent) {
      const key = path.basename(dir);
      if (!job.kind) {
        const id = job.requestId;
        threads.set(id, job);
        return id;
      }
      if (key === "B") {
        if (job.kind === "pm") {
          event(key, "PM start", job.requestId);
          await pm.promise;
          event(key, "PM accepted", job.requestId);
        }
        return seed.host.start(seed.root, job, parent);
      }
      await background(key);
      const id = job.requestId;
      threads.set(id, job);
      return id;
    },
    async messages(dir, id, first, last) {
      if (dir === paths.B)
        return seed.host.messages(seed.root, id, first, last);
      return {
        threadId: id,
        totalTurns: 1,
        turns:
          first <= 1 && last >= 1
            ? [
                {
                  turnNumber: 1,
                  status: "completed",
                  messages: [
                    {
                      id: "service",
                      role: "user",
                      text: threads.get(id).prompt,
                    },
                  ],
                },
              ]
            : [],
      };
    },
    async result(dir, id) {
      const key = path.basename(dir);
      if (key === "B") return seed.host.result(seed.root, id);
      await background(key);
      return { status: "running", result: { availability: "pending" } };
    },
  };
  const raw = (method, p) => handlers.get(method)(p);
  async function rpc(method, p = {}) {
    let r = await raw(method, { ...p, _ansClient: 1, _ansId: randomUUID() });
    if (r?.ansOperation) {
      const token = r.ansOperation;
      const end = await waitFor(async () => {
        const s = await raw("operationStatus", { token });
        return s.state === "pending" ? false : s;
      }, method);
      if (end.state === "error") throw Error(end.message);
      assert.equal(end.state, "done");
      r = end.value;
    }
    if (r?.ansError) throw Error(r.ansError);
    return r;
  }
  const act = (op, p = {}) =>
    rpc("roundAction", { number: 1, expectedRoot: selected, op, ...p });
  const round = async () => (await rpc("read", { number: 1 })).round;
  try {
    await seed.act("open");
    await seed.act("teamRequest", {
      text: "设备编辑要可追溯",
      token: "request",
    });
    const choice = await seed.until((r) => r.team.phase === "choice");
    fs.cpSync(seed.root, paths.B, { recursive: true });
    for (const dir of [paths.A, paths.C, paths.D]) {
      for (const part of ["raw/goals", "wiki/workitems"])
        fs.mkdirSync(path.join(dir, part), { recursive: true });
      fs.cpSync(path.join(seed.root, ".ai"), path.join(dir, ".ai"), {
        recursive: true,
      });
    }
    seed.close(); // Reuse only its isolated native-thread responses, under the single Host instance below.
    stopped = activate(
      {
        extensionDir: base,
        dataDir: path.join(temp, "host"),
        readSettings: async () => ({ projectDir: selected }),
        handle: (key, fn) => handlers.set(key, fn),
      },
      async () => [],
      host,
    );
    for (const key of ["A", "C", "D"]) {
      selected = paths[key];
      await act("open");
      await act("teamRequest", {
        text: key + " 的设备审计",
        token: "ask-" + key,
      });
    }
    selected = paths.B;
    const before = await round();
    assert.equal(before.team.hash, choice.team.hash);
    assert.equal(before.lanes.length, 0);
    assert.equal(events.filter((e) => e.kind === "PM start").length, 0);
    armed = true;
    await waitFor(
      () => find("A", "started"),
      "real scheduler entering A's first slow check",
    );
    const pick = { hash: before.team.hash, option: "B", owner: "测试项目经理" };
    const clicked = Date.now();
    const first = act("teamPick", pick),
      second = act("teamPick", pick);
    await sleep(850);
    a.release();
    const actual = await waitFor(
      () => find("B", "PM start"),
      "Host starting B's PM",
    );
    const whileStarting = await round();
    const observed = whileStarting.lanes[0]?.jobs.find((j) => j.kind === "pm");
    await sleep(130);
    pm.release();
    const receipts = await Promise.all([first, second]);
    assert.equal(receipts[0].goal, receipts[1].goal);
    const started = await waitFor(async () => {
      const j = (await round()).lanes[0]?.jobs.find((j) => j.kind === "pm");
      return j?.thread && j;
    }, "persisted PM thread");
    const canonical = JSON.parse(
      fs.readFileSync(path.join(paths.B, record), "utf8"),
    );
    const approved = Date.parse(canonical.team.selected.at);
    await waitFor(
      () =>
        ticks.A >= 2 &&
        ticks.C >= 2 &&
        ticks.D >= 2 &&
        find("C", "finished") &&
        find("D", "finished"),
      "two automatic visits to every watched project",
      65000,
    );
    const remainingFinished = Math.max(
      find("C", "finished").at,
      find("D", "finished").at,
    );
    const firstLaterStarted = Math.min(
      find("C", "started").at,
      find("D", "started").at,
    );
    const results = {
      firstLaterPollMs: firstLaterStarted - clicked,
      clickToApprovalMs: approved - clicked,
      clickToPmStartMs: actual.at - clicked,
      remainingSweepMs: remainingFinished - clicked,
      actualPmStarts: events.filter((e) => e.kind === "PM start").length,
      polls: ticks,
      pollOrder: events
        .filter((e) => e.kind === "poll")
        .map((e) => e.root)
        .join(""),
    };
    console.log("fairness " + JSON.stringify(results));
    assert.ok(
      approved <= firstLaterStarted,
      "B approval waited behind a later background project",
    );
    assert.ok(
      actual.at <= firstLaterStarted,
      "B's actual PM dispatch must begin before the next C/D background step",
    );
    assert.notEqual(
      events.find((e) => e.kind === "poll" && e.id === 2).root,
      "A",
      "the next background pass must rotate its starting project",
    );
    assert.equal(results.actualPmStarts, 1);
    assert.equal(
      canonical.lanes[receipts[0].goal].jobs[started.key].requestId,
      actual.id,
    );
    const t = (k) => Date.parse(started[k]);
    assert.ok(
      t("submittedAt") >= clicked - 30 &&
        t("submittedAt") <= find("A", "finished").at,
    );
    assert.ok(
      t("readyAt") >= t("submittedAt") && t("firstAttemptAt") >= t("readyAt"),
    );
    assert.ok(t("firstAttemptAt") <= actual.at);
    assert.ok(
      t("startedAt") >= find("B", "PM accepted").at &&
        t("startedAt") >= t("firstAttemptAt") + 100,
    );
    assert.equal(started.queueWaitMs, t("firstAttemptAt") - t("readyAt"));
    assert.equal(
      started.submitToAttemptMs,
      t("firstAttemptAt") - t("submittedAt"),
    );
    assert.equal(observed.queueState, "dispatching");
    assert.equal(observed.startedAt, null);
    assert.equal(observed.firstAttemptAt, started.firstAttemptAt);
    assert.ok(
      t("readyAt") - t("submittedAt") >= 600,
      "user queue waiting before approval must remain visible",
    );
  } finally {
    a.release();
    pm.release();
    stopped?.();
    seed.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

await test("build dependencies are excluded until the predecessor is delivered", async () => {
  const f = fixture(harness);
  const build = new Map();
  const start = f.host.start.bind(f.host),
    result = f.host.result.bind(f.host);
  let releaseFirst = false;
  f.host.start = async (root, j, parent) => {
    if (j.kind !== "build") return start(root, j, parent);
    const id = "build-" + j.requestId;
    build.set(id, j);
    return id;
  };
  f.host.result = async (root, id) => {
    if (!build.has(id)) return result(root, id);
    const j = build.get(id);
    if (j.task !== "TASK-001" || !releaseFirst)
      return { status: "running", result: { availability: "pending" } };
    return {
      status: "completed",
      result: {
        availability: "available",
        text: JSON.stringify({
          outcome: "delivered",
          summary: "完成隔离验收用变更",
          evidence: ["raw/attachments/dispatch.txt"],
        }),
      },
    };
  };
  try {
    await f.act("open");
    await f.act("teamRequest", { token: "build-deps", text: "设备编辑审计" });
    let r = await f.until((s) => s.team.phase === "choice");
    const { goal } = await f.act("teamPick", {
      hash: r.team.hash,
      option: "B",
      owner: "测试经理",
    });
    r = await f.until(
      (s) => s.lanes.find((l) => l.id === goal)?.phase === "plan",
    );
    const plan = r.lanes[0];
    assert.equal(plan.plan.length, 3);
    f.put(
      "raw/attachments/dispatch.txt",
      "Simulated agent output in temporary project",
    );
    await f.act("build", {
      lane: goal,
      hash: plan.planHash,
      included: plan.plan.map((t) => t.key),
    });
    r = await f.until((s) =>
      s.lanes[0].jobs.some((j) => j.task === "TASK-001" && j.thread),
    );
    const lane = r.lanes[0],
      second = lane.jobs.find((j) => j.task === "TASK-002"),
      third = lane.jobs.find((j) => j.task === "TASK-003");
    assert.ok(second && third);
    assert.equal(second.queueState, "dependency");
    assert.match(JSON.stringify(second.dependencyReasons), /TASK-001/);
    assert.equal(second.firstAttemptAt, null);
    assert.equal(second.readyAt, null);
    assert.equal(second.startedAt, null);
    assert.equal(second.queueWaitMs, null);
    assert.equal(lane.queue.dependencyCount, 2);
    assert.equal(lane.queue.readyCount, 0);
    assert.equal(lane.queue.oldestReady, null);
    await sleep(350);
    const releasedAt = Date.now();
    releaseFirst = true;
    r = await f.until((s) =>
      s.lanes[0].jobs.some((j) => j.key === second.key && j.thread),
    );
    const after = r.lanes[0].jobs.find((j) => j.key === second.key);
    assert.ok(
      Date.parse(after.readyAt) >= releasedAt,
      "time spent behind TASK-001 must not be charged to ready queue",
    );
    assert.equal(
      after.queueWaitMs,
      Date.parse(after.firstAttemptAt) - Date.parse(after.readyAt),
    );
    assert.equal(
      r.lanes[0].jobs.find((j) => j.key === third.key).queueState,
      "dependency",
    );
  } finally {
    f.close();
  }
});

await test("retry preserves the first dispatch attempt and human wait is excluded from ready work", async () => {
  const f = fixture(harness),
    start = f.host.start.bind(f.host),
    result = f.host.result.bind(f.host);
  const attempts = [];
  let fail = true,
    askId;
  f.host.start = async (root, j, parent) => {
    if (j.kind === "adviser" && (fail || j.requestId === attempts[0])) {
      attempts.push(j.requestId);
      if (fail) {
        fail = false;
        throw Error("fixture dispatch acknowledgement unavailable");
      }
      askId = await start(root, j, parent);
      return askId;
    }
    return start(root, j, parent);
  };
  f.host.result = async (root, id) =>
    id === askId
      ? {
          status: "waiting",
          pendingQuestions: [
            { questions: [{ question: "谁可查看设备审计？" }] },
          ],
          result: { availability: "pending" },
        }
      : result(root, id);
  try {
    await f.act("open");
    await f.act("teamRequest", {
      token: "human-wait",
      text: "需要设备编辑审计",
    });
    const queued = await f.state();
    assert.equal(queued.queue.readyCount, 6);
    assert.equal(queued.queue.dependencyCount, 0);
    assert.ok(
      queued.team.members.some(
        (m) =>
          m.key === queued.queue.oldestReady.key && m.queueState === "ready",
      ),
    );
    assert.ok(queued.queue.oldestReady.waitMs >= 0);
    let r = await f.until((s) =>
      s.team.members.some((m) => m.status === "dispatch-error"),
    );
    const failed = r.team.members.find((m) => m.status === "dispatch-error");
    assert.equal(failed.queueState, "retry");
    assert.ok(Date.parse(failed.readyAt) <= Date.parse(failed.firstAttemptAt));
    assert.equal(failed.startedAt, null);
    await sleep(180);
    await f.act("teamRetry", { key: failed.key });
    r = await f.until((s) => s.team.members.some((m) => m.waitingFor));
    const waiting = r.team.members.find((m) => m.key === failed.key);
    assert.equal(waiting.queueState, "human");
    assert.match(waiting.waitingFor, /谁可查看/);
    assert.equal(waiting.firstAttemptAt, failed.firstAttemptAt);
    assert.equal(waiting.readyAt, failed.readyAt);
    assert.equal(waiting.queueWaitMs, failed.queueWaitMs);
    assert.ok(
      Date.parse(waiting.startedAt) >= Date.parse(failed.firstAttemptAt) + 150,
    );
    assert.equal(r.queue.humanCount, 1);
    assert.equal(r.queue.readyCount, 0);
    assert.deepEqual(attempts, [attempts[0], attempts[0]]);

    // Old records can have a created timestamp but no measurement of readiness or dispatch.
    const historic = JSON.parse(f.read(record));
    historic.phase = "closed";
    for (const j of Object.values(historic.jobs))
      for (const field of [
        "readyAt",
        "firstAttemptAt",
        "startedAt",
        "submittedAt",
        "timingVersion",
        "readySince",
        "readyElapsedMs",
        "dispatching",
      ])
        delete j[field];
    f.put(record, historic);
    const old = (await f.state()).jobs.find((j) => j.key === failed.key);
    for (const field of [
      "readyAt",
      "firstAttemptAt",
      "startedAt",
      "queueWaitMs",
      "submitToAttemptMs",
    ])
      assert.equal(old[field], null, field);
  } finally {
    f.close();
  }
});
