import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { fixture } from "./team.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const source = process.env.ANS_LAYOUT_PAGE_SOURCE || repo;
const kit = process.argv[2] || process.env.ANS_TEST_KIT;
if (!kit) throw Error("Usage: node tests/layout.mjs /path/to/ANS-project");
const { chromium } = createRequire(import.meta.url)(
  process.env.PLAYWRIGHT_CORE_PATH || "playwright-core",
);
const nav = ["迭代看板", "决策与规划", "执行与交接", "Review / Retro"];
const columns = ["待细化", "就绪", "进行中", "待验收", "完成"];
let browser;
const a = fixture(kit, {}, 3),
  b = fixture(kit);
const site = "https://ans-layout.test/";
const records = JSON.parse(
  fs.readFileSync(path.join(repo, "assets/equipment.json")),
);
const button = (p, name) => p.getByRole("button", { name, exact: true });
const tab = (p, name) => p.getByRole("tab", { name, exact: true });
const shotDir = process.env.ANS_LAYOUT_SHOTS;
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
async function selected(page, name) {
  await page.getByRole("tab", { name, exact: true, selected: true }).waitFor();
  assert.equal(
    await page.getByRole("tabpanel").count(),
    1,
    "exactly one module is shown",
  );
}
async function go(page, name) {
  await tab(page, name).click();
  await selected(page, name);
}
async function geometry(page) {
  return page.locator(".board .lane").evaluateAll((lanes) => {
    const rect = (n) => {
      const r = n.getBoundingClientRect();
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        right: Math.ceil(r.right),
        bottom: Math.ceil(r.bottom),
      };
    };
    return lanes.map((lane) => ({
      column: lane.getAttribute("aria-label"),
      header: rect(lane.querySelector("header")),
      first: rect(lane.querySelector(".card,.empty")),
    }));
  });
}
async function screenshot(page, w, h, kind) {
  if (process.env.ANS_BOARD_PREVIEW && w === 1440 && kind === "board") {
    await page.waitForFunction(
      () => !document.querySelector(".sync-notice")?.textContent.trim(),
    );
    await page
      .locator(".ans-body")
      .screenshot({ path: process.env.ANS_BOARD_PREVIEW });
  }
  if (shotDir)
    await page.screenshot({
      path: path.join(shotDir, kind + "-" + w + "x" + h + ".png"),
    });
}
try {
  for (const [ref, data] of Object.entries(records)) a.put(ref, data);
  await a.rpc("roundAction", { number: 2, expectedRoot: a.root, op: "open" });
  await a.act("open");
  // Import a legacy director draft, then create its failed PM dispatch through the normal approval RPC.
  await a.act("chat");
  await a.act("say", { text: "请复核结转的设备审计范围", token: "older-goal" });
  const pathA = "wiki/iterations/ITER-3.json",
    persisted = JSON.parse(a.read(pathA));
  const sourceIntake = (await a.state()).intakes.at(-1).id;
  const carried = {
    title: "复核设备审计",
    outcome: "能追查设备修改",
    scope: "设备编辑",
    constraints: "保留查询权限",
    success: "能核对字段前值",
    existingGoal: "GOAL-001",
    intakes: [sourceIntake],
  };
  a.put(pathA, {
    ...persisted,
    phase: "goals",
    director: { goals: [carried], questions: [], deferred: [] },
  });
  const oldStart = a.host.start.bind(a.host);
  a.host.start = async (dir, job, parent) => {
    if (job.kind === "pm") throw Error("隔离场景：产品经理派工失败");
    return oldStart(dir, job, parent);
  };
  const drafts = await a.state();
  await a.act("approveOne", {
    hash: drafts.goalHash,
    goalKey: "GOAL-001",
    reason: "复核本轮交付",
    owner: "测试项目经理",
  });
  const failedRound = await a.until((r) =>
    r.lanes.some((l) => l.jobs.some((j) => j.status === "dispatch-error")),
  );
  const failed = failedRound.lanes
    .flatMap((l) => l.jobs)
    .find((j) => j.status === "dispatch-error");
  await a.act("teamRequest", {
    text: "审核人需要选择设备变更的交付方案",
    token: "layout-request",
  });
  const current = await a.until((r) => r.team.phase === "choice");
  const decision = current.decisionDesk.items.find((d) => d.kind === "goal");
  assert.ok(decision);
  await b.act("open");
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const [width, height] of [
    [1280, 800],
    [1440, 900],
  ]) {
    await test(
      "PC " +
        width +
        "×" +
        height +
        ": board first fold, targeted urgent navigation, durable module and scoped history",
      async () => {
        const context = await browser.newContext({
          viewport: { width, height },
          locale: "zh-CN",
        });
        const page = await context.newPage();
        page.setDefaultTimeout(6500);
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        let active = a,
          reads = 0;
        const actions = [],
          stressRefs = [];
        try {
          await page.exposeFunction("invoke", async (method, args) => {
            if (method === "read") reads++;
            if (method === "roundAction") actions.push(args.op);
            return active.rpc(method, args);
          });
          await page.exposeFunction("rootDir", () => active.root);
          await page.route(site + "**", async (route) => {
            const ref = new URL(route.request().url()).pathname;
            if (ref === "/")
              return route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>ANS layout fixture</title><link rel="stylesheet" href="/page/style.css"><main id="root"></main><script type="module">
import {mount} from "/page/index.mjs";
let onSettingsChange;
window.updateProject = async () => onSettingsChange?.({projectDir:await window.rootDir()});
mount(document.querySelector("#root"),{signal:new AbortController().signal,backend:{invoke:window.invoke},storage:{get:async()=>({projectDir:await window.rootDir()}),onChange:cb=>{onSettingsChange=cb;return ()=>{onSettingsChange=null}}}});
</script></html>`,
              });
            if (!/^\/(page|shared)\/[a-z-]+\.(mjs|css)$/.test(ref))
              return route.abort();
            return route.fulfill({
              contentType: ref.endsWith("css") ? "text/css" : "text/javascript",
              body: fs.readFileSync(path.join(source, ref)),
            });
          });
          await page.goto(site);
          await page.locator(".board .lane").nth(4).waitFor();
          const g = await geometry(page);
          console.log(
            "first-fold " +
              JSON.stringify({
                width,
                height,
                headerY: g.map((c) => c.header.y),
                firstContentBottom: g.map((c) => c.first.bottom),
              }),
          );
          await screenshot(page, width, height, "board");
          assert.match(
            await page.locator(".summary").innerText(),
            /设备新增与编辑审计/,
            "the one known Sprint goal is visible by name",
          );
          assert.deepEqual(
            g.map((c) => c.column),
            columns,
          );
          assert.ok(
            g.every(
              (c) =>
                c.header.x >= 0 &&
                c.header.right <= width &&
                c.first.bottom <= height,
            ),
            "each lane header and its first card or empty row must fit the initial viewport",
          );
          assert.ok((await page.locator(".board .card").count()) >= 3);
          assert.ok((await page.locator(".board .empty").count()) >= 1);
          const chat = button(page, "进入主会话"),
            attention = page.getByRole("region", { name: "优先处理" });
          for (const control of [chat, attention]) {
            const r = await control.boundingBox();
            assert.ok(
              r && r.y >= 0 && r.y + r.height <= height,
              "urgent actions and main conversation fit the first viewport",
            );
          }
          assert.deepEqual(
            await page.getByRole("tablist").getByRole("tab").allTextContents(),
            nav,
          );
          await selected(page, nav[0]);
          for (const selector of [
            ".agent-runs",
            ".decision-desk",
            ".team-decision",
            ".goal-usage",
          ])
            assert.equal(
              await page.locator(selector + ":visible").count(),
              0,
              selector + " must not lead the board",
            );
          const newRequest = button(page, "新诉求");
          await newRequest.click();
          await page
            .getByRole("dialog", { name: /主会话/ })
            .getByLabel("发给主会话的诉求")
            .waitFor();
          await page.keyboard.press("Escape");
          await tab(page, nav[0]).focus();
          await page.keyboard.press("ArrowRight");
          await selected(page, nav[1]);
          await page.keyboard.press("End");
          await selected(page, nav[3]);
          await page.keyboard.press("Home");
          await selected(page, nav[0]);
          await chat.click();
          await page.getByRole("dialog", { name: /主会话/ }).waitFor();
          await page.keyboard.press("Escape");
          await attention.getByRole("button", { name: /运行需处理/ }).click();
          await selected(page, nav[2]);
          const bad = page.locator('[data-job-key="' + failed.key + '"]');
          await bad.waitFor();
          assert.match(await bad.innerText(), /产品经理派工失败/);
          const bounds = await bad.boundingBox();
          assert.ok(
            bounds.y < height && bounds.y + bounds.height > 0,
            "failed run is brought into view",
          );
          await go(page, nav[0]);
          await attention.getByRole("button", { name: /待我决定/ }).click();
          await selected(page, nav[1]);
          const item = page.locator('[data-decision-id="' + decision.id + '"]');
          await item.waitFor();
          const box = await item.boundingBox();
          assert.ok(
            box.y < height && box.y + box.height > 0,
            "the targeted decision is brought into view",
          );
          await button(item, "处理决定").click();
          await page.getByRole("dialog", { name: /处理决定/ }).waitFor();
          await page.keyboard.press("Escape");
          await go(page, nav[2]);
          await page.locator(".agent-runs").waitFor();
          await page.locator(".goal-usage").waitFor();
          const runs = page.locator(".agent-runs");
          if (!(await runs.evaluate((n) => n.open)))
            await runs.locator("summary").click();
          const previousReads = reads;
          const originalPanel = await page
            .getByRole("tabpanel")
            .elementHandle();
          await button(page, "刷新").click();
          await originalPanel.waitForElementState("hidden");
          assert.ok(reads > previousReads);
          await selected(page, nav[2]);
          await runs.waitFor();
          assert.ok(
            await runs.evaluate((n) => n.open),
            "reading the same iteration preserves expanded runs",
          );
          await go(page, nav[3]);
          await page.getByRole("region", { name: "逐项验收证据" }).waitFor();
          await go(page, nav[0]);
          const pendingTask = attention.getByRole("button", {
            name: /待处理任务/,
          });
          const isList = (
            await pendingTask.getAttribute("aria-label")
          ).includes("选择事项");
          await pendingTask.click();
          if (isList) {
            const dialog = page.locator("dialog[open] .attention-list");
            const entries = dialog.getByRole("button");
            assert.ok((await entries.count()) >= 2);
            await entries.first().click();
          }
          const drawer = page.locator("dialog.drawer[open]");
          await drawer.waitFor();
          assert.match(await drawer.innerText(), /TASK-00[123]/);
          await button(drawer, "关闭").click();
          await go(page, nav[1]);
          await page.getByLabel("迭代历史").selectOption("2");
          await selected(page, nav[0]);
          assert.equal(await page.getByLabel("迭代历史").inputValue(), "2");
          assert.equal(
            await button(page, "新诉求").count(),
            0,
            "historical iteration is read only",
          );
          assert.equal(
            await page.getByRole("region", { name: "优先处理" }).count(),
            0,
          );
          await go(page, nav[1]);
          assert.equal(
            await page
              .locator('[data-decision-id="' + decision.id + '"]')
              .count(),
            0,
            "older iteration cannot expose the active decision",
          );
          await page.getByLabel("迭代历史").selectOption("3");
          await selected(page, nav[0]);
          await go(page, nav[1]);
          await item.waitFor();
          active = b;
          await page.evaluate(() => window.updateProject());
          await selected(page, nav[0]);
          await page.waitForFunction(
            () =>
              document.querySelector('select[aria-label="迭代历史"]')?.value ===
              "1",
          );
          assert.equal(await page.locator(".board .card").count(), 0);
          assert.equal(await page.locator(".board .empty").count(), 5);
          assert.equal(
            await page
              .locator('[data-decision-id="' + decision.id + '"]')
              .count(),
            0,
          );
          const blockedDoc = records["wiki/workitems/TASK-002.md"];
          const waitingTask = "wiki/workitems/TASK-099.md";
          stressRefs.push(waitingTask);
          a.put(
            waitingTask,
            records["wiki/workitems/TASK-003.md"]
              .replace("TASK-003", "TASK-099")
              .replace(/title: .*/, 'title: "尚未轮到的依赖任务"')
              .replace(
                "iteration: GOAL-001",
                "iteration: ITER-3\ndepends_on: [TASK-002]",
              ),
          );
          for (let i = 10; i < 24; i++) {
            const id = "TASK-" + String(i).padStart(3, "0"),
              ref = "wiki/workitems/" + id + ".md";
            stressRefs.push(ref);
            a.put(
              ref,
              blockedDoc
                .replace("TASK-002", id)
                .replace(/title: .*/, 'title: "布局校验任务 ' + i + '"')
                .replace("iteration: GOAL-001", "iteration: ITER-3"),
            );
          }
          active = a;
          await page.evaluate(() => window.updateProject());
          const longLane = page.locator(".board .s2"),
            inner = longLane.locator(".lane-items");
          await longLane
            .getByText("布局校验任务 12", { exact: true })
            .waitFor({ state: "attached" });
          const scroll = await inner.evaluate((el) => {
            const header = el.parentElement.querySelector("header");
            const before = header.getBoundingClientRect().top;
            el.scrollTop = 150;
            return {
              height: el.clientHeight,
              total: el.scrollHeight,
              offset: el.scrollTop,
              headerDelta: header.getBoundingClientRect().top - before,
            };
          });
          assert.ok(
            scroll.total > scroll.height && scroll.offset === 150,
            "long lists scroll inside their own column",
          );
          assert.ok(
            Math.abs(scroll.headerDelta) <= 1,
            "scrolling cards keeps the lane heading still",
          );
          const oldInner = await inner.elementHandle();
          await button(page, "刷新").click();
          await oldInner.waitForElementState("hidden");
          assert.equal(
            await inner.evaluate((el) => el.scrollTop),
            150,
            "refresh preserves the lane the operator was reading",
          );
          await attention
            .getByRole("button", { name: "查看全部", exact: true })
            .click();
          const picker = page.getByRole("dialog", { name: "选择待处理事项" });
          const canonical = (await a.state()).standup;
          assert.ok(
            canonical.some((x) => x.id === "TASK-099"),
            "the underlying standup retains normal dependency waits",
          );
          assert.equal(
            await picker.getByText(/尚未轮到的依赖任务|TASK-099/).count(),
            0,
            "a normal dependency with future evidence is not an urgent human action",
          );
          const later = picker.getByRole("button", { name: /布局校验任务 12/ });
          await later.click();
          await drawer.waitFor();
          assert.match(await drawer.innerText(), /TASK-012/);
          await button(drawer, "关闭").click();
          assert.ok(
            actions.every((op) => ["chat", "sync"].includes(op)),
            "browsing modules or cancelling a draft must not make a decision",
          );
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
          for (const ref of stressRefs)
            fs.rmSync(path.join(a.root, ref), { force: true });
        }
      },
    );
  }
} finally {
  await browser?.close();
  a.close();
  b.close();
}
