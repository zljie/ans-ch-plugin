// Run from any checkout with an existing, trusted ANS toolset. Each suite owns its temporary projects.
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const repo=fileURLToPath(new URL("../",import.meta.url));
const kit=process.argv[2]||process.env.ANS_TEST_PROJECT;
if(!kit || !fs.existsSync(path.join(kit,".ai/tools/work_graph.py"))) {
  console.error("Usage: node tools/check.mjs /path/to/trusted/ANS-project");process.exit(2);
}
if(!["22","24"].includes(process.versions.node.split(".")[0]))throw Error("Use Node 22 or Node 24.");
const runtime=process.env.CODEXHOST_RUNTIME_MODULE;
const suites=fs.readdirSync(path.join(repo,"tests")).filter(s=>s.endsWith(".mjs") && s!=="native-main.mjs");
for(const name of suites){
  if(name==="watchdog.mjs" && !runtime){console.log("SKIP watchdog (set CODEXHOST_RUNTIME_MODULE to the installed host-runtime.mjs)");continue;}
  const args=[path.join(repo,"tests",name),...(name==="watchdog.mjs"?[runtime]:[]),path.resolve(kit)];
  const result=spawnSync(process.execPath,args,{cwd:repo,stdio:"inherit",env:process.env});
  if(result.error)throw result.error;
  if(result.status!==0)process.exit(result.status||1);
}
