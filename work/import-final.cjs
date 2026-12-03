const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
(async()=>{
const b=await chromium.launch({channel:'chrome',headless:true});
try{
const p=await b.newPage({locale:'zh-CN'});p.setDefaultTimeout(10000);
const log=fs.readFileSync(path.join(fs.readFileSync('work/test-host-path','utf8'),'web.log'),'utf8');
await p.goto(log.match(/http:\/\/127\.0\.0\.1:44691\/?\?token=\S+/)[0]);
await p.getByText('插件',{exact:true}).first().click();
await p.getByText('插件中心',{exact:true}).first().click();
const sw=()=>p.getByRole('switch',{name:'ANS 迭代工作台'});
await p.getByText(/已安装 \(\d+\)/).first().click();
if(process.argv.includes('disable')){
 if(await sw().getAttribute('aria-checked')==='true')await sw().click();await p.waitForFunction(()=>document.querySelector('[role=switch][aria-label="ANS 迭代工作台"]')?.getAttribute('aria-checked')==='false');
 await p.getByText('ANS 迭代',{exact:true}).first().waitFor({state:'detached'});
 await p.getByText('ANS 迭代工作台',{exact:true}).first().click();let t=await p.getByRole('dialog').innerText();assert.ok(!t.includes('Node.js 后台 · 运行中'));console.log('PASS · 已停用、页面入口已收回');return;
}
await p.getByText('ANS 迭代工作台',{exact:true}).first().click();await p.getByRole('button',{name:'卸载',exact:true}).click();await p.getByRole('button',{name:'确认卸载'}).click();
await p.getByText('导入插件',{exact:true}).click();await p.locator('input[type=file]').last().setInputFiles('outputs/A_20261129_0001.zip');await p.getByRole('button',{name:'安装',exact:true}).last().click();
await sw().click();await p.getByText('ANS 迭代',{exact:true}).first().click();await p.locator('.ans .live').getByText('已刷新').waitFor();console.log('PASS · 最终 ZIP 安装、启用、顶部切页栏');
}finally{await b.close()}
})().catch(e=>{console.error(String(e).replace(/token=[^ &\n]+/g,'token=***'));process.exitCode=1});
