from pathlib import Path
import json
base=Path(__file__).parent
reports=[
 ('product_agent','沿用名称搜索和已确认的排序方式，从列表行进入配置。'),
 ('architect_agent','列表查询、配置读取和保存应核对同一数据集与配置版本。'),
 ('developer_agent','直接保存的操作最短；差异确认多一个交互状态；分组编辑须处理未保存修改。'),
 ('database_agent','仅更新所选数据集的草稿；发布后已有绑定继续使用原版本。'),
 ('test_agent','用两份数据集验证保存与回读，再验证只读用户无法编辑。'),
 ('ops_agent','可通过保存结果和失败记录定位错误；发布沿用既有流程。')]
data={'reports':[dict(role=r,thread=f'示例记录 {i+1}',finding=t) for i,(r,t) in enumerate(reports)],
      'options':[dict(id='direct',title='直接保存草稿',outcome='从列表打开数据集，修改允许编辑的字段并保存草稿。',tradeoff='步骤少；保存前由操作者自行复核。',verify='修改 A 后重新打开能读到新值，B 的配置保持原值。',roles=['product_agent','developer_agent','database_agent','test_agent']),
                 dict(id='diff',title='保存前核对差异',outcome='保存时列出字段、原值和新值，核对后一次写入。',tradeoff='每次保存增加一次确认，需要实现差异展示。',verify='取消时草稿保持原值；确认时只写入列出的字段。',roles=['architect_agent','developer_agent','test_agent']),
                 dict(id='group',title='分组编辑，统一保存',outcome='按配置类别分组，逐组校验，最后统一保存草稿。',tradeoff='适合字段多的情况，需要处理跨组校验和中途退出。',verify='跨组条件不满足时指出具体项；全部通过后可回读。',roles=['product_agent','architect_agent','database_agent','ops_agent'])],
      'recommended':'direct','reason':'本轮已确认的目标是找到、编辑、保存并回读数据集。直接保存可以用最少步骤验证这条链路。'}
html='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Goal 方案核对 · PC 预览</title><style>
*{box-sizing:border-box}body{margin:0;background:#111714;color:#edf3ed;font:16px/1.55 system-ui,sans-serif}main{max-width:1150px;margin:40px auto;padding:0 30px 40px}h1{font-size:32px;line-height:1.25;margin:8px 0}h2{font-size:21px}p{margin:6px 0}.muted,small{color:#afc3b6}.banner,article,details,.custom{background:#1c2520;border:1px solid #425348;border-radius:10px;padding:16px;margin:12px 0}.banner{border-left:4px solid #9bdbac}.choices{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}article:has(input:checked){outline:2px solid #a1e2b5}article label,.custom label{display:flex;align-items:center;gap:8px;font-weight:650}input{accent-color:#98d8a8}button,textarea{font:inherit}button{cursor:pointer;border:1px solid #738a78;color:inherit;background:transparent;border-radius:6px;padding:7px 14px;margin:5px 6px 5px 0}button.primary{background:#bcebc9;color:#15241a;font-weight:650}textarea{width:100%;margin:8px 0;padding:9px;background:#111714;color:inherit;border:1px solid #718575;border-radius:6px}summary{cursor:pointer}dl{margin:8px 0}dt{font-weight:650}dd{margin:0 0 8px}.row{display:flex;align-items:center;gap:14px;flex-wrap:wrap}fieldset{border:0;padding:0;margin:0}legend{font-size:21px;font-weight:650}#feedback{color:#bcebc9}button:focus-visible,input:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid #c2eab9;outline-offset:3px}[hidden]{display:none!important}
</style><main><small>ANS 迭代工作台 · PC 交互预览 · 示例团队意见</small><h1>在列表中找到数据集，并配置它</h1><p class="muted">已确认：按名称搜索，支持按名称和最后更新时间排序，默认最近更新优先。沿用已有权限及草稿发布规则。</p><div class="banner"><strong>导演建议</strong><p id="why"></p></div><details><summary>查看六个岗位的分析依据</summary><dl id="team"></dl></details><form id="form"><fieldset><legend>这次如何交付？</legend><div id="options" class="choices"></div><div class="custom"><label><input type="radio" name="route" value="custom">我有自己的方案</label><label for="note" id="noteLabel">给团队的补充（选填）</label><textarea id="note" rows="2" maxlength="1800" placeholder="例如：权限相关字段需要先看差异，其他字段直接保存。"></textarea></div></fieldset><div class="row"><button class="primary" id="commit" type="submit">采用选定方案</button><small>预览只演示选择和交接。</small></div></form><section id="receipt" class="banner" aria-live="polite" hidden><h2 id="heading"></h2><p id="detail"></p><p id="next" class="muted"></p><button id="back" type="button">返回比较</button></section><p role="status" id="feedback"></p></main><script>'''
js=(base/'proposal-review.mjs').read_text().replace('export ','')
html+=js+'\nconst fixture='+json.dumps(data,ensure_ascii=False)+';\n'+'''
validateChoices(fixture,fixture.reports);
const state={...fixture,phase:'choice',revision:1};
const $=id=>document.getElementById(id),node=(tag,value)=>{const e=document.createElement(tag);e.textContent=value;return e;};
$('why').textContent=fixture.reason;
for(const r of fixture.reports){$('team').append(node('dt',members.find(m=>m.id===r.role).name),node('dd',r.finding));}
for(const o of fixture.options){const a=node('article',''),l=node('label',''),radio=document.createElement('input');radio.type='radio';radio.name='route';radio.value=o.id;radio.checked=o.id===fixture.recommended;l.append(radio,node('span',o.title+(radio.checked?' · 推荐':'')));a.append(l,node('p',o.outcome),node('h4','取舍'),node('p',o.tradeoff),node('h4','验收时看什么'),node('p',o.verify));$('options').append(a);}
const route=()=>new FormData($('form')).get('route');
function label(){const custom=route()==='custom';$('note').required=custom;$('noteLabel').textContent=custom?'你的方案':'给团队的补充（选填）';$('commit').textContent=custom||$('note').value.trim()?'交团队分析补充':'采用选定方案';}
$('form').oninput=label;
$('form').onsubmit=e=>{e.preventDefault();try{const d=makeDecision(state,{revision:state.revision,id:route(),text:$('note').value});state.phase=d.kind;$('form').hidden=true;$('receipt').hidden=false;
$('heading').textContent=d.kind==='adopt'?'已选择交付方向':'待团队复核补充';
const opt=fixture.options.find(o=>o.id===d.base);$('detail').textContent=(opt?'选定方案：'+opt.title:'自定义方案')+(d.text?'。你的原话：'+d.text:'');
$('next').textContent=d.kind==='adopt'?'正式流程下一步由产品经理和架构师接手拆分。':'正式流程下一步由导演请相关岗位核对影响，返回修订内容供你确认。';$('back').focus();}catch(err){$('feedback').textContent=err.message;}};
$('back').onclick=()=>{state.phase='choice';state.revision++;$('receipt').hidden=true;$('form').hidden=false;$('commit').focus();};
</script></html>'''
out=Path('outputs/G_20261201_0001.html');out.write_text(html);assert len(out.name)<=20
print(out,len(html))
