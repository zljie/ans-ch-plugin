const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
(async()=>{
const home=path.join(os.homedir(),'.codexhost');
const source=JSON.parse(fs.readFileSync(path.join(home,'web-service-ready.json'),'utf8'));
const url=new URL(source.loginUrl);assert.equal(url.origin,'http://127.0.0.1:4400');
const dir=path.join(home,'host-extensions/ans-sprint');
const active=JSON.parse(fs.readFileSync(path.join(dir,'active.json'),'utf8'));
const old=JSON.parse(fs.readFileSync(path.join(dir,active.generation,'manifest.json'),'utf8'));
assert.equal(old.id,'ans-sprint');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const p=await browser.newPage({locale:'zh-CN',viewport:{width:1370,height:900}});p.setDefaultTimeout(15000);
 await p.goto(url.href);
 await p.getByText('插件',{exact:true}).first().click();
 if(active.digest==="dba26897d847c51f4887471ea6dc5411acb5bbe9589d2c92891028eefd29c4de"){
  assert.equal(old.version,'1.2.0');
  const result=await p.evaluate(async({zip,active})=>{
   const q=new URLSearchParams({id:'ans-sprint',expectedDigest:active.digest,expectedActivationId:active.activationId});
   const res=await fetch('/api/extensions/upload?'+q,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/zip'},body:Uint8Array.from(atob(zip),c=>c.charCodeAt(0))});
   const data=await res.json();return {status:res.status,error:data.error?.message||''};
  },{zip:fs.readFileSync('outputs/A_20261129_0003.zip','base64'),active});
  assert.equal(result.status,200,result.error);console.log('正式 Host 热更新成功');
 }
 const now=JSON.parse(fs.readFileSync(path.join(dir,'active.json'),'utf8'));
 assert.equal(JSON.parse(fs.readFileSync(path.join(dir,now.generation,'manifest.json'),'utf8')).version,'1.2.0');
 await p.reload();
 if(await p.getByText('插件中心',{exact:true}).count()===0)await p.getByText('插件',{exact:true}).first().click();
 await p.getByText('插件中心',{exact:true}).first().click();
 await p.getByText(/已安装\s*\(\d+\)/).first().click();
 const toggle=p.getByRole('switch',{name:'ANS 迭代工作台',exact:true});await toggle.waitFor();
 if(await toggle.getAttribute('aria-checked')==='false')await toggle.click();
 await p.getByText('ANS 迭代',{exact:true}).first().click();
 const trigger=p.locator('.project-trigger').first();await trigger.click();
 const menu=p.getByLabel('Codex 项目',{exact:true});
 try{await menu.waitFor();}catch(e){console.log('项目菜单状态',(await p.getByRole('dialog').last().innerText()).slice(-300));throw e;}
 const projects=await menu.locator('option').evaluateAll(opts=>opts.filter(o=>o.value).map(o=>({id:o.value,available:!o.disabled})));
 assert.ok(projects.length>0);const {listProjects}=await import('../../backend/catalog.mjs');const real=await listProjects();assert.deepEqual(projects.map(x=>x.id).sort(),real.map(x=>x.id).sort());
 console.log('正式页面可打开，Codex 项目数',projects.length,'可用',projects.filter(x=>x.available).length);
 await p.keyboard.press('Escape');
}finally{await browser.close()}
})().catch(e=>{console.error(String(e).replace(/token=[^&\s"']+/ig,'token=***').slice(-650));process.exitCode=1});
