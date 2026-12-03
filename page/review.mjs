import { el, btn, errorLine } from "../shared/ui.mjs";

const reference = (ref) => /^https?:\/\//i.test(ref)
  ? el("a", { href: ref, target: "_blank", rel: "noopener noreferrer" }, ref)
  : el("code", {}, ref);

export function coverageRows(coverage) {
  if (!coverage?.items?.length) return null;
  const section = el("section", { class: "criterion-coverage", "aria-label": "逐项验收证据" },
    el("h3", {}, "逐项验收证据 · " + coverage.valid + "/" + coverage.total));
  for (const item of coverage.items) {
    const missing = item.status !== "valid";
    const row = el("details", { class: "criterion-row", open: missing },
      el("summary", {}, el("b", {}, item.id), " " + item.text + " · " + (missing ? "有证据缺口" : "技术证据齐全")),
      el("p", {}, "业务签收 · " + (item.accepted ? "已有 Owner 记录" : "待 Owner 签收")));
    if (item.tasks?.length) row.append(el("p", {}, "关联任务 · " + item.tasks.join("、")));
    for (const reason of item.reasons || []) row.append(el("p", { class: "warning" }, reason));
    for (const [title, refs] of [["证据", item.evidence], ["运行记录", item.runs]]) {
      if (refs?.length) row.append(el("div", {}, el("b", {}, title), el("ul", {}, refs.map((r) => el("li", {}, reference(r))))));
    }
    section.append(row);
  }
  return section;
}

const tokens = new Intl.NumberFormat("zh-CN");
const usd = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 });
function measured(value, count, runs, formatter) {
  if (!Number.isFinite(value) || !Number.isFinite(count) || !count) return "暂无计量";
  return formatter.format(value) + (count < runs ? "（已知合计，覆盖 " + count + "/" + runs + " 个会话）" : "");
}

export function usageRows(rows, goal, policy, save, measure) {
  const values = (rows || []).filter((r) => !goal || r.goal === goal);
  if (!values.length && !policy) return null;
  const out = el("details", { class: "round-box goal-usage" }, el("summary", {}, "Goal 用量"));
  for (const r of values) out.append(el("article", { class: "decision-item" },
    el("strong", {}, r.goal === "@iteration" ? "迭代共享" : r.goal + (r.title && r.title !== r.goal ? " · " + r.title : "")),
    el("p", {}, "已启动会话 " + r.runs + " · 已记录重试 " + r.retries + " · 团队分析 " + r.analyses + " 版"),
    el("p", {}, "Token · " + measured(r.totalTokens, r.tokenCoverage, r.runs, tokens)),
    el("p", {}, "费用 · " + measured(r.billedUsd, r.costCoverage, r.runs, usd))));
  if (measure && values.some((r) => r.runs > 0 && (r.tokenCoverage < r.runs || r.costCoverage < r.runs))) {
    const status = el("div", {role:"status"});
    const read = btn("读取已启动会话的用量", async () => {
      read.disabled = true;
      status.textContent = "正在查询原会话的计量记录…";
      try { await measure(); status.textContent = "已核对会话计量。"; }
      catch(err) { status.replaceChildren(errorLine(err)); }
      finally { read.disabled = false; }
    });
    out.append(read, status);
  }
  if (policy && save) {
    const field = el("input", { type:"number", min:0, max:50, step:1, required:true, value:policy.reanalysisLimit });
    const submit = el("button", { type:"submit" }, "保存提醒");
    const status = el("div", {role:"status"});
    const form = el("form", {class:"usage-policy"},
      el("label", {}, "同一方向分析几版后，再次分析需确认（0 关闭）", field), submit, status);
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled || !form.reportValidity()) return;
      submit.disabled = true;
      try { await save(field.valueAsNumber); status.textContent = "已保存"; }
      catch (err) { status.replaceChildren(errorLine(err)); }
      finally { submit.disabled = false; }
    };
    out.append(form);
  }
  return out;
}
