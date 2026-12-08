import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fixture } from "./team.mjs";

export async function seedGoalCard(f) {
  await f.act("open");
  await f.act("chat");
  await f.act("say", {
    text: "设备编辑时要查看修改前后的值。",
    token: "goal-source",
  });
  const [{ id }] = (await f.state()).intakes;
  const ref = "wiki/iterations/ITER-1.json";
  f.put(ref, {
    ...JSON.parse(f.read(ref)),
    phase: "goals",
    director: {
      goals: [
        {
          key: "D1",
          title: "设备编辑审计",
          outcome: "管理员可追查设备变更",
          scope: "设备详情页",
          constraints: "沿用设备查询权限",
          success: "能逐项核对修改前后的值",
          intakes: [id],
        },
      ],
      questions: [],
      deferred: [],
    },
  });
}

async function run(harness) {
  const { chromium } = createRequire(import.meta.url)(
    process.env.PLAYWRIGHT_CORE_PATH || "playwright-core",
  );
  const f = fixture(harness);
  let browser;
  try {
    await seedGoalCard(f);
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
    });
    page.setDefaultTimeout(15000);
    const rpc = [],
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.exposeFunction("invoke", async (method, params) => {
      if (method === "roundAction") rpc.push(params);
      return f.rpc(method, params);
    });
    const site = "http://ans-goal.test/";
    const base = fileURLToPath(new URL("../", import.meta.url));
    await page.route(site + "**", async (route) => {
      const ref = new URL(route.request().url()).pathname;
      if (ref === "/")
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/page/style.css"><main id="root"></main><script type="module">import {mount} from "/page/index.mjs";mount(document.querySelector("#root"),{signal:new AbortController().signal,backend:{invoke:window.invoke},storage:{onChange:()=>()=>{}}});</script></html>',
        });
      if (!/^\/(?:page|shared)\/[a-z-]+\.(?:mjs|css)$/.test(ref))
        return route.abort();
      return route.fulfill({
        contentType: ref.endsWith("mjs") ? "text/javascript" : "text/css",
        body: fs.readFileSync(path.join(base, ref)),
      });
    });
    await page.goto(site);
    await page.getByRole("tab", {name:"决策与规划",exact:true}).click();
    const card = page.locator(".goal-next").filter({ hasText: "设备编辑审计" });
    const ask = card.getByRole("button", {
      name: "请团队提供三个方案",
      exact: true,
    });
    await ask.waitFor();
    await ask.click();
    assert.equal(
      await page.locator("dialog[open] textarea").count(),
      0,
      "existing Goal must submit directly without asking the manager to retype",
    );
    const panel = card.getByRole("region", { name: "团队交付方案" });
    await panel.waitFor();
    const teamActions = () => rpc.filter((p) => p.op === "teamRequest");
    assert.equal(teamActions().length, 1);
    assert.equal(teamActions()[0].goalKey, "D1");
    assert.ok(!teamActions()[0].text);
    const viewProgress = card.getByRole("button", {
      name: "查看团队分析",
      exact: true,
    });
    await viewProgress.waitFor();
    // Advance the Host scheduler independently; the user takes no action until all choices appear.
    await f.until((r) => r.team.phase === "choice");
    const options = panel.locator(".team-option");
    await options.nth(2).waitFor();
    assert.equal(await options.count(), 3);
    assert.equal(
      await panel
        .getByRole("button", { name: "采用此方案", exact: true })
        .count(),
      3,
    );
    const names = await options.locator("h4").allTextContents();
    assert.deepEqual(
      names.map((name) => name.split(" · ")[0]),
      ["方案 A", "方案 B", "方案 C"],
    );
    assert.equal(new Set(names.map((name) => name.split(" · ")[1])).size, 3);
    assert.equal(
      await options
        .locator("button:enabled")
        .filter({ hasText: "采用此方案" })
        .count(),
      3,
    );
    assert.equal(await page.locator("textarea:visible").count(), 0);
    await card
      .getByRole("button", { name: "查看三个方案", exact: true })
      .click();
    assert.equal(teamActions().length, 1);
    assert.ok(await panel.evaluate((node) => node === document.activeElement));
    assert.equal(page.url(), site);
    assert.equal(browser.contexts()[0].pages().length, 1);
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.equal(await f.state().then((r) => r.team.revision), 1);
    assert.equal(f.calls.filter((j) => j.kind === "triage").length, 1);
    assert.equal(f.calls.filter((j) => j.kind === "adviser").length, 2);
    assert.equal(f.calls.filter((j) => j.kind === "synthesis").length, 1);
    if (process.env.ANS_TEST_PC_SHOT)
      await page.screenshot({ path: process.env.ANS_TEST_PC_SHOT });
    await panel
      .getByRole("button", { name: "写我的方案", exact: true })
      .click();
    const custom = page
      .getByRole("dialog", { name: "我的方案" })
      .getByRole("textbox");
    await custom.fill("自定义方向仅作草稿");
    await page.keyboard.press("Escape");
    const r = await f.state();
    assert.equal(r.team.phase, "choice");
    assert.equal(r.lanes.length, 0);
    assert.equal(r.draftRows[0].approved, "");
    assert.equal(r.intakes.length, 1);
    assert.deepEqual(fs.readdirSync(path.join(f.root, "raw/goals")), []);
    assert.ok(
      !rpc.some((p) =>
        ["teamPick", "teamRevise", "approveOne", "build"].includes(p.op),
      ),
    );
    assert.ok(
      !f.calls.some((j) => ["pm", "architect", "build"].includes(j.kind)),
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS " +
        process.version +
        " · 1440×900 Chromium · one existing Goal click, one request, triage + two selected advisers, three automatically displayed options, viewing results does not dispatch, custom-only text input, no approval",
    );
  } finally {
    await browser?.close();
    f.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
)
  await run(
    process.argv[2] ||
      fileURLToPath(new URL("../work/iteration2/reference", import.meta.url)),
  );
