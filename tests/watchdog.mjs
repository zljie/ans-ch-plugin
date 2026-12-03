import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { backendClient } from "../shared/ui.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const base = fileURLToPath(new URL("../", import.meta.url));
const [runtime, reference] = process.argv.slice(2);
if (!runtime || !reference)
  throw Error(
    "Usage: node tests/watchdog.mjs /path/to/installed/host-runtime.mjs /path/to/ANS-project",
  );
const temp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "ans-watchdog-")),
);
const source = fs.readFileSync(runtime, "utf8");
const main = source.lastIndexOf("// packages/host-runtime/src/release-main.ts");
assert.ok(
  main > 0 && source.includes("var ExtensionBackendProcess = class"),
  "unknown Host distribution",
);
// Import the installed runtime's real worker launcher, IPC validation, limits and watchdog.
// Replacing only its command-line entrypoint avoids starting or attaching to a shared service.
const library = path.join(temp, "official-runtime.mjs");
fs.writeFileSync(
  library,
  source.slice(0, main) + "\nexport {ExtensionBackendProcess};\n",
);
const { ExtensionBackendProcess } = await import(pathToFileURL(library).href);
const bin = path.join(temp, "bin");
fs.mkdirSync(bin);
fs.copyFileSync(
  new URL("./fixtures/slow-host-cli.py", import.meta.url),
  path.join(bin, "codexhost"),
);
fs.chmodSync(path.join(bin, "codexhost"), 0o755);
fs.writeFileSync(path.join(bin, "codex"), "#!/bin/sh\nexit 77\n", {
  mode: 0o755,
});
const newId = () => randomUUID();
async function until(check, description, timeout = 25000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  assert.fail("timed out: " + description);
}

function project(name) {
  const root = path.join(temp, name);
  for (const d of [".ai/tools", "raw/goals", "wiki/workitems"])
    fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const name of ["agent_handoff", "evidence", "work_graph"])
    fs.copyFileSync(
      path.join(reference, ".ai/tools", name + ".py"),
      path.join(root, ".ai/tools", name + ".py"),
    );
  const script = path.join(root, ".ai/tools/work_graph.py");
  fs.renameSync(script, script + ".original");
  fs.writeFileSync(
    script,
    `from pathlib import Path
import runpy
import time
root = Path.cwd()
marker = root / "delay-graph"
if marker.exists():
    marker.rename(root / "running-graph")
    time.sleep(11.5)
runpy.run_path(__file__ + ".original", run_name="__main__")
`,
  );
  return root;
}

async function bridge(
  root,
  entry = path.join(base, "backend/index.mjs"),
  dataDir = path.join(root, "private-host-data"),
) {
  fs.mkdirSync(dataDir, { recursive: true });
  const diagnostics = [];
  let selectedProject = root;
  const backend = new ExtensionBackendProcess({
    env: {
      PATH: [bin, path.dirname(process.execPath), process.env.PATH].join(
        path.delimiter,
      ),
    },
    readSettings: async () => ({ projectDir: selectedProject }),
    diagnose: (m) => diagnostics.push(m),
  });
  const extDir =
    entry === path.join(base, "backend/index.mjs") ? base : path.dirname(entry);
  const info = fs.statSync(extDir, { bigint: true });
  await backend.activate({
    extensionId: "ans-sprint",
    extensionDir: extDir,
    dataDir,
    hostDataDir: dataDir,
    url: pathToFileURL(entry).href,
    installation: info.dev + ":" + info.ino,
    hash: createHash("sha256").update(fs.readFileSync(entry)).digest("hex"),
  });
  const durations = [];
  async function invoke(method, params) {
    const t = performance.now(),
      res = await backend.invoke(method, params),
      duration = performance.now() - t;
    durations.push({ method, ms: Math.round(duration) });
    assert.ok(
      duration < 9500,
      "Host RPC approached its 10s hard deadline: " + method + " " + duration,
    );
    return res;
  }
  const begin = (method, params = {}, id = newId()) =>
    invoke(method, { ...params, _ansClient: 1, _ansId: id });
  async function finish(initial) {
    let res = await initial;
    if (res?.ansOperation) {
      const final = await until(
        async () => {
          const s = await invoke("operationStatus", {
            token: res.ansOperation,
          });
          if (s.state === "pending") return false;
          assert.ok(
            ["error", "done"].includes(s.state),
            "unexpected operation status: " + JSON.stringify(s).slice(0, 200),
          );
          return s;
        },
        "operation complete",
        45000,
      );
      if (final.state === "error") throw Error(final.message);
      res = final.value;
    }
    if (res?.ansError) throw Error(res.ansError);
    return res;
  }
  const read = () => finish(begin("read", { number: 1 })),
    action = (op, params = {}, id) =>
      begin(
        "roundAction",
        { op, number: 1, expectedRoot: root, ...params },
        id,
      );
  return {
    backend,
    selectProject: (value) => {
      selectedProject = value;
    },
    diagnostics,
    durations,
    invoke,
    begin,
    finish,
    read,
    action,
  };
}

const timings = {};
try {
  await Promise.all([
    test("official Host negative control kills a nonresponsive child after ten seconds", async () => {
      const root = project("control");
      const entry = path.join(root, "inert.mjs");
      fs.writeFileSync(
        entry,
        'export function activate(ctx) { ctx.handle("never", () => new Promise(() => {})); }',
      );
      const b = await bridge(root, entry);
      try {
        const t = performance.now();
        await assert.rejects(b.backend.invoke("never", {}), /timed out/);
        assert.ok(performance.now() - t >= 9800);
        await until(
          () => b.diagnostics.some((m) => m.includes("SIGKILL")),
          "negative control SIGKILL",
          6000,
        );
        timings.controlMs = Math.round(performance.now() - t);
      } finally {
        await b.backend.stop();
      }
    }),
    test("production RPC survives slow native dispatch and query; retry and reactivation reuse the original thread", async () => {
      const root = project("slow-threads");
      const jobs = () =>
        fs
          .readFileSync(path.join(root, "test-threads.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      const id = newId();
      let b = await bridge(root);
      try {
        await b.finish(b.action("open"));
        await b.read();
        fs.writeFileSync(path.join(root, "delay-start"), "");
        fs.writeFileSync(path.join(root, "lose-reply"), "");
        const first = await b.action("chat", {}, id);
        assert.ok(first.ansOperation, "slow start needs a resumable receipt");
        await until(
          () => fs.existsSync(path.join(root, "running-start")),
          "thread creation started",
        );
        assert.equal(
          (await b.action("chat", {}, id)).ansOperation,
          first.ansOperation,
        );
        const t = performance.now();
        const board = await b.read();
        timings.concurrentReadMs = Math.round(performance.now() - t);
        assert.ok(
          timings.concurrentReadMs < 4500,
          "read waited for slow dispatch",
        );
        assert.equal(board.round.number, 1);
        await assert.rejects(b.finish(first), /lost the reply/);
        assert.equal(jobs().length, 1);
        assert.deepEqual(b.diagnostics, []);
        await b.backend.stop();
        b = await bridge(root);
        const answer = await b.finish(b.action("chat"));
        assert.equal(answer.thread, jobs()[0].id);
        assert.equal(jobs().length, 1);
        fs.writeFileSync(path.join(root, "delay-query"), "");
        const polling = await b.action("sync");
        assert.ok(polling.ansOperation, "slow native query needs a receipt");
        await until(
          () => fs.existsSync(path.join(root, "running-query")),
          "thread query started",
        );
        const time = performance.now();
        const later = await b.read();
        timings.concurrentQueryMs = Math.round(performance.now() - time);
        assert.ok(
          timings.concurrentQueryMs < 4500,
          "read waited for native thread query",
        );
        assert.equal(later.round.main, answer.thread);
        // Submit an action while the first project's writer is busy, then switch projects.
        const queued = await b.begin("roundAction", {
          op: "open",
          expectedRoot: root,
          number: 2,
        });
        assert.ok(queued.ansOperation);
        const other = project("other-project");
        b.selectProject(other);
        assert.equal((await b.read()).root, other);
        await assert.rejects(b.finish(queued), /项目已切换/);
        assert.ok(
          !fs.existsSync(path.join(root, "wiki/iterations/ITER-2.json")),
        );
        assert.ok(
          !fs.existsSync(path.join(other, "wiki/iterations/ITER-2.json")),
        );
        await assert.rejects(b.finish(polling), /项目已切换/);
        b.selectProject(root);
        await b.finish(polling);
        assert.equal(jobs().length, 1);
        assert.deepEqual(b.diagnostics, []);
        timings.maxThreadRpcMs = Math.max(...b.durations.map((x) => x.ms));
      } finally {
        await b.backend.stop();
      }
    }),
    test("reactivating after an in-flight submission uses the same receipt and the same native thread", async () => {
      const root = project("mid-operation-restart");
      const rpcId = newId(),
        params = {
          token: "user-submit-once",
          text: "设备编辑保留修改前后的值。",
        };
      let b = await bridge(root);
      try {
        await b.finish(b.action("open"));
        fs.writeFileSync(path.join(root, "delay-start"), "");
        const sent = await b.action("teamRequest", params, rpcId);
        assert.ok(sent.ansOperation);
        await until(
          () => fs.existsSync(path.join(root, "running-start")),
          "external thread accepted",
        );
        const store = path.join(root, "test-threads.jsonl");
        const original = JSON.parse(fs.readFileSync(store, "utf8").trim());
        // Emulate an abruptly lost extension process after the CLI has accepted its work.
        await b.backend.terminate();
        b = await bridge(root);
        assert.equal(
          (await b.finish({ ansOperation: sent.ansOperation })).number,
          1,
        );
        await b.finish(b.action("teamRequest", params, rpcId));
        const round = (await b.read()).round;
        assert.equal(round.team.revision, 1);
        assert.equal(round.main, original.id);
        assert.deepEqual(
          round.intakes.map((i) => i.text),
          [params.text],
        );
        const threads = fs
          .readFileSync(store, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l));
        assert.equal(threads.filter((t) => t.ref === original.ref).length, 1);
        assert.deepEqual(b.diagnostics, []);
      } finally {
        await b.backend.stop();
      }
    }),
    test("multi-megabyte project snapshots arrive through bounded official IPC messages", async () => {
      const root = project("large-read");
      let b = await bridge(root);
      try {
        await b.finish(b.action("open"));
        const ref = path.join(root, "intake/active/ITER-1-conversation.json");
        fs.mkdirSync(path.dirname(ref), { recursive: true });
        // Astral characters and quotes stress JSON and UTF-16 chunk boundaries.
        const text = '设备"🐈"'.repeat(200000);
        fs.writeFileSync(
          ref,
          JSON.stringify({
            total: 1,
            turns: [
              {
                turnNumber: 1,
                status: "completed",
                messages: [
                  {
                    key: "I:1:1:u",
                    role: "user",
                    text,
                    thread: "test-main",
                    service: false,
                  },
                ],
              },
            ],
          }),
        );
        const other = project("unauthorized-read");
        const digest = createHash("sha256"),
          indices = [];
        let readCalls = 0,
          receiptedToken;
        const client = backendClient(
          {
            signal: new AbortController().signal,
            backend: {
              invoke: async (method, params) => {
                if (method === "read") readCalls++;
                if (method === "operationPart" && params.index === 1) {
                  // Continue the same transfer after the data source changed and the whole Host child was reloaded.
                  fs.writeFileSync(
                    ref,
                    JSON.stringify({ total: 0, turns: [] }),
                  );
                  await b.backend.terminate();
                  b = await bridge(root);
                  b.selectProject(other);
                  const denied = await b.invoke("operationPart", params);
                  assert.match(denied.ansError, /项目已切换/);
                  assert.equal(denied.text, undefined);
                  const blocked = await until(async () => {
                    const res = await b.invoke("operationStatus", {
                      token: params.token,
                    });
                    return res.state === "pending" ? false : res;
                  }, "project scope check after reload");
                  assert.equal(blocked.state, "error");
                  assert.match(blocked.message, /项目已切换/);
                  b.selectProject(root);
                }
                const res = await b.invoke(method, params);
                if (method === "read") receiptedToken = res.ansOperation;
                if (method === "operationPart") {
                  assert.equal(params.token, receiptedToken);
                  assert.equal(params.index, indices.length);
                  indices.push(params.index);
                  // Hash UTF-16 code units so a surrogate pair split across boundaries is included faithfully.
                  digest.update(Buffer.from(res.text, "utf16le"));
                }
                return res;
              },
            },
          },
          () => root,
        );
        const view = await client("read", { number: 1 });
        const json = JSON.stringify(view);
        assert.equal(
          digest.digest("hex"),
          createHash("sha256")
            .update(Buffer.from(json, "utf16le"))
            .digest("hex"),
        );
        assert.ok(Buffer.byteLength(json) > 2 * 1024 * 1024);
        assert.equal(view.round.intakes[0].text, text);
        assert.equal(readCalls, 1);
        assert.ok(indices.length > 1);
        const parts = path.join(
          root,
          "private-host-data",
          "operations-v1",
          "parts",
        );
        for (const suffix of ["bin", "json"])
          assert.equal(
            fs.statSync(path.join(parts, receiptedToken + "." + suffix)).mode &
              0o777,
            0o600,
          );
        timings.snapshotParts = indices.length;
        timings.snapshotBytes = Buffer.byteLength(json);
        assert.deepEqual(b.diagnostics, []);
      } finally {
        await b.backend.stop();
      }
    }),
    test("cold Work Graph slower than ten seconds leaves watchdog and operationStatus responsive", async () => {
      const root = project("slow-graph");
      fs.writeFileSync(path.join(root, "delay-graph"), "");
      let b = await bridge(root);
      try {
        const t = performance.now(),
          first = await b.begin("read", { number: 1 });
        assert.ok(first.ansOperation);
        await until(
          () => fs.existsSync(path.join(root, "running-graph")),
          "slow Python graph started",
        );
        const probe = await b.invoke("operationStatus", {
          token: first.ansOperation,
        });
        assert.equal(probe.state, "pending");
        const view = await b.finish(first);
        assert.equal(view.root, root);
        timings.slowGraphMs = Math.round(performance.now() - t);
        assert.ok(timings.slowGraphMs > 10000);
        timings.maxGraphRpcMs = Math.max(...b.durations.map((x) => x.ms));
        assert.deepEqual(b.diagnostics, []);
        await b.backend.stop();
        b = await bridge(root);
        assert.equal((await b.read()).root, root);
        assert.deepEqual(b.diagnostics, []);
      } finally {
        await b.backend.stop();
      }
    }),
  ]);
  console.log("watchdog timings " + JSON.stringify(timings));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
