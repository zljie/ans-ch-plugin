const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true});
 const {activate}=await import('../../backend/index.mjs');
 const handlers=new Map(),manifest=JSON.parse(fs.readFileSync('manifest.json'));
 const stop=activate({extensionDir:process.cwd(),dataDir:path.resolve('work/desktop-check/tdata'),readSettings:async()=>({}),handle:(m,h)=>handlers.set(m,h)});
 try{
  const p=await b.newPage({viewport:{width:1440,height:900},colorScheme:'dark'});
  await p.exposeFunction('callBackend',(method,params)=>handlers.get(method)(params));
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
      readHostExtensionAsset:async()=>({base64:await window.getCSS()}),getHostExtensionSettings:async()=>({values:{},settingsRevision:1}),invokeHostExtensionBackend:async({method,params})=>({result:await window.callBackend(method,params)})
    })});await window.surface.mount(()=>{});
  },manifest);
  await p.getByRole('button',{name:'查看设备审计样例'}).click();
  await p.locator('.s3').getByText('TASK-001').waitFor();
  assert.equal(await p.locator('.ans').evaluate(n=>n.getRootNode() instanceof ShadowRoot),true);
  await p.getByRole('button',{name:/TASK-001/}).click();await p.getByRole('dialog').waitFor();await p.keyboard.press('Escape');
  await p.getByLabel('隔离样例回放').selectOption('missing');await p.locator('.s2').getByText('TASK-001').waitFor();
  await p.evaluate(()=>window.surface.dispose());assert.equal(await p.locator('.ans').count(),0);
  console.log('PASS · CodexHost v0.30.0 Desktop surface · Shadow DOM, dark, 1440px viewport, relative ESM imports, detail, dispose (isolated renderer, test RPC transport)');
 }finally{stop();await b.close()}
})();
