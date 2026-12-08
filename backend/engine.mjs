import { listProjects } from "./catalog.mjs";
import { binding, inspect, enterProject } from "./onboarding.mjs";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { disk, sample, hash, projectView } from "./project.mjs";
import { preview, retro } from "./planning.mjs";

import { nativeThreads } from "./threads.mjs";
import { roundService, roundView, automatic } from "./rounds.mjs";
import { atomic, commit, recover, transactionVersion } from "./transaction.mjs";
import {
  inspectHarness,
  saveAnsSource,
  saveBindings,
  previewImportRole,
  importHostRole,
} from "./harness.mjs";
import { buildSkillsOverview } from "./skills.mjs";
export function startEngine(ctx, discover = listProjects, host = nativeThreads, readOnly = false) {
  let catalog = null,
    catalogTime = 0;
  const jobs = new Map();
  async function projects(force = false) {
    if (force || !catalog || Date.now() - catalogTime > 15000) {
      catalog = await discover();
      catalogTime = Date.now();
    }
    return catalog;
  }
  const flow = roundService(host, ctx.extensionDir, ctx.dataDir);
  const registry = path.join(ctx.dataDir, "active-iterations.json");
  const roots = new Set(
    !readOnly && fs.existsSync(registry)
      ? JSON.parse(fs.readFileSync(registry, "utf8"))
      : [],
  );
  function watch(root, enabled) {
    if (roots.has(root) === enabled) return;
    enabled ? roots.add(root) : roots.delete(root);
    atomic(registry, JSON.stringify([...roots]));
  }
  const auto = automatic;
  const previews = new Map();
  let tail = Promise.resolve();
  async function handle(action, params = {}, boundDir, submittedAt, operationId) {
    if (action === "projects") return projects(true);
    if (action === "harnessSaveSource") {
      return saveAnsSource(ctx.dataDir, params);
    }
    if (
      action === "harnessInspect" ||
      action === "harnessPreviewRole" ||
      action === "harnessImportRole" ||
      action === "groupList" ||
      action === "skillsOverview"
    ) {
      const dir =
        boundDir ?? String((await ctx.readSettings()).projectDir || "").trim();
      let src = null;
      if (dir) {
        try {
          src = disk(dir);
        } catch {
          src = null;
        }
      }
      if (action === "groupList") {
        const cwd = src?.root || process.cwd();
        return typeof host.groupList === "function"
          ? host.groupList(cwd, params.threadId || "")
          : { cliSupported: false, rooms: [] };
      }
      if (action === "skillsOverview") {
        let round = null;
        if (src && !src.sample) {
          try {
            const pv = projectView(src);
            round = roundView(src, pv, params.number).round;
          } catch {
            round = null;
          }
        }
        return buildSkillsOverview({
          src,
          dataDir: ctx.dataDir,
          round,
          scope: params.scope || "auto",
          includeGlobal: params.includeGlobal === true,
          harnessIcons: params.harnessIcons || {},
        });
      }
      if (action === "harnessInspect")
        return inspectHarness(src, ctx.dataDir, params.scope || "auto");
      if (action === "harnessPreviewRole")
        return previewImportRole(src, ctx.dataDir, params);
      const journal = src
        ? path.join(ctx.dataDir, "kickoff-" + hash(src.root).slice(0, 20) + ".pending")
        : null;
      if (src && journal) recover(src, journal);
      return importHostRole(src, ctx.dataDir, params, journal);
    }
    if (action === "projectStatus") {
      const job = jobs.get(params.token);
      if (!job) throw Error("接入状态已失效，请重新选择项目。");
      if (job.error) throw Error(job.error);
      return job.result
        ? { ready: true, result: job.result }
        : { ready: false };
    }
    if (action === "inspectProject" || action === "enterProject") {
      const project = (await projects(action === "enterProject")).find(
        (p) => p.id === params.id,
      );
      if (!project) throw Error("该 Codex Project 已不可用，请刷新列表。");
      if (!params.root && action === "inspectProject") {
        const bound = project.roots.find((r) => binding(r).id === project.id);
        return { bound: bound || "", roots: project.roots };
      }
      const info = inspect(project, params.root);
      if (action === "inspectProject" || info.ready) return info;
      if (params.confirm !== true) throw Error("首次接入需确认初始化。");
      for (const [token, j] of jobs) {
        if (j.result || j.error) continue;
        if (j.id === info.id && j.root === info.root) return { token };
        if (j.id === info.id || j.root === info.root)
          throw Error("此项目或目录正在初始化，请稍候。");
      }
      for (const [token, j] of jobs)
        if (j.result || j.error) jobs.delete(token);
      const token = randomUUID(),
        job = { root: info.root, id: info.id };
      jobs.set(token, job);
      setImmediate(async () => {
        try {
          job.result = await enterProject(ctx, project, params);
        } catch (e) {
          job.error = e.message;
        }
      });
      return { token };
    }
    const dir = boundDir ?? String((await ctx.readSettings()).projectDir || "").trim();
    if (!readOnly && boundDir !== undefined && dir !== String((await ctx.readSettings()).projectDir || "").trim())
      throw Error("项目已切换，请在原项目核对或重新打开操作。");
    const src = dir ? disk(dir) : sample(ctx.extensionDir, params.phase);
    const journal = path.join(
      ctx.dataDir,
      "kickoff-" + hash(src.root).slice(0, 20) + ".pending",
    );
    if (action === "read" || action === "__readStable") {
      const viewNow = () => {
        const view = projectView(src), config = dir ? binding(src.root) : {};
        return { ...view, ...(dir ? roundView(src, view, params.number) : {}),
          projectId: config.id || "", project: config.name || view.project, root: dir ? src.root : "", settingsRoot: dir };
      };
      if (action === "__readStable") {
        if (dir) recover(src, journal);
        return viewNow();
      }
      // Ordinary reads bypass the writer. If a commit overlaps, finish once in its serial queue.
      const version = transactionVersion();
      if (!(version % 2) && (!dir || !fs.existsSync(journal))) {
        try {
          const result = viewNow();
          if (transactionVersion() === version && (!dir || !fs.existsSync(journal))) return result;
        } catch (e) {
          if (transactionVersion() === version && (!dir || !fs.existsSync(journal))) throw e;
        }
      }
      return ctx.stableRead(params, dir);
    }
    if (dir) recover(src, journal);
    if (params.expectedRoot !== undefined && params.expectedRoot !== src.root)
      throw Error("当前项目已切换，请重新打开操作。");
    if (!src.writeable)
      throw Error("写入需要连接含 .ai/tools/work_graph.py 的可信 ANS 项目。");
    if (action === "harnessSaveBindings") {
      return saveBindings(src, params, journal);
    }
    if (action === "roundAction") {
      if (
        [
          "open",
          "plan",
          "approveGoals",
          "enableDecisions","bindGroup","resolveDecision","question","applyReply","approveOne","teamRequest","teamRevise","teamRetry","teamAddRole","teamPick",
          "refineCarry",
          "build",
          "test",
          "review",
          "retry",
          "revise",
        ].includes(params.op)
      )
        watch(src.root, true);
      return flow.action(src, projectView(src), params, journal, submittedAt, operationId);
    }
    if (action === "roundTick") {
      if (params.expectedRoot !== src.root) throw Error("项目已切换");
      const latest = flow.all(src)[0];
      if (latest?.number === params.number && auto(latest))
        scheduleWake(src, await flow.tick(src,latest,journal), journal);
      return true;
    }
    if (action === "preview" && flow.all(src).length)
      throw Error("请通过本轮导演规划和任务核对进入构建。");
    if (action === "commit") {
      const p = previews.get(params.token);
      if (!p || p.root !== src.root || Date.now() > p.until)
        throw Error("预览已过期或项目已切换，请重新预览。");
      if (p.newNumber && projectView(src).nextNumber !== p.newNumber)
        throw Error("正本自预览后已修改：迭代编号已被使用，请重新预览。");
      commit(src, p.changes, journal);
      previews.delete(params.token);
      return true;
    }
    const p = action === "retro" ? retro(src, params) : preview(src, params);
    for (const [key, v] of previews)
      if (v.until < Date.now()) previews.delete(key);
    if (previews.size >= 32) previews.delete(previews.keys().next().value);
    const token = randomUUID();
    previews.set(token, {
      root: src.root,
      changes: p.changes,
      newNumber: p.newNumber,
      until: Date.now() + 900000,
    });
    return { token, goal: p.goal, files: p.changes };
  }
  for (const action of [
    "__readStable",
    "projects",
    "inspectProject",
    "enterProject",
    "projectStatus",
    "roundAction",
    "roundTick",
    "read",
    "preview",
    "retro",
    "commit",
    "harnessInspect",
    "harnessSaveSource",
    "harnessSaveBindings",
    "harnessPreviewRole",
    "harnessImportRole",
    "groupList",
    "skillsOverview",
  ])
    ctx.handle(action, (params, dir, submittedAt, operationId) => new Promise((resolve,reject) => {
      enqueue(async () => {
        const result = await handle(action, params, dir, submittedAt, operationId);
        resolve(result);
        // The explicit approval gets one PM dispatch before the next project's maintenance step.
        if (action === "roundAction" && ["teamPick","approveOne","resolveDecision"].includes(params.op) && result?.goal) {
          try {
            const src = disk(params.expectedRoot);
            const journal = path.join(ctx.dataDir, "kickoff-" + hash(src.root).slice(0,20) + ".pending");
            await flow.startApprovedPM(src,params.number,result.goal,journal);
          } catch (e) { console.error("ANS 已批准 Goal 的首次派工暂未推进，将由巡检恢复",result.goal,String(e.message).slice(0,300)); }
        }
      }).catch(e => { reject(e); });
    }));
  function enqueue(operation) {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }
  let polling = false, stopped = false, lastFirst;
  function scheduleWake(src, hint, journal) {
    if (!hint?.completedTask || stopped) return;
    // Give already queued operator actions a turn, and dispatch at most one successor per completion.
    setImmediate(() => {
      if (!stopped)
        void enqueue(() =>
          stopped ? undefined : flow.startUnblocked(src, hint, journal),
        ).catch((e) =>
          console.error(
            "ANS 解除依赖后的首次派工暂未完成，巡检将继续",
            String(e.message),
          ),
        );
    });
  }
  async function poll() {
    if (readOnly || polling || stopped || !roots.size) return;
    polling = true;
    try {
      const active = [...roots], first = (active.indexOf(lastFirst) + 1) % active.length;
      lastFirst = active[first];
      for (let i = 0; i < active.length && !stopped; i++) {
        const root = active[(first + i) % active.length];
        await enqueue(async () => {
          if (stopped || !roots.has(root)) return;
          try {
            const src = disk(root), journal = path.join(ctx.dataDir, "kickoff-" + hash(src.root).slice(0,20) + ".pending");
            recover(src,journal);
            const latest = flow.all(src)[0];
            if (auto(latest)) scheduleWake(src, await flow.tick(src,latest,journal), journal);
            else watch(root,false);
          } catch (e) { console.error("ANS 调度检查失败",String(e.message).slice(0,300)); }
        });
        // Deliver any foreground messages that arrived during synchronous filesystem work.
        if (i + 1 < active.length) await new Promise(resolve => setImmediate(resolve));
      }
    } finally { polling = false; }
  }
  const timer = setInterval(() => { void poll().catch(e => console.error("ANS 巡检失败",String(e.message))); },5000);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
    previews.clear();
  };
}
