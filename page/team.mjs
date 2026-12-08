import { el, btn, dialog, errorLine } from "../shared/ui.mjs";
import { jobRow } from "./jobs.mjs";

const canRetry = (job) => ["error", "dispatch-error"].includes(job.status);
export const requestToken = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");

function form(shell, title, label, build, send, update) {
  const { d, content } = dialog(shell, title);
  const f = el("form", {});
  const error = el("div", {});
  const ok = el("button", { type: "submit", class: "primary" }, label);
  const read = build(f);
  let receipt = requestToken();
  f.oninput = () => { receipt = requestToken(); };
  f.append(el("footer", {}, ok), error);
  content.append(f);
  f.querySelector("textarea, input")?.focus();
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (ok.disabled) return;
    ok.disabled = true;
    error.replaceChildren();
    try {
      const res = await send({ ...read(), token: receipt });
      d.close();
      await update(res);
    } catch (err) {
      error.replaceChildren(errorLine(err));
      ok.disabled = false;
    }
  };
}

export function teamRequestForm(shell, request, update, roles = [], defaultMode = "triage") {
  form(shell, "向团队提出诉求", "提交诉求并交团队分析", (f) => {
    const input = el("textarea", { rows: 4, maxlength: 5000, required: true });
    const modeSelect = el(
      "select",
      { "aria-label": "岗位唤醒策略" },
      el("option", { value: "triage", selected: defaultMode !== "all" }, "主管按需唤醒（推荐：只叫必要岗位，总结/文档类直出方案）"),
      el("option", { value: "manual" }, "手动指定参与岗位"),
      el("option", { value: "all", selected: defaultMode === "all" }, "全员参与（唤醒全部已启用岗位）"),
    );
    const roleChecks = (roles || []).map((role) => {
      const cb = el("input", {
        type: "checkbox",
        checked: ["product_agent", "architect_agent"].includes(role.id),
      });
      return { id: role.id, name: role.name, cb };
    });
    const manualBox = el(
      "div",
      { class: "round-box", hidden: true },
      el("small", { class: "muted" }, "勾选本次需要唤醒的岗位（全部不选则由主管直接给出三方案）："),
      el(
        "div",
        { class: "harness-check-grid" },
        roleChecks.map((x) => el("label", { class: "pick" }, x.cb, el("span", {}, x.name))),
      ),
    );
    modeSelect.onchange = () => {
      manualBox.hidden = modeSelect.value !== "manual";
    };
    f.append(
      el("label", {}, "你希望解决什么问题？", input),
      el("label", { class: "project-field" }, "岗位唤醒方式", modeSelect),
      roleChecks.length > 0 && manualBox,
    );
    return () => ({
      text: input.value.trim(),
      dispatchMode: modeSelect.value,
      ...(modeSelect.value === "manual"
        ? { roles: roleChecks.filter((x) => x.cb.checked).map((x) => x.id) }
        : {}),
    });
  }, (p) => request("teamRequest", p), update);
}

export function teamPanel(shell, model, request, update, focus) {
  const r = model.round, t = r.team;
  if (!t) return null;
  const closed = ["closed", "rolled"].includes(r.phase);
  const running = ["triage", "analysis", "synthesis"].includes(t.phase);
  const choice = t.phase === "choice" && !t.pending && t.result;
  const adopted = t.phase === "adopted";
  const jobs = [
    ...(t.triageJob ? [{ ...t.triageJob, name: "主管分诊" }] : []),
    ...t.members,
    ...(t.director ? [{ ...t.director, name: t.members.length ? "导演汇总" : "主管直出方案" }] : []),
  ];
  const title = adopted ? "已选定交付方案"
    : closed ? "本轮团队方案"
    : t.pending ? "团队已收到新的补充"
    : choice ? "请选择交付方案"
    : jobs.some(canRetry) ? "团队分析需要处理"
    : t.phase === "triage" ? "主管正在分诊，按需唤醒必要岗位"
    : t.phase === "synthesis" ? "导演正在汇总三个方案" : "团队正在分析诉求";
  const box = el("section", { class: "round-box team-decision", tabindex: "-1", "aria-label": "团队交付方案" },
    el("div", { class: "round-heading" }, el("h3", {}, title), el("small", {}, "第 " + t.revision + " 版"),
      t.mode === "triage" && el("span", { class: "pill" }, "按需唤醒"),
      t.mode === "manual" && el("span", { class: "pill" }, "手动选岗")),
    el("p", {}, t.request));
  if (t.feedback) box.append(el("p", {}, "本次补充 · " + t.feedback));
  if (t.triage || t.skipped?.length) {
    const triageBox = el("div", { class: "triage-summary" });
    if (t.triage?.summary)
      triageBox.append(el("p", {}, el("strong", {}, "主管分诊 · "), t.triage.summary));
    if (t.triage?.signals?.length || t.triage?.enforcedRoles?.length) {
      triageBox.append(
        el(
          "div",
          { class: "chips" },
          ...(t.triage.signals || []).map((s) => el("span", { class: "pill" }, s)),
          ...(t.triage.enforcedRoles || []).map((id) =>
            el("span", { class: "pill" }, "护栏补唤: " + (t.availableRoles?.find((x) => x.role === id)?.name || id)),
          ),
        ),
      );
    }
    if (t.skipped?.length) {
      const skipErr = el("div", {});
      const skipDetails = el(
        "details",
        { class: "skipped-roles" },
        el(
          "summary",
          {},
          "已静默跳过 " + t.skipped.length + " 个岗位（0 Token，可随时单点补充唤醒）",
        ),
        ...t.skipped.map((s) => {
          const addBtn =
            !closed && !adopted && !t.pending && t.phase !== "triage"
              ? btn("+ 补充唤醒", async () => {
                  addBtn.disabled = true;
                  skipErr.replaceChildren();
                  try {
                    await request("teamAddRole", { role: s.role });
                    await update();
                  } catch (err) {
                    skipErr.replaceChildren(errorLine(err));
                    addBtn.disabled = false;
                  }
                }, "textbtn")
              : null;
          return el(
            "div",
            { class: "skipped-row" },
            el("span", {}, el("strong", {}, s.name), " · ", s.reason),
            addBtn,
          );
        }),
        skipErr,
      );
      triageBox.append(skipDetails);
    }
    box.append(triageBox);
  }
  const progressLabel =
    t.phase === "triage"
      ? "主管分诊中"
      : "已唤醒岗位 · " +
        t.members.filter((m) => m.status === "done").length +
        "/" +
        t.members.length +
        (t.skipped?.length ? "（跳过 " + t.skipped.length + " 个）" : "");
  const progress = el("details", { open: !choice && !adopted },
    el("summary", {}, progressLabel));
  for (const job of jobs) {
    const row = jobRow(job, !closed && running, job.name);
    if (job.report) row.append(el("p", {}, job.report.finding), el("p", {}, job.report.advice), el("small", {}, "验证 · " + job.report.check));
    if (job.error) row.append(el("p", { class: "error" }, job.error));
    if (!closed && running && !t.pending && canRetry(job)) {
      const error = el("div", {});
      const retry = btn("重试此岗位", async () => {
        retry.disabled = true;
        try {
          await request("teamRetry", { key: job.key });
          await update();
        } catch (err) {
          error.replaceChildren(errorLine(err));
          retry.disabled = false;
        }
      });
      row.append(retry, error);
    }
    progress.append(row);
  }
  box.append(progress);
  if (adopted) {
    const goal = t.selected.goal || r.draftRows.find((g) => g.key === t.goalKey)?.approved;
    box.append(el("p", {}, t.selected.title + " · " + t.selected.by + " 已选定"));
    if (goal) box.append(btn("查看 " + goal + " 进度", () => focus(goal)));
    return box;
  }
  if (!choice) {
    if (!closed && running)
      box.append(btn("补充本次诉求", () => form(shell, "补充本次诉求", "交团队分析", (f) => {
        const field = el("textarea", { rows: 4, maxlength: 5000, required: true });
        f.append(el("label", {}, "团队还应考虑什么？", field));
        return () => ({ text: field.value.trim(), goalKey: t.goalKey, replace: true, dispatchMode: t.mode || "triage" });
      }, (p) => request("teamRequest", p), update)));
    return box;
  }
  const { options, recommended, reason, revisionNote } = t.result;
  const draft = r.draftRows.find((g) => g.key === t.goalKey);
  const needsAnswer = draft ? !!draft.held?.length : r.issueRows?.some((q) => q.status === "open" && !q.goals.length);
  const heldIntake = !!draft?.heldIntakes?.length;
  if (!closed && (needsAnswer || heldIntake)) {
    const link = btn(needsAnswer ? "查看待决定的问题" : "查看暂缓的 Intake", () => {
      if (needsAnswer) shell.querySelector(".goal-questions")?.focus();
      else {
        const history = shell.querySelector(".intake-history");
        if (history) { history.open = true; history.querySelector("summary").focus(); }
      }
    });
    box.append(el("p", { class: "warning" }, needsAnswer ? "选定这个 Goal 前，请先处理与它有关的问题。" : "这个 Goal 的来源含有暂缓或取消的诉求，请先核对处理方式。"), link);
  }
  const ask = (option) => form(shell, option ? "基于「" + option.title + "」补充" : "我的方案", "交团队复核", (f) => {
    const field = el("textarea", { rows: 4, required: true, maxlength: 5000 });
    f.append(el("label", {}, option ? "保留什么，调整什么？" : "希望团队按什么方式交付？", field),
      el("small", {}, "团队会根据你的输入更新三个方案，返回这里后再选定。"));
    return () => ({ text: field.value.trim(), option: option?.id || "", hash: t.hash, dispatchMode: t.mode || "triage" });
  }, (p) => request("teamRevise", p), update);
  const choose = (option) => form(shell, "采用「" + option.title + "」", "确认选择并交团队拆解", (f) => {
    f.append(el("p", {}, option.outcome), el("p", {}, "验收 · " + option.verify));
    const name = el("input", { value: t.owner || r.manager || "本轮项目管理者", required: true, maxlength: 100, placeholder: "输入 Goal 负责人" });
    f.append(el("label", {}, "Goal 负责人", name), el("small", {}, "确认后记录本版所选方案，产品经理和架构师将据此拆分任务。"));
    return () => ({ owner: name.value.trim(), option: option.id, hash: t.hash });
  }, (p) => request("teamPick", p), async (res) => {
    await update();
    focus(res.goal);
  });
  if (t.feedback && revisionNote) box.append(el("p", {}, "本次修订 · " + revisionNote));
  const rec = options.find((o) => o.id === recommended);
  box.append(el("p", { class: "team-recommend" }, el("strong", {}, "导演推荐 · " + rec.title), "　" + reason));
  const cards = el("div", { class: "team-options" });
  for (const [index, o] of options.entries()) {
    const roleLabel = (id) =>
      id === "director" || id === "triage"
        ? "主管直出"
        : t.members.find((m) => m.role === id)?.name ||
          t.availableRoles?.find((m) => m.role === id)?.name ||
          id;
    const card = el("article", { class: "team-option" + (o.id === recommended ? " recommended" : "") },
      el("h4", {}, "方案 " + ["A", "B", "C"][index] + " · " + o.title), el("p", {}, o.outcome),
      el("dl", {}, el("dt", {}, "交付范围"), el("dd", {}, o.scope), el("dt", {}, "取舍"), el("dd", {}, o.tradeoff), el("dt", {}, "如何验收"), el("dd", {}, o.verify)),
      el("small", {}, "岗位依据 · " + o.roles.map(roleLabel).join("、")));
    if (!closed) {
      const pick = btn("采用此方案", () => choose(o), "primary");
      pick.disabled = !!(needsAnswer || heldIntake);
      card.append(el("footer", {}, pick, btn("基于此项补充", () => ask(o))));
    }
    cards.append(card);
  }
  box.append(cards);
  if (!closed) {
    const error = el("div", {}), token = requestToken();
    const refresh = btn("根据最新诉求重新分析", async () => {
      refresh.disabled = true;
      try {
        await request("teamRequest", { reanalyze: true, hash: t.hash, token, dispatchMode: t.mode || "triage" });
        await update();
      } catch (err) {
        error.replaceChildren(errorLine(err));
        refresh.disabled = false;
      }
    }, "textbtn");
    box.append(el("footer", {}, btn("写我的方案", () => ask(null)), refresh), error);
  }
  return box;
}
