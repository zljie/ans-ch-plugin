import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fixture } from "../../tests/team.mjs";
import { seedGoalCard } from "../../tests/goal-card-ui.mjs";

const base = fileURLToPath(new URL("../../", import.meta.url));
const project = fixture(
  process.argv[2] || path.join(base, "work/iteration2/reference"),
);
if (process.argv.includes("--goal-card")) await seedGoalCard(project);
else await project.act("open");
if (process.argv.includes("--choice")) {
  await project.act("teamRequest", {
    text: "让审计员追查设备新增与编辑",
    token: "initial",
  });
  await project.until((r) => r.team.phase === "choice");
}
const markup =
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>ANS 团队方案 · 隔离验收</title><link rel="stylesheet" href="/page/style.css"><main id="root"></main><script type="module">import {mount} from "/page/index.mjs";async function invoke(method,params){const res=await fetch("/rpc",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({method,params})});const json=await res.json();if(!res.ok)throw Error(json.error);return json;}mount(document.querySelector("#root"),{signal:new AbortController().signal,backend:{invoke},storage:{onChange:()=>()=>{}}});</script></html>';
const server = http.createServer(async (req, res) => {
  try {
    if (req.url === "/" && req.method === "GET") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(markup);
    }
    if (
      req.method === "GET" &&
      /^\/(?:page|shared)\/[a-z-]+\.(?:mjs|css)$/.test(req.url)
    ) {
      res.setHeader(
        "Content-Type",
        req.url.endsWith("css") ? "text/css" : "text/javascript",
      );
      return res.end(fs.readFileSync(path.join(base, req.url)));
    }
    if (
      req.url === "/rpc" &&
      req.method === "POST" &&
      req.headers.origin === "http://" + req.headers.host
    ) {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 120000) throw Error("RPC payload too large");
      }
      const { method, params } = JSON.parse(body);
      if (!["read", "roundAction", "roundTick", "projects"].includes(method))
        throw Error("unknown fixture operation");
      const result = await project.rpc(method, params);
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify(result));
    }
    res.writeHead(404);
    res.end();
  } catch (e) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: e.message }));
  }
});
server.listen(0, "127.0.0.1", () =>
  console.log("http://127.0.0.1:" + server.address().port + "/"),
);
let ticking = false;
const timer = setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try {
    await project.tick();
  } finally {
    ticking = false;
  }
}, 600);
async function close() {
  clearInterval(timer);
  server.closeAllConnections();
  server.close(() => {
    project.close();
    process.exit();
  });
}
process.on("SIGINT", close);
process.on("SIGTERM", close);
