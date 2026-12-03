// Host invokes have a hard ten-second deadline. Only the lightweight bridge runs on its IPC thread.
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { Worker } from "node:worker_threads";

const methods = ["projects", "inspectProject", "enterProject", "projectStatus", "roundAction", "roundTick", "read", "preview", "retro", "commit", "harnessInspect", "harnessSaveSource", "harnessSaveBindings", "harnessPreviewRole", "harnessImportRole", "groupList"];
const projectMethods = new Set(["read", "roundAction", "roundTick", "preview", "retro", "commit", "harnessSaveBindings"]);
const readMethods = new Set(["read", "projects", "inspectProject", "harnessInspect", "harnessPreviewRole", "groupList"]);
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const message = err => String(err?.message || err || "操作未完成").slice(0, 3000);
const digest = value => createHash("sha256").update(JSON.stringify(value, (_key, item) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key,item[key]])) : item)).digest("hex");
const partChars = 64 * 1024;
const receiptLifetime = 7 * 86400000;
const partLifetime = 5 * 60000;

async function loadFile(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (err) { if (err.code === "ENOENT") return null; throw err; }
}
async function writeFile(file, bytes) {
  await fs.mkdir(path.dirname(file), {recursive:true});
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    const fd = await fs.open(tmp, "wx", 0o600);
    try { await fd.writeFile(bytes); await fd.sync(); } finally { await fd.close(); }
    await fs.rename(tmp, file);
  } finally { await fs.rm(tmp, {force:true}); }
}

const saveFile = (file, row) => writeFile(file, JSON.stringify(row));
async function within(promise, ms, fallback) {
  let timer;
  try { return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); })]); }
  finally { clearTimeout(timer); }
}

export function activate(ctx, discover, host) {
  const clock = new SharedArrayBuffer(4), readers = new Map(), ops = new Map();
  const receiptsDir = path.join(ctx.dataDir, "operations-v1");
  const file = (kind, id) => path.join(receiptsDir, kind, id + ".json");
  let closing = false, next = 0, settingsTask;
  const readSettings = () => {
    if (!settingsTask) settingsTask = Promise.resolve().then(() => ctx.readSettings()).finally(() => { settingsTask = null; });
    return settingsTask;
  };
  function startWorker(readOnly, onExit) {
    const child = new Worker(new URL("./worker.mjs", import.meta.url), {
      execArgv: [], workerData: { dataDir:ctx.dataDir, extensionDir:ctx.extensionDir, readOnly, clock,
        customHost:!!host, customDiscover:!!discover },
    });
    const outstanding = new Map();
    let failure;
    const fail = (error) => {
      failure = error;
      for (const req of outstanding.values()) req.reject(error);
      outstanding.clear();
    };
    child.on("error", fail);
    child.on("exit", code => {
      fail(Error(closing ? "插件正在重新加载。" : "后台工作线程已退出（" + code + "），请核对原操作记录。"));
      onExit();
    });
    child.on("message", async m => {
      if (closing) return;
      if (m.type === "result") {
        const req = outstanding.get(m.id);
        if (!req) return;
        outstanding.delete(m.id);
        if (m.error) req.reject(Error(m.error)); else req.resolve(m.value);
      } else if (m.type === "bridge") {
        try {
          let value;
          if (m.method === "readSettings") value = await readSettings();
          else if (m.method === "stableRead" && readOnly) value = await writer.call("__readStable", m.args[0], m.args[1]);
          else if (m.method === "discover" && discover) value = await discover();
          else if (host && ["start","send","messages","result","archive","groupList","groupRead","groupPost","groupRebind"].includes(m.method)) {
            if (typeof host[m.method] !== "function") {
              if (m.method === "groupList") value = { cliSupported: false, rooms: [] };
              else throw Error("当前 Host 替身未实现 " + m.method + "。");
            } else value = await host[m.method](...m.args);
          }
          else throw Error("未知的后台操作。");
          if (!closing) child.postMessage({type:"bridgeReply", id:m.id, value});
        } catch (e) {
          if (!closing) child.postMessage({type:"bridgeReply", id:m.id, error:message(e)});
        }
      }
    });
    return {
      call(action, params, dir, submittedAt, operationId) {
        if (closing || failure) return Promise.reject(failure || Error("插件正在重新加载。"));
        return new Promise((resolve, reject) => {
          const id = ++next;
          outstanding.set(id, {resolve,reject});
          try { child.postMessage({type:"request",id,action,params,dir,submittedAt,operationId}); }
          catch (err) { outstanding.delete(id); reject(err); }
        });
      },
      stop() { fail(Error("插件正在重新加载。")); void child.terminate().catch(() => {}); },
    };
  }
  function engine(readOnly) {
    let worker, restart, failedStarts = 0;
    function start() {
      clearTimeout(restart);
      const began = Date.now();
      worker = startWorker(readOnly, () => {
        worker = null;
        if (!readOnly) {
          const count = new Int32Array(clock);
          // A dead writer can leave the epoch odd. Its journal is recovered by the next writer read or mutation.
          if (Atomics.load(count,0) % 2) Atomics.add(count,0,1);
        }
        if (closing) return;
        failedStarts = Date.now() - began < 1000 ? failedStarts + 1 : 0;
        if (!readOnly) {
          restart = setTimeout(() => { if (!closing && !worker) start(); }, Math.min(30000, 250 * 2 ** Math.min(failedStarts,7)));
          restart.unref?.();
        }
      });
    }
    start();
    return {
      call(action,params,dir,submittedAt,operationId) {
        if (closing) return Promise.reject(Error("插件正在重新加载。"));
        if (!worker) start();
        return worker.call(action,params,dir,submittedAt,operationId);
      },
      stop() { clearTimeout(restart); worker?.stop(); },
    };
  }
  const writer = engine(false), reader = engine(true);

  function call(action, params, dir, submittedAt, operationId) {
    if (!readMethods.has(action)) return writer.call(action, params, dir, submittedAt, operationId);
    const key = JSON.stringify([action, params, dir]);
    if (!readers.has(key)) {
      readers.set(key, reader.call(action, params, dir, submittedAt, operationId).finally(() => readers.delete(key)));
    }
    return readers.get(key);
  }
  const partFile = id => path.join(receiptsDir,"parts",id + ".bin");
  const infoFor = op => ({submittedAt:op.submittedAt,signature:op.signature, dir:op.dir, expectedRoot:op.expectedRoot, at:Date.now()});
  async function prepare(op, result) {
    if (result.state !== "done") return result;
    const json = JSON.stringify(result.value ?? null);
    if (Buffer.byteLength(json) <= 1500000) return result;
    // Pin large transfers on disk so another completion cannot evict an active reader.
    const row = {...infoFor(op), state:"parts", count:Math.ceil(json.length / partChars)};
    await writeFile(partFile(op.id), Buffer.from(json,"utf16le"));
    await saveFile(file("parts",op.id),row);
    return row;
  }
  function finish(op, data) {
    op.state = data.state;
    if (data.state === "done") op.json = JSON.stringify(data.value ?? null);
    else if (data.state === "parts") op.count = data.count;
    else op.error = data.message;
    op.finished = Date.now();
    op.signal();
    // Keep only recent read results in the parent isolate, whose old-space limit is 128 MiB.
    let bytes = 0, count = 0;
    for (const row of [...ops.values()].reverse()) {
      if (!row.finished || row === op) continue;
      bytes += (row.json?.length || 0) * 2;
      if (++count > 128 || bytes > 16 * 1024 * 1024 || row.finished < Date.now() - 600000) ops.delete(row.id);
    }
  }
  function create(id) {
    let signal;
    const done = new Promise(r => { signal = r; });
    const op = {id, state:"pending", done, signal, submittedAt:new Date().toISOString()};
    ops.set(id, op);
    return op;
  }
  function portable(op) {
    if (op.state === "pending") return {state:"pending"};
    if (op.state === "error") return {state:"error",message:op.error};
    if (op.state === "parts") return {state:"parts",count:op.count};
    return {state:"done",value:JSON.parse(op.json)};
  }
  function durable(action, p) {
    return action === "enterProject" || action === "commit" || (action === "roundAction" && !["chat","sync","listGroups"].includes(p.op));
  }
  async function run(op, action, params, signature, lookupOnly = false) {
    try {
      const persist = lookupOnly || durable(action, params);
      let pending;
      if (persist || op.provided) {
        const completed = await loadFile(file("done",op.id)) || await loadFile(file("parts",op.id));
        if (completed) {
          Object.assign(op,{signature:completed.signature,dir:completed.dir,expectedRoot:completed.expectedRoot});
          await fs.rm(file("pending",op.id), {force:true});
          finish(op, completed);
          return;
        }
        pending = await loadFile(file("pending",op.id));
      }
      if (pending) {
        op.signature = pending.signature;
        op.submittedAt = pending.submittedAt || null;
        ({action, params} = pending);
      } else if (lookupOnly) throw Error("操作收据已失效，请刷新并核对原项目记录。");
      if (closing) throw Error("插件正在重新加载。");
      let dir = pending?.dir;
      if (dir === undefined && projectMethods.has(action)) dir = String((await readSettings()).projectDir || "").trim();
      op.dir = dir;
      op.expectedRoot = params.expectedRoot;
      if (persist && !pending) await saveFile(file("pending",op.id), {action,params,dir,signature,submittedAt:op.submittedAt,at:Date.now()});
      let result;
      try {
        if (pending && !(action === "roundAction" && ["open","say","teamRequest","teamRevise","teamPick","resolveDecision","enableDecisions"].includes(params.op)))
          throw Error("后台在上次操作期间重新加载。请在原项目核对已保存的结果后再操作。");
        if (closing) throw Error("插件正在重新加载。");
        result = {state:"done",value:await call(action,params,dir,op.submittedAt,op.id)};
      } catch (err) {
        if (closing) throw err; // Leave the pending receipt for recovery in the next activation.
        result = {state:"error",message:message(err)};
      }
      result = await prepare(op,result);
      if ((persist || pending) && !closing) {
        await saveFile(file("done",op.id), {...result,...infoFor(op)});
        await fs.rm(file("pending",op.id), {force:true});
      }
      finish(op,result);
    } catch (err) { finish(op,{state:"error",message:message(err)}); }
  }
  function receipt(id) {
    if (typeof id !== "string" || !uuid.test(id)) return null;
    if (ops.has(id)) return ops.get(id);
    const op = create(id);
    void run(op,null,null,null,true);
    return op;
  }
  async function sameProject(op, expectedRoot) {
    if (expectedRoot !== undefined && op.expectedRoot !== undefined && expectedRoot !== op.expectedRoot) return false;
    return op.dir === undefined || op.dir === String((await readSettings()).projectDir || "").trim();
  }
  const wrongProject = "项目已切换，请回到原项目核对本次操作。";
  for (const action of methods) {
    ctx.handle(action, async (raw = {}) => {
      const {_ansClient, _ansId, ...params} = raw || {};
      const wrapped = _ansClient === 1;
      try {
        const id = _ansId || randomUUID();
        if (typeof id !== "string" || !uuid.test(id)) throw Error("无效的操作收据。");
        const signature = digest([action,params]);
        let op = ops.get(id);
        if (!op) {
          op = create(id);
          op.signature = signature;
          op.provided = !!_ansId;
          void run(op,action,params,signature);
        }
        if (op.signature && signature !== op.signature) throw Error("操作编号已用于不同请求。");
        await within(op.done, wrapped ? 350 : 1800, null);
        if (op.signature && signature !== op.signature) throw Error("操作编号已用于不同请求。");
        if (op.state === "pending") return {ansOperation:id};
        const allowed = await within(sameProject(op,params.expectedRoot),350,null);
        if (allowed === false) throw Error(wrongProject);
        if (allowed === null || op.state === "parts") return {ansOperation:id};
        if (op.state === "error") throw Error(op.error);
        return JSON.parse(op.json);
      } catch (err) {
        if (wrapped) return {ansError:message(err)};
        throw err;
      }
    });
  }
  ctx.handle("operationStatus", async ({token,expectedRoot} = {}) => {
    const op = receipt(token);
    if (!op) return {state:"error",message:"无效的操作收据。"};
    if (op.state === "pending") return {state:"pending"};
    try {
      const allowed = await within(sameProject(op,expectedRoot),350,null);
      if (allowed === null) return {state:"pending"};
      return allowed ? portable(op) : {state:"error",message:wrongProject};
    } catch (error) { return {state:"error",message:message(error)}; }
  });
  ctx.handle("operationPart", async ({token,index,expectedRoot} = {}) => {
    if (typeof token !== "string" || !uuid.test(token) || !Number.isSafeInteger(index) || index < 0)
      return {ansError:"无效的分段收据。"};
    const read = async () => {
      const op = ops.get(token)?.state === "parts" ? ops.get(token) : await loadFile(file("parts",token));
      if (!op || index >= op.count) throw Error("分段结果已失效，请重新读取。");
      if (!await sameProject(op,expectedRoot)) throw Error(wrongProject);
      const fd = await fs.open(partFile(token),"r");
      try {
        const buf = Buffer.alloc(partChars * 2);
        const {bytesRead} = await fd.read(buf,0,buf.length,index * buf.length);
        if (!bytesRead) throw Error("分段结果不完整，请重新读取。");
        const last = index === op.count - 1;
        if (last || op.finishedTransfer || !op.touched || Date.now() - op.touched > 30000) {
          op.touched = Date.now();
          op.finishedTransfer = last;
          // After the final part, keep a short retry window. Active transfers renew their five-minute lease.
          const stamp = new Date(op.touched - (last ? partLifetime - 45000 : 0));
          await Promise.all([fd.utimes(stamp,stamp),fs.utimes(file("parts",token),stamp,stamp)]);
        }
        return {text:buf.toString("utf16le",0,bytesRead)};
      } finally { await fd.close(); }
    };
    try { return await within(read(),1800,{ansError:"读取分段超时，请用原收据重试。"}); }
    catch (e) { return {ansError:message(e)}; }
  });
  async function prune(kind,lifetime) {
    const directory = path.join(receiptsDir,kind);
    for (const name of await fs.readdir(directory).catch(() => [])) {
      if (closing) return;
      if (!uuid.test(path.parse(name).name)) continue;
      const target = path.join(directory,name), info = await fs.stat(target).catch(() => null);
      if (info && info.mtimeMs < Date.now() - lifetime) await fs.rm(target,{force:true});
    }
  }
  const cleanup = setInterval(() => void prune("parts",partLifetime).catch(() => {}), 30000);
  cleanup.unref?.();
  // Resume only durable user submissions. Other interrupted writes must be checked against project records.
  void (async () => {
    const pending = await fs.readdir(path.join(receiptsDir,"pending")).catch(() => []);
    for (const name of pending) {
      if (closing) return;
      if (name.endsWith(".json")) receipt(name.slice(0,-5));
    }
    await prune("done",receiptLifetime);
    await prune("parts",partLifetime);
  })().catch(() => {});
  return () => { closing = true; clearInterval(cleanup); writer.stop(); reader.stop(); };
}
