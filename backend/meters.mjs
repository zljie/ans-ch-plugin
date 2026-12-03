// Read only accounting records from a Codex-owned rollout matched to this thread and project.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexRequest } from "./catalog.mjs";

function slice(fd, offset, length) {
  const bytes = Buffer.alloc(length);
  return bytes.subarray(0, fs.readSync(fd,bytes,0,length,offset)).toString("utf8");
}

export function rolloutMeter(thread, root, id, home = process.env.CODEX_HOME || path.join(os.homedir(),".codex")) {
  if (!thread?.path || thread.id !== id || !thread.cwd) return null;
  let fd;
  try {
    const project = fs.realpathSync(root), location = fs.realpathSync(thread.path);
    if (fs.realpathSync(thread.cwd) !== project) return null;
    const rel = path.relative(fs.realpathSync(home),location), parts = rel.split(path.sep);
    if (!["sessions","archived_sessions"].includes(parts[0]) || !path.basename(rel).endsWith("-"+id+".jsonl")) return null;
    fd = fs.openSync(location,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const size = fs.fstatSync(fd).size;
    const header = slice(fd,0,Math.min(size,262144)).split("\n",1)[0];
    const meta = JSON.parse(header);
    if (meta.type !== "session_meta" || meta.payload.id !== id || fs.realpathSync(meta.payload.cwd) !== project) return null;
    // Long transcripts remain out of the board. Only the last complete cumulative host counter is relevant.
    const offset = Math.max(0,size - 2097152);
    const lines = slice(fd,offset,size-offset).split("\n");
    if (offset) lines.shift();
    for (const line of lines.reverse()) {
      if (!line.slice(0,300).includes('"token_count"')) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      const count = record.payload?.info?.total_token_usage?.total_tokens;
      if (record.type === "event_msg" && record.payload.type === "token_count" && Number.isSafeInteger(count) && count >= 0)
        return {totalTokens:count, source:"codex-token-count"};
    }
  } catch { /* Missing, archived or unsupported accounting is reported as unknown. */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return null;
}

export async function readMeters(root, ids) {
  const result = {};
  ids = ids.filter(id => typeof id === "string" && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id));
  if (!ids.length) return result;
  // Each app-server batch has a bounded lifetime. One unavailable historical thread does not discard other readings.
  for (let i = 0; i < ids.length; i += 12) {
    try {
      await codexRequest(async request => {
        for (const id of ids.slice(i,i+12)) {
          try {
            const data = await request("thread/read",{threadId:id,includeTurns:false});
            const meter = rolloutMeter(data.thread,root,id);
            if (meter) result[id] = meter;
          } catch { /* Closed or unmetered thread. */ }
        }
      });
    } catch { /* Host disconnected; keep the observed subset. */ }
  }
  return result;
}
