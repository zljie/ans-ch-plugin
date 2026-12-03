const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {chromium} = require('/opt/homebrew/lib/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
const home = path.join(os.homedir(), '.codexhost');
const root = path.join(home,'host-extensions/ans-sprint');
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const active = () => read(path.join(root,'active.json'));
const manifest = item => read(path.join(root,item.generation,'manifest.json'));
const zipfile = 'outputs/A_20261202_0002.zip';
const destination = path.resolve('work/backend-recovery');
const data = path.join(home,'host-extension-data/ans-sprint');
(async () => {
 const login=new URL(read(path.join(home,'web-service-ready.json')).loginUrl);
 assert.equal(login.origin,'http://127.0.0.1:4400');
 const baseline = read(path.join(destination,'before.json'));
 assert.equal(read(path.join(data,'settings.json')).values.projectDir,process.env.ANS_TEST_PROJECT);
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {
  const p=await browser.newPage({locale:'zh-CN',viewport:{width:1460,height:970}});
  p.setDefaultTimeout(20000);await p.goto(login.href);
  const rpc = async (name,params={}) => p.evaluate(async({name,params}) => {
   const res=await fetch('/api/ch/v1/rpc',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({method:'codexhost/extensions/'+name,params})});
   const json=await res.json();if(json.error)throw new Error(json.error.message);return json.result;
  },{name,params});
  const status = async () => {
   const list=await rpc('list');const entries=list.extensions||list.items||[];
   return entries.find(entry=>entry.id==='ans-sprint')||null;
  };
  const mode = process.argv[2], prior=active();
  const reportStatus=async() => { const item=await status();return {version:manifest(active()).version, enabled:item?.enabled??null, backend:item?.backendState??null, hostPid:read(path.join(home,'shared-host-ready.json')).pid}; };
  if(mode==='inspect'){console.log(JSON.stringify(await reportStatus()));return;}
  if(mode==='probe'){
   const elapsed = [], started = Date.now();
   const invoke = async (method,params) => { const begin=Date.now();const a=await rpc('backend/invoke',{id:'ans-sprint',method,params});elapsed.push(Date.now()-begin);return a.result; };
   const views = await Promise.all([0,1,2].map(async()=>{
    let a=await invoke('read',{number:2,_ansClient:1,_ansId:require('node:crypto').randomUUID()});
    if(a.ansError)throw Error(a.ansError);
    if(a.ansOperation){const token=a.ansOperation;for(let i=0;i<110;i++){
     const st=await invoke('operationStatus',{token});
     if(st.state==='done'){a=st.value;break;}
     if(st.state!=='pending')throw Error(st.message||st.state);
     await new Promise(r=>setTimeout(r,300));
    }}
    assert.equal(a.root,process.env.ANS_TEST_PROJECT);assert.equal(a.round.number,2);return [a.round.team.phase,a.cards.length];
   }));
   assert.ok(elapsed.every(n=>n<10000));console.log(JSON.stringify({views,maxRpcMs:Math.max(...elapsed),durationMs:Date.now()-started,state:await reportStatus()}));return;
  }
  if(mode==='install'){
   assert.ok(['1.5.1','1.5.2'].includes(manifest(prior).version));
   const before=await reportStatus();assert.equal(before.hostPid,baseline.hostPid);
   const files=execFileSync('unzip',['-Z1',zipfile],{encoding:'utf8'}).trim().split('\n');
   if(!files.every(f=>fs.existsSync(path.join(root,prior.generation,f))&&fs.readFileSync(path.join(root,prior.generation,f)).equals(fs.readFileSync(f)))){
    const code=await p.evaluate(async({bytes,digest,activationId})=>{
     const query=new URLSearchParams({id:'ans-sprint',expectedDigest:digest,expectedActivationId:activationId});
     const res=await fetch('/api/extensions/upload?'+query,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/zip'},body:Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))});
     if(!res.ok)throw Error((await res.json()).error?.message||'Upload failed');return res.status;
    },{bytes:fs.readFileSync(zipfile,'base64'),digest:prior.digest,activationId:prior.activationId});assert.equal(code,200);
   }
   const current=active();assert.equal(manifest(current).version,'1.5.2');
   for(const f of files)assert.deepEqual(fs.readFileSync(path.join(root,current.generation,f)),fs.readFileSync(f),f);
   const after=await reportStatus();assert.equal(after.hostPid,before.hostPid);
   console.log(JSON.stringify({before,after,checked:files.length}));return;
  }
  if(mode!=='check')throw Error('Unknown mode');
  const issues=[],timings=[],starts=new Map();
  p.on('pageerror',e=>issues.push(e.message));
  p.on('request',req=>{
   if(!req.url().endsWith('/api/ch/v1/rpc'))return;
   try{const input=req.postDataJSON();if(input?.method==='codexhost/extensions/backend/invoke')starts.set(req,{op:input.params.method,t:Date.now()});}catch{}
  });
  p.on('requestfinished',req=>{const started=starts.get(req);if(started){timings.push({op:started.op,ms:Date.now()-started.t});starts.delete(req);}});

  await p.getByRole('button',{name:'插件',exact:true}).click();
  await p.getByText('ANS 迭代',{exact:true}).first().click();
  const ans=p.locator('.ans');
  const panel=ans.locator('.team-decision');
  await panel.getByRole('button',{name:'写我的方案',exact:true}).waitFor({timeout:300000});
  const options=panel.locator('.team-option');
  assert.equal(await options.count(),3);
  const names=await options.locator('h4').allTextContents();
  const selected=await panel.locator('h3').innerText();assert.match(selected,/请选择/);
  await p.getByRole('button',{name:'刷新',exact:true}).click();
  await ans.locator('.live').filter({hasText:/最近成功读取/}).waitFor();
  assert.deepEqual(await options.locator('h4').allTextContents(),names);
  assert.equal(await ans.getByText('Extension backend could not complete the call',{exact:true}).count(),0);
  const state=await reportStatus();assert.equal(state.hostPid,baseline.hostPid);assert.equal(state.backend,'running');assert.equal(state.enabled,true);
  await panel.screenshot({path:path.join(destination,'official-choice.png')});
  assert.deepEqual(issues,[]);console.log(JSON.stringify({state,choices:names,pageErrors:issues,backendInvokes:timings.length,maxHttpMs:Math.max(0,...timings.map(i=>i.ms))}));
 }finally{await browser.close();}
})().catch(error=>{console.error(String(error).replace(/token=[^&\s"']+/gi,'token=…').slice(-620));process.exitCode=1;});
