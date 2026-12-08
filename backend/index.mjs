// Host invokes have a hard ten-second deadline. Only the lightweight bridge runs on its IPC thread.
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import {
  HostGroupBridge,
  buildAnsGroupProtocol,
  findGroupRoomByThreadId,
  formatMemberLabel,
  formatMemberMentionLink,
  getGroupRoom,
  getRoomLeader,
  listGroupRooms,
  readGroupMemoryInfo,
  readGroupMessages,
  resolveHostDataDir,
  resolveMemberRef,
  sanitizeNoticeText,
  toJsonSafe,
} from "./group-bridge.mjs";
import { AnsMcpServer, ANS_MCP_TOOL_DEFINITIONS } from "./mcp-server.mjs";
import { buildStdioBridgeScript } from "./stdio-bridge-template.mjs";
import { formatIterationBrief } from "./rounds.mjs";
import {
  readDecisionLineage,
  syncDecisionLedger,
  listLessons,
  recallRoleLessons,
  saveRoleLesson,
  recordLessonReuse,
  updateLessonStatus,
  computeIterationMetrics,
  buildRoleRetroSuggestions,
  scanOrgEvolution,
  buildEvolutionProposal,
} from "./evolution.mjs";

const methods = ["projects", "inspectProject", "enterProject", "projectStatus", "roundAction", "roundTick", "read", "preview", "retro", "commit", "harnessInspect", "harnessSaveSource", "harnessSaveBindings", "harnessPreviewRole", "harnessImportRole", "groupList", "skillsOverview"];
const projectMethods = new Set(["read", "roundAction", "roundTick", "preview", "retro", "commit", "harnessSaveBindings", "skillsOverview"]);
const readMethods = new Set(["read", "projects", "inspectProject", "harnessInspect", "harnessPreviewRole", "groupList", "skillsOverview"]);
const DEFAULT_MCP_SETTINGS = { mcpEnabled: true, mcpPort: 39742, mcpToken: "", pollIntervalSec: 3 };
const HARNESS_ICON_IDS = ["codex", "claude-code", "grok", "opencode", "antigravity", "cursor-cli", "pi", "workbuddy", "copilot"];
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
        customHost:!!host,
        customHostMethods: host ? Object.keys(host).filter((k) => typeof host[k] === "function") : [],
        customDiscover:!!discover },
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
          else if (host && ["start","continue","send","messages","result","archive","groupList","groupRead","groupPost","groupRebind"].includes(m.method)) {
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
  const hostDataDir = resolveHostDataDir(ctx.dataDir);
  const bridge = new HostGroupBridge({ hostDataDir, ctx });
  const stdioBridgePath = path.join(ctx.dataDir, "mcp-stdio-bridge.mjs");
  const runtimeInfoPath = path.join(ctx.dataDir, "mcp-runtime.json");
  let mcpSettings = { ...DEFAULT_MCP_SETTINGS };

  function normalizeMcpSettings(raw) {
    const input = raw && typeof raw === "object" ? raw : {};
    const rawPort = Number(input.mcpPort);
    const mcpPort =
      Number.isInteger(rawPort) && (rawPort === 0 || (rawPort >= 1024 && rawPort <= 65535))
        ? rawPort
        : DEFAULT_MCP_SETTINGS.mcpPort;
    const rawPoll = Number(input.pollIntervalSec);
    const pollIntervalSec =
      Number.isInteger(rawPoll) && rawPoll >= 2 && rawPoll <= 30
        ? rawPoll
        : DEFAULT_MCP_SETTINGS.pollIntervalSec;
    return {
      mcpEnabled: typeof input.mcpEnabled === "boolean" ? input.mcpEnabled : DEFAULT_MCP_SETTINGS.mcpEnabled,
      mcpPort,
      mcpToken: typeof input.mcpToken === "string" ? input.mcpToken.trim() : "",
      pollIntervalSec,
    };
  }

  async function candidateProjectDirs() {
    const dirs = new Set();
    try {
      const s = await readSettings();
      if (typeof s?.projectDir === "string" && s.projectDir.trim()) dirs.add(s.projectDir.trim());
    } catch { /* ignore */ }
    try {
      const regPath = path.join(ctx.dataDir, "active-iterations.json");
      if (existsSync(regPath)) {
        const list = JSON.parse(readFileSync(regPath, "utf8"));
        if (Array.isArray(list)) for (const d of list) if (typeof d === "string" && d.trim()) dirs.add(d.trim());
      }
    } catch { /* ignore */ }
    return [...dirs];
  }

  function looksLikeAnsDir(dir) {
    if (!dir || typeof dir !== "string") return false;
    return existsSync(path.join(dir, ".ai", "tools", "work_graph.py")) || existsSync(path.join(dir, "wiki", "iterations"));
  }

  function readRoomBindingHint(dir) {
    try {
      const bPath = path.join(dir, ".ai", "runtime-bindings.json");
      if (existsSync(bPath)) {
        const doc = JSON.parse(readFileSync(bPath, "utf8"));
        if (doc?.groupChat?.defaultRoomId) return doc.groupChat.defaultRoomId;
      }
    } catch { /* ignore */ }
    return "";
  }

  async function resolveProjectForContext({ cwd = "", room = null } = {}) {
    if (cwd && looksLikeAnsDir(cwd)) return path.resolve(cwd);
    const candidates = await candidateProjectDirs();
    if (room?.roomId) {
      for (const dir of candidates) {
        if (!looksLikeAnsDir(dir)) continue;
        if (readRoomBindingHint(dir) === room.roomId) return dir;
        try {
          const snap = await call("read", {}, dir);
          if (snap?.round?.mainGroup?.roomId === room.roomId) return dir;
        } catch { /* ignore */ }
      }
      if (room.defaultCwd && looksLikeAnsDir(room.defaultCwd)) return path.resolve(room.defaultCwd);
    }
    for (const dir of candidates) if (looksLikeAnsDir(dir)) return dir;
    return "";
  }

  async function collectHarnessIcons() {
    const icons = {};
    if (typeof ctx?.harnesses?.describe !== "function") return icons;
    await Promise.all(
      HARNESS_ICON_IDS.map(async (id) => {
        const info = await bridge.describeHarness(id);
        if (info && (info.icon || info.iconUrl || info.iconSvg)) {
          icons[id] = info.iconSvg || info.iconUrl || info.icon;
        }
      }),
    );
    return icons;
  }

  async function enrichReadSnapshot(value) {
    if (!value || typeof value !== "object") return value;
    try {
      const [runtimeMap, bridgeStatus] = await Promise.all([
        within(bridge.getThreadRuntimeMap(), 400, new Map()),
        within(bridge.getBridgeStatus(), 300, { available: false, hasActivityApi: false, hasHarnessApi: false }),
      ]);
      const applyToJob = (job) => {
        if (!job?.thread) return;
        const rt = runtimeMap.get(job.thread);
        if (!rt) return;
        job.runtimeState = rt.state;
        job.pendingKind = rt.pendingKind;
        if (rt.harnessName && !job.harnessName) job.harnessName = rt.harnessName;
      };
      if (value.round) {
        for (const j of value.round.jobs || []) applyToJob(j);
        for (const l of value.round.lanes || []) for (const j of l.jobs || []) applyToJob(j);
        if (value.round.mainGroup) {
          const enriched = await bridge.enrichRoom(value.round.mainGroup, runtimeMap);
          if (enriched) {
            value.round.mainGroup = {
              ...value.round.mainGroup,
              members: enriched.members,
              liveActivity: enriched.liveActivity,
            };
          }
          const memInfo = await readGroupMemoryInfo(hostDataDir, value.round.mainGroup.roomId, value.round.mainGroup);
          value.round.mainGroup.memoryInfo = {
            exists: memInfo.exists,
            version: memInfo.version,
            bytes: memInfo.bytes,
            maxBytes: memInfo.maxBytes,
            hasAnsProtocol: memInfo.hasAnsProtocol,
          };
        }
      }
      value.liveBridge = bridgeStatus;
      value.mcpStatus = mcp.getStatus();
    } catch { /* Non-fatal live enrichment. */ }
    return value;
  }

  function localAnsSourceDir() {
    try {
      const cfgPath = path.join(ctx.dataDir, "ans-source.json");
      if (existsSync(cfgPath)) {
        const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
        if (cfg?.mode === "local" && typeof cfg.localPath === "string" && cfg.localPath.trim() && existsSync(cfg.localPath.trim())) {
          return cfg.localPath.trim();
        }
      }
    } catch { /* ignore */ }
    return "";
  }

  function readLatestRawIteration(projectDir, requestedNumber = 0) {
    if (!projectDir) return null;
    const iterDir = path.join(projectDir, "wiki", "iterations");
    if (!existsSync(iterDir)) return null;
    try {
      if (requestedNumber > 0) {
        const p = path.join(iterDir, `ITER-${requestedNumber}.json`);
        if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8"));
      }
      const files = fs
        .readdir ? null : null;
      void files;
      const list = [];
      for (let n = 1; n <= 99; n++) {
        const p = path.join(iterDir, `ITER-${n}.json`);
        if (existsSync(p)) list.push(p);
      }
      if (!list.length) return null;
      return JSON.parse(readFileSync(list.at(-1), "utf8"));
    } catch {
      return null;
    }
  }

  const mcp = new AnsMcpServer({
    hostDataDir,
    bridge,
    resolveProject: resolveProjectForContext,
    readProject: async (dir) => {
      const snap = await call("read", {}, dir);
      return enrichReadSnapshot(snap);
    },
    readSkills: async (dir, round) => {
      const harnessIcons = await collectHarnessIcons();
      return call("skillsOverview", { number: round?.number, harnessIcons }, dir);
    },
    recordProgress: async (dir, number, note) => {
      const { reusedLessons, ...cleanNote } = note || {};
      const res = await call("roundAction", { number, expectedRoot: dir, op: "agentProgressNote", ...cleanNote }, dir);
      const recordedReuse = [];
      if (Array.isArray(reusedLessons) && reusedLessons.length) {
        for (const item of reusedLessons.slice(0, 6)) {
          try {
            const updated = recordLessonReuse(dir, {
              lessonId: item.lessonId,
              taskId: cleanNote.taskId || "",
              role: cleanNote.role || cleanNote.actor || "",
              outcome: item.outcome || "confounded",
              evidence: cleanNote.candidateEvidence?.[0] || cleanNote.taskId || `ITER-${number}`,
              note: item.note || cleanNote.note || "",
            });
            if (updated) recordedReuse.push({ id: updated.id, status: updated.status, reuseCount: updated.reuseCount });
          } catch { /* Non-fatal lesson attribution update. */ }
        }
      }
      return recordedReuse.length ? { ...res, recordedReuse } : res;
    },
    recallLessons: async (dir, args) => {
      const recalled = recallRoleLessons({
        projectDir: dir,
        ansSourceDir: localAnsSourceDir(),
        role: args.role || "cross_role",
        signals: args.signals || [],
        queryText: args.query || "",
        maxItems: 3,
        maxChars: 650,
      });
      const lineage = args.includeDecisions !== false ? readDecisionLineage(dir) : null;
      return { recalled, lineage };
    },
    listBoundProjects: async () => {
      const dirs = await candidateProjectDirs();
      const out = [];
      for (const dir of dirs) {
        if (!looksLikeAnsDir(dir)) continue;
        try {
          const snap = await call("read", {}, dir);
          const roomId = snap?.round?.mainGroup?.roomId || readRoomBindingHint(dir);
          if (!roomId) continue;
          const pendingDecisions = (snap?.round?.decisionDesk?.items || []).filter(
            (d) => !d.status || ["open", "pending"].includes(d.status),
          ).length;
          out.push({
            roomId,
            root: dir,
            project: snap?.project || path.basename(dir),
            iterationNumber: snap?.round?.number || 0,
            phase: snap?.round?.phase || "idle",
            pendingDecisions,
          });
        } catch { /* skip unreadable project */ }
      }
      return out;
    },
  });

  async function writeMcpArtifacts() {
    try {
      await fs.mkdir(ctx.dataDir, { recursive: true });
      await fs.writeFile(stdioBridgePath, buildStdioBridgeScript(mcpSettings.mcpPort || 39742), {
        encoding: "utf8",
        mode: 0o755,
      });
      const st = mcp.getStatus();
      await fs.writeFile(
        runtimeInfoPath,
        `${JSON.stringify(
          toJsonSafe({
            running: st.running,
            url: st.url,
            sseUrl: st.sseUrl,
            port: st.port,
            pid: process.pid,
            updatedAt: new Date().toISOString(),
          }),
          null,
          2,
        )}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
    } catch { /* Non-fatal */ }
  }

  let activeMcpSignature = null;

  async function applyMcpConfig(rawSettings, { explicit = false } = {}) {
    const isTestStub = !!(host || discover);
    const hasExplicitToggle = typeof rawSettings?.mcpEnabled === "boolean";
    mcpSettings = normalizeMcpSettings(rawSettings);
    const shouldRun = isTestStub
      ? (explicit || hasExplicitToggle) && mcpSettings.mcpEnabled
      : mcpSettings.mcpEnabled;
    const desiredSignature = shouldRun
      ? JSON.stringify([mcpSettings.mcpPort, mcpSettings.mcpToken])
      : "stopped";
    const statusNow = mcp.getStatus();
    if (shouldRun) {
      const sameRunningConfig =
        statusNow.running &&
        activeMcpSignature === desiredSignature &&
        (mcpSettings.mcpPort === 0 || statusNow.port === mcpSettings.mcpPort);
      if (!sameRunningConfig) {
        await mcp.start({ port: mcpSettings.mcpPort, token: mcpSettings.mcpToken });
        activeMcpSignature = mcp.getStatus().running ? desiredSignature : null;
      }
    } else {
      if (statusNow.running || activeMcpSignature !== "stopped") {
        await mcp.stop();
      }
      activeMcpSignature = "stopped";
    }
    if (shouldRun || explicit) await writeMcpArtifacts();
    return mcp.getStatus();
  }

  void readSettings()
    .then((stored) => applyMcpConfig(stored))
    .catch(() => applyMcpConfig(DEFAULT_MCP_SETTINGS));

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
        let payload = params;
        if (action === "skillsOverview") {
          const harnessIcons = await within(collectHarnessIcons(), 500, {});
          payload = { ...params, harnessIcons };
        }
        let value = await call(action,payload,dir,op.submittedAt,op.id);
        if (action === "read") value = await enrichReadSnapshot(value);
        result = {state:"done",value};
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
  function directHandle(name, fn) {
    ctx.handle(name, async (raw = {}) => {
      const { _ansClient, _ansId: _ignored, ...params } = raw && typeof raw === "object" ? raw : {};
      const wrapped = _ansClient === 1;
      try {
        const value = await fn(params);
        return toJsonSafe(value);
      } catch (err) {
        if (wrapped) return { ansError: message(err) };
        throw err;
      }
    });
  }

  directHandle("mcpStatus", async () => ({
    mcp: mcp.getStatus(),
    bridge: await bridge.getBridgeStatus(),
    settings: {
      mcpEnabled: mcpSettings.mcpEnabled,
      mcpPort: mcpSettings.mcpPort,
      hasToken: Boolean(mcpSettings.mcpToken),
      pollIntervalSec: mcpSettings.pollIntervalSec,
    },
    stdioBridgePath,
    tools: ANS_MCP_TOOL_DEFINITIONS.map((t) => ({ name: t.name, description: t.description })),
  }));

  directHandle("mcpApplySettings", async (params) => {
    const current = await readSettings().catch(() => ({}));
    const { fromStorageChange, ...rest } = params && typeof params === "object" ? params : {};
    const mcpPatch = {};
    for (const key of ["mcpEnabled", "mcpPort", "mcpToken", "pollIntervalSec"]) {
      if (rest[key] !== undefined) mcpPatch[key] = rest[key];
    }
    const merged = { ...current, ...mcpPatch };
    if (!fromStorageChange && typeof ctx.writeSettings === "function") {
      await ctx.writeSettings(merged).catch(() => {});
    }
    const status = await applyMcpConfig(merged, { explicit: true });
    return {
      mcp: status,
      settings: {
        mcpEnabled: mcpSettings.mcpEnabled,
        mcpPort: mcpSettings.mcpPort,
        hasToken: Boolean(mcpSettings.mcpToken),
        pollIntervalSec: mcpSettings.pollIntervalSec,
      },
      stdioBridgePath,
    };
  });

  directHandle("sessionScope", async (params) => {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
    if (!sessionId) return { mode: "none", scopeId: null, roomId: null, memberId: null };
    const found = await findGroupRoomByThreadId(hostDataDir, sessionId);
    if (found) {
      return {
        mode: "group",
        scopeId: found.room.roomId,
        roomId: found.room.roomId,
        roomTitle: found.room.title,
        memberId: found.member.memberId,
      };
    }
    return { mode: "session", scopeId: `session:${sessionId}`, roomId: null, memberId: null };
  });

  directHandle("groupMessages", async (params) => {
    const roomId = typeof params.roomId === "string" ? params.roomId.trim() : "";
    if (!roomId) throw Error("需要群聊 roomId。");
    const limit = Number.isInteger(params.limit) && params.limit > 0 ? Math.min(params.limit, 30) : 12;
    const res = await readGroupMessages(hostDataDir, roomId, { limit, maxExcerptLength: 280 });
    return { roomId, ...res };
  });

  directHandle("groupSyncMemory", async (params) => {
    const roomId = typeof params.roomId === "string" ? params.roomId.trim() : "";
    if (!roomId) throw Error("需要群聊 roomId 才能同步共享群记忆。");
    const room = await getGroupRoom(hostDataDir, roomId);
    const projectDir = (typeof params.projectDir === "string" && params.projectDir.trim())
      || (await resolveProjectForContext({ room }));
    let iterationNumber = Number(params.iterationNumber || 0);
    if (!iterationNumber && projectDir) {
      try {
        const snap = await call("read", {}, projectDir);
        iterationNumber = snap?.round?.number || 0;
      } catch { /* ignore */ }
    }
    const mcpInfo = mcp.getStatus();
    const protocolBlock = buildAnsGroupProtocol({
      room,
      projectRoot: projectDir,
      iterationNumber,
      mcpUrl: mcpInfo.url || `http://127.0.0.1:${mcpSettings.mcpPort}/mcp`,
    });
    const res = await bridge.syncMemoryProtocol({
      roomId,
      protocolBlock,
      maxBytes: room?.memoryMaxBytes,
    });
    return { roomId, protocolBlock, ...res };
  });

  directHandle("groupPostBrief", async (params) => {
    const roomId = typeof params.roomId === "string" ? params.roomId.trim() : "";
    if (!roomId) throw Error("需要群聊 roomId。");
    const room = await bridge.enrichRoom(await getGroupRoom(hostDataDir, roomId));
    const projectDir = (typeof params.projectDir === "string" && params.projectDir.trim())
      || (await resolveProjectForContext({ room }));
    let content = typeof params.content === "string" ? params.content.trim() : "";
    let snap = null;
    if (!content && projectDir) {
      snap = await enrichReadSnapshot(await call("read", {}, projectDir));
      content = formatIterationBrief(snap, snap?.round, room, { compact: params.compact !== false });
    }
    const clean = sanitizeNoticeText(content || "ANS 迭代态势更新").slice(0, 1950);
    const bridgeStatus = await bridge.getBridgeStatus();
    if (bridgeStatus.available) {
      const posted = await bridge.postGroupMessage({ roomId, content: clean, notice: true });
      return { roomId, seq: posted?.message?.seq ?? null, brief: clean, channel: "http-bridge" };
    }
    if (projectDir && snap?.round?.number) {
      const posted = await call("roundAction", {
        number: snap.round.number,
        expectedRoot: projectDir,
        op: "groupPostBrief",
        content: clean,
      }, projectDir);
      return { ...posted, channel: "cli" };
    }
    throw Error("本机 CodexHost 外部 API 不可用且未绑定可写迭代，无法发送群战报。");
  });

  directHandle("groupFollowUp", async (params) => {
    const roomId = typeof params.roomId === "string" ? params.roomId.trim() : "";
    if (!roomId) throw Error("需要群聊 roomId。");
    const room = await getGroupRoom(hostDataDir, roomId);
    if (!room) throw Error("未找到对应群聊房间。");
    let target = null;
    if (params.targetMode === "leader") target = getRoomLeader(room);
    if (!target && params.targetMemberId) {
      target = room.members.find((m) => m.memberId === String(params.targetMemberId).trim()) || null;
    }
    if (!target && params.target) target = resolveMemberRef(room, String(params.target));
    if (!target) target = getRoomLeader(room);

    const leader = getRoomLeader(room);
    const custom = typeof params.message === "string" ? params.message.trim() : "";
    const taskLabel = params.taskId
      ? `${params.taskId}${params.taskTitle ? `「${sanitizeNoticeText(params.taskTitle)}」` : ""}`
      : "本轮任务";
    const mention = target ? formatMemberMentionLink(target) : "";
    const tail =
      leader && target && target.memberId !== leader.memberId
        ? `，完成后请向领队 ${formatMemberLabel(leader)} 汇报并在 ANS 工作台保留证据。`
        : "，请在 ANS 工作台同步最新进展。";
    const content = custom
      ? `${mention ? mention + " " : ""}${custom}`
      : `${mention ? mention + " " : ""}请跟进 ${taskLabel}${tail}`;
    const bridgeStatus = await bridge.getBridgeStatus();
    if (bridgeStatus.available) {
      const posted = await bridge.postGroupMessage({
        roomId,
        content,
        targetMemberIds: target?.memberId ? [target.memberId] : undefined,
        replyToSeq: Number.isInteger(params.replyToSeq) ? params.replyToSeq : undefined,
        notice: false,
      });
      return {
        roomId,
        seq: posted?.message?.seq ?? null,
        targetName: target ? formatMemberLabel(target) : null,
        targetMuted: target?.status === "muted",
        channel: "http-bridge",
      };
    }
    const projectDir = (typeof params.projectDir === "string" && params.projectDir.trim())
      || (await resolveProjectForContext({ room }));
    if (projectDir) {
      const snap = await call("read", {}, projectDir);
      if (snap?.round?.number) {
        return call("roundAction", {
          number: snap.round.number,
          expectedRoot: projectDir,
          op: "groupFollowUp",
          targetMode: params.targetMode,
          targetMemberId: target?.memberId || "",
          taskId: params.taskId || "",
          message: custom,
        }, projectDir);
      }
    }
    throw Error("本机 CodexHost 外部 API 与群聊 CLI 均不可用，请复制文案手动 @ 跟进。");
  });

  directHandle("sidebarResolveDecision", async (params) => {
    const roomId = typeof params.roomId === "string" ? params.roomId.trim() : "";
    const room = roomId ? await getGroupRoom(hostDataDir, roomId) : null;
    const projectDir =
      (typeof params.projectDir === "string" && params.projectDir.trim()) ||
      (await resolveProjectForContext({ room }));
    if (!projectDir) throw Error("未绑定本地 ANS 项目目录，无法记录决定。");
    let number = Number(params.number || 0);
    if (!number) {
      const snap = await call("read", {}, projectDir);
      number = snap?.round?.number || 0;
    }
    if (!number) throw Error("当前项目没有活动迭代。");
    const payload = {
      number,
      expectedRoot: projectDir,
      op: "resolveDecision",
      channel: "panel",
      entryPoint: "sidebar",
      decisionId: String(params.decisionId || ""),
      version: String(params.version || ""),
      option: String(params.option || ""),
      ...(typeof params.owner === "string" && params.owner.trim() ? { owner: params.owner.trim() } : {}),
      ...(typeof params.text === "string" && params.text.trim() ? { text: params.text.trim() } : {}),
      ...(typeof params.baseOption === "string" && params.baseOption.trim() ? { baseOption: params.baseOption.trim() } : {}),
      ...(Array.isArray(params.tasks) ? { tasks: params.tasks } : {}),
      ...(Array.isArray(params.criteria) ? { criteria: params.criteria } : {}),
      ...(Array.isArray(params.goals) ? { goals: params.goals } : {}),
      ...(Array.isArray(params.intakes) ? { intakes: params.intakes } : {}),
      ...(typeof params.stance === "string" && params.stance ? { stance: params.stance } : {}),
      ...(Array.isArray(params.qaNotes) ? { qaNotes: params.qaNotes } : {}),
    };
    const result = await call("roundAction", payload, projectDir, new Date().toISOString(), randomUUID());
    const receipt = result?.receipt || null;
    if (roomId && params.postNotice !== false) {
      try {
        const bridgeStatus = await bridge.getBridgeStatus();
        if (bridgeStatus.available) {
          const stanceText = receipt?.stanceLabel ? ` · 立场：${receipt.stanceLabel}` : "";
          const qaBrief = Array.isArray(receipt?.qaNotes) && receipt.qaNotes.length
            ? ` · 确认要点：${receipt.qaNotes.map((x) => x.answer).join("；").slice(0, 180)}`
            : "";
          const noticeText = sanitizeNoticeText(
            `[ANS 决策留痕] 已在侧栏工作台确认「${receipt?.title || params.title || params.decisionId}」` +
            `（选项：${receipt?.label || params.option}${stanceText}${qaBrief}）`
          ).slice(0, 600);
          await bridge.postGroupMessage({ roomId, content: noticeText, notice: true });
        }
      } catch { /* Non-fatal notice failure must not mask persisted receipt. */ }
    }
    return { ok: true, number, projectDir, receipt, result };
  });

  directHandle("decisionAskAi", async (params) => {
    const roomId = typeof params.roomId === "string" ? params.roomId.trim() : "";
    if (!roomId) throw Error("需要绑定群聊 roomId 才能召唤 AI 领队问答引导。");
    const room = await getGroupRoom(hostDataDir, roomId);
    if (!room) throw Error("未找到对应群聊房间。");
    const leader = getRoomLeader(room);
    const mention = leader ? formatMemberMentionLink(leader) : "";
    const title = sanitizeNoticeText(params.title || "当前待决事项");
    const scope = sanitizeNoticeText(params.scope || "");
    const stanceHint = params.stanceLabel ? `用户当前倾向「${sanitizeNoticeText(params.stanceLabel)}」立场。` : "";
    const userQuestion = typeof params.question === "string" && params.question.trim()
      ? `\n用户补充关切：${sanitizeNoticeText(params.question.trim()).slice(0, 400)}`
      : "";
    const optionsLines = Array.isArray(params.options) && params.options.length
      ? "\n候选三立场：\n" + params.options.slice(0, 4).map((o) =>
          `- [${sanitizeNoticeText(o.stanceLabel || o.stance || "选项")}] ${sanitizeNoticeText(o.title || o.label || "")}${o.summary ? `：${sanitizeNoticeText(o.summary)}` : ""}`
        ).join("\n")
      : "";
    const content =
      `${mention ? mention + " " : ""}请针对 ANS 工作台待决事项「${title}」` +
      `${params.decisionId ? `（${sanitizeNoticeText(params.decisionId)}）` : ""}做一轮问答引导：` +
      `${scope ? `\n范围：${scope}` : ""}` +
      `${optionsLines}` +
      `${stanceHint ? `\n${stanceHint}` : ""}` +
      `${userQuestion}` +
      `\n请简明对比「保守 / 均衡 / 积极」三种选择的取舍，并向我提 1 个最关键的确认问题帮助我锁定目标（仅做分析与问答引导，绝不代人批准或擅自执行；最终我将在工作台点击确认并保留决策留痕）。`;
    const bridgeStatus = await bridge.getBridgeStatus();
    if (!bridgeStatus.available) {
      throw Error("本机 CodexHost 外部 API 不可用，请复制引导文案在群聊手动 @ 领队。");
    }
    const posted = await bridge.postGroupMessage({
      roomId,
      content: content.slice(0, 1950),
      targetMemberIds: leader?.memberId ? [leader.memberId] : undefined,
      notice: false,
    });
    return {
      ok: true,
      roomId,
      seq: posted?.message?.seq ?? null,
      targetName: leader ? formatMemberLabel(leader) : null,
      channel: "http-bridge",
    };
  });

  directHandle("evolutionOverview", async (params) => {
    const projectDir =
      (typeof params.projectDir === "string" && params.projectDir.trim()) ||
      (await resolveProjectForContext({}));
    const rawRound = projectDir ? readLatestRawIteration(projectDir, Number(params.number || 0)) : null;
    const ansDir = localAnsSourceDir();
    const candidates = await candidateProjectDirs();
    if (projectDir && !candidates.includes(projectDir)) candidates.unshift(projectDir);
    const lineage = projectDir ? readDecisionLineage(projectDir) : { decisions: [], questions: [], counts: {} };
    const lessons = projectDir ? listLessons(projectDir, "project") : [];
    const metrics = computeIterationMetrics(projectDir, rawRound);
    const retroSuggestions = projectDir && rawRound ? buildRoleRetroSuggestions(projectDir, rawRound) : [];
    const orgEvolution = scanOrgEvolution({ projectDirs: candidates, ansSourceDir: ansDir });
    return {
      projectDir: projectDir || "",
      ansSourceDir: ansDir,
      lineage,
      lessons,
      metrics,
      retroSuggestions,
      orgEvolution,
    };
  });

  directHandle("evolutionSyncLedger", async (params) => {
    const projectDir =
      (typeof params.projectDir === "string" && params.projectDir.trim()) ||
      (await resolveProjectForContext({}));
    if (!projectDir) throw Error("未连接本地 ANS 项目，无法同步决策谱系。");
    const rawRound = readLatestRawIteration(projectDir, Number(params.number || 0));
    if (!rawRound) throw Error("当前项目尚无迭代记录可同步。");
    const synced = syncDecisionLedger(projectDir, rawRound);
    return {
      projectDir,
      ...synced,
      lineage: readDecisionLineage(projectDir),
    };
  });

  directHandle("evolutionSaveLesson", async (params) => {
    const projectDir =
      (typeof params.projectDir === "string" && params.projectDir.trim()) ||
      (await resolveProjectForContext({}));
    if (!projectDir) throw Error("未连接本地 ANS 项目，无法保存角色经验。");
    const saved = saveRoleLesson(projectDir, params);
    return { ok: true, projectDir, lesson: saved };
  });

  directHandle("evolutionUpdateLesson", async (params) => {
    const projectDir =
      (typeof params.projectDir === "string" && params.projectDir.trim()) ||
      (await resolveProjectForContext({}));
    if (!projectDir) throw Error("未连接本地 ANS 项目，无法更新角色经验。");
    if (params.op === "reuse") {
      const updated = recordLessonReuse(projectDir, params);
      if (!updated) throw Error(`未找到经验记录：${params.lessonId || ""}`);
      return { ok: true, projectDir, lesson: updated };
    }
    const updated = updateLessonStatus(projectDir, params.lessonId, params);
    return { ok: true, projectDir, lesson: updated };
  });

  directHandle("evolutionDraftProposal", async (params) => {
    const projectDir =
      (typeof params.projectDir === "string" && params.projectDir.trim()) ||
      (await resolveProjectForContext({}));
    const ansDir = localAnsSourceDir();
    const candidates = await candidateProjectDirs();
    if (projectDir && !candidates.includes(projectDir)) candidates.unshift(projectDir);
    const org = scanOrgEvolution({ projectDirs: candidates, ansSourceDir: ansDir });
    const target = org.candidates.find((c) => c.clusterId === params.clusterId);
    if (!target) throw Error("未找到对应的组织进化候选条目，请刷新后重试。");
    return buildEvolutionProposal(target, params.stance || "balanced");
  });

  directHandle("liveOverview", async (params) => {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
    const explicitRoomId = typeof params.roomId === "string" ? params.roomId.trim() : "";
    const [rawRooms, runtimeMap, bridgeStatus] = await Promise.all([
      listGroupRooms(hostDataDir),
      bridge.getThreadRuntimeMap(),
      bridge.getBridgeStatus(),
    ]);
    const rooms = await Promise.all(
      rawRooms.map(async (r) => {
        const enriched = await bridge.enrichRoom(r, runtimeMap);
        const mem = await readGroupMemoryInfo(hostDataDir, r.roomId, r);
        return {
          ...enriched,
          memoryInfo: {
            exists: mem.exists,
            version: mem.version,
            bytes: mem.bytes,
            maxBytes: mem.maxBytes,
            hasAnsProtocol: mem.hasAnsProtocol,
          },
        };
      }),
    );

    let sessionRoomId = null;
    let sessionMember = null;
    if (sessionId) {
      const found = await findGroupRoomByThreadId(hostDataDir, sessionId);
      if (found) {
        sessionRoomId = found.room.roomId;
        sessionMember = found.member;
      }
    }

    let room = null;
    if (explicitRoomId) {
      room = rooms.find((r) => r.roomId === explicitRoomId) || null;
    } else if (sessionRoomId) {
      room = rooms.find((r) => r.roomId === sessionRoomId) || null;
    } else if (rooms.length > 0) {
      room = rooms[0];
    }

    const projectDir = (typeof params.projectDir === "string" && params.projectDir.trim())
      || (await resolveProjectForContext({ room }));
    let snapshot = null;
    let skills = null;
    if (projectDir) {
      try {
        snapshot = await enrichReadSnapshot(await call("read", {}, projectDir));
        const harnessIcons = await within(collectHarnessIcons(), 400, {});
        skills = await call("skillsOverview", { number: snapshot?.round?.number, harnessIcons }, projectDir);
      } catch { /* Keep room live view even if project read fails. */ }
    }
    if (!room && snapshot?.round?.mainGroup?.roomId) {
      room = rooms.find((r) => r.roomId === snapshot.round.mainGroup.roomId) || snapshot.round.mainGroup;
    }
    const brief = snapshot
      ? formatIterationBrief(snapshot, snapshot.round, room, { compact: false })
      : "";
    const recentMessages = room?.roomId
      ? (await readGroupMessages(hostDataDir, room.roomId, { limit: 8 })).messages
      : [];

    return {
      mode: room ? "group" : "project",
      boundSessionRoomId: sessionRoomId,
      sessionMember,
      room,
      rooms,
      projectDir,
      snapshot,
      skills,
      brief,
      recentMessages,
      bridge: bridgeStatus,
      mcp: mcp.getStatus(),
      settings: {
        mcpEnabled: mcpSettings.mcpEnabled,
        mcpPort: mcpSettings.mcpPort,
        hasToken: Boolean(mcpSettings.mcpToken),
        pollIntervalSec: mcpSettings.pollIntervalSec,
      },
      stdioBridgePath,
      tools: ANS_MCP_TOOL_DEFINITIONS.map((t) => ({ name: t.name, description: t.description })),
    };
  });

  return () => {
    closing = true;
    clearInterval(cleanup);
    writer.stop();
    reader.stop();
    return mcp.stop();
  };
}
