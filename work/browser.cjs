const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
const fs=require('node:fs'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:920},locale:'zh-CN'});
 const log=fs.readFileSync(path.join(fs.readFileSync('work/test-host-path','utf8'),'web.log'),'utf8');
 const url=log.match(/http:\/\/127\.0\.0\.1:44691\/?\?token=\S+/)[0];await page.goto(url);
 const run=async(code)=>await (new Function('page','fs','path','return (async()=>{'+code+'})()'))(page,fs,path);
 const readline=require('node:readline').createInterface({input:process.stdin,terminal:false});
 console.log('Browser ready');
 for await (const line of readline){try{if(line==='exit')break;let res=await run(line);console.log(JSON.stringify(res??true)?.replace(/(token=)[^\s&"]+/ig,'$1***'));}catch(e){console.log(String(e).replace(/(token=)[^\s&"]+/ig,'$1***').slice(0,1600));}}
 await browser.close();
})();
