// Opt-in integration: only the iteration main thread uses a real, signed-in CodexHost.
// Specialist planning is deterministic to isolate native question delivery and reply provenance.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { fixture } from "./team.mjs";
import { nativeThreads } from "../backend/threads.mjs";

if (process.argv[2] !== "--live" || !process.argv[3]) throw Error("Usage: node tests/native-main.mjs --live /path/to/trusted/ANS-project");
const f=fixture(process.argv[3]);
const host=f.host, original={...host};
let main;
host.start=async(root,job,parent)=>job.kind ? original.start(root,job,parent) : (main=await nativeThreads.start(root,job));
for(const name of ["messages","send","result"])host[name]=(root,id,...args)=>id===main
  ? nativeThreads[name](root,id,...args) : original[name](root,id,...args);
async function rpc(method, params) {
  let value=await f.rpc(method,{...params,_ansClient:1,_ansId:randomUUID()});
  if(value?.ansError)throw Error(value.ansError);
  if(!value?.ansOperation)return value;
  const token=value.ansOperation,deadline=Date.now()+90000;
  while(Date.now()<deadline){
    const st=await f.rpc("operationStatus",{token});if(st.state==="done")return st.value;
    if(st.state!=="pending")throw Error(st.message||st.state);await wait(300);
  }
  throw Error("RPC still pending: "+method);
}
const act=(op,p={})=>rpc("roundAction",{op,number:1,expectedRoot:f.root,...p});
const view=async()=>(await rpc("read",{number:1})).round;
const state=()=>JSON.parse(fs.readFileSync(path.join(f.root,"wiki/iterations/ITER-1.json")));
function inspect(){return JSON.parse(execFileSync("codexhost",["thread","read",main,"--view","result","--format","json"],{encoding:"utf8",timeout:20000}));}
async function until(check,label,ms=180000){
  const until=Date.now()+ms;
  while(Date.now()<until){const result=await check();if(result)return result;await wait(900);}
  throw Error("Timed out waiting for "+label);
}
try{
  await act("open");
  await act("teamRequest",{text:"请为设备编辑保留原值和新值，以便管理员核对。",token:"live-test"});
  console.log("Isolated iteration main thread started",main);
  await until(async()=>{if((await view()).team?.phase==="choice")return true;await rpc("roundTick",{number:1,expectedRoot:f.root});},"three fixture choices");
  const desk=(await view()).decisionDesk;const item=desk.items.find(i=>i.kind==="goal");assert.ok(item);
  console.log("Waiting for native question",item.id);
  const q=await until(async()=>{const snap=inspect();return (snap.pendingQuestions||[]).find(q=>JSON.stringify(q.request).includes(item.id));},"bound native question",300000);
  assert.equal(q.kind,"requestUserInputAsync");
  await until(async()=>{
    const deliveries=Object.values(state().decisionDeskState.deliveries||{});
    return deliveries.some(d=>Object.values(d.nativeCards||{}).includes(q.interactionId));
  },"backend observation of real question",90000);
  const selected=q.request.options.find(s=>s==="B"||/^B\s*[·.：:、— -]/.test(s));assert.ok(selected);
  const file=path.join(f.root,"test-only-choice.json");fs.writeFileSync(file,JSON.stringify({answer:selected}),{mode:0o600});
  execFileSync("codexhost",["thread","answer",main,"--interaction",q.interactionId,"--answers-file",file,"--format","json"],{timeout:25000,stdio:['ignore','pipe','pipe']});
  // No page and no sync/roundTick request during this wait.
  const found=await until(async()=>{const d=state().decisionDeskState;return d.candidates?.[item.id]?.option==="B" && d.candidates[item.id];},"off-panel candidate");
  assert.ok(found.sourceId && found.nativeQuestionId && found.cardObserved, "candidate must map to the observed native card");
  assert.deepEqual(fs.readdirSync(path.join(f.root,"raw/goals")),[]);
  const result=await act("resolveDecision",{decisionId:item.id,version:item.version,channel:"chat",thread:main,option:"B",sourceId:found.sourceId,owner:"隔离测试负责人",token:"explicit-local-test"});
  const after=await view();assert.equal(after.lanes.length,1);assert.equal(f.calls.filter(j=>j.kind==="pm").length,1);
  assert.ok(after.decisionDesk.receipts.some(rec=>rec.decisionId===item.id));
  await until(async()=> {
    const snap=await nativeThreads.messages(f.root,main,1,50);
    return snap.turns.some(t=>t.messages.some(m=>m.role==="user" && m.text.includes("[ANS 决策回执 ")));
  },"decision receipt in real native thread");
  console.log(JSON.stringify({nativeQuestion:true,nativeReceipt:true,nativeAnswer:"B",candidateBeforeApproval:true,ownerConfirmation:"isolated plugin chat",main,localApproval:result.goal||after.lanes[0].id,pmStarts:1}));
}finally{f.close();}
