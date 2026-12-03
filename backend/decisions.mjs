// Project/iteration scoped decision cards are projections of the ANS records that authorize each action.
import { digest } from "./agile.mjs";
const closed = (r) => ["closed", "rolled"].includes(r.phase);
export const deskMode = (r) =>
  r.decisionDeskState?.mode === "decisions" ? "decisions" : "intake";
export function deskState(r) {
  return (r.decisionDeskState ??= {
    mode: "intake",
    pending: [],
    receipts: [],
    deliveries: {},
    candidates: {},
  });
}
const option = (id, label, extra = {}) => ({ id, label, ...extra });
const cleanTask = (t) => ({
  id: t.id,
  title: t.title,
  goal: t.goal,
  stage: t.stage,
  dependencies: t.dependencies,
  blockers: t.blockers,
  gaps: t.gaps,
  accepted: t.accepted,
  acs: t.acs,
});
export function decisionItems(root, r, view, v) {
  if (closed(r)) return [];
  const items = [];
  const add = (
    kind,
    anchor,
    lane,
    title,
    goal,
    scope,
    options,
    context,
    basis,
  ) => {
    const id = "D-" + digest([root, r.number, kind, lane, anchor]).slice(0, 22);
    const mainAnchor =
      r.main?.kind === "group" && r.main?.roomId
        ? "group:" + r.main.roomId
        : r.main?.thread || "";
    const version = digest([id, mainAnchor, basis, options]);
    const candidate = r.decisionDeskState?.candidates?.[id];
    const delivery = r.decisionDeskState?.deliveries?.[id + "@" + version];
    items.push({
      id,
      version,
      kind,
      title,
      goal,
      lane,
      scope,
      options,
      context,
      candidate: candidate?.version === version ? candidate : null,
      delivery: delivery?.state || "pending",
    });
  };
  for (const q of view.issueRows || []) {
    if (q.status === "answered") continue;
    const drafts = view.draftRows.filter(
      (g) => !g.approved && (!q.goals.length || q.goals.includes(g.key)),
    );
    if (!drafts.length) {
      if (q.status === "open")
        add(
          "clarify",
          q.id,
          "",
          q.message,
          "",
          "将明确答复与已有 Intake 一起重新交导演整理",
          [option("answer", "答复并交导演整理", { requiresText: true })],
          {
            question: q,
            drafts: [],
            intakes: view.intakes.map(({ id, text }) => ({ id, text })),
            suggestions: [],
            unscoped: true,
          },
          [q, view.goalHash],
        );
      continue;
    }
    const opts = [
      option("answer", "确认澄清答复", {
        requiresText: true,
        ...(!q.goals.length
          ? { disabledReason: "请先关联受影响的 Goal 和 Intake。" }
          : {}),
      }),
    ];
    if (q.status !== "deferred")
      opts.push(
        option("scope", "关联影响范围", { requiresText: true }),
        option("defer", "暂缓本项", {
          requiresText: true,
          ...(!q.goals.length ? { disabledReason: "请先关联影响范围。" } : {}),
        }),
      );
    add(
      "clarify",
      q.id,
      "",
      q.message,
      q.goals.join("、"),
      q.criterion || "核对影响范围和验收口径",
      opts,
      {
        question: q,
        drafts,
        intakes: view.intakes.map(({ id, text }) => ({ id, text })),
        suggestions: (view.replySuggestions || []).filter(
          (s) => s.id === q.id || s.question === q.id || s.questionId === q.id,
        ),
      },
      [q, view.goalHash],
    );
  }
  const t = view.team;
  if (t?.phase === "choice" && t.result && !t.pending) {
    const g = view.draftRows.find((d) => d.key === t.goalKey);
    const held = g?.held || [],
      heldIntakes = g?.heldIntakes || [];
    const blocked =
      held.length ||
      heldIntakes.length ||
      (!g &&
        view.issueRows.some((q) => q.status !== "answered" && !q.goals.length));
    const opts = t.result.options.map((o) =>
      option(o.id, o.title, {
        description: o.outcome,
        ...(blocked
          ? { disabledReason: "请先处理影响该 Goal 的澄清或暂缓事项。" }
          : {}),
      }),
    );
    opts.push(option("__custom", "补充或自定义方案", { requiresText: true }));
    add(
      "goal",
      t.goalKey || r.team?.packet?.sources?.[0] || t.id,
      "",
      g?.title || t.result.goal.title,
      t.goalKey,
      t.request,
      opts,
      {
        options: t.result.options,
        recommended: t.result.recommended,
        reason: t.result.reason,
        request: t.request,
        owner: t.owner || view.manager,
        revision: t.revision,
        held,
        heldIntakes,
        contractRef: t.contractRef || "",
        teamHash: t.hash,
      },
      [t.hash, g?.held || [], heldIntakes],
    );
  }
  const flows = view.lanes.length ? view.lanes : [view];
  for (const l of flows) {
    const lane = l.id || "",
      goal = lane || l.goals.join("、");
    const tasks = v.cards
      .filter(
        (c) =>
          l.tasks.includes(c.id) ||
          (l.goals.includes(c.goal) && c.iteration === "ITER-" + r.number),
      )
      .map(cleanTask);
    if (l.phase === "plan" && l.commitment?.rows?.length) {
      const rows = l.commitment.rows;
      add(
        "build",
        "commitment",
        lane,
        "启动构建",
        goal,
        "核对承诺范围后派工",
        [
          option(
            "start",
            "确认并启动构建",
            rows.some((row) => row.include)
              ? {}
              : { disabledReason: "尚未纳入可执行任务。" },
          ),
        ],
        { commitment: l.commitment, plan: l.plan, stories: l.stories },
        l.commitment.signature,
      );
    }
    if (
      l.phase === "built" ||
      (l.phase === "review" &&
        l.guide.some(
          (g) =>
            g.result !== "PASS" &&
            !["carry", "accepted"].includes(l.outcomes[g.id]),
        ))
    ) {
      const active = tasks.filter(
        (t) =>
          !["carry", "accepted"].includes(l.outcomes[t.goal]) &&
          (!l.carried.includes(t.id) || l.selectedCarry.includes(t.id)),
      );
      if (active.length)
        add(
          "test",
          "regression",
          lane,
          "启动独立回归",
          goal,
          "对本轮纳入任务执行回归",
          [option("start", "确认并启动回归")],
          { tasks: active },
          [
            l.phase,
            l.guide.map((g) => [g.id, g.ref, g.result]),
            active,
            l.signedCommitment?.signature,
          ],
        );
    }
    if (l.phase === "review")
      for (const g of l.guide) {
        if (["accepted", "carry", "repair"].includes(l.outcomes[g.id]))
          continue;
        const owner = v.goals.find((x) => x.id === g.id)?.owner || "";
        const affected = tasks.filter((t) => t.goal === g.id);
        const missing = !g.current
          ? "回归证据缺失或已变化。"
          : affected.some((t) => t.gaps.length || t.blockers.length)
            ? "存在阻塞或缺失的 Task 证据。"
            : "缺少覆盖各验收项的 Goal Owner 正本签收。";
        add(
          "review",
          g.id,
          lane,
          "审核 " + g.id,
          g.id,
          "核对当前回归证据和 Owner 签收",
          [
            option(
              "accept",
              "核对 Owner 签收并通过",
              g.canAccept ? {} : { disabledReason: missing },
            ),
            option("repair", "退回返工", {
              requiresText: true,
              ...(affected.some((t) => !t.accepted)
                ? {}
                : { disabledReason: "没有可退回的未验收任务。" }),
            }),
            option("carry", "结转下轮"),
          ],
          { guide: g, owner, tasks: affected },
          [g.ref, g.result, g.current, g.canAccept, g.digests, affected, owner],
        );
      }
  }
  return items;
}
export function receiptView(r, receipt) {
  const where = receipt.lane || receipt.resultGoal;
  const lane = (where && r.lanes?.[where]) || r;
  const jobs = Object.values(lane.jobs || {});
  const job =
    jobs.find((j) => j.decisionReceipt === receipt.id) ||
    (receipt.kind === "build" &&
    receipt.option === "start" &&
    lane.buildDecisionReceipt === receipt.id
      ? jobs.find((j) => j.kind === "build" && lane.work[j.task] === j.key)
      : null);
  const stage = !job
    ? "recorded"
    : job.status === "queued"
      ? "queued"
      : job.status === "running"
        ? "running"
        : job.status === "done"
          ? "done"
          : "attention";
  return {
    ...receipt,
    stage,
    job: job
      ? {
          requestId: job.requestId,
          status: job.status,
          thread: job.thread || "",
          title: job.title,
        }
      : null,
  };
}
export function deskView(root, r, view, v) {
  return {
    mode: deskMode(r),
    thread: r.main?.thread || "",
    items: decisionItems(root, r, view, v),
    receipts: (r.decisionDeskState?.receipts || [])
      .map((rec) => receiptView(r, rec))
      .reverse(),
  };
}
export function resolveCommand(item, p) {
  const choice = item.options.find((o) => o.id === p.option);
  if (!choice) throw Error("本选项不属于这份待办。");
  if (choice.disabledReason) throw Error(choice.disabledReason);
  if (item.kind === "goal" && p.option !== "__custom" && p.text?.trim()) {
    throw Error("本次选择含有修改要求，请以此方案为基础提交补充，先生成新版。");
  }
  if (choice.requiresText && (typeof p.text !== "string" || !p.text.trim()))
    throw Error("请补充本次决定的说明。");
  const lane = item.lane,
    c = item.context;
  if (item.kind === "goal")
    return p.option === "__custom"
      ? {
          op: "teamRevise",
          hash: c.teamHash,
          option: p.baseOption || "",
          text: p.text,
          token: p.token,
          usageConfirmation: p.usageConfirmation,
        }
      : {
          op: "teamPick",
          hash: c.teamHash,
          option: p.option,
          owner: p.owner || c.owner || "本轮项目管理者",
        };
  if (item.kind === "clarify" && c.unscoped)
    return { op: "plan", clarification: { id: c.question.id, text: p.text } };
  if (item.kind === "clarify")
    return {
      op: "question",
      question: c.question.id,
      action: p.option,
      by: p.owner || "项目管理者",
      answer: p.text,
      criteria: p.criteria,
      reason: p.text,
      criterion: p.text,
      goals: p.goals,
      intakes: p.intakes,
    };
  if (item.kind === "build")
    return {
      op: "build",
      lane,
      hash: c.commitment.signature,
      included: c.commitment.rows
        .filter((row) => row.include)
        .map((row) => row.id),
    };
  if (item.kind === "test") return { op: "test", lane };
  return {
    op: "review",
    lane,
    goal: item.goal,
    decision: p.option,
    reason: p.text,
    tasks: p.tasks,
  };
}
export function legacyItem(items, p) {
  if (p.op === "teamPick" || p.op === "teamRevise")
    return items.find(
      (i) => i.kind === "goal" && p.hash === i.context.teamHash,
    );
  if (p.op === "question" || p.op === "applyReply")
    return items.find(
      (i) => i.kind === "clarify" && i.context.question.id === p.question,
    );
  if (["build", "test", "review"].includes(p.op))
    return items.find(
      (i) =>
        i.kind === p.op &&
        i.lane === (p.lane || "") &&
        (p.op !== "review" || i.goal === p.goal),
    );
}
export function legacyOption(p) {
  return p.op === "teamPick"
    ? p.option
    : p.op === "teamRevise"
      ? "__custom"
      : p.op === "question"
        ? p.action
        : p.op === "applyReply"
          ? p.mode === "defer"
            ? "defer"
            : "answer"
          : p.op === "review"
            ? p.decision
            : "start";
}
const markerFor = (id, version) => "[ANS 决策 " + id + "@" + version + "]";
export function deskNeedsPoll(r) {
  const hasSession = !!(
    r?.main?.thread ||
    (r?.main?.kind === "group" && r?.main?.roomId)
  );
  if (
    !hasSession ||
    r.archived ||
    deskMode(r) !== "decisions" ||
    closed(r)
  )
    return false;
  if (r.decisionDeskState?.receipts?.some((x) => needsAck(r, x))) return true;
  if (
    r.team?.phase === "choice" ||
    r.phase === "clarify" ||
    r.decisionDeskState?.pending?.length
  )
    return true;
  return [r, ...Object.values(r.lanes || {})].some(
    (l) =>
      l.phase === "built" ||
      (l.phase === "plan" && (l.plan?.length || l.carried?.length)) ||
      (l.phase === "review" &&
        l.regression?.some(
          (g) => !["carry", "accepted", "repair"].includes(l.outcomes[g.id]),
        )),
  );
}
export function needsAck(r, record) {
  if (!record.acknowledged) return true;
  if (!["recorded", "queued"].includes(record.lastAckStage)) return false;
  return ["running", "done", "attention"].includes(
    receiptView(r, record).stage,
  );
}
export function relayFor(item) {
  const marker = markerFor(item.id, item.version);
  return (
    marker +
    " 工作台有一项待项目管理者决定：" +
    item.title +
    "。范围：" +
    item.scope +
    "。\n" +
    item.options
      .filter((o) => !o.disabledReason)
      .map(
        (o) =>
          o.id + " · " + o.label + (o.description ? "：" + o.description : ""),
      )
      .join("\n") +
    "\n请用一句话说明取舍。若可用，优先调用 request_user_input_async 给出一张原生异步问题卡，问题标题须原样包含本条决策标记，选项显示编号和名称，并允许自由补充。若仅有同步提问，可用于讨论；也可直接列出选项，请用户在插件主会话确认。同一决策只提一次，只有工作台实际显示原生候选才能称为已登记，可在插件主会话直接确认。仅讨论和收集原话，不代用户批准或执行。"
  );
}
export function classify(r, m, turn) {
  if (deskMode(r) !== "decisions" || m.role !== "user") return null;
  const state = r.decisionDeskState,
    txt = m.text.trim();
  const deliveries = Object.values(state.deliveries || {});
  if (deliveries.some((d) => d.text === m.text)) return { kind: "service" };
  const match =
    /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/.exec(
      txt,
    );
  const relevant = deliveries.filter(
    (d) => d.type === "question" && turn > d.after,
  );
  if (match) {
    let rows;
    try {
      rows = JSON.parse(match[1]);
    } catch {}
    if (Array.isArray(rows))
      for (const a of rows) {
        if (
          typeof a?.questionItemId !== "string" ||
          typeof a?.answer !== "string"
        )
          continue;
        const d = relevant.find(
          (x) =>
            typeof a.question === "string" &&
            a.question.includes(markerFor(x.id, x.version)),
        );
        if (d)
          return {
            ...classifyAnswer(d, a.answer, a.questionItemId),
            cardObserved: Object.hasOwn(
              d.nativeCards || {},
              "Q:" + a.questionItemId,
            ),
          };
      }
    return { kind: "control" };
  }
  const live = relevant.filter((d) =>
    state.pending?.some((p) => p.id === d.id && p.version === d.version),
  );
  if (live.length !== 1) return null;
  const d = live[0];
  if (
    /^(?:我)?(?:撤回|收回|取消)(?:刚才|前面|上次|之前)?(?:的)?(?:选择|确认|选项|回答)/.test(
      txt,
    )
  )
    return { kind: "withdrawal", decisionId: d.id, version: d.version };
  if (d.kind === "clarify" && /^(?:答复|回答|澄清)[：:]/.test(txt))
    return {
      kind: "candidate",
      decisionId: d.id,
      version: d.version,
      option: "answer",
      answer: txt.replace(/^[^：:]+[：:]\s*/, ""),
    };
  if (
    d.kind === "goal" &&
    relevant.some(
      (other) => other.id === d.id && other.version !== d.version,
    ) &&
    /^(?:第\s*\d+\s*版|采用|选择|我选|选|[A-C]\s*$)/i.test(txt)
  )
    return { kind: "discussion", decisionId: d.id, version: d.version };
  if (
    d.kind === "goal" &&
    (/^(?:采用|选择|我选|我选择|选)\s*\S/i.test(txt) ||
      /^(?:方案\s*)?[A-C](?:\s|$|[，,。？?])/i.test(txt))
  )
    return classifyAnswer(d, txt);
  if (
    d.kind === "goal" &&
    /(?:方案|[ABC])/.test(txt) &&
    /[?？]|区别|比较|取舍|为什么|解释/.test(txt)
  )
    return { kind: "discussion", decisionId: d.id, version: d.version };
  return null;
}
function classifyAnswer(d, text, nativeQuestionId) {
  const matches = d.options.filter(
    (o) =>
      o.id !== "__custom" &&
      (text === o.id ||
        text === o.label ||
        text === o.id + " · " + o.label ||
        new RegExp(
          "^(?:采用|选择|我选|我选择|选)\\s*(?:方案\\s*)?" +
            o.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
            "(?:[，,。 ]*(?:交产品经理拆解|交团队拆解|确认))?[。！! ]*$",
          "i",
        ).test(text)),
  );
  let selected = matches.length === 1 ? matches[0].id : "";
  if (!selected && d.kind === "clarify" && nativeQuestionId)
    selected = "answer";
  if (
    !selected &&
    /但|改为|调整|删掉|去掉|增加|补充|自定/.test(text) &&
    d.options.some((o) => o.id === "__custom")
  )
    selected = "__custom";
  return {
    kind: selected ? "candidate" : "discussion",
    decisionId: d.id,
    version: d.version,
    option: selected,
    answer: text,
    ...(nativeQuestionId ? { nativeQuestionId } : {}),
  };
}

// Seeing a Host question binds the card identifier; the later text reply still needs an explicit local confirmation.
export function bindNativeQuestions(state, requests) {
  let changed = false;
  if (!Array.isArray(requests)) return changed;
  for (const q of requests) {
    if (!q || typeof q.interactionId !== "string") continue;
    const request = q.request || {};
    const prompts = [
      request.title,
      request.question,
      ...(Array.isArray(request.questions)
        ? request.questions.map((x) => x?.question || x?.title)
        : []),
    ].filter((x) => typeof x === "string");
    for (const d of Object.values(state.deliveries || {})) {
      if (
        d.type !== "question" ||
        !prompts.some((s) => s.includes(markerFor(d.id, d.version)))
      )
        continue;
      const cardId = request.questionItemId || q.interactionId;
      if (
        typeof cardId !== "string" ||
        d.nativeCards?.["Q:" + cardId] === q.interactionId
      )
        continue;
      (d.nativeCards ??= {})["Q:" + cardId] = q.interactionId;
      changed = true;
    }
  }
  return changed;
}
