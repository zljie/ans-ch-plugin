const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
(async()=>{
 const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ans-goal-ui-'))),root=path.join(tmp,'示例项目'),live=process.env.ANS_TEST_PROJECT;
 for(const dir of ['.ai/tools','raw/goals','wiki','intake/active','schema']){fs.mkdirSync(path.dirname(path.join(root,dir)),{recursive:true});fs.cpSync(path.join(live,dir),path.join(root,dir),{recursive:true});}
 fs.copyFileSync(path.join(live,'AGENTS.md'),path.join(root,'AGENTS.md'));
 const snapshot=JSON.parse(fs.readFileSync(path.join(root,'wiki/iterations/ITER-2.json'))),q=snapshot.director.questions[0],question=typeof q==='string'?q:q.text;
 const handlers=new Map();let calls=0;
 const {activate}=await import('../../backend/index.mjs');
 const stop=activate({extensionDir:process.cwd(),dataDir:path.join(tmp,'host'),readSettings:async()=>({projectDir:root}),handle:(k,h)=>handlers.set(k,h)},async()=>[],{start:async()=>{calls++;throw Error('Unexpected delegation in read/decision-only UI scenario');}});
 const b=await chromium.launch({channel:'chrome',headless:true});
 try{
 const ctx=await b.newContext({viewport:{width:1376,height:930},locale:'zh-CN'});
 await ctx.exposeFunction('callANS',(k,p)=>handlers.get(k)(p));
 await ctx.route('http://agile.test/**',route=>{const u=new URL(route.request().url()).pathname;
 if(u==='/')return route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><link rel="stylesheet" href="/page/style.css"><div id="root"></div><script type="module">import {mount} from "/page/index.mjs";mount(root,{signal:new AbortController().signal,backend:{invoke:callANS},storage:{onChange:()=>()=>{}}})</script>'});
 if(!/^\/(page|shared)\/[a-z-]+\.(mjs|css)$/.test(u))return route.abort();return route.fulfill({contentType:u.endsWith('css')?'text/css':'text/javascript',body:fs.readFileSync('.'+u)});});
 const p=await ctx.newPage();p.setDefaultTimeout(18000);p.on('pageerror',e=>console.error('JS error:',e.message));
 const btn=(name,where=p)=>where.getByRole('button',{name,exact:true}),dlg=()=>p.getByRole('dialog');
 await p.goto('http://agile.test');
 const pending=p.getByRole('heading',{name:'待我决定的问题 · 1',exact:true});await pending.waitFor();
 await p.locator('.goal-overview .decision-item').getByText(question,{exact:true}).first().waitFor();await btn('关联影响范围').click();
 const d=dlg();await d.getByRole('checkbox',{name:snapshot.director.goals[0].title,exact:true}).check();
 await d.getByRole('group',{name:'对应的原始 Intake'}).getByRole('checkbox').first().check();
 await d.getByLabel('哪项验收条件取决于这个回答？').fill('GSC-01 · 搜索匹配字段');await d.getByLabel('记录人').fill('隔离验收');await btn('保存关联',d).click();
 await btn('单独接续此 Goal').waitFor();assert.equal(await btn('单独确认此 Goal').count(),0);
 // The screenshot shows only the synthetic rendering of this isolated copy; do not put private intake or real paths in the release preview.
 await btn('单独接续此 Goal').click();await dlg().getByLabel('人工确认的原话或依据').fill('隔离验证：复用既有 Goal，独立核对结转。');await btn('沿用原编号并推进',dlg()).click();
 await btn('核对本轮承诺').waitFor();const check=p.getByRole('checkbox',{name:/TASK-151/});await check.check();await p.getByText(/TASK-151.*纳入本轮构建/).first().waitFor();
 await btn('核对本轮承诺').click();await dlg().getByRole('heading',{name:'本次纳入 · 1'}).waitFor();
 const p2=await ctx.newPage();await p2.goto('http://agile.test/');await btn('查看 GOAL-002 进度',p2).click();await p2.getByRole('checkbox',{name:/TASK-151/}).uncheck();
 await p2.getByText(/TASK-151.*保留待澄清/).first().waitFor();await btn('确认派工',dlg()).click();await dlg().getByText(/移除：TASK-151/).waitFor();
 await btn('关闭并刷新承诺',dlg()).click();await btn('‹ 返回迭代决策').click();
 await btn('暂缓此项').click();await dlg().getByLabel('留到以后处理的原因').fill('先核对现有项目');await dlg().getByLabel('记录人').fill('隔离验收');await btn('确认暂缓',dlg()).click();
 await p.getByText(/已暂缓 · 先核对/).waitFor();await btn('回答并核对验收条件').click();await dlg().getByLabel('你的回答',{exact:true}).fill('名称和编码都可以搜索');await dlg().getByLabel(/确认后的验收条件/).fill('输入名称或数据集编码，均能定位到同一数据集');await dlg().getByLabel('记录人').fill('隔离验收');await btn('记录回答',dlg()).click();
 await btn('单独确认此 Goal').waitFor();assert.equal(calls,0);
 await btn('Review / Retro').click();await btn('记录一条改进').click();await dlg().getByLabel('改哪一条流程？').fill('交接附带字段差异');await dlg().getByLabel('谁负责落实？').fill('测试');await dlg().getByLabel('看什么可以判断落实？').fill('检查差异样例');await btn('保存改进',dlg()).click();
 await p.getByText('交接附带字段差异',{exact:true}).waitFor();console.log('PASS · 示例项目 copy, scope question, independent Goal, two-window stale build rejected, defer and answer, Retro; zero real or simulated dispatches.');
 }finally{stop();await b.close();fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(String(e).slice(-1100));process.exitCode=1;});
