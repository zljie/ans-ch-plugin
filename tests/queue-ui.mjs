import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const base = fileURLToPath(new URL("../", import.meta.url));
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://queue.test/**", (route) => {
    const file = new URL(route.request().url()).pathname;
    if (file === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="zh-CN"><meta charset=utf-8><main class="ans"></main>' });
    if (!/^\/(?:shared|page)\/[a-z-]+\.mjs$/.test(file)) return route.abort();
    return route.fulfill({ contentType: "text/javascript", body: fs.readFileSync(path.join(base, file)) });
  });
  await page.goto("https://queue.test/");
  await page.evaluate(async () => {
    const { attentionBar } = await import("/page/attention.mjs");
    if(attentionBar({phase:"build",jobs:[{key:"q",kind:"build",task:"TASK-090",title:"常规等待",active:true,status:"queued",queueState:"dependency",dependencyReasons:["TASK-089"]}]},()=>{},()=>{}) !== null)
      throw Error("a build job waiting only on its predecessor is not an urgent human action");
    const { roundPanel } = await import("/page/rounds.mjs");
    const at = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    const common = { number: 8, jobs: [], carried: [], intakes: [], outcomes: {}, guide: [], stories: [], plan: [], goals: [], tasks: [] };
    const pm = { key: "pm", title: "产品经理", kind: "pm", status: "queued", queueState: "ready", submittedAt: at(28), readyAt: at(12.5), queueWaitMs: 12500 };
    const lane = { ...common, phase: "pm", id: "GOAL-007", goals: ["GOAL-007"], jobs: [pm], queue: { readyCount: 1, oldestReady: { title: "产品经理", waitMs: 12500 } } };
    const dep = { key: "dev", title: "开发", kind: "build", status: "queued", queueState: "dependency", dependencyReasons: ["TASK-1 等待交接"] };
    const qa = { key: "qa", name: "测试", title: "测试", role: "test_agent", kind: "adviser", status: "running", queueState: "human", waitingFor: "测试数据由谁提供？", thread: "qa-native" };
    const arch = { key: "arch", title: "架构师", kind: "architect", status: "queued", queueState: "dispatching", firstAttemptAt: at(3), queueWaitMs: 300 };
    const director = { key: "d", title: "导演汇总", kind: "synthesis", status: "running", queueState: "running", submittedAt: at(364), readyAt: at(361.5), startedAt: at(357), checkedAt: Date.now(), firstAttemptAt: at(360), queueWaitMs: 1500, submitToAttemptMs: 4000 };
    const root = { ...common, phase: "goals", lanes: [lane], issues: [], issueRows: [], draftRows: [], questions: [],
      replySuggestions: [], decisionHistory: [], goals: ["GOAL-007"], jobs: [dep, qa, director, arch, pm],
      team: { phase: "synthesis", revision: 1, request: "设备编辑留痕", members: [qa], director },
      queue: { readyCount: 1, dispatchingCount: 1, dependencyCount: 1, humanCount: 1, oldestReady: { key: pm.key, goal: lane.id, title: "产品经理", readyAt: pm.readyAt, waitMs: 12500 } } };
    window.calls = [];
    window.show = (which = "", section="runs") => {
      const shell=document.querySelector("main");
      const {toolbar,content}=roundPanel(shell, {root:"/fixture",selectedNumber:8,nextNumber:9,round:root,cards:[],goals:[]},
        async(op,p)=>window.calls.push([op,p]),()=>{},which,id=>window.show(id,"runs"),
        {section,navigate:(target,options={})=>window.show(options.goal||"",target)});
      shell.replaceChildren(...[toolbar,content].filter(Boolean));
    };
    window.advancePM = () => {
      Object.assign(pm, { status: "running", queueState: "running", submittedAt: at(87.789), readyAt: at(85.234), firstAttemptAt: at(84), startedAt: at(83), queueWaitMs: 1234, submitToAttemptMs: 3789, thread: "pm-thread" });
      lane.queue = { readyCount: 0 };
      window.show(lane.id);
    };
    window.legacy = () => {
      root.team = null;
      root.jobs = [{ key: "old", kind: "director", title: "历史导演", status: "queued", queuedAt: at(3600) }];
      root.phase = "closed";
      root.queue = null; root.lanes = [];
      window.show();
    };
    window.show();
  });
  const runs = page.locator(".agent-runs");
  const summary = runs.locator("summary");
  assert.match(await summary.innerText(), /Agent 运行 · 5/);
  assert.match(await summary.innerText(), /本轮待派工 1.*正在派工 1.*等待依赖 1.*等待答复 1.*最久等待 12 秒 · GOAL-007 · 产品经理/);
  await summary.click();
  const row = (title) => runs.locator(".job-line").filter({ has: page.locator("strong", { hasText: title }) });
  assert.match(await row("架构师").innerText(), /正在派工/);
  assert.match(await row("架构师").innerText(), /就绪至首次派工 300 毫秒/);
  assert.match(await row("开发").innerText(), /等待依赖/);
  assert.match(await row("开发").innerText(), /TASK-1 等待交接/);
  assert.doesNotMatch(await row("开发").innerText(), /就绪后已等/);
  assert.match(await row("测试").innerText(), /等待人工答复/);
  assert.match(await row("测试").innerText(), /测试数据由谁提供/);
  assert.match(await row("导演汇总").innerText(), /会话启动至今/);
  await page.evaluate(()=>window.show("","plan"));
  const team = page.getByRole("region", { name: "团队交付方案" });
  assert.equal(await team.getByRole("link", {name:"进入测试会话答复"}).getAttribute("href"), "codex://threads/qa-native");
  assert.match(await team.locator(".job-line").filter({hasText:"导演汇总"}).innerText(), /Host 最近核对/);
  await page.getByRole("button", { name: /GOAL-007 · 产品经理拆分 · 等待首次派工/ }).click();
  assert.match(await summary.innerText(), /本 Goal 待派工 1/);
  assert.match(await row("产品经理").innerText(), /就绪后已等 12 秒/);
  assert.match(await row("产品经理").innerText(), /提交至今/);
  assert.ok(await runs.evaluate((n) => n.open));
  await page.evaluate(() => window.advancePM());
  assert.match(await row("产品经理").innerText(), /就绪至首次派工 1\.2 秒/);
  assert.match(await row("产品经理").innerText(), /提交至首次派工 3\.7 秒/);
  assert.match(await row("产品经理").innerText(), /首次派工至会话启动 1 秒/);
  assert.match(await row("产品经理").innerText(), /Agent 运行中/);
  assert.match(await row("产品经理").innerText(), /会话启动至今/);
  await page.evaluate(() => window.legacy());
  await summary.click();
  assert.match(await row("历史导演").innerText(), /最后记录 · 已入队/);
  assert.doesNotMatch(await runs.innerText(), /提交至今|最久等待|就绪后已等|启动至今|NaN/);
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  assert.deepEqual(errors, []);
  console.log("PASS " + process.version + " · 迭代与 Goal 队列、依赖、答复深链、选案→PM 首派、独立运行时间、去重及旧版历史");
} finally {
  await browser.close();
}
