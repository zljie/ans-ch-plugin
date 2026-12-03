import { phaseStatus } from "./jobs.mjs";
import { requestToken } from "./team.mjs";
import { replyCard } from "./replies.mjs";
import { el, btn, dialog, errorLine } from "../shared/ui.mjs";
const section = (title, ...nodes) =>
  el("section", { class: "round-box" }, el("h3", {}, title), ...nodes);
const input = (label, value = "", required = true) => {
  const control = el("input", { required, maxlength: 600, value });
  return [el("label", {}, label, control), control];
};
const choose = (label, items, current) => {
  const s = el(
    "select",
    {},
    items.map(([v, t]) => el("option", { value: v }, t)),
  );
  s.value = current ?? items[0]?.[0] ?? "";
  return [el("label", {}, label, s), s];
};
function edit(shell, title, label, fields, submit, update) {
  const { d, content } = dialog(shell, title);
  const f = el("form", {}),
    ok = el("button", { type: "submit", class: "primary" }, label),
    error = el("p", { role: "alert" });
  f.append(...fields, el("footer", {}, ok), error);
  content.append(f);
  f.onsubmit = async (e) => {
    e.preventDefault();
    ok.disabled = true;
    try {
      await submit();
      d.close();
      await update();
    } catch (err) {
      error.replaceChildren(errorLine(err));
      if (String(err.message).includes("本轮承诺已变化"))
        error.append(
          btn("关闭并刷新承诺", async () => {
            d.close();
            await update();
          }),
        );
      ok.disabled = false;
    }
  };
  return d;
}
function checks(label, options, values) {
  const fields = [];
  const group = el("fieldset", {}, el("legend", {}, label));
  for (const [id, name] of options) {
    const control = el("input", {
      type: "checkbox",
      value: id,
      checked: values.includes(id),
    });
    fields.push(control);
    group.append(el("label", { class: "pick" }, control, name));
  }
  return [group, () => fields.filter((c) => c.checked).map((c) => c.value)];
}
export function goalOverview(
  shell,
  model,
  request,
  update,
  focus,
  phaseNames,
  closed,
  teamDecision,
) {
  const r = model.round;
  if (
    !r?.draftRows?.length &&
    !r?.issueRows?.length &&
    !r?.lanes.length &&
    !r?.goals.length
  )
    return null;
  const out = el("section", { class: "goal-overview" }),
    pending = r.issueRows.filter((q) => q.status === "open");
  const names = (ks) =>
    ks
      .map((key) => r.draftRows.find((g) => g.key === key)?.title || key)
      .join("、");
  const groups = section("待我决定的问题 · " + pending.length);
  groups.classList.add("goal-questions");
  groups.tabIndex = -1;
  const sources = (ids) =>
    el(
      "details",
      { class: "intake-source" },
      el("summary", {}, "来源 Intake · " + ids.length),
      ...ids.map((id) =>
        el(
          "p",
          {},
          el("small", {}, id),
          el("br"),
          r.intakes.find((i) => i.id === id)?.text || "见原始 Intake",
        ),
      ),
    );

  for (const q of r.issueRows) {
    const item = el(
      "article",
      { class: "decision-item" },
      el("strong", {}, q.message),
      el(
        "p",
        {},
        q.goals.length
          ? "影响 · " + names(q.goals)
          : "尚未标明影响范围，请先关联 Goal。",
      ),
      q.criterion && el("p", {}, "验收条件 · " + q.criterion),
      q.intakes.length > 0 && sources(q.intakes),
    );
    const candidate = !closed
      ? r.replySuggestions?.find((c) => c.id === q.id)
      : null;
    if (candidate)
      item.replaceChildren(replyCard(shell, r, q, candidate, request, update));
    const send = (action, data) =>
      request("question", {
        action,
        hash: r.goalHash,
        question: q.id,
        ...data,
      });
    if (
      !candidate &&
      !closed &&
      ["goals", "clarify", "intake"].includes(r.phase) &&
      q.status !== "answered" &&
      r.draftRows.length
    ) {
      const scope = btn(
        q.goals.length ? "调整影响范围" : "关联影响范围",
        () => {
          const [goals, selected] = checks(
            "受影响的 Goal",
            r.draftRows.filter((g) => !g.approved).map((g) => [g.key, g.title]),
            q.goals,
          );
          const [ints, refs] = checks(
            "对应的原始 Intake",
            r.intakes.map((i) => [i.id, i.text]),
            q.intakes,
          );
          const [crit, c] = input("哪项验收条件取决于这个回答？", q.criterion);
          const [owner, o] = input("记录人");
          edit(
            shell,
            "确认问题的影响范围",
            "保存关联",
            [goals, ints, crit, owner],
            () =>
              send("scope", {
                goals: selected(),
                intakes: refs(),
                criterion: c.value,
                by: o.value,
              }),
            update,
          );
        },
      );
      item.append(
        el(
          "div",
          { class: "round-actions" },
          q.status !== "deferred" && scope,
          q.goals.length > 0 &&
            btn(
              "回答并核对验收条件",
              () => {
                const [answer, a] = input("你的回答"),
                  [by, b] = input("记录人");
                const [sl, source] = choose("答复来源", [
                  ["", "在面板记录回答"],
                  ...r.intakes.map((i) => [i.id, i.text.slice(0, 90)]),
                ]);
                source.onchange = () => {
                  const chosen = r.intakes.find((i) => i.id === source.value);
                  a.value = chosen?.text || "";
                  a.readOnly = !!chosen;
                };
                const changes = q.goals.map((key) => {
                  const g = r.draftRows.find((g) => g.key === key);
                  const existing = model.goals.find(
                    (x) => x.id === g.existingGoal,
                  );
                  const [label, control] = input(
                    g.title + " · 确认后的验收条件",
                    existing?.success || g.success,
                  );
                  return { label, control, key, old: g.success };
                });
                edit(
                  shell,
                  "回答导演的问题",
                  "记录回答",
                  [
                    el("p", {}, q.message),
                    sl,
                    answer,
                    ...changes.flatMap((c) => [
                      el("p", { class: "muted" }, "原条件 · " + c.old),
                      c.label,
                    ]),
                    by,
                  ],
                  () =>
                    send("answer", {
                      sourceAnswer: source.value,
                      answer: a.value,
                      by: b.value,
                      criteria: changes.map((c) => ({
                        goal: c.key,
                        after: c.control.value,
                      })),
                    }),
                  update,
                );
              },
              "primary",
            ),
          q.goals.length > 0 &&
            q.status === "open" &&
            btn("暂缓此项", () => {
              const [reason, v] = input("留到以后处理的原因"),
                [by, b] = input("记录人");
              edit(
                shell,
                "暂缓受影响的目标",
                "确认暂缓",
                [reason, by],
                () => send("defer", { reason: v.value, by: b.value }),
                update,
              );
            }),
        ),
      );
    }
    if (q.status === "answered")
      item.append(el("p", {}, "已回答 · " + q.answer));
    if (q.status === "deferred")
      item.append(el("p", {}, "已暂缓 · " + q.reason));
    groups.append(item);
  }
  if (r.issueRows.length) out.append(groups);
  const cards = section("本轮各 Goal 的下一步");
  for (const g of r.draftRows) {
    const lane = r.lanes.find(
      (l) => l.id === g.approved || l.id === g.existingGoal,
    );
    const blocked = g.held.length > 0 || !!g.heldIntakes?.length;
    const team = r.team?.phase !== "adopted" ? r.team : null;
    const current = team && team.goalKey === g.key;
    const status = lane
      ? lane.outcomes[lane.id] === "accepted"
        ? "已验收"
        : phaseStatus(lane, phaseNames)
      : blocked
        ? r.issueRows.some(
            (q) => g.held.includes(q.id) && q.status === "deferred",
          )
          ? "暂缓"
          : "等待决策"
        : g.approved
          ? "已确认"
          : ["goals", "clarify"].includes(r.phase)
            ? current ? (team.phase === "choice" && !team.pending ? "待选方案" : "团队分析中") : "待团队分析"
            : phaseNames[r.phase];
    const card = el(
      "article",
      {class:"goal-next", "data-goal-key":g.key, "data-goal-id":lane?.id || g.approved || g.existingGoal || "", tabindex:-1},
      el(
        "div",
        {},
        el("b", {}, g.title),
        el("span", { class: "pill" }, status),
      ),
      el("p", {}, "验收 · " + g.success),
      el(
        "small",
        {},
        g.intakes.length
          ? "来源 Intake · " + g.intakes.join("、")
          : "结转 · " + (g.existingGoal || "本轮"),
      ),
    );
    if (lane)
      card.append(btn("查看 " + lane.id + " 进度", () => focus(lane.id)));
    else if (
      !closed &&
      !g.approved &&
      ["goals", "clarify"].includes(r.phase)
    ) {
      if (current) {
        const label = team.phase === "choice" && !team.pending ? "查看三个方案" : "查看团队分析";
        card.append(btn(label, () => teamDecision?.focus()));
      } else if (!team) {
        const token = requestToken();
        const feedback = el("span", { role: "status" });
        const start = btn("请团队提供三个方案", async () => {
          if (start.disabled) return;
          start.disabled = true;
          feedback.textContent = "正在把这份 Goal 草案交给团队…";
          try {
            await request("teamRequest", {
              goalKey: g.key,
              token,
              dispatchMode: r.teamDispatchMode || "triage",
            });
            await update();
          } catch (err) {
            feedback.replaceChildren(errorLine(err));
            start.disabled = false;
          }
        }, "primary");
        card.append(start, feedback);
      } else {
        card.append(el("small", {}, "选定当前交付方案后，可继续分析这个 Goal。"));
      }
    }
    if (blocked && !lane)
      card.append(
        el("p", { class: "muted" }, "下一步 · 处理上方与此目标有关的问题"),
      );
    if (g.heldIntakes?.length)
      card.append(
        el("p", {}, "来源 Intake 已暂缓或取消：" + g.heldIntakes.join("、")),
      );
    if (g.clarifications?.length)
      card.append(
        el(
          "details",
          {},
          el("summary", {}, "验收条件变更"),
          ...g.clarifications.map((a) =>
            el("p", {}, a.before + " → " + a.after + " · " + a.ref),
          ),
        ),
      );
    if (current && teamDecision) card.append(teamDecision);
    cards.append(card);
  }
  for (const l of r.lanes.filter(
    (l) =>
      !r.draftRows.some((g) => g.approved === l.id || g.existingGoal === l.id),
  )) {
    const link = btn(l.id + " · " + phaseStatus(l, phaseNames), () => focus(l.id));
    link.dataset.goalId = l.id;
    cards.append(link);
  }
  for (const id of r.goals.filter(
    (id) =>
      !r.lanes.some((l) => l.id === id) &&
      !r.draftRows.some((g) => g.approved === id || g.existingGoal === id),
  )) {
    const goal = model.goals.find((g) => g.id === id),
      tasks = model.cards.filter((c) => c.goal === id);
    const next =
      r.outcomes[id] === "accepted"
        ? "已验收"
        : r.outcomes[id] === "carry"
          ? "待结转"
          : tasks.length && tasks.every((c) => c.stage >= 3)
            ? "请 Owner 核对交付证据"
            : "核对本轮范围和待推进任务";
    cards.append(
      el(
        "article",
        {class:"goal-next","data-goal-id":id,tabindex:-1},
        el("b", {}, id + " · " + (goal?.title || "")),
        el("p", {}, next),
      ),
    );
  }
  if (r.draftRows.length || r.lanes.length || r.goals.length) out.append(cards);
  if (r.decisionHistory.length)
    out.append(
      el(
        "details",
        { class: "round-box" },
        el("summary", {}, "澄清决定记录 · " + r.decisionHistory.length),
        r.decisionHistory.map((a) =>
          el(
            "p",
            {},
            a.by +
              " · " +
              a.at +
              " · " +
              a.question +
              " · " +
              (a.answer || a.reason || a.criterion || ""),
            ...(a.changes || []).map((c) =>
              el("small", {}, "　" + c.before + " → " + c.after),
            ),
          ),
        ),
      ),
    );
  return out;
}
export function showCommitment(shell, r, request, update) {
  const snapshot = r.commitment;
  if (!snapshot) return;
  const row = (x) =>
    el(
      "article",
      { class: "decision-item" },
      el("b", {}, x.id + " · " + x.title),
      el(
        "p",
        {},
        x.goal + " · " + x.role + " · " + x.source + " · " + x.dispatch,
      ),
      el("p", {}, "交付 · " + (x.handoff || x.work || "见 Task 正本")),
      el(
        "small",
        {},
        "证据 · " + (x.evidence.join("、") || "按 ANS 用例提交 GREEN 和日志"),
      ),
      x.depends.length > 0 && el("p", {}, "依赖 · " + x.depends.join("、")),
    );
  const included = snapshot.rows.filter((x) => x.include),
    excluded = snapshot.rows.filter((x) => !x.include);
  edit(
    shell,
    "核对本次构建承诺",
    "确认派工",
    [
      section("本次纳入 · " + included.length, ...included.map(row)),
      section(
        "本次保留待澄清 · " + excluded.length,
        ...excluded.map((x) => el("p", {}, x.id + " · " + x.title)),
      ),
    ],
    () =>
      request("build", {
        hash: snapshot.signature,
        included: included.map((x) => x.id),
      }),
    update,
  );
}
export function standupPanel(r, openCard) {
  if (!r || !r.standup?.length) return null;
  const cols = [
    ["decision", "等我决定"],
    ["handoff", "等人接手"],
    ["evidence", "等证据"],
  ];
  return el(
    "section",
    { class: "standup", "aria-label": "站会待办" },
    cols.map(([type, title]) => {
      const list = r.standup.filter((x) => x.kind === type);
      return el(
        "details",
        { class: "round-box" },
        el("summary", {}, title + " · " + list.length),
        ...list.map((x) =>
          el(
            "article",
            {},
            el("strong", {}, x.who),
            el("p", {}, x.action),
            x.kind !== "decision" &&
              btn(x.id + " · 查看任务", () => openCard(x.id)),
            x.kind === "decision" && el("small", {}, x.goal || "待核对范围"),
          ),
        ),
        !list.length && el("p", { class: "muted" }, "当前没有待办"),
      );
    }),
  );
}
export function retroPanel(shell, r, request, update, closed, legacy = []) {
  const result = section("Retro · 下一轮改一条流程"),
    a = r.retroAction,
    f = r.followUp;
  if (legacy.length)
    result.append(
      el(
        "details",
        {},
        el("summary", {}, "已有 Goal 复盘"),
        legacy.map((g) =>
          el("p", {}, g.id + " · " + g.retro, el("code", {}, g.reviewRef)),
        ),
      ),
    );
  if (a)
    result.append(
      el("p", {}, a.action),
      el("small", {}, a.owner + " · " + a.trigger + "时 · " + a.check),
    );
  else result.append(el("p", { class: "muted" }, "尚未记录本轮改进。"));
  if (!closed)
    result.append(
      btn(a ? "修改本轮改进" : "记录一条改进", () => {
        const [al, ac] = input(
            "改哪一条流程？",
            a?.action ?? (legacy.length === 1 ? legacy[0].retro : ""),
          ),
          [ol, ow] = input("谁负责落实？", a?.owner),
          [tl, tr] = choose(
            "下轮在哪个环节检查？",
            ["交接", "回归", "Review"].map((x) => [x, x]),
            a?.trigger,
          ),
          [cl, ch] = input("看什么可以判断落实？", a?.check);
        edit(
          shell,
          "本轮 Retro",
          "保存改进",
          [al, ol, tl, cl],
          () =>
            request("retroAction", {
              hash: r.retroHash,
              action: ac.value,
              owner: ow.value,
              trigger: tr.value,
              check: ch.value,
            }),
          update,
        );
      }),
    );
  if (f) result.append(followUp(shell, r, request, update, closed));
  return result;
}
export function followUp(shell, r, request, update, closed) {
  const f = r.followUp;
  if (!f) return null;
  const box = section(
    "上轮 Retro 跟进 · 迭代 " + f.from,
    el("strong", {}, f.action),
    el("p", {}, f.owner + " 在" + f.trigger + "时检查：" + f.check),
  );
  if (f.result)
    box.append(
      el(
        "p",
        {},
        (f.result.value === "applied" ? "已落实" : "尚未落实") +
          " · " +
          f.result.observation,
      ),
      el("code", {}, f.result.evidence),
    );
  else if (!closed && r.followDue)
    box.append(
      btn("记录实际结果", () => {
        const [rl, res] = choose("验证结果", [
          ["applied", "已落实"],
          ["missed", "尚未落实"],
        ]);
        const [ol, o] = input("实际观察"),
          [pl, p] = input("项目内证据路径（已落实时必填）", "", false),
          [bl, b] = input("记录人", f.owner);
        edit(
          shell,
          "复核上轮流程改进",
          "记录结果",
          [rl, ol, pl, bl],
          () =>
            request("verifyRetro", {
              hash: r.followHash,
              result: res.value,
              observation: o.value,
              evidence: p.value,
              by: b.value,
            }),
          update,
        );
      }),
    );
  return box;
}
