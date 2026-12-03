const fs=require('node:fs');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
(async()=>{
const {port}=JSON.parse(fs.readFileSync('work/team-options/native-external.json'));
const b=await chromium.launch({channel:'chrome',headless:true});try{
 const page=await b.newPage({locale:'zh-CN',viewport:{width:1360,height:960},deviceScaleFactor:1});
 await page.goto('http://127.0.0.1:'+port);const panel=page.locator('.team-decision');
 await panel.getByRole('button',{name:'写我的方案'}).waitFor({timeout:240000});
 await panel.screenshot({path:'work/team-options/decision-panel.png'});
 console.log(await panel.locator('h4').allTextContents());
}finally{await b.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
