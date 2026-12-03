import { el, btn, dialog, errorLine } from "../shared/ui.mjs";

export function replyCard(shell, r, q, candidate, send, update) {
  const byKey = (key) => r.draftRows.find((g) => g.key === key),
    hint = el("p", { role: "status" });
  const ready = candidate.mode === "ready",
    label = ready ? "已找到你的答复，请核对" : "已找到相关发言，需要核对";
  const card = el(
    "article",
    { class: "reply-card", "aria-label": label },
    el("h4", {}, label),
    el("p", {}, el("b", {}, "导演问　"), q.message),
    ready &&
      el(
        "blockquote",
        {},
        candidate.answer,
        el("cite", {}, "主会话 · 第 " + candidate.turn + " 轮"),
      ),
    !ready && el("p", {}, candidate.uncertainty),
    el(
      "p",
      {},
      el("b", {}, "影响 Goal　"),
      candidate.goals.map((k) => byKey(k)?.title || k).join("、") || "需要选择",
    ),
    ready && el("p", {}, el("b", {}, "建议补入验收条件　"), candidate.clause),
  );
  if (ready)
    card.append(
      el(
        "details",
        {},
        el("summary", {}, "查看完整验收条件"),
        ...candidate.criteria.map((c) => el("p", {}, c.after)),
      ),
    );
  if (candidate.related.length)
    card.append(
      el(
        "details",
        {},
        el("summary", {}, "之后的其他问答 · " + candidate.related.length),
        ...candidate.related.map((e) =>
          el(
            "article",
            {},
            el("small", {}, "第 " + e.turn + " 轮 · 仍保留为 Intake"),
            el("p", {}, e.question),
            el("p", {}, e.answer),
          ),
        ),
      ),
    );
  const apply = (mode, edits) =>
    send("applyReply", {
      question: q.id,
      hash: r.goalHash,
      token: candidate.token,
      mode,
      ...(edits ? { edits } : {}),
    });
  const controls = el("div", { class: "round-actions" });
  function adjust(mode) {
    const defer = mode === "defer",
      { d, content } = dialog(shell, defer ? "暂缓候选决定" : "调整并核对");
    const alternatives = r.intakes.filter(
      (i) =>
        i.thread === r.main &&
        i.turn > 0 &&
        i.turn >= candidate.evidence[0].turn &&
        !candidate.evidence.some((a) => a.id === i.id) &&
        i.text.length <= 2000 &&
        !["deferred", "dismissed"].includes(i.decision) &&
        !Array.isArray(i.decision),
    );
    const options = [
      ...candidate.evidence,
      ...alternatives.map((i) => ({
        id: i.id,
        turn: i.turn,
        answer: i.text,
        question: candidate.related.find((a) => a.id === i.id)?.question || "",
      })),
    ];
    const f = el("form", {}),
      src = el(
        "select",
        { required: true },
        !ready && el("option", { value: "" }, "请选择原话"),
        ...options.map((a) =>
          el("option", { value: a.id }, "第 " + a.turn + " 轮 · " + a.answer),
        ),
      );
    src.value = ready
      ? candidate.source
      : candidate.evidence.length === 1
        ? candidate.evidence[0].id
        : "";
    const whose = el("fieldset", {}, el("legend", {}, "受影响的 Goal")),
      fields = [],
      original = el("p", { class: "muted" });
    for (const g of r.draftRows.filter(
      (g) => !g.approved && (!q.goals.length || q.goals.includes(g.key)),
    )) {
      const ck = el("input", {
        type: "checkbox",
        checked: candidate.goals.includes(g.key),
        disabled: q.goals.length > 0,
      });
      const value = el("textarea", { maxlength: 600, rows: 3 }),
        wrap = el("label", {}, g.title + " · 核对后的验收条件", value);
      const updateRow = () => {
        wrap.hidden = !ck.checked || defer;
        value.required = ck.checked && !defer;
      };
      ck.onchange = updateRow;
      whose.append(el("label", { class: "pick" }, ck, g.title));
      f.append(wrap);
      fields.push({ g, ck, value });
      updateRow();
    }
    const fill = () => {
      const chosen = options.find((e) => e.id === src.value);
      original.textContent = chosen?.question
        ? "上一句问的是：" + chosen.question
        : "";
      for (const { g, value } of fields) {
        const suggested = candidate.criteria.find((x) => x.goal === g.key);
        value.value =
          src.value === candidate.source && ready && suggested
            ? suggested.after
            : g.existingGoal
              ? g.canonicalCriteria?.[0]?.text || g.success
              : g.success +
                (chosen
                  ? " 针对“" +
                    chosen.question +
                    "”，按用户原话“" +
                    chosen.answer +
                    "”验证。"
                  : "");
      }
    };
    fill();
    src.onchange = fill;
    f.prepend(el("label", {}, "答复原话", src), original, whose);
    const reason = el("input", { required: defer, maxlength: 600 });
    if (defer) f.append(el("label", {}, "暂缓原因", reason));
    const error = el("p", { role: "alert" }),
      ok = el(
        "button",
        { type: "submit", class: "primary" },
        defer ? "确认暂缓" : "确认并更新草案",
      );
    f.append(el("footer", {}, ok), error);
    content.append(f);
    f.onsubmit = async (e) => {
      e.preventDefault();
      ok.disabled = true;
      try {
        const chosen = fields.filter((c) => c.ck.checked);
        if (!chosen.length) throw Error("请选择受影响的 Goal。");
        await apply(mode, {
          source: src.value,
          sourceText: options.find((e) => e.id === src.value)?.answer,
          goals: chosen.map((c) => c.g.key),
          criteria: chosen.map((c) => ({
            goal: c.g.key,
            after: c.value.value,
          })),
          ...(defer ? { reason: reason.value } : {}),
        });
        d.close();
        await update();
      } catch (e) {
        error.replaceChildren(errorLine(e));
        ok.disabled = false;
      }
    };
  }
  if (ready) {
    const ok = btn(
      "确认并更新草案",
      async () => {
        ok.disabled = true;
        hint.textContent = "正在核对最新答复…";
        try {
          await apply("answer");
          await update();
        } catch (e) {
          hint.replaceChildren(
            errorLine(e),
            btn("刷新候选", () => update()),
          );
          ok.disabled = false;
        }
      },
      "primary",
    );
    controls.append(ok);
  }
  controls.append(
    btn(
      ready ? "调整" : "调整并核对",
      () => adjust("answer"),
      ready ? "" : "primary",
    ),
    btn("暂缓", () => adjust("defer")),
  );
  card.append(controls, hint);
  return card;
}
