export const stages = ["待细化", "就绪", "进行中", "待验收", "完成"];
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function")
      node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat(Infinity))
    if (child !== null && child !== undefined && child !== false)
      node.append(child);
  return node;
}
export const btn = (label, fn, cls = "") =>
  el("button", { type: "button", class: cls, onclick: fn }, label);
export function dialog(shell, title, drawer = false) {
  const d = el("dialog", {
    class: drawer ? "ans-dialog drawer" : "ans-dialog",
    "aria-label": title,
  });
  const close = btn("关闭", () => d.close(), "quiet");
  const content = el("div", { class: "dialog-content" });
  d.append(
    el("header", { class: "dialog-head" }, el("h2", {}, title), close),
    content,
  );
  shell.append(d);
  d.addEventListener("close", () => d.remove(), { once: true });
  d.showModal();
  return { d, content };
}
export function errorLine(e) {
  return el("p", { class: "error", role: "alert" }, String(e?.message || e));
}
export function showChanges(content, plan, confirm, back) {
  const files = plan.files.filter((f) => f.before !== f.after);
  content.replaceChildren(
    el(
      "p",
      {},
      files.length
        ? "请核对即将写入的正本。展开文件可核对全文。"
        : "已有资产均可复用，本次没有文件变化。",
    ),
  );
  for (const f of plan.files) {
    const label =
      f.before === null ? "新增" : f.before === f.after ? "复用" : "修改";
    const detail = el(
      "details",
      { class: "file" },
      el("summary", {}, el("b", {}, label), " ", f.path),
    );
    if (label === "修改")
      detail.append(
        el("h4", {}, "原文"),
        el("pre", {}, f.before),
        el("h4", {}, "写入后"),
      );
    detail.append(el("pre", {}, f.after));
    content.append(detail);
  }
  const ok = btn(
    files.length ? "确认写入并刷新看板" : "返回看板",
    async () => {
      ok.disabled = true;
      try {
        await confirm(plan.token);
      } catch (e) {
        content.append(errorLine(e));
        ok.disabled = false;
      }
    },
    "primary",
  );
  content.append(el("footer", {}, btn("返回编辑", back), ok));
}

const receiptStore = "ans-sprint.pending.v1";
const recentReceipts = new Map();
const lifetime = 24 * 60 * 60 * 1000;

function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (v) => v.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function receipt(key, value) {
  if (!key) return null;
  let rows = recentReceipts;
  // Only the SHA-256 fingerprint and opaque operation/message IDs enter session storage.
  const persist = /^[0-9a-f]{64}$/.test(key);
  if (persist) {
    try {
      const data = sessionStorage.getItem(receiptStore);
      if (data) rows = new Map(JSON.parse(data));
    } catch { /* Some embedded pages only allow an in-memory receipt. */ }
  }
  if (value === undefined) return rows.get(key);
  if (value === null) rows.delete(key);
  else {
    if (!rows.has(key) && rows.size >= 48)
      for (const [id, row] of rows) if (Date.now() - row.at > lifetime) { rows.delete(id); recentReceipts.delete(id); }
    if (!rows.has(key) && rows.size >= 48) throw Error("待核对的操作已满，请先重试原操作以核对结果。");
    rows.set(key, value);
  }
  if (value === null) recentReceipts.delete(key);
  else recentReceipts.set(key, value);
  if (persist) {
    try { sessionStorage.setItem(receiptStore, JSON.stringify([...rows].filter(([id]) => /^[0-9a-f]{64}$/.test(id)))); }
    catch { /* The module map remains available to this page. */ }
  }
}

export function backendClient(api, currentScope) {
  const requests = new Map();
  return async (method, params = {}, beforeSend) => {
    const scope = currentScope();
    const checkScope = () => {
      if (api.signal.aborted || scope !== currentScope())
        throw Error("项目或迭代已切换，请在当前面板核对。");
    };
    checkScope();
    const write = ["enterProject", "commit"].includes(method) ||
      (method === "roundAction" && !["chat", "sync", "listGroups"].includes(params.op));
    const identity = { ...params };
    // Form instances can mint different business tokens for the same human retry.
    // Keep proposal versions, source IDs, selections, project and round in the fingerprint.
    if (write && ["say", "teamRequest", "teamRevise", "teamPick", "resolveDecision"].includes(params.op)) {
      delete identity.token;
      if (identity.chatToken) identity.chatToken = true;
    }
    const signature = JSON.stringify([method, identity]);
    let fingerprint = null;
    if (write) {
      fingerprint = "memory:" + signature;
      if (crypto.subtle) {
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signature));
        fingerprint = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
      }
      checkScope();
    }
    const key = JSON.stringify([scope, signature]);
    let entry = requests.get(key);
    if (!entry) {
      const saved = receipt(fingerprint);
      if (saved && Date.now() - saved.at > lifetime) {
        receipt(fingerprint, null);
        throw Error("上次操作的收据已过期，请先核对原项目记录后再提交。");
      }
      entry = { id: saved?.id || uuid(), token: saved?.submitted ? saved.id : null,
        messageToken: saved?.messageToken || params.chatToken, at: saved?.at || Date.now() };
      requests.set(key, entry);
    }
    if (entry.active) return entry.active;
    const finish = () => { requests.delete(key); receipt(fingerprint, null); };
    const save = (submitted) => receipt(fingerprint, { id: entry.id, at: entry.at, submitted,
      ...(entry.messageToken ? { messageToken: entry.messageToken } : {}) });
    entry.active = (async () => {
      if (!entry.token) {
        let payload = params;
        if (beforeSend) {
          save(false);
          payload = { ...params, token: entry.messageToken, chatToken: entry.messageToken };
          await beforeSend(payload);
          checkScope();
        }
        if (write) {
          save(true);
          // If even the initial reply is lost, retries query this same Host ID.
          entry.token = entry.id;
        }
        const initial = await api.backend.invoke(method, { ...payload, _ansClient: 1, _ansId: entry.id });
        checkScope();
        if (initial?.ansError) { finish(); throw Error(initial.ansError); }
        if (!initial?.ansOperation) { finish(); return initial; }
        entry.token = initial.ansOperation;
      }
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 450));
        checkScope();
        const status = await api.backend.invoke("operationStatus", { token: entry.token });
        checkScope();
        if (status?.state === "pending") continue;
        if (status?.state === "error") { finish(); throw Error(status.message || "Host 操作失败，请核对原项目记录。"); }
        if (status?.state === "parts") {
          if (!Number.isSafeInteger(status.count) || status.count < 1)
            throw Error("Host 返回的数据分段数无效。");
          const parts = entry.parts ??= [];
          while (parts.length < status.count) {
            const part = await api.backend.invoke("operationPart", { token: entry.token, index: parts.length });
            checkScope();
            if (part?.ansError) { finish(); throw Error(part.ansError); }
            if (typeof part?.text !== "string") throw Error("Host 数据分段尚未读取成功，请重试。");
            parts.push(part.text);
          }
          const result = JSON.parse(parts.join(""));
          finish();
          return result;
        }
        if (status?.state !== "done") throw Error("Host 操作状态暂时无法识别，重试可继续核对。");
        finish();
        return status.value;
      }
    })();
    try { return await entry.active; }
    finally {
      entry.active = null;
      if (scope !== currentScope() || api.signal.aborted) requests.delete(key);
    }
  };
}
