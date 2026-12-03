import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';

const base=fileURLToPath(new URL('../../',import.meta.url));
const out=path.join(base,'work/team-options'), state=path.join(out,'native-external.json');
const fixture=fs.existsSync(state)?JSON.parse(fs.readFileSync(state)).fixture:fs.mkdtempSync(path.join(os.tmpdir(),'ans-team-live-'));
const root=fs.realpathSync(fixture);
if(!path.basename(root).startsWith('ans-team-live-'))throw Error('Only an isolated project is supported');
if(!fs.existsSync(path.join(root,'AGENTS.md'))){
 fs.cpSync(path.join(base,'work/iteration2/reference'),root,{recursive:true});
 fs.writeFileSync(path.join(root,'README.md'),'# 设备台账练习项目\n独立的 ANS 插件验证项目。当前操作员可新增设备与修改名称，尚无审计功能。');
}
const dataDir=path.join(root,'.test-host');fs.mkdirSync(dataDir,{recursive:true});
const extRoot=path.join(os.homedir(),'.codexhost/host-extensions/ans-sprint');
const extensionDir=path.join(extRoot,JSON.parse(fs.readFileSync(path.join(extRoot,'active.json'))).generation);
const {activate}=await import(pathToFileURL(path.join(extensionDir,'backend/index.mjs')));
const handlers=new Map();
const stop=activate({extensionDir,dataDir,readSettings:async()=>({projectDir:root}),handle:(n,f)=>handlers.set(n,f)},async()=>[]);
const doc='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>设备审计 · 隔离迭代</title><link rel="stylesheet" href="/page/style.css"><div id="root"></div><script type="module">import {mount} from "/page/index.mjs";async function invoke(name,params={}){const response=await fetch("/rpc",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name,params})});const result=await response.json();if(!response.ok)throw Error(result.message);return result;}mount(document.querySelector("#root"),{signal:new AbortController().signal,backend:{invoke},storage:{onChange:()=>()=>{}}});</script></html>';
const server=http.createServer(async(req,res)=>{
 try {
 const local='127.0.0.1:'+server.address().port;
 if(req.headers.host!==local)throw Error('Incorrect host');
 if(req.method==='GET'&&req.url==='/'){res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(doc);return;}
 if(req.method==='GET'&&/^\/(page|shared)\/[a-z-]+\.(mjs|css)$/.test(req.url)){res.writeHead(200,{'Content-Type':req.url.endsWith('.css')?'text/css':'text/javascript'}).end(fs.readFileSync(path.join(extensionDir,req.url.slice(1))));return;}
 if(req.method!=='POST'||req.url!=='/rpc'||req.headers.origin!=='http://'+local||req.headers['content-type']!=='application/json')throw Error('Invalid RPC');
 let input='';for await(const chunk of req){input+=chunk;if(input.length>24000)throw Error('Too large');}
 const {name,params}=JSON.parse(input);
 if(!['projects','read','roundTick','roundAction'].includes(name))throw Error('No such method');
 if(name==='roundAction'&&!['open','chat','sync','say','teamRequest','teamRevise','teamPick','teamRetry','retry'].includes(params.op))throw Error('Outside planning demo');
 const value=await handlers.get(name)(params);res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(value));
 }catch(e){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({message:e.message}));}
});
server.listen(fs.existsSync(state)?JSON.parse(fs.readFileSync(state)).port:0,'127.0.0.1',()=>{const port=server.address().port;fs.writeFileSync(state,JSON.stringify({fixture:root,port}));console.log('Ready on http://127.0.0.1:'+port);});
process.on('SIGINT',()=>{stop();server.close(()=>process.exit());});
