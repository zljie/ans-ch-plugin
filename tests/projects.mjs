import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { activate } from "../backend/index.mjs";
import { iterationNumbers } from "../backend/iterations.mjs";
import { equipment } from "../shared/example.mjs";
const extensionDir = fileURLToPath(new URL("../", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ans-spaces-"));
const dataDir = path.join(temp, "host");
const folder = (name) => {
  const f = path.join(temp, name);
  fs.mkdirSync(f, { recursive: true });
  return f;
};
const a = folder("A"),
  b = folder("B"),
  unused = folder("unselected");
const catalog = [
  { id: "codex-a", name: "A", roots: [a] },
  { id: "codex-b", name: "B", roots: [unused, b] },
];
const handlers = new Map();
let selected = "";
const cleanup = activate(
  {
    extensionDir,
    dataDir,
    readSettings: async () => ({ projectDir: selected }),
    handle: (m, h) => handlers.set(m, h),
  },
  async () => catalog,
);
const rpc = async (method, params) => {
  const value = await handlers.get(method)(params);
  // Host IPC rejects undefined even when ordinary JSON.stringify would drop the field.
  assert.deepEqual(value, JSON.parse(JSON.stringify(value)), method + " must return plain JSON");
  return value;
};
async function enter(id, root) {
  let r = await rpc("enterProject", {
    id,
    root,
    confirm: true,
    projectType: "Code",
    repository: "Single Repo",
  });
  if (!r.ready) {
    const token = r.token;
    do {
      await new Promise((res) => setTimeout(res, 120));
      r = await rpc("projectStatus", { token });
    } while (!r.ready);
  }
  selected = root;
  return rpc("read");
}
const draft = (n) => ({
  ...structuredClone(equipment),
  title: "本轮目标 " + n,
  owner: "测试 Owner",
  start: "2026-11-29",
  end: "2026-12-12",
  nextNumber: n,
});
try {
  if (process.env.ANS_TEST_KIT) {
    const kit = folder("host/ans-78be107c2a6b271c48d37d7cb8a12c3655dc3f2b");
    for (const f of ["initdir.sh", "00_AI_WARMUP.md"])
      fs.copyFileSync(
        path.join(process.env.ANS_TEST_KIT, f),
        path.join(kit, f),
      );
  }
  fs.writeFileSync(
    path.join(a, "AGENTS.md"),
    "# 本地工程说明\n保留原有规则。\n",
  );
  fs.writeFileSync(path.join(a, "README.md"), "原有说明\n");
  assert.equal((await rpc("projects")).length, 2);
  await assert.rejects(
    rpc("enterProject", { id: "codex-a", root: b, confirm: true }),
    /本地根目录/,
  );
  await assert.rejects(
    rpc("enterProject", { id: "codex-a", root: a }),
    /需确认/,
  );
  assert.equal(fs.existsSync(path.join(a, ".ai")), false);
  let view = await enter("codex-a", a);
  assert.equal(view.nextNumber, 1);
  assert.equal(view.goals.length, 0);
  assert.equal(view.projectId, "codex-a");
  assert.equal(
    fs.readFileSync(path.join(a, "README.md"), "utf8"),
    "原有说明\n",
  );
  const rules = fs.readFileSync(path.join(a, "AGENTS.md"), "utf8");
  assert.ok(rules.startsWith("# 本地工程说明"));
  assert.match(rules, /ans-project/);
  const first = await rpc("preview", draft(1));
  assert.equal((await rpc("read")).nextNumber, 1);
  await rpc("commit", { token: first.token });
  view = await rpc("read");
  assert.equal(view.goals[0].number, 1);
  assert.equal(view.goals[0].iteration, "ITER-1");
  const second = await rpc("preview", draft(2));
  view = await enter("codex-b", b);
  assert.equal(view.nextNumber, 1);
  assert.deepEqual(fs.readdirSync(unused), []);
  await assert.rejects(rpc("commit", { token: second.token }), /过期|切换/);
  const bf = await rpc("preview", draft(1));
  await rpc("commit", { token: bf.token });
  await assert.rejects(
    rpc("inspectProject", { id: "codex-b", root: unused }),
    /已绑定管理目录/,
  );
  view = await enter("codex-a", a);
  assert.equal(view.nextNumber, 2);
  await rpc("commit", { token: second.token });
  view = await rpc("read");
  assert.deepEqual(
    view.goals.map((g) => g.number),
    [2, 1],
  );
  assert.equal(view.cards.length, 2);
  assert.equal(fs.readFileSync(path.join(a, "AGENTS.md"), "utf8"), rules);
  assert.equal((await enter("codex-b", b)).nextNumber, 2);
  assert.equal(
    iterationNumbers([
      { id: "GOAL-002", iteration: "Sprint-8" },
      { id: "GOAL-001", iteration: "GOAL-001" },
    ]).next,
    9,
  );
  console.log(
    "PASS " +
      process.version +
      " · 两项目独立编号 / 初始化 Warmup / 多根目录 / 取消不占号 / 跨项目拒写 / 重进不重复初始化",
  );
} finally {
  cleanup();
  fs.rmSync(temp, { recursive: true, force: true });
}
