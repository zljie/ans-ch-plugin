import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
// Only the writer changes files. A concurrent reader retries if any multi-file commit crossed its read.
let counter, depth = 0;
export function useTransactionClock(buffer) { counter = new Int32Array(buffer); }
export function transactionVersion() { return counter ? Atomics.load(counter, 0) : 0; }
function changing(fn) {
  if (!counter) return fn();
  if (depth++ === 0) Atomics.add(counter, 0, 1);
  try { return fn(); } finally { if (--depth === 0) Atomics.add(counter, 0, 1); }
}
export function atomic(file, text, exclusive = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), ".ans-" + randomUUID());
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (exclusive) fs.linkSync(temp, file);
    else {
      if (fs.existsSync(file))
        fs.chmodSync(temp, fs.statSync(file).mode & 0o777);
      fs.renameSync(temp, file);
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
export function recover(src, journal) {
  if (fs.existsSync(journal)) return changing(() => rollback(src, journal));
}
function rollback(src, journal) {
  if (!fs.existsSync(journal)) return;
  for (const f of JSON.parse(fs.readFileSync(journal, "utf8")).reverse()) {
    const current = src.read(f.path);
    if (current === f.before) continue;
    if (current !== f.after)
      throw Error("中断恢复时发现外部修改，请保留文件并核对：" + f.path);
    if (f.before === null) fs.unlinkSync(src.file(f.path));
    else atomic(src.file(f.path), f.before);
  }
  fs.unlinkSync(journal);
}
export function commit(src, changes, journal) {
  return changing(() => writeChanges(src, changes, journal));
}
function writeChanges(src, changes, journal) {
  for (const f of changes)
    if (src.read(f.path) !== f.before)
      throw Error("正本自预览后已修改，请重新预览：" + f.path);
  const writes = changes.filter((f) => f.before !== f.after);
  if (!writes.length) return;
  atomic(journal, JSON.stringify(writes), true);
  try {
    for (const f of writes) {
      if (src.read(f.path) !== f.before) throw Error("写入冲突：" + f.path);
      atomic(src.file(f.path), f.after, f.before === null);
    }
  } catch (e) {
    recover(src, journal);
    throw e;
  }
  fs.unlinkSync(journal);
}
