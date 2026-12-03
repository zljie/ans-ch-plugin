const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
(async()=>{
 const base=process.cwd(),temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ans-round-ui-'))),root=path.join(temp,'设备审计工程');
 for(const dir of ['.ai/tools','raw/goals','wiki/workitems'])fs.mkdirSync(path.join(root,dir),{recursive:true});
 for(const t of ['work_graph','agent_handoff','evidence'])fs.copyFileSync(path.join(base,'work/iteration2/reference/.ai/tools',t+'.py'),path.join(root,'.ai/tools',t+'.py'));
 const threads={},handlers=new Map(),jobOutput={};
 const host={
  async start(_,j){const id='ui-'+Object.keys(threads).length;threads[id]=[{turnNumber:1,status:'completed',messages:[{id:id+'u',role:'user',text:j.prompt},{id:id+'a',role:'agent',text:'你希望本轮交付什么？'}]}];if(j.kind==='director'){const v=JSON.parse(j.prompt.split('\n').at(-1));jobOutput[id]={questions:[{text:'设备修改时是否要保留字段前值？',goals:['D2'],intakes:[v.active[1].id],criterion:'GSC-01 变更可追溯'}],deferred:[],goals:v.active.map((i,index)=>({title:index?'设备编辑留痕':'设备新增留痕',outcome:i.text,success:'管理员能核对操作人及设备变更。',scope:'设备审计',constraints:'保留旧记录',intakes:[i.id]}))};}return id;},
  async messages(_,id,from,to){return {threadId:id,totalTurns:threads[id].length,turns:threads[id].filter(t=>t.turnNumber>=from&&t.turnNumber<=to)};},
  async send(_,id,text){const n=threads[id].length+1;threads[id].push({turnNumber:n,status:'completed',messages:[{id:id+n+'u',role:'user',text},{id:id+n+'a',role:'agent',text:'这项已记录，回到面板可启动规划。'}]});},
  async result(_,id){return {status:'completed',result:{availability:'available',text:JSON.stringify(jobOutput[id])}};}
 };
 const {activate}=await import('../../backend/index.mjs');const stop=activate({extensionDir:base,dataDir:path.join(temp,'host'),readSettings:async()=>({projectDir:root}),handle:(m,h)=>handlers.set(m,h)},async()=>[],host);
 const b=await chromium.launch({channel:'chrome',headless:true});
 try{
  const p=await b.newPage({viewport:{width:1230,height:850},locale:'zh-CN'});p.setDefaultTimeout(10000);
  await p.exposeFunction('rpc',(m,v)=>handlers.get(m)(v));p.on('pageerror',e=>console.error('UI error',e.message));
  await p.route('http://round.test/**',async route=>{
   const u=new URL(route.request().url()).pathname;
   if(u==='/')return route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><link rel="stylesheet" href="/page/style.css"><main id="root"></main><script type="module">import {mount} from "/page/index.mjs";mount(root,{signal:new AbortController().signal,backend:{invoke:window.rpc},storage:{onChange:()=>()=>{}}});</script>'});
   if(!/^\/(page|shared)\/[a-z-]+\.(mjs|css)$/.test(u))return route.abort();
   return route.fulfill({contentType:u.endsWith('css')?'text/css':'text/javascript',body:fs.readFileSync('.'+u)});
  });
  await p.goto('http://round.test/');const btn=name=>p.getByRole('button',{name,exact:true});
  await btn('开启新迭代').click();await btn('进入主会话').waitFor();assert.equal(await p.locator('input[type=date]').count(),0);assert.equal(Object.keys(threads).length,0);
  await btn('进入主会话').click();await p.getByText('你希望本轮交付什么？').waitFor();
  for(const text of ['新增设备后要能追溯操作人。','修改设备时，需要保留字段修改前后的值。']){
   await p.getByLabel('发给主会话的诉求').fill(text);await btn('发送到主会话').click();await p.locator('.utterance').getByText(text,{exact:true}).waitFor();
  }
  await p.keyboard.press('Escape');await p.getByText('本轮 Intake · 2',{exact:true}).waitFor();
  await btn('迭代启动').click();await p.getByText('导演分析中',{exact:true}).waitFor();
  for(let i=0;i<2;i++)await handlers.get('roundTick')({expectedRoot:root,number:1});
  await btn('刷新').click();await btn('单独确认此 Goal').waitFor();assert.equal(fs.readdirSync(path.join(root,'raw/goals')).length,0);
  await p.locator('.ans').screenshot({path:'work/agile/preview.png'});
  await btn('开启新迭代').click();await p.getByRole('heading',{name:'迭代 2',exact:true}).waitFor();
  await p.getByText('本轮 Intake · 2',{exact:true}).waitFor();await btn('进入主会话').click();await p.getByText('你希望本轮交付什么？').waitFor();await p.keyboard.press('Escape');
  await p.getByLabel('迭代历史').selectOption('1');try{await btn('归档本轮主会话').waitFor();}catch(e){console.log((await p.locator('.ans').innerText()).slice(0,1200));throw e;}
  console.log('PASS · 真实页面，隔离 Host 适配器：无日期开轮、主会话发言两次、两条 Intake、规划后两个 Goal、跨轮与历史归档入口。');
 }finally{stop();await b.close();fs.rmSync(temp,{recursive:true,force:true});}
})().catch(e=>{console.error(String(e).slice(-950));process.exitCode=1});
