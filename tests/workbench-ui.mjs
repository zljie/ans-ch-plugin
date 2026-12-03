import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { fixture } from "./team.mjs";
import { projectView, sample } from "../backend/project.mjs";

const base = fileURLToPath(new URL("../",import.meta.url));
const kit = process.argv[2] || process.env.ANS_TEST_KIT;
if (!kit) throw Error("Provide the ANS fixture kit containing .ai/tools.");
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
let server, browser;
const errors = [];
async function board(rpc) {
  // Playwright's page timeout starts after this call. A failed renderer can leave newPage pending.
  let timer;
  const page = await Promise.race([
    browser.newPage({viewport:{width:1440,height:900},locale:"zh-CN"}),
    new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("隔离 Chromium 在 20 秒内未创建工作台页面。")),20000);}),
  ]).finally(()=>clearTimeout(timer));
  page.setDefaultTimeout(12000);
  page.on("pageerror",(e)=>errors.push(e.message));
  await page.exposeFunction("rpc",rpc);
  await page.route("https://workbench.test/**",(route)=>{
    const f=new URL(route.request().url()).pathname;
    if (f === "/") return route.fulfill({contentType:"text/html",body:'<!DOCTYPE html><html lang=zh-CN><meta charset=utf-8><link rel=stylesheet href=/page/style.css><div id=root></div><script type=module>import {mount} from "/page/index.mjs";mount(root,{signal:new AbortController().signal,backend:{invoke:rpc},storage:{onChange:()=>()=>{}}});</script>'});
    if (!/^\/(?:page|shared)\/[a-z-]+\.(?:css|mjs)$/.test(f)) return route.abort();
    return route.fulfill({contentType:f.endsWith(".css")?"text/css":"text/javascript",body:fs.readFileSync(path.join(base,f))});
  });
  await page.goto("https://workbench.test/");
  return page;
}
const button=(node,name)=>node.getByRole("button",{name,exact:true});
const f=fixture(kit);
try {
  await f.act("open");
  await f.act("setUsagePolicy",{reanalysisLimit:1});
  await f.act("teamRequest",{text:"设备新增与编辑都能查审计记录",token:"audit"});
  const r=await f.until(s=>s.team?.phase==="choice");
  const choice=r.decisionDesk.items.find(i=>i.kind==="goal");
  const calls=[];
  server=await chromium.launchServer({channel:"chrome",headless:true,host:"127.0.0.1",timeout:20000});
  browser=await chromium.connect(server.wsEndpoint(),{timeout:10000});
  const p=await board(async(m,args)=>{calls.push([m,args]);return f.rpc(m,args);});
  const panel=p.locator('.decision-desk[data-channel="panel"]');
  const chat=p.locator('.decision-desk[data-channel="chat"]');
  const card=(where)=>where.locator('[data-decision-id="'+choice.id+'"]');
  const form=()=>p.getByRole("dialog",{name:"处理决定 · "+choice.title,exact:true});
  await p.getByRole("tab",{name:"决策与规划",exact:true}).click();
  await button(card(panel),"处理决定").click();
  await form().locator('input[value="__custom"]').check();
  await form().getByLabel("自定义方案或补充要求").fill("保留旧设备原始编号");
  await button(form(),"确认并记录决定").click();
  const warning=p.getByRole("dialog",{name:"是否再启动一轮团队分析？",exact:true});
  await button(warning,"先不重算").click();
  assert.equal((await f.state()).team.revision,r.team.revision);
  await button(form(),"关闭").click();
  await button(p,"进入主会话").click();
  await card(chat).waitFor();
  assert.equal(await card(chat).getAttribute("data-version"),choice.version);
  await button(card(chat),"处理决定").click();
  await form().locator('input[value="B"]').check();
  if (process.env.ANS_PREVIEW_IMAGE) await form().screenshot({path:process.env.ANS_PREVIEW_IMAGE});
  await form().getByLabel("Goal 负责人").fill("设备负责人");
  await button(form(),"确认并记录决定").click();
  const receipt=chat.locator(".decision-receipt").first();
  await receipt.waitFor({state:"attached"});
  const receiptId=await receipt.getAttribute("data-receipt-id");
  const accepted=await f.state();
  assert.equal(accepted.lanes.length,1);
  assert.equal(accepted.decisionDesk.receipts[0].channel,"chat");
  assert.equal(accepted.decisionDesk.receipts[0].option,"B");
  assert.equal(accepted.decisionDesk.receipts[0].id,receiptId);
  assert.ok(accepted.decisionDesk.receipts[0].job?.requestId);
  await button(p.getByRole("dialog",{name:/主会话/}),"关闭").click();
  await p.getByRole("tab",{name:"决策与规划",exact:true}).click();
  await panel.locator('[data-receipt-id="'+receiptId+'"]').waitFor({state:"attached"});
  assert.equal(await card(panel).count(),0);
  const selected=calls.filter(([m,x])=>m==="roundAction" && x.op==="resolveDecision" && x.option==="B");
  assert.equal(selected.length,1);
  assert.equal(selected[0][1].decisionId,choice.id);
  assert.equal(selected[0][1].channel,"chat");
  await p.getByRole("tab",{name:"执行与交接",exact:true}).click();
  const usage=p.locator(".goal-usage");await usage.locator("summary").click();
  assert.match(await usage.innerText(),/团队分析 1 版/);
  assert.match(await usage.innerText(),/暂无计量/);
  await button(usage,"读取已启动会话的用量").click();
  await p.waitForFunction(()=>document.querySelector(".goal-usage[open] button") && !document.querySelector(".goal-usage[open] button").disabled);
  assert.ok(calls.some(([m,x])=>m==="roundAction"&&x.op==="measureUsage"));
  const withPlan=await f.until((state)=>state.lanes.some((l)=>l.phase==="plan"));
  const build=withPlan.decisionDesk.items.find((i)=>i.kind==="build");
  assert.ok(build.context.commitment.rows.length);
  await button(p,"刷新").click();
  const buildCard=panel.locator('[data-decision-id="'+build.id+'"]');
  await button(buildCard,"处理决定").click();
  const scopeForm=p.getByRole("dialog",{name:"处理决定 · "+build.title,exact:true});
  await scopeForm.getByText("本次构建范围",{exact:true}).waitFor();
  assert.equal(f.calls.some((j)=>j.kind==="build"),false);
  await scopeForm.locator('input[value="start"]').check();
  await button(scopeForm,"确认并记录决定").click();
  await scopeForm.waitFor({state:"hidden"});
  const withBuild=await f.state();
  assert.equal(withBuild.lanes[0].phase,"build");
  assert.ok(withBuild.decisionDesk.receipts.some((x)=>x.kind==="build" && x.channel==="panel"));
  await p.close();
  console.log("PASS "+process.version+" · 同一决定与回执跨两个入口、取消超限分析、主会话选案触发一次拆分、按需读取计量、面板明确确认构建");

  const model=projectView(sample(base,"missing"));
  model.sample=false;model.writeable=true;model.root="/isolated-audit";model.projectId="audit";model.project="设备审计";
  model.round=null;model.selectedNumber=1;model.rounds=[{number:1}];
  const page=await board(async(m)=>{assert.equal(m,"read");return model;});
  await page.locator(".card").filter({hasText:"TASK-001"}).click();
  const drawer=page.locator("dialog.drawer");
  const downstream=drawer.getByRole("button",{name:/^TASK-002/});
  await downstream.click();
  await drawer.getByRole("button",{name:/^TASK-001/}).waitFor();
  assert.equal(await page.locator("dialog[open]").count(),1);
  await button(drawer,"‹ 返回 TASK-001").click();
  const coverage=drawer.getByRole("region",{name:"逐项验收证据"});
  await coverage.getByRole("heading",{name:"逐项验收证据 · 0/1"}).waitFor();
  assert.match(await coverage.locator("details").filter({hasText:"AC-02"}).innerText(),/edit-audit/);
  await button(drawer,"关闭").click();
  await page.getByRole("tab",{name:"Review / Retro",exact:true}).click();
  const aggregate = page.getByRole("region",{name:"逐项验收证据"});
  await aggregate.getByRole("heading",{name:"逐项验收证据 · 1/2"}).waitFor();
  assert.match(await aggregate.locator("summary").filter({hasText:"AC-01"}).innerText(),/技术证据齐全/);
  assert.deepEqual(errors,[]);
  console.log("PASS "+process.version+" · 同一 Task 侧栏双向跳转、返回、设备新增仍有效、缺编辑证据可定位、Review 复用逐项数据");
} finally {
  try { if (server) await server.kill(); }
  finally { f.close(); }
}
