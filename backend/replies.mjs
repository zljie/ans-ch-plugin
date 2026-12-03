// A proposal is a read-only projection of the conversation. Only a human confirmation mutates a draft.
import { disk } from "./project.mjs";
import { digest, goalDrafts, questions, heldIntakes, holds } from "./agile.mjs";

const split = new Intl.Segmenter("zh", { granularity: "word" });
const stop = new Set(
  "需要 是否 还是 支持 这个 那个 目前 本轮 只需 可以 应该 如何 哪些 哪个 时候 我们 用户 还要 如果 需要 请问 是否需要 the and with should would could which either only".split(
    " ",
  ),
);
function words(s) {
  return new Set(
    Array.from(split.segment(String(s || "").toLowerCase()))
      .filter(
        (w) => w.isWordLike && w.segment.length > 1 && !stop.has(w.segment),
      )
      .map((w) => w.segment),
  );
}
const overlap = (a, b) => [...a].filter((w) => b.has(w)).length;
const compact = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
function closeQuestion(a, b) {
  if (!a || !b) return false;
  if (compact(a) === compact(b)) return true;
  const x = words(a),
    y = words(b),
    common = overlap(x, y);
  return common >= 2 && common / Math.max(x.size, y.size) >= 0.65;
}
function lastQuestion(s) {
  return (s.match(/[^。；！？!?\n]+[?？]/gu) || []).at(-1)?.trim() || "";
}
function followup(s) {
  return (
    s.length <= 1500 &&
    s.trim() &&
    !/[?？]|# Files mentioned|暂缓|不确定|还没想好|再考虑|下一步|什么状态|不知道|没看[见到]|\b(?:maybe|not sure)\b/i.test(
      s,
    )
  );
}
function scopeFor(q, drafts, entries) {
  if (q.goals.length) return q.goals;
  const topic = words(q.message);
  const scored = drafts
    .map((g) => {
      const sources = entries
        .filter((e) => g.intakes.includes(e.id))
        .map((e) => e.text)
        .join(" ");
      return {
        g,
        score: overlap(
          topic,
          words([g.title, g.outcome, g.scope, g.success, sources].join(" ")),
        ),
      };
    })
    .sort((a, b) => b.score - a.score);
  return scored[0]?.score >= 2 && scored[0].score - (scored[1]?.score || 0) >= 2
    ? [scored[0].g.key]
    : [];
}
function suggested(q, answer) {
  // An exclusive answer can select one of the original options. Never promote the agent's paraphrase to a user decision.
  const opts = q.message.replace(/[？?]$/u, "").split(/(?:还是|或者|\bor\b)/iu);
  const negative = /不|没|勿|别|非|无须|无需|\b(?:no|not|never|cannot)\b|n['’]t\b/i.test(answer);
  if (opts.length === 2 && !negative && /只|仅|就够|only/i.test(answer)) {
    const aw = words(answer),
      sets = opts.map((s) => words(s));
    const hits = sets.map(
      (tokens, i) =>
        [...aw].filter((w) => tokens.has(w) && !sets[1 - i].has(w)).length,
    );
    const i = hits[0] && !hits[1] ? 0 : hits[1] && !hits[0] ? 1 : -1;
    if (i >= 0) {
      const clause = opts[i]
        .trim()
        .replace(/^[，,]/, "")
        .replace(/[，,]$/, "")
        .split(/[，,]/)
        .at(-1)
        .replace(/^(?:是否|也需要支持|也需要|只需支持|只需)/, "")
        .replace(/(?:就够了|就可以了|即可|吗)$/, "")
        .trim();
      if (clause && clause.length <= 70)
        return "验收时仅要求：" + clause + "。";
    }
  }
  return "针对“" + q.message + "”，按用户原话“" + answer + "”验证。";
}
function pairList(r, c) {
  const pairs = [];
  let previous = null;
  for (const turn of c.turns) {
    const spoken = turn.messages.filter((m) => m.role === "user" && !m.service && !m.decision);
    const reply =
      turn.messages.filter((m) => m.role === "agent").at(-1)?.text || "";
    for (const m of spoken)
      if (
        m.thread === r.main?.thread &&
        m.key.startsWith("I:" + r.number + ":")
      ) {
        pairs.push({
          id: m.key,
          turn: turn.turnNumber,
          answer: m.text,
          reply,
          previous: previous?.ask || "",
          relay: previous?.relay || "",
          single: spoken.length === 1,
        });
      }
    previous = {
      ask: lastQuestion(reply),
      relay:
        turn.messages.find(
          (m) =>
            m.role === "user" &&
            m.service &&
            (r.relays || []).some((rel) => rel.text === m.text),
        )?.text || "",
    };
  }
  return pairs;
}
export function replySuggestions(r, c) {
  if (!r.director || !["clarify", "goals"].includes(r.phase) || !r.main?.thread)
    return [];
  const qs = questions(r).filter((q) => q.status === "open"),
    drafts = goalDrafts(r),
    pairs = pairList(r, c);
  const snapshot = new Set(r.candidates || r.snapshot || []),
    lastPlanned = Math.max(
      0,
      ...pairs.filter((a) => snapshot.has(a.id)).map((a) => a.turn),
    );
  const job =
    r.jobs[r.directorBatch] ||
    Object.values(r.jobs)
      .filter((j) => j.kind === "director" && j.status === "done")
      .at(-1);
  const result = [];
  for (const q of qs) {
    const topic = words(q.message),
      goals = scopeFor(
        q,
        drafts,
        pairs.map((a) => ({ id: a.id, text: a.answer })),
      );
    const anchor = job
      ? c.turns
          .filter((t) =>
            t.messages.some(
              (m) =>
                m.service &&
                m.text.startsWith("[ANS 导演 " + job.requestId + "]") &&
                m.text
                  .split("\n")
                  .slice(1)
                  .map((x) => x.trim())
                  .includes(q.message),
            ),
          )
          .at(-1)?.turnNumber || 0
      : 0;
    let options = pairs.filter(
      (a) =>
        a.turn > Math.max(lastPlanned, anchor) &&
        followup(a.answer) &&
        !["dismissed", "deferred"].includes(r.decisions[a.id]) &&
        !Array.isArray(r.decisions[a.id]) &&
        ((a.relay &&
          job &&
          a.relay.startsWith("[ANS 导演 " + job.requestId + "]") &&
          a.relay
            .split("\n")
            .slice(1)
            .map((s) => s.trim())
            .includes(q.message) &&
          (!a.previous || closeQuestion(q.message, a.previous)) &&
          (qs.length === 1 ||
            qs.filter((other) => closeQuestion(other.message, a.previous))
              .length === 1)) ||
          (closeQuestion(q.message, a.previous) &&
            qs.filter((other) => closeQuestion(other.message, a.previous))
              .length === 1)),
    );
    if (!options.length) continue;
    // A withdrawal voids the candidate it refers to, including tokens in an already open form.
    const withdrawalTurn = pairs.filter((a, i) =>
      a.turn >= options[0].turn &&
      /(?:收回|撤回|撤销|取消).{0,12}(?:回答|答复|决定)|刚才.{0,8}(?:作废|不算)|当我没说|先不决定/.test(a.answer) &&
      (options.includes(a) || options.includes(pairs[i - 1]) || overlap(topic, words(a.answer)) >= 2)
    ).at(-1)?.turn;
    if (withdrawalTurn) options = options.filter((a) => a.turn > withdrawalTurn);
    if (!options.length) continue;
    const first = options[0];
    const competing = pairs.filter(
      (a) =>
        a.turn > first.turn &&
        !snapshot.has(a.id) &&
        followup(a.answer) &&
        !options.includes(a) &&
        ((a.previous && closeQuestion(q.message, a.previous)) ||
          overlap(topic, words(a.answer)) >= 2 ||
          ((/改为|改成|更正|纠正|改主意|不对|先前说错|instead|actually/i.test(
            a.answer,
          ) ||
            !a.previous) &&
            overlap(topic, words(a.answer)) >= 1)),
    );
    const withdrawal = pairs.find(
      (a) =>
        a.turn > first.turn &&
        /先别做|先不做|撤回|暂缓|不确定|还没想清楚/.test(a.answer) &&
        (!a.previous ||
          closeQuestion(q.message, a.previous) ||
          overlap(topic, words(a.answer)) >= 1),
    );
    if (withdrawal && !competing.includes(withdrawal))
      competing.push(withdrawal);
    const answers = [...options, ...competing].sort((a, b) => a.turn - b.turn);
    const distinct = new Set(answers.map((a) => compact(a.answer)));
    const chosen = answers.at(-1);
    const ambiguous =
      options.some((a) => !a.single) ||
      !!withdrawal ||
      distinct.size > 1 ||
      !goals.length ||
      goals.some(
        (k) =>
          !drafts.some((g) => g.key === k) ||
          r.approvedDrafts?.[k] ||
          r.lanes?.[drafts.find((g) => g.key === k)?.existingGoal],
      ) ||
      (/^(是的?|嗯|可以|好|yes|ok)[。.!！\s]*$/i.test(chosen.answer) &&
        /还是|或者|\bor\b/i.test(q.message));
    const refs = q.intakes.length
      ? q.intakes
      : [
          ...new Set(
            drafts
              .filter((g) => goals.includes(g.key))
              .flatMap((g) => g.intakes)
              .filter((id) =>
                pairs.some(
                  (a) => a.id === id && overlap(topic, words(a.answer)) > 0,
                ),
              ),
          ),
        ];
    const clause = suggested(q, chosen.answer);
    const criteria = drafts
      .filter((g) => goals.includes(g.key))
      .map((g) => ({
        goal: g.key,
        before: g.success,
        after: g.existingGoal
          ? g.success
          : g.success + (g.success.includes(clause) ? "" : " " + clause),
      }));
    const choice =
      ambiguous ||
      criteria.some(
        (x) =>
          drafts.find((g) => g.key === x.goal)?.existingGoal ||
          x.after.length > 600,
      )
        ? "choice"
        : "ready";
    const related = [];
    for (const a of pairs.filter((a) => a.turn > chosen.turn)) {
      if (
        a.relay ||
        !a.previous ||
        !followup(a.answer) ||
        options.includes(a) ||
        competing.includes(a)
      )
        break;
      related.push({
        id: a.id,
        turn: a.turn,
        question: a.previous,
        answer: a.answer,
      });
      if (related.length === 3) break;
    }
    const evidence = answers.map((a) => ({
      id: a.id,
      turn: a.turn,
      question: a.previous || q.message,
      answer: a.answer,
    }));
    const uncertainty = withdrawal
      ? "你的后续发言对这项口径作了保留，请核对最后的决定。"
      : distinct.size > 1
        ? "哪一条发言代表最终口径？"
        : !goals.length
          ? "这个答复影响哪个 Goal？"
          : choice === "choice"
            ? "请核对这条答复对应的验收条件。"
            : "";
    const row = {
      id: q.id,
      mode: choice,
      uncertainty,
      goals,
      intakes: refs,
      source: chosen.id,
      turn: chosen.turn,
      answer: chosen.answer,
      clause,
      criteria,
      evidence,
      related,
    };
    row.token = digest([
      q.id,
      choice,
      goals,
      refs,
      chosen.id,
      clause,
      criteria,
      evidence,
    ]);
    result.push(row);
  }
  return result;
}
export function nextAction(r, proposals) {
  const open = questions(r).filter((q) => q.status === "open"),
    pending = proposals.filter((p) => p.mode === "ready").length;
  if (["closed", "rolled"].includes(r.phase))
    return {
      code: "history",
      label: "查看迭代记录",
      message: "本轮已结束，可回看决定与主会话。",
    };
  const team = r.team;
  if (team?.pending)
    return { code: "teamRevision", label: "查看团队分析", message: "已收到补充。更新后的三个方案将在本轮面板显示。" };
  if (["triage", "analysis", "synthesis"].includes(team?.phase)) {
    const keys =
      team.phase === "triage"
        ? [team.triageJob]
        : team.phase === "analysis"
          ? team.members.map((m) => m.key)
          : [team.director];
    if (keys.some((key) => ["error", "dispatch-error"].includes(r.jobs[key]?.status)))
      return { code: "teamRetry", label: "重试此岗位", message: "团队有一项分析需要处理，请查看该岗位的错误并重试。" };
    return {
      code: "teamWorking",
      label: "查看团队分析",
      message:
        team.phase === "triage"
          ? "主管正在分诊，按实际情况只唤醒必要岗位。"
          : team.phase === "synthesis"
            ? "岗位意见已到齐，导演正在整理三个交付方案。"
            : "已唤醒的岗位正在分析诉求。你可以查看进度、补充唤醒其他岗位，或继续补充。",
    };
  }
  if (team?.phase === "choice") {
    const draft = goalDrafts(r).find((g) => g.key === team.packet?.goalKey);
    if (draft && heldIntakes(r, draft).length)
      return { code: "teamHeld", label: "查看暂缓的 Intake", message: "三个方案已准备好，选定前请先核对该 Goal 暂缓或取消的来源诉求。" };
    if (draft ? questions(r).some((q) => holds(q, draft.key)) : open.some((q) => !q.goals.length))
      return { code: "teamClarify", label: "查看待决定的问题", message: "三个方案已准备好，选定前请先处理与该 Goal 有关的待决问题。" };
    return { code: "teamChoice", label: "查看三个方案", message: "比较三个交付方案，选定其中一个、基于某项补充，或写下自己的方案。" };
  }
  if (team?.phase === "adopted") {
    const goal = team.selected?.goal;
    const lane = r.lanes?.[goal];
    if (lane && !["accepted", "carry"].includes(lane.outcomes?.[goal])) {
      const label = "查看 " + goal + " 进度";
      const job = lane.jobs?.[lane.current];
      const role = lane.phase === "pm" ? "产品经理" : "架构师";
      const progress = job?.status === "queued"
        ? role + (job.dispatching ? "已发起派工，等待 Host 确认。" : "正在等待派工。")
        : job?.status === "error" || job?.status === "dispatch-error" ? role + "需要核对失败原因。"
        : job?.waitingFor ? role + "正在等待会话答复。"
        : role + (lane.phase === "pm" ? "在拆分 Story 和验收用例。" : "在拆分任务与依赖。");
      const message = ["pm", "architect"].includes(lane.phase)
        ? "已选定交付方案，" + progress
        : lane.phase === "plan" ? "拆分已就绪，请进入 " + goal + " 核对任务和构建承诺。" : "请在 " + goal + " 进度中查看当前阶段。";
      return { code: "lane", label, message };
    }
  }
  if (pending)
    return {
      code: "confirmReply",
      label: "确认并更新草案",
      message: "已找到 " + pending + " 条候选答复，请核对原话和受影响 Goal。",
    };
  if (proposals.length)
    return {
      code: "chooseReply",
      label: "调整并核对",
      message: "有多个可能的解释，请在面板选定答复和影响范围。",
    };
  if (open.length)
    return {
      code: "reply",
      label: "进入主会话",
      message: "仍有 " + open.length + " 个问题等待明确答复。",
    };
  const ready = goalDrafts(r).filter(
    (g) =>
      !r.approvedDrafts?.[g.key] &&
      !r.lanes?.[g.existingGoal] &&
      !questions(r).some(
        (q) =>
          q.status === "deferred" &&
          (!q.goals.length || q.goals.includes(g.key)),
      ) &&
      !g.intakes.some((id) =>
        ["deferred", "dismissed"].includes(r.decisions[id]),
      ),
  );
  if (r.phase === "goals" && ready.length)
    return {
      code: "reviewGoal",
      label: "请团队提供三个方案",
      message: "可以请团队分析“" + ready[0].title + "”，再根据范围、取舍和验收方式选定方案。",
    };
  const failed = r.jobs?.[r.current];
  if (
    failed &&
    ["error", "dispatch-error"].includes(failed.status) &&
    ["director", "pm", "architect", "test"].includes(r.phase)
  )
    return {
      code: "retry",
      label: "重试此任务",
      message: "该运行未交付结果，请先核对面板上的错误信息。",
    };
  const lane = Object.values(r.lanes || {}).find(
    (l) => !["accepted", "carry"].includes(l.outcomes[l.goals[0]]),
  );
  if (lane && !["director", "clarify"].includes(r.phase))
    return {
      code: "lane",
      label: "查看 " + lane.goals[0] + " 进度",
      message: "在该 Goal 的进度中处理当前阶段。",
    };
  const state = {
    intake: ["提出诉求，让团队给方案", "提交诉求后，团队开始分析，导演会整理三个可选方案。"],
    director: ["刷新", "导演正在整理本轮诉求。"],
    pm: ["刷新", "产品经理正在拆分已批准的 Goal。"],
    architect: ["刷新", "架构师正在拆分任务。"],
    plan: ["核对本轮承诺", "核对角色、依赖、证据和范围后再决定派工。"],
    build: ["刷新", "查看当前任务运行及阻塞原因。"],
    built: ["测试", "构建阶段已结束，可手动开始回归。"],
    test: ["刷新", "测试 Agent 正在准备回归结果。"],
    review: ["Review / Retro", "请核对回归指南与人工验收证据。"],
  };
  const [label, message] = state[r.phase] || [
    "查看本轮各 Goal 的下一步",
    "请在面板核对本轮目标。",
  ];
  return { code: r.phase, label, message };
}

// Entry point for the bound main thread: read only the two ANS records, without invoking Host or a model.
export function statusAt(root, number) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error("迭代编号无效");
  const src = disk(root),
    r = JSON.parse(
      src.read("wiki/iterations/ITER-" + number + ".json") || "null",
    );
  if (!r || r.number !== number) throw Error("找不到本轮状态");
  const c = JSON.parse(
    src.read("intake/active/ITER-" + number + "-conversation.json") ||
      '{"turns":[],"total":0}',
  );
  return {
    number,
    phase: r.phase,
    syncedThrough: c.total,
    nextAction: nextAction(r, replySuggestions(r, c)),
  };
}
export function guidanceInstruction(extensionDir, root, number) {
  const quote = (s) => "'" + String(s).replaceAll("'", "'\\''") + "'";
  const script =
    'import fs from "node:fs";import path from "node:path";import {pathToFileURL} from "node:url";const [dir,root,n]=process.argv.slice(1);const p=path.dirname(dir),a=path.join(p,"active.json");const current=fs.existsSync(a)?path.join(p,JSON.parse(fs.readFileSync(a)).generation):dir;const {statusAt}=await import(pathToFileURL(path.join(current,"backend/replies.mjs")));console.log(JSON.stringify(statusAt(root,Number(n))))';
  const cmd = [
    "node",
    "--input-type=module",
    "-e",
    script,
    extensionDir,
    root,
    number,
  ]
    .map(quote)
    .join(" ");
  return (
    "\n[ANS 工作台状态约定] 当用户问进度或下一步时，先在本机执行下面的只读命令，按 nextAction.message 与 label 回答。syncedThrough 是面板已读到的 Turn；若刚回复的内容尚未纳入，提示返回面板自动整理。查询失败时说明尚未核实，不报按钮或批准状态。不要根据截图或以前的聊天推断流程，不代人批准或派工。\n" +
    cmd
  );
}
