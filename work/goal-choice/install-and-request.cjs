const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
const home=path.join(os.homedir(),'.codexhost'),dir=path.join(home,'host-extensions/ans-sprint'),ctxdir=path.join(home,'host-extension-data/ans-sprint');
const load=f=>JSON.parse(fs.readFileSync(f)),project=load(path.join(ctxdir,'settings.json')).values.projectDir;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const snapshot=()=>Object.fromEntries(['wiki/iterations/ITER-2.json','intake/active/ITER-2-conversation.json',...fs.readdirSync(path.join(project,'raw/goals')).filter(f=>f.endsWith('.md')).map(f=>'raw/goals/'+f)].map(f=>[f,sha(fs.readFileSync(path.join(project,f)))]));
(async()=>{
 const url=new URL(load(path.join(home,'web-service-ready.json')).loginUrl);
 assert.equal(url.origin,'http://127.0.0.1:4400');assert.equal(project,process.env.ANS_TEST_PROJECT);
 const active=load(path.join(dir,'active.json')), mf=load(path.join(dir,active.generation,'manifest.json'));
 const zip=fs.readFileSync('outputs/A_20261202_0001.zip'), digest=sha(zip);
 assert.ok(mf.version==='1.5.0'||mf.version==='1.5.1');
 assert.deepEqual(load(path.join(ctxdir,'active-iterations.json')),[],'Active product iterations would be interrupted');
 const prior=snapshot(), b=await chromium.launch({channel:'chrome', headless:true});
 try{
  const p=await b.newPage({locale:'zh-CN',viewport:{width:1400,height:940}});p.setDefaultTimeout(20000);
  await p.goto(url.href);await p.getByText('插件',{exact:true}).first().click();
  const files=execFileSync('unzip',['-Z1','outputs/A_20261202_0001.zip'],{encoding:'utf8'}).trim().split('\n');
  if(!files.every(f=>fs.existsSync(path.join(dir,active.generation,f)) && sha(fs.readFileSync(f))===sha(fs.readFileSync(path.join(dir,active.generation,f))))) {
   const result=await p.evaluate(async({bytes,activation,digest})=>{
    const query=new URLSearchParams({id:'ans-sprint',expectedDigest:digest,expectedActivationId:activation});
    const res=await fetch('/api/extensions/upload?'+query,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/zip'},body:Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))});
    const msg=await res.json();return {status:res.status,error:msg.error?.message||''};
   },{bytes:zip.toString('base64'),activation:active.activationId,digest:active.digest});assert.equal(result.status,200,result.error);
  }
  await p.reload();await p.getByText('插件',{exact:true}).first().click();await p.getByText('插件中心',{exact:true}).first().click();await p.getByText(/已安装\s*\(\d+\)/).first().click();
  const t=p.getByRole('switch',{name:'ANS 迭代工作台',exact:true});if(await t.getAttribute('aria-checked')==='false')await t.click();assert.equal(await t.getAttribute('aria-checked'),'true');
  await p.getByText('ANS 迭代',{exact:true}).first().click();const team=p.locator('.ans').getByRole('button',{name:'请团队提供三个方案',exact:true});
  await team.first().waitFor();
  const draftTitle='在列表中找到数据集，并在页面上配置它';
  const target=p.locator('.ans .goal-next').filter({has:p.getByText(draftTitle,{exact:true})});
  assert.equal(await target.count(),1);
  const curr=load(path.join(dir,'active.json')),gen=path.join(dir,curr.generation),installed=load(path.join(gen,'manifest.json'));
  assert.equal(installed.version,'1.5.1');
  for(const f of files)assert.equal(sha(fs.readFileSync(f)),sha(fs.readFileSync(path.join(gen,f))),f);
  assert.deepEqual(snapshot(),prior);console.log('Installed and enabled 1.5.1; all '+files.length+' package files verified.');
  await target.getByRole('button',{name:'请团队提供三个方案',exact:true}).click();
  await target.locator('.team-decision').waitFor({timeout:120000});
  assert.equal(await p.locator('.ans dialog[open] textarea').count(),0);
  console.log('One click submitted existing dataset Goal, status inline, no textarea.');

 }finally{await b.close()}
})().catch(e=>{console.error(String(e).replace(/token=[^&\s"']+/gi,'token=…').slice(-600));process.exitCode=1});
