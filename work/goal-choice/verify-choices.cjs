const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
(async()=>{
 const url=new URL(JSON.parse(fs.readFileSync(path.join(os.homedir(),'.codexhost/web-service-ready.json'))).loginUrl); assert.equal(url.origin,'http://127.0.0.1:4400');
 const b=await chromium.launch({channel:'chrome',headless:true});try{
  const p=await b.newPage({locale:'zh-CN',viewport:{width:1480,height:980}});p.setDefaultTimeout(20000);
  await p.goto(url.href);await p.getByRole('button',{name:'插件',exact:true}).click();await p.getByText('ANS 迭代',{exact:true}).first().click();
  const goal=p.locator('.goal-next').filter({has:p.getByText('在列表中找到数据集，并在页面上配置它',{exact:true})});
  const panel=goal.locator('.team-decision');
  await panel.getByRole('button',{name:'写我的方案',exact:true}).waitFor({timeout:900000});
  assert.equal(await panel.locator('.team-option').count(),3);
  const picks=panel.getByRole('button',{name:'采用此方案',exact:true});assert.equal(await picks.count(),3);for(const pick of await picks.all())assert.equal(await pick.isEnabled(),true);
  await goal.getByRole('button',{name:'查看三个方案',exact:true}).click();assert.equal(await p.locator('.ans dialog[open]').count(),0);
  await panel.screenshot({path:'outputs/S_20261202_0001.png'});
  console.log(JSON.stringify({titles:await panel.locator('.team-option h4').allTextContents(),recommendation:await panel.locator('.team-recommend').innerText(),readyForChoice:true},null,2));
 }finally{await b.close();}
})().catch(e=>{console.error(String(e).replace(/token=[^&\s"']+/gi,'token=…').slice(-600));process.exitCode=1;});
