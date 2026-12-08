import { el, btn, dialog, errorLine } from "../shared/ui.mjs";
import { buildDecisionGuide } from "../shared/decision-guide.mjs";
import { coverageRows } from "./review.mjs";
import { requestToken } from "./team.mjs";

const kindName = { clarify: "澄清", goal: "Goal 方案", build: "构建", test: "回归", review: "业务 Review" };
const stages = { recorded: "决定已记录", queued: "等待派工", running: "Agent 运行中", done: "运行已结束", attention: "需要处理" };
const valueOf = (item) => typeof item === "string" ? item : item?.id || item?.key;
const stamp = (iso) => Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleString("zh-CN", {hour12:false}) : "";
function checkGroup(title, rows, selected) {
  const group = el("fieldset", {}, el("legend", {}, title));
  const fields = rows.map((r) => {
    const id = valueOf(r);
    const ck = el("input", { type: "checkbox", value: id, checked: selected?.includes(id) });
    group.append(el("label", { class: "pick" }, ck, id + (r.title || r.text ? " · " + (r.title || r.text) : "")));
    return ck;
  });
  return [group, () => fields.filter((c) => c.checked).map((c) => c.value)];
}
function preview(item) {
  const c = item.context || {};
  if (item.kind === "build" && c.commitment?.rows?.length) {
    return el("details", {open:true}, el("summary", {}, "本次构建范围"),
      ...c.commitment.rows.map((r) => el("article", {class:"decision-item"},
        el("b", {}, (r.include ? "纳入" : "保留") + " · " + r.title),
        el("p", {}, [r.id, r.role, r.handoff || r.work].filter(Boolean).join(" · ")),
        r.depends?.length && el("p", {}, "依赖 · " + r.depends.join("、")),
        r.evidence?.length && el("p", {}, "证据 · " + r.evidence.join("、")))));
  }
  if (item.kind === "test" && c.tasks?.length)
    return el("p", {}, "回归任务 · " + c.tasks.map((r) => [valueOf(r),r.title].filter(Boolean).join(" ")).join("、"));
  if (item.kind === "review" && c.guide)
    return el("section", {}, el("p", {}, "回归 · " + c.guide.result + (c.guide.ref ? " · " + c.guide.ref : "")),
      coverageRows(c.guide.coverage), ...(c.guide.gaps || []).map((gap) => el("p", {class:"warning"}, gap)));
  if (item.kind === "goal")
    return el("p", {}, [c.request, c.reason && "推荐理由 · " + c.reason].filter(Boolean).join("　"));
  return null;
}

function resolveForm(shell, desk, item, channel, request, update) {
  const { d, content } = dialog(shell, "处理决定 · " + item.title);
  const c = item.context || {}, candidate = item.candidate;
  const guide = buildDecisionGuide(item);
  const choiceByOption = new Map();
  for (const ch of guide?.choices || []) {
    if (ch.actionType === "resolve" && !choiceByOption.has(ch.optionId)) {
      choiceByOption.set(ch.optionId, ch);
    }
  }
  const f = el("form", { class: "decision-form" });
  const options = el("fieldset", {}, el("legend", {}, "请选择处理方式（含 保守 / 均衡 / 积极 立场参考）"));
  const fields = el("div", {}), error = el("div", {});
  const ok = el("button", { type: "submit", class: "primary", disabled: true }, "确认并记录决定");
  let read, token = requestToken();
  f.addEventListener("input", () => { token = requestToken(); });
  function select(option, guidedChoice) {
    fields.replaceChildren(); error.replaceChildren();
    ok.disabled = !!option.disabledReason;
    const readers = [];
    const field = (name, title, control) => {
      fields.append(el("label", {}, title, control));
      readers.push(() => ({[name]:control.value.trim()}));
    };
    const initial = candidate?.option === option.id ? candidate.text || "" : "";
    if (guidedChoice?.questions?.length) {
      const qaWrap = el("div", { class: "decision-qa-box" },
        el("small", { class: "muted" }, "问答引导确认（选填，将写入工作台决策留痕）"));
      const qaInputs = guidedChoice.questions.map((q) => {
        const inp = el("input", {
          type: "text",
          value: q.defaultAnswer || "",
          placeholder: q.placeholder || "填写确认要点",
          maxlength: 400,
        });
        qaWrap.append(el("label", {}, "Q：" + q.prompt, inp));
        return () => ({ question: q.prompt, answer: inp.value.trim() });
      });
      fields.append(qaWrap);
      readers.push(() => {
        const notes = qaInputs.map((fn) => fn()).filter((x) => x.answer);
        return {
          ...(guidedChoice.stance ? { stance: guidedChoice.stance } : {}),
          ...(notes.length ? { qaNotes: notes } : {}),
        };
      });
    } else if (guidedChoice?.stance) {
      readers.push(() => ({ stance: guidedChoice.stance }));
    }
    if (item.kind === "goal" && option.id !== "__custom") {
      const name = el("input", {value:c.owner || "本轮项目管理者", required:true, maxlength:100});
      field("owner", "Goal 负责人", name);
    }
    if (item.kind === "goal" && option.id === "__custom") {
      const base = el("select", {}, el("option", {value:""}, "独立提出方案"),
        ...(c.options || []).map((o) => el("option", {value:o.id}, "基于 " + o.title)));
      field("baseOption","补充依据",base);
    }
    if (option.requiresText || option.id === "__custom" || ["answer","defer","scope","repair"].includes(option.id)) {
      const input = el("textarea", {required:true, rows:3, maxlength:option.id === "__custom" ? 5000 : 600});
      input.value = initial || (option.id === "scope" ? c.question?.criterion || "" : "");
      field("text", ({__custom:"自定义方案或补充要求",answer:"你的答复",defer:"暂缓原因",scope:"受影响的验收条件",repair:"退回原因和观察结果"})[option.id] || "说明", input);
    }
    if (item.kind === "clarify") {
      const q = c.question || {}, drafts = c.drafts || [];
      if (option.id === "scope") {
        const [gs, goals] = checkGroup("影响的 Goal", drafts, q.goals);
        const [is, intakes] = checkGroup("来源 Intake", c.intakes || [], q.intakes);
        fields.append(gs,is); readers.push(() => ({goals:goals(),intakes:intakes()}));
      }
      if (option.id === "answer") {
        const suggested = (c.suggestions || []).find((s) => s.id === q.id);
        const targets = q.goals?.length ? q.goals : suggested?.goals || [];
        const criteria = drafts.filter((g) => targets.includes(g.key)).map((g) => {
          const edit = el("textarea", {rows:2, required:true, maxlength:600});
          edit.value = suggested?.criteria?.find((x) => x.goal === g.key)?.after || g.success || "";
          fields.append(el("label", {}, g.title + " · 确认后的验收条件", edit));
          return () => ({goal:g.key,after:edit.value.trim()});
        });
        readers.push(() => ({criteria:criteria.map((r) => r())}));
      }
    }
    if (item.kind === "review" && option.id === "repair") {
      const [tasks, chosen] = checkGroup("退回到哪些原任务", c.tasks || [], []);
      fields.append(tasks); readers.push(() => ({tasks:chosen()}));
    }
    read = () => {
      const data = Object.assign({}, ...readers.map((r) => r()));
      if (candidate?.sourceId && candidate.option === option.id && (!data.text || data.text === candidate.text))
        data.sourceId = candidate.sourceId;
      return {...data, option:option.id};
    };
  }
  for (const option of item.options) {
    const radio = el("input", {type:"radio", name:"choice", value:option.id, required:true, disabled:!!option.disabledReason});
    const o = item.kind === "goal" && c.options?.find((x) => x.id === option.id);
    const guidedChoice = choiceByOption.get(option.id) || null;
    const stanceBadge = guidedChoice?.stanceLabel
      ? el("span", { class: "stance-pill is-" + guidedChoice.stance }, guidedChoice.stanceLabel)
      : null;
    options.append(el("label", {class:"decision-option"}, radio, stanceBadge, el("strong", {}, (o ? "方案 " + o.id + " · " : "") + option.label + (o && c.recommended === o.id ? " · 导演推荐" : "")),
      option.description && el("span", {}, option.description),
      o && el("span", {}, [o.outcome !== option.description && o.outcome, o.scope && "范围 · " + o.scope, o.tradeoff && "取舍 · " + o.tradeoff, o.verify && "验收 · " + o.verify].filter(Boolean).join("　")),
      option.disabledReason && el("span", {class:"warning"}, option.disabledReason)));
    radio.onchange = () => select(option, guidedChoice);
    if (candidate?.option === option.id && !option.disabledReason) { radio.checked = true; select(option, guidedChoice); }
  }
  f.append(el("p", {}, item.title));
  const context = preview(item); if (context) f.append(context);
  if (candidate) f.append(el("blockquote", {}, candidate.text, el("cite", {}, "主会话第 " + candidate.turn + " 轮 · 待你确认")));
  f.append(options,fields,el("footer", {},ok),error);
  content.append(f);
  f.onsubmit = async (event) => {
    event.preventDefault();
    if (!read || ok.disabled) return;
    ok.disabled = true; error.replaceChildren();
    try {
      const result = await request("resolveDecision", { decisionId:item.id, version:item.version, token, channel, ...(channel === "chat" ? {thread:desk.thread} : {}), ...read() });
      d.close();
      await update(result);
    } catch (e) {
      error.replaceChildren(errorLine(e), btn("关闭并刷新决定", async () => { d.close(); await update(); }));
      ok.disabled = false;
    }
  };
}

function receiptRow(r) {
  const row = el("details", {class:"decision-receipt", "data-receipt-id":r.id},
    el("summary", {}, (r.resultGoal || r.goal ? (r.resultGoal || r.goal) + " · " : "") + (r.stanceLabel ? "[" + r.stanceLabel + "] " : "") + r.label + " · " + (stages[r.stage] || r.stage || "已记录")),
    el("p", {}, [kindName[r.kind] || r.kind, r.stanceLabel && "立场：" + r.stanceLabel, r.channel === "chat" ? "主会话确认" : "面板确认", stamp(r.at)].filter(Boolean).join(" · ")),
    el("small", {}, "决定 " + r.decisionId + " · 版本 " + r.version));
  if (r.text || r.reason) row.append(el("p", {}, "说明 · " + (r.text || r.reason)));
  if (Array.isArray(r.qaNotes) && r.qaNotes.length) {
    row.append(
      el("div", { class: "decision-qa-trail" },
        ...r.qaNotes.map((x) => el("p", {}, el("strong", {}, "Q: "), x.question, " → ", el("strong", {}, "A: "), x.answer)),
      ),
    );
  }
  if (r.owner) row.append(el("p", {}, "指定 Goal 负责人 · " + r.owner));
  if (r.signedOwner) row.append(el("p", {}, "正本签收人 · " + r.signedOwner));
  if (r.sourceId) row.append(el("p", {}, "答复来源 · " + r.sourceId +
    (r.sourceTurn ? " · 主会话第 " + r.sourceTurn + " 轮" : "")));
  if (r.by) row.append(el("p", {}, "确认入口 · " + r.by));
  if (r.job) row.append(el("p", {}, [r.job.title, stages[r.stage]].filter(Boolean).join(" · "),
    r.job.thread ? el("a", {href:"codex://threads/" + encodeURIComponent(r.job.thread)}, " 打开接手会话") : ""));
  return row;
}

export function decisionDesk(shell, desk, channel, request, update, closed = false) {
  if (!desk) return null;
  const section = el("section", {class:"round-box decision-desk", "aria-label":"本轮决策", "data-channel":channel});
  const locked = closed || (channel === "chat" && desk.mode !== "decisions");
  const items = closed ? [] : desk.items || [], receipts = desk.receipts || [];
  section.append(el("h3", {}, "待我决定 · " + items.length));
  for (const item of items) {
    const row = el("article", {class:"decision-item", "data-decision-id":item.id, "data-version":String(item.version)},
      el("strong", {}, item.title), el("small", {}, " " + [kindName[item.kind], item.goal || item.lane].filter(Boolean).join(" · ")));
    if (desk.mode === "decisions" && item.delivery)
      row.append(el("small", {}, item.delivery === "sent" ? "已送达原生主会话" : "原生主会话尚未确认送达"));
    if (item.candidate) row.append(el("p", {}, "已找到候选答复，待你确认。"));
    if (!locked) row.append(btn("处理决定", () => resolveForm(shell, desk, item, channel, request, update)));
    section.append(row);
  }
  if (!closed && desk.mode === "intake") {
    const info = el("div", {});
    const enable = btn("启用本轮主会话决策", async () => {
      enable.disabled = true;
      try { await request("enableDecisions"); await update(); } catch(e) { info.replaceChildren(errorLine(e)); enable.disabled = false; }
    });
    section.append(el("p", {class:"muted"}, "主会话当前用于记录诉求。启用后，可在插件主会话中核对并确认本轮待办。"), enable, info);
  }
  if (receipts.length) section.append(el("details", {class:"decision-history"}, el("summary", {}, "决定回执 · " + receipts.length),
    ...receipts.map(receiptRow)));
  return section;
}
