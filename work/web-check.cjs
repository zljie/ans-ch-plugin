const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('/opt/homebrew/lib/node_modules/@codexhost/cli/node_modules/@codexhost/cli-darwin-arm64/app/web-modules/node_modules/playwright-core');
(async()=>{
const b=await chromium.launch({channel:'chrome',headless:true});
const page=await b.newPage({locale:'zh-CN',viewport:{width:1440,height:920}});
page.setDefaultTimeout(8500);
const btn=name=>page.getByRole('button',{name,exact:true});
const dl=()=>page.getByRole('dialog').last();
const label=x=>page.getByLabel(x,{exact:true});
try{
const log=fs.readFileSync(path.join(fs.readFileSync('work/test-host-path','utf8'),'web.log'),'utf8');
await page.goto(log.match(/http:\/\/127\.0\.0\.1:44691\/?\?token=\S+/)[0]);
await page.getByText('插件',{exact:true}).first().click();
await page.getByText('ANS 迭代',{exact:true}).first().click();
await page.locator('.ans .live').getByText('已刷新').waitFor();
if(!await label('隔离样例回放').count()){
  await btn('切换项目').click();await btn('查看隔离样例').click();await label('隔离样例回放').waitFor();
}
for(const [v,i] of [['handoff',2],['review',3],['accepted',4],['missing',2]]){
  await label('隔离样例回放').selectOption(v);await page.locator('.s'+i).getByText('TASK-001').waitFor();
}
await page.getByRole('button',{name:/TASK-001/}).click();
assert.match(await dl().locator('.warning').innerText(),/edit-audit.json/);await page.keyboard.press('Escape');
await label('隔离样例回放').selectOption('review');await page.locator('.s3').getByText('TASK-001').waitFor();
await label('只看阻塞').check();assert.equal(await page.locator('.card').count(),1);
await label('只看阻塞').uncheck();await btn('积压').click();await page.getByText('TASK-004',{exact:true}).waitFor();await btn('本轮').click();
await page.locator('.ans').screenshot({path:'work/final-preview.png'});console.log('PASS · 本轮、积压、阻塞、四个样例状态、缺证据及 Escape');
await btn('切换项目').click();await label('可信 ANS 项目在 Host 上的绝对路径').fill(path.resolve('work/kickoff-final'));
await btn('连接并读取').click();await page.getByText('尚无 Sprint 目标',{exact:true}).waitFor();
await btn('迭代启动会').click();await btn('使用设备审计草稿').click();
await label('有权验收的 Goal Owner').fill('隔离测试 Owner');
await label('已取得的 Goal Owner 批准原话或出处（尚未批准可留空）').fill('样例会议记录，批准启动此隔离验证。');
await label('上述批准的实际日期').fill('2026-11-29');await label('迭代结束').fill('2026-12-12');
await btn('下一步 · 准备交付').click();await btn('预览将写入的文件').click();await btn('确认写入并刷新看板').waitFor();
assert.equal(await dl().locator('details').count(),3);assert.equal(fs.readdirSync('work/kickoff-final/raw/goals').length,0);
await btn('确认写入并刷新看板').click();await page.locator('.s1').getByText('TASK-001').waitFor();
assert.equal(fs.readdirSync('work/kickoff-final/wiki/workitems').length,2);
await page.reload();await page.getByText('TASK-001',{exact:true}).waitFor();
await btn('Review / Retro').click();await btn('编辑一条改进').click();await label('下一轮只改哪一条流程？').fill('交接时附上一个可复核的字段前后值。');
await btn('预览').click();await btn('确认写入并刷新看板').click();await page.getByText('交接时附上一个可复核的字段前后值。',{exact:true}).waitFor();
console.log('PASS · 真实 Host 启动会预览零落盘、一次确认写三份正本、刷新和 Retro 保存');
await btn('切换项目').click();await btn('查看隔离样例').click();await label('隔离样例回放').waitFor();
}catch(e){console.error(String(e).replace(/token=[^ &\n]+/g,'token=***'));console.error((await page.locator('.ans').allInnerTexts()).join('').slice(-700));process.exitCode=1;}
finally{await b.close();}
})();
