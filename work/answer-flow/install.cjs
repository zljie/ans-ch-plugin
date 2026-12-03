const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
(async()=>{
const iso=process.argv[2]==='isolated';
const home=iso?fs.readFileSync('work/ipc-hotfix-test-path','utf8'):path.join(os.homedir(),'.codexhost');
assert.ok(!iso||path.basename(home).startsWith('ans-ipc-hotfix-'));
const dir=path.join(home,'host-extensions/ans-sprint'),load=f=>JSON.parse(fs.readFileSync(f));
const ready=load(path.join(home,'web-service-ready.json')),url=new URL(ready.loginUrl);
assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,iso?'44692':'4400');
const goalDir=process.env.ANS_TEST_PROJECT,record=path.join(goalDir,'wiki/iterations/ITER-2.json');
const before=fs.readFileSync(record),r=JSON.parse(before);assert.equal(r.phase,'clarify');assert.equal(r.director.questions.length,1);assert.ok(Object.values(r.jobs).every(j=>j.status==='done'));
const reg=path.join(home,'host-extension-data/ans-sprint/active-iterations.json');assert.ok(!fs.existsSync(reg)||!load(reg).length);
const b=await chromium.launch({channel:'chrome',headless:true});
try{
 const p=await b.newPage({locale:'zh-CN',viewport:{width:1400,height:900}});p.setDefaultTimeout(15000);await p.goto(url.href);await p.getByText('插件',{exact:true}).first().click();
 const active=fs.existsSync(path.join(dir,'active.json'))?load(path.join(dir,'active.json')):null;
 const version=active?load(path.join(dir,active.generation,'manifest.json')).version:null;
 if(version!=='1.4.0'){
  assert.ok(iso&&!active||version==='1.3.0');
  const result=await p.evaluate(async({zip,a})=>{
   const query=a?'?'+new URLSearchParams({id:'ans-sprint',expectedDigest:a.digest,expectedActivationId:a.activationId}):'';
   const res=await fetch('/api/extensions/upload'+query,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/zip'},body:Uint8Array.from(atob(zip),c=>c.charCodeAt(0))});
   return {status:res.status,message:(await res.json()).error?.message};
  },{zip:fs.readFileSync('outputs/A_20261130_0003.zip','base64'),a:active});assert.equal(result.status,200,result.message);
 }
 if(iso){
  await p.evaluate(async root=>{
   const rpc=async(n,params)=>{const v=await (await fetch('/api/ch/v1/rpc',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({method:'codexhost/extensions/'+n,params})})).json();if(v.error)throw Error(v.error.message);return v.result;};
   const base={id:'ans-sprint'},s=await rpc('settings/get',base);
   if(s.values.projectDir!==root)await rpc('settings/set',{...base,values:{projectDir:root},expectedSettingsRevision:s.settingsRevision});
  },goalDir);
 }
 await p.reload();await p.getByText('插件',{exact:true}).first().click();await p.getByText('插件中心',{exact:true}).first().click();await p.getByText(/已安装\s*\(\d+\)/).first().click();
 const toggle=p.getByRole('switch',{name:'ANS 迭代工作台',exact:true});if(await toggle.getAttribute('aria-checked')==='false')await toggle.click();
 await p.getByText('ANS 迭代',{exact:true}).first().click();
 const card=p.locator('.ans .reply-card');
 await card.getByRole('button',{name:'确认并更新草案'}).waitFor();
 assert.match(await card.locator('blockquote').innerText(),/按名称就够了.*第 7 轮/s);
 assert.match(await card.innerText(),/在列表中找到数据集/);
 await card.locator('details').filter({hasText:'之后的其他问答'}).locator('summary').click();
 const words=await card.innerText();assert.match(words,/第 8 轮.*排序.*两者都需要/s);assert.match(words,/第 9 轮/s);
 await p.getByRole('button',{name:'刷新',exact:true}).click();await p.locator('.ans .live').getByText('已刷新',{exact:true}).waitFor();await card.getByRole('button',{name:'确认并更新草案'}).waitFor();assert.ok(before.equals(fs.readFileSync(record)));
 const current=load(path.join(dir,'active.json'));assert.equal(load(path.join(dir,current.generation,'manifest.json')).version,'1.4.0');
 console.log('PASS · 正式 1.4.0：迭代 2 候选读取、轮次 7 与排序 8/9、新按钮和刷新；正式记录字节一致。');
}finally{await b.close();}
})().catch(e=>{console.error(String(e).replace(/token=[^&\s"']+/gi,'token=***').slice(-650));process.exitCode=1});
