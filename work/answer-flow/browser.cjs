const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
(async()=>{
const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ans-reply-ui-'))),root=path.join(tmp,'示例项目'),live=process.env.ANS_TEST_PROJECT;
for(const dir of ['.ai/tools','raw/goals','wiki','intake/active','schema']){fs.mkdirSync(path.dirname(path.join(root,dir)),{recursive:true});fs.cpSync(path.join(live,dir),path.join(root,dir),{recursive:true});}
fs.copyFileSync(path.join(live,'AGENTS.md'),path.join(root,'AGENTS.md'));
const file=path.join(root,'wiki/iterations/ITER-2.json'),conversation=path.join(root,'intake/active/ITER-2-conversation.json');
const original=fs.readFileSync(file),s=JSON.parse(original),cache=JSON.parse(fs.readFileSync(conversation)),other=structuredClone(s.director.goals.find(g=>g.existingGoal));
const nativeTurns=cache.turns.map(t=>({...t,messages:t.messages.map(m=>({id:m.key.split(':').slice(3).join(':'),role:m.role,text:m.text}))}));
fs.writeFileSync(conversation,JSON.stringify({...cache,total:6,turns:cache.turns.filter(t=>t.turnNumber<=6)}));
let offline=true,starts=0,sends=0,syncs=0;
const handlers=new Map(),{activate}=await import('../../backend/index.mjs'),stop=activate({extensionDir:process.cwd(),dataDir:path.join(tmp,'host'),readSettings:async()=>({projectDir:root}),handle:(k,h)=>handlers.set(k,h)},async()=>[],{
 messages:async(_,id,from,to)=>{syncs++;if(offline)throw Error('隔离模拟连接中断');return {threadId:id,totalTurns:nativeTurns.length,turns:nativeTurns.filter(t=>t.turnNumber>=from&&t.turnNumber<=to)};},
 start:async()=>{starts++;throw Error('禁止实际派工')},send:async()=>{sends++;throw Error('禁止代发消息')}});
const b=await chromium.launch({channel:'chrome',headless:true});
try{
 const ctx=await b.newContext({viewport:{width:1240,height:900},locale:'zh-CN'});
 await ctx.exposeFunction('callANS',(k,v)=>handlers.get(k)(v));await ctx.route('http://ans.test/**',route=>{const p=new URL(route.request().url()).pathname;if(p==='/')return route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><link rel="stylesheet" href="/page/style.css"><div id="root"></div><script type="module">import {mount} from "/page/index.mjs";mount(root,{signal:new AbortController().signal,backend:{invoke:callANS},storage:{onChange:()=>()=>{}}});</script>'});if(!/^\/(page|shared)\/[a-z-]+\.(mjs|css)$/.test(p))return route.abort();return route.fulfill({contentType:p.endsWith('css')?'text/css':'text/javascript',body:fs.readFileSync('.'+p)});});
 const p=await ctx.newPage();p.on('pageerror',e=>console.error('UI',e.message));p.setDefaultTimeout(20000);
 const btn=n=>p.getByRole('button',{name:n,exact:true});
 await p.goto('http://ans.test/');await btn('重试整理').waitFor();offline=false;await btn('重试整理').click();
 const card=p.locator('.reply-card');await card.getByRole('button',{name:'确认并更新草案'}).waitFor();assert.match(await card.locator('blockquote').innerText(),/按名称就够了.*第 7 轮/s);
 await card.locator('details').filter({hasText:'之后的其他问答'}).locator('summary').click();assert.match(await card.innerText(),/第 8 轮.*排序.*两者都需要/s);
 assert.ok(original.equals(fs.readFileSync(file)));
 await btn('进入主会话').click();await p.getByRole('dialog').getByText(/已找到 1 条候选答复/).waitFor();await p.getByRole('dialog').getByRole('button',{name:/回面板 · 确认并更新草案/}).click();
 await btn('调整').click();await p.getByRole('dialog').getByLabel('答复原话').waitFor();await p.keyboard.press('Escape');
 await btn('确认并更新草案').click();await p.getByText('已回答 · 按名称就够了',{exact:true}).waitFor();await p.locator('.next-action').getByText(/请核对/).waitFor();await btn('刷新').click();await p.locator('.ans .live').getByText('已刷新').waitFor();
 const after=JSON.parse(fs.readFileSync(file));assert.equal(after.phase,'goals');assert.equal(after.decisionHistory.length,(s.decisionHistory||[]).length+1);assert.equal(after.decisionHistory.at(-1).answerRef,cache.turns.find(t=>t.turnNumber===7).messages[0].key);assert.deepEqual(after.director.goals.find(g=>g.existingGoal===other.existingGoal),other);
 assert.equal(starts,0);assert.equal(sends,0);assert.ok(syncs>1);console.log('PASS · 示例项目 隔离副本：自动补读、离线重试、原话第7轮、独立排序上下文、一次更新、聊天与面板共享下一步、零新增派工。');
}finally{stop();await b.close();fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(String(e).slice(-900));process.exitCode=1;});
