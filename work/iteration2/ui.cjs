const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true});
 const {activate}=await import('../../backend/index.mjs');
 const handlers=new Map(),manifest=JSON.parse(fs.readFileSync('manifest.json'));
 const temp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'ans-ui-'));let settings={},rev=1,projects=[];
 const dir=path.join(temp,'project');fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'package.json'),'{}');
 const stop=activate({extensionDir:process.cwd(),dataDir:path.join(temp,'host'),readSettings:async()=>settings,handle:(m,h)=>handlers.set(m,h)},async()=>projects);
 try{
  const p=await b.newPage({viewport:{width:540,height:800},colorScheme:'dark'});
  await p.exposeFunction('callBackend',async(method,params)=>{try{const v=await handlers.get(method)(params);console.log(method,method==='projectStatus'?v.ready:'ok');return v}catch(e){console.log(method,e.message);throw e}});
  p.setDefaultTimeout(14000);p.on('pageerror',e=>console.log('UI',e.message));
  await p.exposeFunction('getSettings',()=>({values:settings,settingsRevision:rev}));
  await p.exposeFunction('setSettings',v=>{settings=v.values;return {values:settings,settingsRevision:++rev}});
  await p.exposeFunction('getCSS',()=>fs.readFileSync('page/style.css','base64'));
  await p.route('http://desktop.test/**',async route=>{
   const u=new URL(route.request().url()).pathname;
   if(u==='/')return route.fulfill({contentType:'text/html',body:'<html style="color-scheme:dark" data-theme="dark"><body><div id="host"></div></body></html>'});
   if(!/^\/(?:page|shared|work\/desktop-check)\/[a-z-]+\.mjs$/.test(u))return route.abort();
   await route.fulfill({contentType:'text/javascript',body:fs.readFileSync('.'+u)});
  });
  await p.goto('http://desktop.test/');
  await p.evaluate(async mf=>{
    const {createDesktopExtensionSurface}=await import('/work/desktop-check/surface.mjs');
    const host=document.querySelector('#host');
    window.surface=createDesktopExtensionSurface({container:host,item:{id:mf.id,manifest:mf,activationId:'test',digest:'test'},spec:mf.page,kind:'page',getLocale:()=>'zh-CN',getClient:()=>({
      readHostExtensionAsset:async()=>({base64:await window.getCSS()}),getHostExtensionSettings:()=>window.getSettings(),setHostExtensionSettings:v=>window.setSettings(v),invokeHostExtensionBackend:async({method,params})=>({result:await window.callBackend(method,params)})
    })});await window.surface.mount(()=>{});
  },manifest);
  const btn=name=>p.getByRole('button',{name,exact:true});
  await p.getByText(/请先在 Codex 项目区创建/).waitFor();
  projects=[{id:'isolated',name:'设备管理工程',roots:[dir]}];
  await btn('刷新项目列表').click();await btn('选择项目 ▾').click();await p.getByLabel('Codex 项目',{exact:true}).selectOption('isolated');
  await btn('启用 ANS 并初始化').click();setTimeout(async()=>{if(!p.isClosed())console.log('STATE',(await p.locator('.ans').innerText()).slice(-600))},9000);await p.getByRole('dialog',{name:'迭代 1 启动会'}).waitFor();
  await btn('使用设备审计草稿').click();await p.getByLabel('有权验收的 Goal Owner').fill('测试 Owner');await p.getByLabel('迭代结束',{exact:true}).fill('2026-12-20');
  await btn('下一步 · 准备交付').click();await btn('预览将写入的文件').click();await btn('确认写入并刷新看板').click();
  await p.getByText('TASK-001',{exact:true}).waitFor();await btn('开始下一轮').click();await p.getByRole('dialog',{name:'迭代 2 启动会'}).waitFor();await p.keyboard.press('Escape');
  await btn('设备管理工程 ▾').click();await p.getByLabel('Codex 项目',{exact:true}).selectOption('isolated');await btn('进入项目').click();
  await p.getByText('TASK-001',{exact:true}).waitFor();assert.equal(fs.readdirSync(path.join(dir,'raw/goals')).filter(n=>n.endsWith('.md')&&n.startsWith('GOAL-')).length,1);
  await p.setViewportSize({width:1150,height:830});await p.emulateMedia({colorScheme:'light'});await p.evaluate(()=>{document.documentElement.setAttribute('data-theme','light');document.documentElement.style.colorScheme='light';});await p.locator('.ans').screenshot({path:'work/iteration2/preview.png'});
  await p.evaluate(()=>window.surface.dispose());assert.equal(await p.locator('.ans').count(),0);
  console.log('PASS · empty state, project picker, official init, iteration 1 kickoff, next draft, re-entry, Shadow DOM cleanup');
 }finally{stop();await b.close();fs.rmSync(temp,{recursive:true,force:true})}
})();
