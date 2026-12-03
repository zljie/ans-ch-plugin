import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// The app server owns the project IDs and their root membership.
export async function codexRequest(run) {
  const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
    cwd: os.tmpdir(),
    stdio: ["pipe", "pipe", "ignore"],
  });
  let id = 0,
    pending, closedError;
  const lines = createInterface({ input: child.stdout });
  const fail = (error) => { closedError = error; pending?.reject(error); };
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.on("exit", () => fail(new Error("Codex 项目服务已退出")));
  lines.on("line", (line) => {
    let reply;
    try {
      reply = JSON.parse(line);
    } catch {
      return;
    }
    if (!pending || reply.id !== pending.id) return;
    if (reply.error) pending.reject(new Error(reply.error.message));
    else pending.resolve(reply.result);
  });
  const timer = setTimeout(() => {
    fail(new Error("Codex 本地服务响应超时"));
    child.kill();
  }, 12000);
  function request(method, params) {
    if (closedError) return Promise.reject(closedError);
    return new Promise((resolve, reject) => {
      pending = { id: ++id, resolve, reject };
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }
  try {
    await request("initialize", {
      clientInfo: { name: "ans_sprint", version: "1.10.0" },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write('{"method":"initialized"}\n');
    return await run(request);
  } finally {
    clearTimeout(timer);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

export function listProjects() {
  return codexRequest(async (request) => {
    const projects = [];
    const seen = new Set();
    let cursor;
    do {
      const result = await request("project/list", {
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      for (const p of result.data) {
        const roots = [];
        for (const r of p.roots ?? []) {
          if (typeof r.path !== "string" || !path.isAbsolute(r.path)) continue;
          try {
            const dir = fs.realpathSync(r.path);
            if (fs.statSync(dir).isDirectory() && !roots.includes(dir))
              roots.push(dir);
          } catch {
            /* A project root can be offline. */
          }
        }
        projects.push({ id: p.id, name: p.name, roots });
      }
      cursor = result.nextCursor;
      if (cursor && seen.has(cursor)) throw Error("Codex 项目分页异常");
      seen.add(cursor);
    } while (cursor);
    return projects;
  });
}
