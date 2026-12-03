import fs from "node:fs";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { sample, projectView } from "../backend/project.mjs";
const baseDir = fileURLToPath(new URL("../", import.meta.url));
const sampleBoard = projectView(sample(baseDir, "review"));
const { chromium } = createRequire(import.meta.url)(
  process.env.PLAYWRIGHT_CORE_PATH || "playwright-core",
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const pass = (x) => console.log("PASS " + process.version + " · " + x);
try {
  const ctx = await browser.newContext({
    viewport: { width: 1366, height: 860 },
    locale: "zh-CN",
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(5500);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const base = structuredClone(sampleBoard);
  base.sample = false;
  base.writeable = true;
  base.round = null;
  base.rounds = [{ number: 2 }, { number: 1 }];
  await ctx.route("https://ans.fixture/**", (r) => {
    const f = new URL(r.request().url()).pathname.slice(1);
    if (!f)
      return r.fulfill({
        contentType: "text/html",
        body: '<meta charset=utf-8><link rel=stylesheet href="/page/style.css"><div id=root></div>',
      });
    if (f === "sample.json")
      return r.fulfill({
        contentType: "application/json",
        body: JSON.stringify(base),
      });
    if (!/^(page|shared)\/[a-z-]+\.(mjs|css)$/.test(f)) return r.abort();
    return r.fulfill({
      contentType: f.endsWith(".css") ? "text/css" : "text/javascript",
      body: fs.readFileSync(path.join(baseDir, f)),
    });
  });
  await p.goto("https://ans.fixture/");
  await p.evaluate(async () => {
    const { mount } = await import("/page/index.mjs");
    const sample = await (await fetch("/sample.json")).json();
    window.demo = { dir: "/tmp/A", fail: true, calls: [], round: 1, delay: 0 };
    const s = window.demo;
    async function backend(method, args) {
      s.calls.push([method, args]);
      if (method === "read") {
        const dir = s.dir,
          round = args.number || s.round,
          delay = s.delay;
        if (delay) await new Promise((r) => setTimeout(r, delay));
        if (s.fail) return { ansError: "模拟读取超时" };
        return {
          ...sample,
          root: dir,
          settingsRoot: dir,
          project: dir.split("/").at(-1) + "项目",
          selectedNumber: round,
          goals: sample.goals.map((g) => ({ ...g, number: round })),
          cards: sample.cards.map((c) => ({
            ...c,
            title: dir + " 卡片 " + round + " " + c.id,
          })),
        };
      }
      return [];
    }
    const storage = {
      get: async () => ({ projectDir: s.dir }),
      onChange: (cb) => (
        (s.selectDir = (d) => {
          s.dir = d;
          cb({ projectDir: d });
        }),
        () => {}
      ),
    };
    window.mountTest = () => {
      window.ac = new AbortController();
      window.unmount = mount(document.querySelector("#root"), {
        backend: { invoke: backend },
        storage,
        signal: window.ac.signal,
      });
    };
    window.mountTest();
  });
  const banner = p.locator(".read-notice"),
    board = p.locator(".ans-body");
  const btn = (n) => p.getByRole("button", { name: n, exact: true });
  await banner.getByText("暂时无法读取看板").waitFor();
  assert.equal(await board.locator(".board").count(), 0);
  pass("首次失败提供重试，不展示样例或其他项目");
  await p.evaluate(() => (demo.fail = false));
  await btn("重试读取看板").click();
  await btn("A项目 ▾").waitFor();
  await p.getByRole("heading", { name: "迭代 1", exact: true }).waitFor();
  await p.evaluate(() => (demo.fail = true));
  await btn("刷新").click();
  await banner.getByText("看板刷新失败").waitFor();
  assert.ok((await banner.innerText()).includes("A项目 · 迭代 1"));
  assert.match(await banner.innerText(), /20\d\d/);
  assert.ok(await btn("开启新迭代").isDisabled());
  assert.equal(await board.locator(".board").count(), 1);
  pass("相同项目/轮次保留上次看板、日期、原因和可点击重试，动作禁用");
  const n = await p.evaluate(() => demo.calls.length);
  await p.evaluate(() => {
    demo.fail = false;
    demo.delay = 160;
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await p.waitForFunction(
    () => !document.querySelector(".read-notice").textContent,
  );
  assert.equal(
    await p.evaluate(
      (n) => demo.calls.slice(n).filter((c) => c[0] === "read").length,
      n,
    ),
    1,
  );
  assert.ok(await btn("开启新迭代").isEnabled());
  pass("重连/聚焦事件合并，只读刷新一次并恢复操作");
  await p.evaluate(() => {
    demo.delay = 0;
    demo.fail = true;
  });
  await p.getByLabel("迭代历史").selectOption("2");
  await banner.getByText("暂时无法读取看板").waitFor();
  assert.equal(
    await p.getByRole("heading", { name: "迭代 1", exact: true }).count(),
    0,
  );
  assert.equal(await btn("开启新迭代").count(), 0);
  pass("迭代切换失败不展示上一轮");
  await p.evaluate(() => {
    demo.fail = false;
    demo.delay = 220;
  });
  await btn("重试读取看板").click();
  await p.evaluate(() => {
    demo.delay = 0;
    demo.selectDir("/tmp/B");
  });
  await btn("B项目 ▾").waitFor();
  await p.waitForTimeout(280);
  assert.equal(await btn("A项目 ▾").count(), 0);
  pass("切换项目后丢弃迟到的原项目读取");
  await p.evaluate(() => {
    demo.fail = true;
    demo.selectDir("/tmp/C");
  });
  await banner.getByText("暂时无法读取看板").waitFor();
  assert.equal(await btn("B项目 ▾").count(), 0);
  await p.evaluate(() => {
    unmount();
    ac.abort();
    mountTest();
  });
  await banner.getByText("暂时无法读取看板").waitFor();
  assert.equal(await board.locator(".board").count(), 0);
  pass("项目切换失败和重新挂载均不泄漏旧看板");
  const result = await p.evaluate(async () => {
    const { backendClient } = await import("/shared/ui.mjs");
    let scope = 1;
    const trace = [],
      saved = [];
    let pollLost = true,
      initialLost = true;
    const fake = {
      signal: new AbortController().signal,
      backend: {
        async invoke(m, p) {
          trace.push([m, p]);
          if (m === "roundAction") {
            if (p.op === "say") return { number: 2 };
            saved.push(p._ansId);
            if (initialLost) {
              initialLost = false;
              throw Error("initial reply lost");
            }
            return { ansOperation: p._ansId };
          }
          if (m === "operationStatus") {
            if (pollLost) {
              pollLost = false;
              throw Error("status link lost");
            }
            if (saved.includes(p.token))
              return { state: "done", value: { goal: "GOAL-009" } };
            return { state: "error", message: "收据已失效，请核对项目" };
          }
          throw Error("unexpected");
        },
      },
    };
    const base = {
      expectedRoot: "/private/project-A",
      number: 2,
      op: "teamRequest",
      text: "敏感诉求甲",
      replace: true,
    };
    const submit = async (c, token) =>
      c("roundAction", { ...base, token, chatToken: token }, (p) =>
        c("roundAction", {
          expectedRoot: base.expectedRoot,
          number: 2,
          op: "say",
          token: p.chatToken,
          text: p.text,
        }),
      );
    let c = backendClient(fake, () => scope);
    try {
      await submit(c, "original-code");
    } catch {}
    const raw = sessionStorage.getItem("ans-sprint.pending.v1");
    scope++;
    c = backendClient(fake, () => scope);
    try {
      await submit(c, "new-dialog-id");
    } catch {}
    const got = await submit(c, "another-dialog");
    return {
      trace,
      got,
      raw,
      after: sessionStorage.getItem("ans-sprint.pending.v1"),
    };
  });
  assert.equal(
    result.trace.filter((t) => t[0] === "roundAction" && t[1].op === "say")
      .length,
    1,
  );
  assert.equal(
    result.trace.filter(
      (t) => t[0] === "roundAction" && t[1].op === "teamRequest",
    ).length,
    1,
  );
  assert.equal(
    result.trace.filter((t) => t[0] === "operationStatus").length,
    2,
  );
  assert.ok(
    !result.raw.includes("敏感诉求") && !result.raw.includes("/private"),
  );
  assert.equal(result.got.goal, "GOAL-009");
  assert.equal(JSON.parse(result.after).length, 0);
  pass(
    "组合提交首次响应丢失，重挂重试仅轮询 UUID，say 和派工各一次；存储不含原文或路径",
  );
  await p.evaluate(async () => {
    const { backendClient } = await import("/shared/ui.mjs");
    const c = backendClient(
      {
        signal: new AbortController().signal,
        backend: {
          invoke: async (m, v) => {
            window.lastID = v._ansId;
            throw Error("首次回包丢失");
          },
        },
      },
      () => 1,
    );
    try {
      await c("roundAction", {
        op: "teamPick",
        expectedRoot: "/proj/A",
        number: 6,
        option: "A",
        hash: "v7",
        owner: "甲",
        token: "before-remount",
      });
    } catch {}
  });
  const lost = await p.evaluate(() => lastID);
  await p.reload();
  const restored = await p.evaluate(async () => {
    const { backendClient } = await import("/shared/ui.mjs");
    const calls = [];
    const c = backendClient(
      {
        signal: new AbortController().signal,
        backend: {
          async invoke(m, p) {
            calls.push([m, p]);
            return m === "operationStatus"
              ? { state: "done", value: { goal: "G1" } }
              : { goal: "G2" };
          },
        },
      },
      () => 6,
    );
    const base = {
      op: "teamPick",
      expectedRoot: "/proj/A",
      number: 6,
      option: "A",
      hash: "v7",
      owner: "甲",
      token: "new-form",
    };
    const other = await c("roundAction", { ...base, expectedRoot: "/proj/B" });
    const next = await c("roundAction", { ...base, number: 7 });
    const same = await c("roundAction", base);
    return { other, next, same, calls };
  });
  assert.equal(restored.calls.length, 3);
  assert.equal(restored.calls.at(-1)[0], "operationStatus");
  assert.equal(restored.calls.at(-1)[1].token, lost);
  assert.equal(restored.other.goal, "G2");
  assert.equal(restored.next.goal, "G2");
  assert.equal(restored.same.goal, "G1");
  pass("真正的标签页重新加载后复用旧收据，项目与迭代不同则隔离");
  const expiry = await p.evaluate(async () => {
    const { backendClient } = await import("/shared/ui.mjs");
    const evt = [];
    const fake = {
      signal: new AbortController().signal,
      backend: {
        async invoke(m, p) {
          evt.push(m);
          if (m === "roundAction") throw Error("lost");
          return {
            state: "error",
            message: "操作收据已失效，请刷新并核对原项目记录。",
          };
        },
      },
    };
    const a = { op: "build", expectedRoot: "/proj/Z", number: 4, lane: "G4" };
    let client = backendClient(fake, () => 9);
    try {
      await client("roundAction", a);
    } catch {}
    const key = "ans-sprint.pending.v1";
    let rows = JSON.parse(sessionStorage.getItem(key));
    rows[0][1].at = Date.now() - 90000000;
    sessionStorage.setItem(key, JSON.stringify(rows));
    client = backendClient(fake, () => 9);
    let msg = "";
    try {
      await client("roundAction", a);
    } catch (e) {
      msg = e.message;
    }
    const afterExpiry = evt.slice();
    try {
      await client("roundAction", { ...a, number: 5 });
    } catch {}
    client = backendClient(fake, () => 9);
    let missing = "";
    try {
      await client("roundAction", { ...a, number: 5 });
    } catch (e) {
      missing = e.message;
    }
    return { msg, missing, evt, afterExpiry };
  });
  assert.match(expiry.msg, /已过期/);
  assert.deepEqual(expiry.afterExpiry, ["roundAction"]);
  assert.match(expiry.missing, /核对原项目/);
  assert.deepEqual(expiry.evt, [
    "roundAction",
    "roundAction",
    "operationStatus",
  ]);
  pass("过期或后端找不到收据时显示核对提示，本次重试未重发");
  const chunks = await p.evaluate(async () => {
    const { backendClient } = await import("/shared/ui.mjs");
    let reads = 0,
      attempt = 0,
      parts = [];
    const api = {
      signal: new AbortController().signal,
      backend: {
        async invoke(m, p) {
          if (m === "read") {
            reads++;
            return { ansOperation: "r" };
          }
          if (m === "operationStatus") return { state: "parts", count: 2 };
          parts.push(p.index);
          if (p.index === 1 && !attempt++) throw Error("partial");
          return { text: ['{"result":"', '中文😀"}'][p.index] };
        },
      },
    };
    const c = backendClient(api, () => 8);
    try {
      await c("read", { number: 7 });
    } catch {}
    return { got: await c("read", { number: 7 }), parts, reads };
  });
  assert.deepEqual(chunks, {
    got: { result: "中文😀" },
    parts: [0, 1, 1],
    reads: 1,
  });
  pass("大响应分段、断点重读同一段和中文内容正确");
  assert.deepEqual(errors, []);
  pass("页面零脚本异常");
} finally {
  await browser.close();
}
