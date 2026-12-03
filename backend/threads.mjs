import { spawn } from "node:child_process";
import fs from "node:fs";
import { disk, hash } from "./project.mjs";
import { atomic } from "./transaction.mjs";
import { readMeters } from "./meters.mjs";
import { codexRequest } from "./catalog.mjs";
function cli(args, input, root) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    // A workbench action is its own client. Do not accidentally inherit the installer thread.
    delete env.CODEX_THREAD_ID;
    delete env.CODEXHOST_THREAD_ID;
    const child = spawn("codexhost", [...args, "--format", "json"], {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 25000,
    });
    let output = "",
      err = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (s) => {
      output += s;
      if (output.length > 24_000_000) child.kill();
    });
    child.stderr.on("data", (s) => (err = (err + s).slice(-1500)));
    child.once("error", reject);
    child.once("close", (code) => {
      try {
        if (code !== 0) throw Error("CodexHost：" + (err || "命令未完成"));
        resolve(JSON.parse(output));
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
async function snapshot(root, id, args) {
  const snap = await cli(["thread", "read", id, ...args], null, root);
  if (
    snap.threadId !== id ||
    (snap.cwd && fs.realpathSync(snap.cwd) !== fs.realpathSync(root))
  )
    throw Error("会话与所选项目不匹配。");
  return snap;
}
const terminalMeters = new Map();
async function measuredResult(root, id) {
  const snap = await snapshot(root, id, ["--view", "result"]);
  if (snap.harnessId !== "codex" || !["completed","failed","interrupted","cancelled","canceled"].includes(snap.status)) return snap;
  const key = JSON.stringify([root,id,snap.turn?.turnId || ""]);
  let reading = terminalMeters.get(key);
  if (!reading || (!reading.value && Date.now() - reading.checked > 60000)) {
    reading = {value:(await readMeters(root,[id]))[id], checked:Date.now()};
    if (terminalMeters.size >= 256) terminalMeters.delete(terminalMeters.keys().next().value);
    terminalMeters.set(key,reading);
  }
  if (reading.value) snap.usage = reading.value;
  return snap;
}

export const nativeThreads = {
  async start(root, job, parent) {
    const ref = "urn:ans:sprint:" + job.requestId;
    const previous = await cli(
      ["thread", "list", "--ref", ref, "--cwd", root, "--limit", "2"],
      null,
      root,
    );
    if (previous.threads?.length === 1) return previous.threads[0].threadId;
    if (previous.threads?.length > 1)
      throw Error("派工引用匹配多个会话，请核对 " + ref);
    const opts = [
      "delegate",
      "start",
      "--harness",
      "codex",
      "--cwd",
      root,
      "--task-name",
      job.title,
      "--task-file",
      "-",
      "--ref",
      ref,
      "--request-id",
      job.requestId,
    ];
    if (parent) opts.push("--parent-thread", parent);
    let prompt = job.prompt;
    if (Buffer.byteLength(prompt, "utf8") > 180000) {
      if (!/^[0-9a-f-]{36}$/.test(job.requestId)) throw Error("派工编号错误");
      const rel = "wiki/iterations/inputs/" + job.requestId + ".md",
        src = disk(root),
        old = src.read(rel);
      if (old === null) atomic(src.file(rel), prompt, true);
      else if (old !== prompt) throw Error("岗位输入快照已变化，请核对。");
      prompt =
        "请先完整读取本任务的项目内工作单 " +
        rel +
        "（SHA-256 " +
        hash(prompt) +
        "），遵照工作单列出的角色、范围与交付协议执行。";
    }
    const reply = await cli(opts, prompt, root);
    if (!reply.threadId) throw Error("Host 未返回会话编号，请重试同一派工。");
    return reply.threadId;
  },
  result: measuredResult,
  async messages(root, id, from, to) {
    const snap = await snapshot(root, id, [
      "--view",
      "messages",
      "--from",
      String(from),
      "--to",
      String(to),
    ]);
    const missing = snap.turns.filter(
      (t) => t.turnId && !t.messages.some((m) => m.role === "user"),
    );
    if (missing.length)
      await codexRequest(async (request) => {
        for (const turn of missing) {
          let cursor,
            users = [];
          do {
            const p = await request("thread/items/list", {
              threadId: id,
              turnId: turn.turnId,
              limit: 100,
              deferOutput: { commandExecution: true, mcpToolCall: true },
              ...(cursor ? { cursor } : {}),
            });
            for (const { item } of p.data || [])
              if (item.type === "userMessage" && item.id) {
                const parts = (item.content || []).map((x) =>
                  x.type === "text"
                    ? x.text
                    : "[" + x.type + " · 原始附件见主会话]",
                );
                users.push({
                  id: item.id,
                  role: "user",
                  text: parts.join("\n") || "[请查看原始用户消息]",
                });
              }
            cursor = p.nextCursor;
          } while (cursor);
          turn.messages.unshift(...users);
        }
      });
    return snap;
  },
  send: (root, id, text) =>
    cli(["thread", "send", id, "--message-file", "-"], text, root),
  archive: (root, id) =>
    codexRequest(async (request) => {
      try {
        return await request("thread/archive", { threadId: id });
      } catch (error) {
        let cursor;
        do {
          const page = await request("thread/list", {
            cwd: root,
            archived: true,
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          if (page.data?.some((t) => t.id === id)) return;
          cursor = page.nextCursor;
        } while (cursor);
        throw error;
      }
    }),
};
