import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { activate } from "../backend/index.mjs";
import { equipment } from "../shared/example.mjs";

const extensionDir = fileURLToPath(new URL("../", import.meta.url));
const framework = process.argv[2];
if (!framework)
  throw Error("用法：node tests/verify.mjs /path/to/trusted-ans-project");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ans-sprint-check-"));
const root = path.join(tmp, "project"),
  dataDir = path.join(tmp, "host");
const handlers = new Map();
let selected = "";
const stop = activate({
  extensionDir,
  dataDir,
  readSettings: async () => ({ projectDir: selected }),
  handle: (m, h) => handlers.set(m, h),
});
const rpc = (m, p) => handlers.get(m)(p);
const read = (ref) => fs.readFileSync(path.join(root, ref), "utf8");
function put(ref, text) {
  const file = path.join(root, ref);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const task = "wiki/workitems/TASK-001.md",
  goal = "raw/goals/GOAL-001.md";
const main = async () =>
  (await rpc("read")).cards.find((c) => c.id === "TASK-001");
function python(args) {
  return execFileSync("python3", ["-B", ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
  });
}
try {
  for (const [phase, want] of [
    ["handoff", 2],
    ["review", 3],
    ["accepted", 4],
    ["missing", 2],
  ]) {
    const view = await rpc("read", { phase });
    const card = view.cards.find((c) => c.id === "TASK-001");
    assert.equal(card.stage, want);
    assert.equal(card.accepted, want === 4);
    if (phase === "missing")
      assert.deepEqual(card.gaps, ["raw/attachments/edit-audit.json"]);
    assert.equal(view.cards.find((c) => c.id === "TASK-002").stage, 2);
  }
  for (const folder of ["raw/goals", "wiki/workitems", ".ai/tools"])
    fs.mkdirSync(path.join(root, folder), { recursive: true });
  for (const tool of [
    "work_graph",
    "evidence",
    "agent_handoff",
    "check_requirements",
  ]) {
    fs.copyFileSync(
      path.join(framework, ".ai/tools", tool + ".py"),
      path.join(root, ".ai/tools", tool + ".py"),
    );
  }
  selected = root;
  const draft = {
    ...structuredClone(equipment),
    owner: "演示 Owner",
    approval: "测试用启动会决议",
    approvedAt: "2026-11-29",
    start: "2026-11-29",
    end: "2026-12-12",
  };
  const p = await rpc("preview", draft),
    second = await rpc("preview", draft);
  assert.equal(p.files.length, 3);
  assert.equal(fs.existsSync(path.join(root, goal)), false);
  await rpc("commit", { token: p.token });
  await assert.rejects(rpc("commit", { token: second.token }), /已修改/);
  assert.equal((await main()).stage, 1);
  assert.match(
    python([".ai/tools/check_requirements.py", "--root", root]),
    /READY/,
  );
  assert.equal(
    (
      await rpc("preview", {
        goalId: "GOAL-001",
        start: draft.start,
        end: draft.end,
        deliveries: [],
      })
    ).files.filter((f) => f.before !== f.after).length,
    0,
  );
  const reuseDraft = {
    ...structuredClone(draft.deliveries[0]),
    storyId: "STORY-001",
    acId: "AC-01",
    title: "独立复核既有审计",
  };
  const reuse = await rpc("preview", {
    goalId: "GOAL-001",
    start: draft.start,
    end: draft.end,
    deliveries: [reuseDraft],
  });
  assert.equal(reuse.files.filter((f) => f.before !== f.after).length, 1);
  assert.equal(
    reuse.files.find((f) => f.path.includes("STORY-001")).before,
    reuse.files.find((f) => f.path.includes("STORY-001")).after,
  );
  assert.match(reuse.files.at(-1).after, /parent_story: STORY-001/);
  put(task, read(task).replace("status: ready", "status: in_progress"));
  const sample = JSON.parse(
    fs.readFileSync(path.join(extensionDir, "assets/equipment.json"), "utf8"),
  );
  for (const [ref, body] of Object.entries(sample))
    if (/^(raw\/attachments|wiki\/runs|wiki\/handoffs)\//.test(ref))
      put(ref, body);
  put("test_audit.py", sample["test_audit.py"]);
  put(
    "audit.py",
    "def update(history, before, after, actor, at):\n    return\n",
  );
  const evidence = (phase) =>
    python([
      ".ai/tools/evidence.py",
      "run",
      "--task",
      "TASK-001",
      "--phase",
      phase,
      "--inputs",
      "audit.py",
      "--tests",
      "test_audit.py",
      "--covers",
      "STORY-001#TC-P-01",
      "STORY-001#TC-N-01",
      "--",
      "python3",
      "-B",
      "test_audit.py",
    ]);
  evidence("red");
  let card = await main();
  assert.equal(card.stage, 2);
  assert.equal(card.handoffs[0].who, "test_agent");
  assert.equal(card.run.result, "SUCCEEDED");
  put("audit.py", sample["audit.py"]);
  evidence("green");
  assert.equal((await main()).stage, 3);
  const original = read(goal);
  const row = (who, decision = "accepted") =>
    "| " +
    new Date().toISOString() +
    " | STORY-001#AC-01 | " +
    decision +
    " | " +
    who +
    " | 隔离测试决定 | wiki/reviews/REV-GOAL-001-01.md |\n";
  put(
    goal,
    original + row("演示 Owner").replace(/^[|] [^|]+/, "| 2001-01-01 "),
  );
  assert.equal((await main()).stage, 3);
  put(goal, original + row("开发 Agent"));
  assert.equal((await main()).stage, 3);
  put(goal, original + row("演示 Owner"));
  assert.equal((await main()).stage, 4);
  put(goal, original + row("演示 Owner") + row("演示 Owner", "rejected"));
  assert.equal((await main()).stage, 3);
  put(goal, original + row("演示 Owner"));
  fs.unlinkSync(path.join(root, "raw/attachments/edit-audit.json"));
  card = await main();
  assert.equal(card.accepted, false);
  assert.deepEqual(card.gaps, ["raw/attachments/edit-audit.json"]);
  put(
    "raw/attachments/edit-audit.json",
    sample["raw/attachments/edit-audit.json"],
  );
  put("audit.py", sample["audit.py"] + "\n");
  assert.equal((await main()).stage, 2);
  const retro = await rpc("retro", {
    goalId: "GOAL-001",
    improvement: "交接时附上可复核的审计差异。",
  });
  await rpc("commit", { token: retro.token });
  assert.equal(
    (await rpc("read")).goals[0].retro,
    "交接时附上可复核的审计差异。",
  );
  assert.match(read(goal), /演示 Owner [|] 隔离测试决定/);
  await assert.rejects(
    rpc("preview", {
      ...draft,
      title: "另一目标",
      deliveries: [{ ...draft.deliveries[0], evidence: ["../private.txt"] }],
    }),
    /无效/,
  );
  console.log(
    "PASS · Node " +
      process.versions.node +
      " · kickoff, ANS READY, live RED/GREEN, handoff, authorization, missing/stale evidence, replay, conflict, Retro",
  );
} finally {
  stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
