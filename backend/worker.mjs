import { parentPort, workerData } from "node:worker_threads";
import { startEngine } from "./engine.mjs";
import { useTransactionClock } from "./transaction.mjs";

useTransactionClock(workerData.clock);
const handlers = new Map(), waiting = new Map();
let next = 0;
function bridge(method, args) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    waiting.set(id, {resolve, reject});
    parentPort.postMessage({type:"bridge", id, method, args});
  });
}
const stop = startEngine({
  dataDir: workerData.dataDir, extensionDir: workerData.extensionDir,
  readSettings: () => bridge("readSettings", []),
  stableRead: (params, dir) => bridge("stableRead", [params,dir]),
  handle: (name, fn) => handlers.set(name, fn),
}, workerData.customDiscover ? () => bridge("discover", []) : undefined,
workerData.customHost
  ? Object.fromEntries(
      ["start", "continue", "send", "messages", "result", "archive", "groupList", "groupRead", "groupPost", "groupRebind"]
        .filter((name) => !Array.isArray(workerData.customHostMethods) || workerData.customHostMethods.includes(name))
        .map((name) => [name, (...args) => bridge(name, args)]),
    )
  : undefined,
workerData.readOnly);

parentPort.on("message", async (m) => {
  if (m.type === "bridgeReply") {
    const p = waiting.get(m.id);
    if (!p) return;
    waiting.delete(m.id);
    if (m.error) p.reject(Error(m.error)); else p.resolve(m.value);
  } else if (m.type === "stop") stop();
  else if (m.type === "request") {
    try {
      const value = await handlers.get(m.action)(m.params, m.dir, m.submittedAt, m.operationId);
      parentPort.postMessage({type:"result", id:m.id, value});
    } catch (error) {
      parentPort.postMessage({type:"result", id:m.id, error:String(error?.message || error)});
    }
  }
});
