import { spawn } from "node:child_process";
import fs from "node:fs";
import { disk, hash } from "./project.mjs";
import { atomic } from "./transaction.mjs";
import { readMeters } from "./meters.mjs";
import { codexRequest } from "./catalog.mjs";
import { readStoredGroupRooms, readStoredGroupMessages } from "./harness.mjs";
import {
  HostGroupBridge,
  formatMemberMentionLink,
  getGroupRoom,
  resolveHostDataDir,
  resolveMemberRef,
  sanitizeNoticeText,
} from "./group-bridge.mjs";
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
      ...(job.hostRole
        ? ["--role", job.hostRole, ...(job.harness ? ["--harness", job.harness] : [])]
        : ["--harness", job.harness || "codex"]),
      ...(job.model ? ["--model", job.model] : []),
      ...(job.thinking ? ["--thinking", job.thinking] : []),
      "--cwd",
      root,
      ...(job.worktree ? ["--worktree", job.worktree] : []),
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
  async continue(root, threadId, job) {
    if (!threadId) throw Error("缺少可复用的会话编号。");
    let previousTurnId = job.previousTurnId || "";
    if (!previousTurnId) {
      try {
        const before = await measuredResult(root, threadId);
        previousTurnId = before?.turn?.turnId || "";
      } catch { /* best-effort turn guard capture */ }
    }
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
    const reply = await cli(
      ["thread", "send", threadId, "--message-file", "-"],
      prompt,
      root,
    );
    return {
      threadId: reply?.threadId || threadId,
      turnId: reply?.turnId || "",
      delivery: reply?.delivery || "",
      previousTurnId,
    };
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
  async groupList(root, threadId = "") {
    const args = ["group", "list", ...(threadId ? ["--thread", threadId] : [])];
    try {
      const res = await cli(args, null, root);
      const rawRooms = Array.isArray(res?.rooms)
        ? res.rooms
        : Array.isArray(res)
          ? res
          : [];
      const storedById = new Map(
        readStoredGroupRooms().map((r) => [r.roomId, r]),
      );
      const rooms = rawRooms.map((item) => {
        const roomId = item.roomId || item.room?.roomId || "";
        const stored = storedById.get(roomId);
        return {
          ...(stored || {}),
          roomId,
          title: item.title || item.room?.title || stored?.title || "未命名群聊",
          defaultCwd: item.defaultCwd || stored?.defaultCwd || "",
          lastSeq: Number(item.lastSeq ?? stored?.lastSeq ?? 0),
          updatedAt: item.updatedAt || stored?.updatedAt || "",
          members: item.members || stored?.members || [],
        };
      });
      return { cliSupported: true, rooms };
    } catch (err) {
      if (/unknown command ['"]?group['"]?/i.test(err.message)) {
        return {
          cliSupported: false,
          cliNotice:
            "当前本机 CodexHost CLI 尚未开放 group 子命令，以下为本地只读发现的群聊；升级 CodexHost 后即可启用群聊发言与自动换绑。",
          rooms: readStoredGroupRooms(),
        };
      }
      throw err;
    }
  },
  async groupRead(root, roomId, fromSeq = 1, limit = 100) {
    const args = [
      "group",
      "read",
      roomId,
      "--from",
      String(Math.max(1, fromSeq)),
      "--limit",
      String(Math.max(1, Math.min(200, limit))),
    ];
    try {
      const res = await cli(args, null, root);
      return {
        roomId: res.roomId || roomId,
        messages: Array.isArray(res.messages) ? res.messages : [],
        hasMore: !!res.hasMore,
      };
    } catch (err) {
      if (/unknown command ['"]?group['"]?/i.test(err.message)) {
        return readStoredGroupMessages(roomId, fromSeq, limit);
      }
      throw err;
    }
  },
  async groupPost(root, roomId, { message, to = [], targetMemberIds = [], notice = false }) {
    const args = ["group", "post", roomId];
    if (notice) {
      args.push("--notice");
    } else {
      for (const handle of to || []) {
        const clean = String(handle || "").trim();
        if (clean) args.push("--to", clean.startsWith("@") ? clean : "@" + clean);
      }
    }
    args.push("--message-file", "-");
    const wire = notice ? sanitizeNoticeText(String(message || "")) : String(message || "");
    try {
      return await cli(args, wire, root);
    } catch (err) {
      if (/unknown command ['"]?group['"]?/i.test(err.message)) {
        const hostDataDir = resolveHostDataDir();
        const bridge = new HostGroupBridge({ hostDataDir });
        const st = await bridge.getBridgeStatus();
        if (st.available) {
          let ids = Array.isArray(targetMemberIds) ? [...targetMemberIds] : [];
          let content = wire;
          if (!notice && !ids.length && Array.isArray(to) && to.length) {
            const room = await getGroupRoom(hostDataDir, roomId);
            if (room) {
              const resolved = to.map((ref) => resolveMemberRef(room, ref)).filter(Boolean);
              ids = [...new Set(resolved.map((m) => m.memberId))];
              if (resolved.length && !content.includes("group-member://")) {
                const links = resolved.map((m) => formatMemberMentionLink(m)).filter(Boolean).join(" ");
                if (links) content = `${links} ${content}`;
              }
            }
          }
          return bridge.postGroupMessage({
            roomId,
            content,
            targetMemberIds: notice ? undefined : ids,
            notice,
          });
        }
        throw Error(
          "当前本机 CodexHost CLI 尚未开放 `codexhost group post` 且外部 API 未就绪，请确认 Host 运行后重试。",
        );
      }
      throw err;
    }
  },
  async groupRebind(root, roomId, { member, threadId, redeliverFrom, note }) {
    const args = [
      "group",
      "member",
      "rebind",
      roomId,
      "--member",
      member,
      "--thread",
      threadId,
    ];
    if (Number.isSafeInteger(redeliverFrom) && redeliverFrom >= 1)
      args.push("--redeliver-from", String(redeliverFrom));
    if (note) args.push("--note", String(note).slice(0, 200));
    try {
      return await cli(args, null, root);
    } catch (err) {
      if (/unknown command ['"]?group['"]?/i.test(err.message)) {
        throw Error(
          "当前本机 CodexHost CLI 尚未开放 `codexhost group member rebind`，请升级 CodexHost 后启用自动席位换绑。",
        );
      }
      throw err;
    }
  },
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
