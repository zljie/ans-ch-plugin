import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {rolloutMeter} from "../backend/meters.mjs";
import {usageRows} from "../backend/usage.mjs";
import {fixture} from "./team.mjs";

await test("only same-project Codex accounting contributes, including zero and missing rollouts", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"ans-meters-"));
  try {
    const dir = path.join(tmp,"sessions"), id="779a9a44-6c0f-4fd2-a96a-8f969c606c72";
    fs.mkdirSync(dir);
    const file = path.join(dir,"rollout-test-"+id+".jsonl");
    const lines = [ {type:"session_meta",payload:{id,cwd:tmp}},
      {type:"response_item",payload:{text:"token_count total_tokens 9999"}},
      {type:"event_msg",payload:{type:"token_count",info:{total_token_usage:{total_tokens:0}}}},
      {type:"event_msg",payload:{type:"token_count",info:{total_token_usage:{total_tokens:42}}}} ];
    fs.writeFileSync(file,lines.map(v=>JSON.stringify(v)).join("\n")+"\n");
    const thread={id,cwd:tmp,path:file};
    assert.equal(rolloutMeter(thread,tmp,id,tmp).totalTokens,42);
    assert.equal(rolloutMeter(thread,dir,id,tmp),null);
    assert.equal(rolloutMeter({...thread,path:path.join(tmp,"other")},tmp,id,tmp),null);
    fs.writeFileSync(file,lines.slice(0,3).map(v=>JSON.stringify(v)).join("\n"));
    assert.equal(rolloutMeter(thread,tmp,id,tmp).totalTokens,0);
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
});

await test("goal reports attribute old revisions and replacement threads once; incomplete usage stays partial", () => {
  const j1={key:"j1",kind:"adviser",title:"方案 1 · 产品",thread:"t1",retryCount:1,usage:{totalTokens:50}},
    j2={key:"j2",kind:"adviser",title:"方案 1 · 产品",thread:"t2"},
    pm={key:"pm",kind:"pm",title:"PM",thread:"t3",usage:{totalTokens:5,billedUsd:0}};
  const r={jobs:{j1,j2,pm},main:{thread:"main"},goals:["GOAL-001"],approvedDrafts:{D:"GOAL-001"},
    lanes:{"GOAL-001":{goals:["GOAL-001"],jobs:{pm}}},teamHistory:[],
    team:{revision:1,packet:{goalKey:"D",request:"审计"},members:[{key:"j2"}],selected:{goal:"GOAL-001"}}};
  const rows=usageRows(r,[{id:"GOAL-001",title:"设备审计"}]);
  const goal=rows.find(x=>x.goal==="GOAL-001");
  assert.deepEqual([goal.runs,goal.retries,goal.analyses,goal.totalTokens,goal.tokenCoverage,goal.billedUsd,goal.costCoverage],[3,1,1,55,2,0,1]);
  assert.equal(rows.find(x=>x.goal==="@iteration").totalTokens,null);
});

await test("optional project reanalysis reminder authorizes exactly the referenced subsequent analysis",async()=>{
  const f=fixture(process.argv[2]);
  try {
    await f.act("open");await f.act("setUsagePolicy",{reanalysisLimit:1});
    await f.act("teamRequest",{text:"设备审计",token:"usage-source"});
    const r=await f.until(s=>s.team?.phase==="choice"),req={text:"只交付详情",token:"usage-revise",hash:r.team.hash};
    const guard=await f.act("teamRevise",req);
    assert.equal(guard.analysisConfirmation.priorAnalyses,1);
    const still=await f.state();assert.equal(still.team.revision,1);assert.ok(!still.intakes.some(x=>x.text===req.text));
    const bad=await f.act("teamRevise",{...req,usageConfirmation:"old"});
    assert.equal(bad.analysisConfirmation.hash,guard.analysisConfirmation.hash);
    await f.act("teamRevise",{...req,usageConfirmation:guard.analysisConfirmation.hash});
    await f.act("teamRevise",{...req,usageConfirmation:guard.analysisConfirmation.hash});
    const after=await f.state();assert.equal(after.team.revision,2);assert.equal(after.intakes.filter(x=>x.text===req.text).length,1);
    assert.equal(after.usage.find(x=>x.analyses===2).analyses,2);
  } finally {f.close();}
});
