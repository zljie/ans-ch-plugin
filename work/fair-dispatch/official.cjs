const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH || '/opt/homebrew/lib/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
const home=path.join(os.homedir(),'.codexhost'), dir=path.join(home,'host-extensions/ans-sprint'), data=path.join(home,'host-extension-data/ans-sprint');
const mode=process.argv[2]||'check', out=__dirname, zip='outputs/A_20261203_0001.zip';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8')), before=read(path.join(out,'before.json'));
function audit(){
  const root=read(path.join(data,'settings.json')).values.projectDir;
  assert.equal(root,before.root);assert.equal(read(path.join(home,'shared-host-ready.json')).pid,before.hostPid);
  const r=read(path.join(root,'wiki/iterations/ITER-2.json'));assert.equal(r.number,before.iteration);
  assert.deepEqual(Object.fromEntries(Object.entries(r.lanes).map(([key,l])=>[key,l.phase])),before.lanes);
  const jobs=Object.fromEntries([r,...Object.values(r.lanes)].flatMap(l=>Object.values(l.jobs).map(j=>[j.key,[j.status,j.thread||'',j.requestId||'']])));
  assert.deepEqual(jobs,before.jobs);
  for(const [file,hash] of Object.entries(before.contracts))assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex'),hash,file);
  return {jobs:Object.keys(jobs).length,contracts:Object.keys(before.contracts).length,hostPid:before.hostPid};
}
(async()=>{
 const url=new URL(read(path.join(home,'web-service-ready.json')).loginUrl);assert.equal(url.origin,'http://127.0.0.1:4400');
 const browser=await chromium.launch({channel:'chrome',headless:true});try{
  const p=await browser.newPage({locale:'zh-CN',viewport:{width:1460,height:980}});p.setDefaultTimeout(30000);await p.goto(url.href);
  const status=async()=>p.evaluate(async()=>{
   const r=await fetch('/api/ch/v1/rpc',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({method:'codexhost/extensions/list',params:{}})});
   const json=await r.json();if(json.error)throw Error(json.error.message);
   const x=json.result.extensions.find(x=>x.id==='ans-sprint');return {enabled:x.enabled,backend:x.backendState};
  });
  if(mode==='inspect'){console.log(JSON.stringify({prior:await status(),...audit()}));return;}
  if(mode==='install'){
   const prior=read(path.join(dir,'active.json'));assert.equal(read(path.join(dir,prior.generation,'manifest.json')).version,'1.5.2');
   audit();
   const pending=path.join(data,'operations-v1/pending');
   assert.ok(!fs.existsSync(pending)||fs.readdirSync(pending).filter(f=>f.endsWith('.json')).length===0,'A user submission is still in flight.');
   const beforeStatus=await status();
   const report=await p.evaluate(async({s,a})=>{
    const query=new URLSearchParams({id:'ans-sprint',expectedDigest:a.digest,expectedActivationId:a.activationId});
    const r=await fetch('/api/extensions/upload?'+query,{method:'POST',headers:{'content-type':'application/zip'},body:Uint8Array.from(atob(s),c=>c.charCodeAt(0))});
    if(!r.ok)throw Error((await r.json()).error?.message||'更新失败');return r.status;
   },{s:fs.readFileSync(zip,'base64'),a:prior});assert.equal(report,200);
   const active=read(path.join(dir,'active.json')), gen=path.join(dir,active.generation);
   assert.equal(read(path.join(gen,'manifest.json')).version,'1.6.0');
   for(const f of execFileSync('unzip',['-Z1',zip],{encoding:'utf8'}).trim().split('\n'))assert.deepEqual(fs.readFileSync(path.join(gen,f)),fs.readFileSync(f),f);
   const after=await status();assert.equal(after.enabled,true);assert.equal(after.backend,'running');
   console.log(JSON.stringify({before:beforeStatus,after,version:'1.6.0',...audit()}));return;
  }
  if(mode==='queue') {
    const view=await p.evaluate(async()=>{
      const invoke=async(method,params)=>{const response=await fetch('/api/ch/v1/rpc',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({method:'codexhost/extensions/backend/invoke',params:{id:'ans-sprint',method,params}})});const json=await response.json();if(json.error)throw Error(json.error.message);return json.result.result;};
      let result=await invoke('read',{number:2,_ansClient:1,_ansId:crypto.randomUUID()});
      if(result.ansOperation){
        const token=result.ansOperation;
        for(let i=0;i<80;i++){const s=await invoke('operationStatus',{token});if(s.state==='done'){result=s.value;break;}if(s.state!=='pending')throw Error(s.message||s.state);await new Promise(r=>setTimeout(r,450));}
      }
      const lane=result.round.lanes.find(l=>l.id==='GOAL-003');
      return {root:result.root,iteration:result.round.number,queue:result.round.queue,lane:lane?.queue,jobs:(lane?.jobs||[]).map(j=>({title:j.title,status:j.status,queueState:j.queueState,wait:j.queueWaitMs,reason:j.dependencyReasons?.[0]}))};
    });
    assert.equal(view.root,before.root);assert.equal(view.iteration,2);assert.equal(view.jobs.filter(j=>j.queueState==='dependency').length,7);
    console.log(JSON.stringify(view));return;
  }
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.getByRole('button',{name:'插件',exact:true}).click();await p.getByText('ANS 迭代',{exact:true}).first().click();
  const board=p.locator('.ans');await board.locator('.live').filter({hasText:/最近成功读取/}).waitFor();
  await board.getByRole('button',{name:'查看 GOAL-003 进度',exact:true}).first().click();
  const jobs=board.locator('details').filter({has:p.locator('summary').filter({hasText:/Agent 运行/})}).last();
  await jobs.locator('summary').waitFor();if(!await jobs.evaluate(el=>el.open))await jobs.locator('summary').click();
  await jobs.locator('.job-line').first().waitFor();
  const text=await jobs.innerText();const state=await status();assert.equal(state.backend,'running');
  assert.ok(/依赖|前置/.test(text),'缺少依赖说明');
  await jobs.screenshot({path:path.join(out,'official-jobs.png')});assert.deepEqual(errors,[]);
  console.log(JSON.stringify({state,sample:text.split('\n').filter(l=>/依赖|排队|派工/.test(l)).slice(0,12),errors,...audit()}));
 }finally{await browser.close();}
})().catch(e=>{console.error(String(e).replace(/token=[^&\s"']+/gi,'token=…').slice(-850));process.exitCode=1;});
