import { decisionDesk } from "./decisions.mjs";
import { coverageRows, usageRows } from "./review.mjs";
import { jobRow, phaseStatus, queueSummary } from "./jobs.mjs";
import { teamPanel, teamRequestForm, requestToken } from "./team.mjs";
import { goalOverview, showCommitment, followUp } from "./agile.mjs";
import { el, btn, dialog, errorLine } from "../shared/ui.mjs";
const phases = {
  intake: "收集诉求",
  director: "导演分析中",
  clarify: "等待澄清",
  goals: "核对 Goal",
  pm: "产品经理拆分中",
  architect: "技术架构师拆分中",
  plan: "核对任务拆分",
  build: "构建中",
  built: "等待手动回归",
  test: "回归测试中",
  review: "用户 Review",
  closed: "已结束",
  rolled: "已结转",
};
const roles = {
  developer_agent: "开发",
  database_agent: "DBA",
  test_agent: "测试",
};
const list = (xs) =>
  el(
    "ul",
    {},
    xs.map((x) => el("li", {}, x)),
  );
const box = (title, ...parts) =>
  el("section", { class: "round-box" }, el("h3", {}, title), parts);
export function roundPanel(
  shell,
  model,
  invoke,
  refresh,
  focused = "",
  focus = () => {},
  {
    section = "board",
    navigate = (_section, { goal = "" } = {}) => focus(goal),
    api = null,
  } = {},
) {
  const threadLink = (id) =>
    el(
      "a",
      {
        href: "codex://threads/" + encodeURIComponent(id),
        onclick: (e) => {
          if (api?.navigate && typeof api.navigate.openThread === "function") {
            e.preventDefault();
            void Promise.resolve(api.navigate.openThread(id)).catch(() => {
              window.open("codex://threads/" + encodeURIComponent(id), "_blank");
            });
          }
        },
      },
      "在 Codex 中打开",
    );
  const master = model.round;
  const lane =
    ["runs", "review"].includes(section) &&
    master?.lanes.find((l) => l.id === focused);
  const r = lane
      ? {
          ...master,
          ...lane,
          main: master.main,
          questions: master.questions,
          goalHash: master.goalHash,
        }
      : master,
    n = model.selectedNumber;
  const panel = el("div", {
      class: "round-work",
      "data-round-section": section,
    }),
    toolbar = el("div", { class: "round-toolbar" }),
    msg = el("p", { role: "status", class: "round-feedback" });
  const components = { toolbar, content: panel };
  function marked(node, name) {
    node.dataset.roundTarget = name;
    node.tabIndex = -1;
    return node;
  }
  const request = async (op, p = {}, prepare) => {
    const params = {
      expectedRoot: model.root,
      number: n,
      op,
      ...(lane &&
      [
        "build",
        "test",
        "review",
        "retry",
        "carrySelection",
        "revise",
        "refineCarry",
      ].includes(op)
        ? { lane: lane.id }
        : {}),
      ...p,
    };
    let result = await invoke("roundAction", params, prepare);
    if (result?.analysisConfirmation) {
      const warning = result.analysisConfirmation;
      const { d, content } = dialog(shell, "是否再启动一轮团队分析？");
      const proceed = await new Promise((resolve) => {
        d.addEventListener(
          "close",
          () => resolve(d.returnValue === "continue"),
          { once: true },
        );
        content.append(
          el(
            "p",
            {},
            "这个方向已分析 " +
              warning.priorAnalyses +
              " 版。继续将再次调用团队岗位。",
          ),
          el(
            "footer",
            {},
            btn("先不重算", () => d.close()),
            btn("继续启动新分析", () => d.close("continue"), "primary"),
          ),
        );
      });
      if (!proceed) throw Error("已取消本次重新分析。");
      result = await invoke("roundAction", {
        ...params,
        ...(warning.token ? { token: warning.token } : {}),
        ...(warning.chatToken ? { chatToken: warning.chatToken } : {}),
        usageConfirmation: warning.hash,
      });
      if (result?.analysisConfirmation)
        throw Error("团队分析次数已变化，请重新核对。");
    }
    return result;
  };
  const update = () => refresh();
  function visitAdvice(advice) {
    const code = advice.code;
    const goal = advice.label?.match(/\bGOAL-\d+\b/)?.[0] || "";
    const targetLane = master?.lanes.find((l) => l.id === goal);
    if (code === "lane" && targetLane) {
      const target =
        targetLane.phase === "review"
          ? "guides"
          : targetLane.phase === "plan"
            ? "commitments"
            : "jobs";
      return navigate(target === "guides" ? "review" : "runs", {
        goal,
        target,
      });
    }
    if (code === "history" || code === "review")
      return navigate("review", { goal, target: "guides" });
    if (
      ["pm", "architect", "director", "build", "test", "teamRetry"].includes(
        code,
      )
    )
      return navigate("runs", { goal, target: "jobs" });
    if (["plan", "built"].includes(code))
      return navigate("runs", { goal, target: "commitments" });
    if (code === "teamHeld" || code === "intake")
      return navigate("plan", { target: "intake" });
    if (["teamChoice", "teamRevision", "teamWorking"].includes(code))
      return navigate("plan", { target: "team" });
    return navigate("plan", { goal, target: "goals" });
  }
  function act(label, fn, cls = "") {
    const b = btn(
      label,
      async () => {
        if (b.disabled) return;
        b.disabled = true;
        msg.replaceChildren();
        try {
          await fn();
        } catch (e) {
          msg.replaceChildren(errorLine(e));
        } finally {
          b.disabled = false;
        }
      },
      cls,
    );
    return b;
  }
  function action(label, op, p = {}, cls = "") {
    return act(
      label,
      async () => {
        await request(op, p);
        await update();
      },
      cls,
    );
  }
  const open = act(
    "开启新迭代",
    async () => {
      const a = await request("open", { number: model.nextNumber });
      await refresh(a.number);
    },
    r ? "" : "primary",
  );
  if (!r) {
    toolbar.append(open, msg);
    if (section !== "board")
      panel.append(
        el(
          "p",
          { class: "muted" },
          n
            ? "此历史迭代保留在原 ANS 记录中。下一轮会沿用未完成事项的编号。"
            : "开启迭代后，可在主会话提出第一条诉求。",
        ),
      );
    return components;
  }
  const closed = ["closed", "rolled"].includes(master.phase);
  const canAnalyze = ["intake", "clarify", "goals", "plan"].includes(
    master.phase,
  );
  const teamActive = master.team && master.team.phase !== "adopted";
  async function chat(newIntake = false) {
    const { d, content } = dialog(shell, "迭代 " + n + " · 主会话");
    const log = el("div", { class: "conversation" }),
      note = el("p", { role: "status" }),
      input = el("textarea", {
        rows: 3,
        "aria-label": "发给主会话的诉求",
        placeholder: "说清想做什么，或补充上一条诉求…",
      });
    let token = requestToken(),
      busy = false;
    input.oninput = () => {
      token = requestToken();
    };
    const send = btn("提交诉求并交团队分析", () => submit(true), "primary");
    const offerTeam = canAnalyze && !newIntake;
    const chatOnly = btn(
      newIntake ? "记录诉求" : offerTeam ? "仅补充主会话" : "发送到主会话",
      () => submit(false),
      offerTeam ? "" : "primary",
    );
    const intro = el("div", { class: "chat-intro" }),
      mentionsBar = el("div", { class: "chips chat-mentions" }),
      selectedMentions = new Set(),
      compose = el(
        "div",
        { class: "chat-compose" },
        mentionsBar,
        input,
        el("footer", {}, chatOnly, offerTeam && send),
      );
    let activeGroup = null;
    async function pickGroupRoom() {
      const { d: gd, content: gc } = dialog(shell, "绑定迭代 " + n + " 主会话群聊");
      const gNote = el("p", { role: "status" }, "正在读取 CodexHost 群聊列表…");
      gc.append(gNote);
      try {
        const listed = await request("listGroups");
        if (!gd.open) return;
        const rooms = listed?.rooms || [];
        const sel = el(
          "select",
          { "aria-label": "选择 CodexHost 群聊" },
          el("option", { value: "" }, "使用经典单线程主会话（不绑定群聊）"),
          rooms.map((room) =>
            el(
              "option",
              { value: room.roomId, selected: activeGroup?.roomId === room.roomId },
              room.title +
                " · " +
                (room.members?.length || 0) +
                " 成员（" +
                room.roomId.slice(0, 8) +
                "）",
            ),
          ),
        );
        const manualInput = el("input", {
          value: activeGroup?.roomId || "",
          placeholder: "或直接粘贴群聊 UUID（若列表为空）",
        });
        sel.onchange = () => {
          manualInput.value = sel.value;
        };
        const noticeBox = el("input", {
          type: "checkbox",
          checked: activeGroup ? activeGroup.autoNotice !== false : true,
        });
        const rebindBox = el("input", {
          type: "checkbox",
          checked: activeGroup ? activeGroup.autoRebind !== false : true,
        });
        const applyBtn = btn(
          "确认应用主会话模式",
          async () => {
            applyBtn.disabled = true;
            try {
              const targetId = manualInput.value.trim();
              const chosen = rooms.find((x) => x.roomId === targetId);
              await request("bindGroup", {
                roomId: targetId,
                roomTitle: chosen?.title || "",
                members: chosen?.members || [],
                autoNotice: noticeBox.checked,
                autoRebind: rebindBox.checked,
              });
              selectedMentions.clear();
              gd.close();
              await read(true);
            } catch (err) {
              gNote.replaceChildren(errorLine(err));
              applyBtn.disabled = false;
            }
          },
          "primary",
        );
        gc.replaceChildren(
          listed?.cliNotice && el("p", { class: "muted" }, listed.cliNotice),
          el("label", { class: "project-field" }, "选择已有群聊", sel),
          el("label", { class: "project-field" }, "群聊 Room ID（留空切回单会话）", manualInput),
          el("label", { class: "pick" }, noticeBox, "里程碑自动发送静默战报（--notice）"),
          el("label", { class: "pick" }, rebindBox, "岗位派工自动无损换绑席位（member rebind）"),
          el("footer", {}, applyBtn),
          gNote,
        );
        gNote.textContent = rooms.length
          ? "群聊中未 @ 成员的发言将以 0 Token 同步为本轮 Intake。"
          : "未发现本机群聊；可先在 CodexHost Web 新建群聊后刷新。";
      } catch (err) {
        if (gd.open) gNote.replaceChildren(errorLine(err));
      }
    }
    async function submit(toTeam) {
      const original = input.value.trim();
      if (!original || busy) return;
      busy = true;
      send.disabled = chatOnly.disabled = input.readOnly = true;
      const to = activeGroup ? [...selectedMentions] : [];
      try {
        if (toTeam) {
          await request(
            "teamRequest",
            {
              text: original,
              token,
              chatToken: token,
              replace: true,
              dispatchMode: master.teamDispatchMode || "triage",
            },
            (p) => request("say", { text: p.text, token: p.chatToken, ...(to.length ? { to } : {}) }),
          );
          d.close();
          await navigate("plan", { target: "team" });
        } else {
          await request("say", { text: original, token, ...(to.length ? { to } : {}) });
          input.value = "";
          token = requestToken();
          await read();
        }
      } catch (e) {
        note.replaceChildren(errorLine(e));
      } finally {
        busy = false;
        send.disabled = chatOnly.disabled = input.readOnly = false;
      }
    }
    const guidance = el("div", {
      class: "chat-guidance",
      "aria-live": "polite",
    });
    const chatDecisions = el("div", {});
    let decisionSnapshot = "";
    content.append(
      intro,
      guidance,
      chatDecisions,
      r.questions.length && box("导演待澄清", list(r.questions)),
      log,
      !closed && compose,
      note,
    );
    let reading = false,
      reread = false;
    async function read(force = false) {
      if (!d.open) return;
      if (reading) {
        if (force) reread = true;
        return;
      }
      reading = true;
      try {
        const c = await request("chat");
        if (!d.open) return;
        activeGroup = c.mainKind === "group" ? c.group : null;
        intro.replaceChildren(
          el(
            "span",
            { class: "muted" },
            c.archived
              ? "已归档 · 对话快照"
              : activeGroup
                ? "迭代 " + n + " · 群聊主会话 · " + (activeGroup.roomTitle || activeGroup.roomId.slice(0, 8))
                : "迭代 " + n + " 专属会话",
          ),
          activeGroup && el("span", { class: "pill" }, "群聊模式"),
          !closed &&
            !c.archived &&
            btn(activeGroup ? "切换群聊 / 退回单会话" : "切换为群聊主会话", () => pickGroupRoom(), "textbtn"),
          !activeGroup && c.thread && !c.archived
            ? c.guidanceBound
              ? threadLink(c.thread)
              : btn("连接实时状态后进入 Codex", async (e) => {
                  e.currentTarget.disabled = true;
                  try {
                    await request("nativeGuidance");
                    await read();
                  } catch (err) {
                    note.replaceChildren(errorLine(err));
                    if (d.open) await read();
                  }
                })
            : "",
        );
        if (activeGroup && !closed) {
          const drawMentions = () => {
            const members = activeGroup.members || [];
            mentionsBar.replaceChildren(
              el("small", { class: "muted" }, "发送对象："),
              btn(
                "仅记 Intake（0 Token）",
                () => {
                  selectedMentions.clear();
                  drawMentions();
                },
                selectedMentions.size === 0 ? "selected" : "",
              ),
              ...members.map((m) => {
                const handle = "@" + (m.handle || m.displayName);
                const on = selectedMentions.has(handle);
                const prefix = m.isLeader ? "★ " : "";
                const suffix =
                  m.status === "muted"
                    ? " [静音]"
                    : m.runtimeState === "running"
                      ? " ●"
                      : m.runtimeState === "waiting"
                        ? " ⚠"
                        : "";
                return btn(
                  prefix + "@" + (m.displayName || m.handle) + suffix,
                  () => {
                    if (on) selectedMentions.delete(handle);
                    else selectedMentions.add(handle);
                    drawMentions();
                  },
                  on ? "selected" : "",
                );
              }),
            );
          };
          drawMentions();
        } else {
          mentionsBar.replaceChildren();
        }
        const signature = JSON.stringify(c.decisionDesk);
        if (signature !== decisionSnapshot) {
          decisionSnapshot = signature;
          const shared = decisionDesk(
            shell,
            c.decisionDesk,
            "chat",
            request,
            () => read(true),
            c.archived || closed,
          );
          chatDecisions.replaceChildren(...(shared ? [shared] : []));
        }
        if (
          c.decisionDesk?.mode === "decisions" &&
          c.decisionDesk.items?.length
        ) {
          guidance.replaceChildren(
            el(
              "p",
              {},
              "可在下方处理本轮决定，输入框中的普通发言继续作为 Intake。",
            ),
          );
        } else if (c.nextAction) {
          guidance.replaceChildren(
            el("b", {}, "工作台下一步"),
            el("p", {}, c.nextAction.message),
            c.nextAction.label === "进入主会话" && !closed
              ? btn("回复这个问题", () => input.focus())
              : btn("回面板 · " + c.nextAction.label, () => {
                  d.close();
                  visitAdvice(c.nextAction);
                }),
          );
        }
        const messages = c.turns.flatMap((t) =>
          t.messages
            .filter((m) => !m.service || (activeGroup && m.role === "system"))
            .map((m) =>
              el(
                "article",
                { class: m.role === "system" ? "utterance system-notice" : "utterance" },
                el(
                  "div",
                  { class: "round-heading" },
                  el(
                    "b",
                    {},
                    m.role === "system"
                      ? "ANS 系统战报"
                      : m.role !== "user"
                        ? (m.sender ? m.sender + " · 群成员" : "主会话")
                        : m.decision?.kind === "candidate"
                          ? "你的候选答复"
                          : m.decision
                            ? "你的决策讨论"
                            : "你 · Intake",
                  ),
                  activeGroup &&
                    m.role === "agent" &&
                    m.thread &&
                    m.thread !== activeGroup.roomId &&
                    threadLink(m.thread),
                ),
                el("p", {}, m.text),
                Array.isArray(m.attachments) &&
                  m.attachments.length > 0 &&
                  el(
                    "div",
                    { class: "chips" },
                    m.attachments.map((att) =>
                      el("span", { class: "pill", title: att.path }, "📎 " + att.name),
                    ),
                  ),
              ),
            ),
        );
        for (const m of c.panelDecisions || [])
          messages.push(
            el(
              "article",
              { class: "utterance" },
              el(
                "b",
                {},
                m.kind === "request" ? "你 · Intake" : "面板决定 · " + m.by,
              ),
              el("p", {}, m.text),
            ),
          );
        log.replaceChildren(
          ...(messages.length
            ? messages
            : [el("p", { class: "muted" }, "可以从一句业务诉求开始。")]),
        );
        if (c.turns.at(-1)?.status === "running" && !busy)
          note.textContent = "主会话正在回复…";
        else if (!busy && !note.querySelector("[role=alert]"))
          note.textContent = "";
      } catch (e) {
        note.replaceChildren(errorLine(e));
      } finally {
        reading = false;
        if (reread) {
          reread = false;
          void read();
        }
      }
    }
    await read();
    if (!d.open) return;
    if (newIntake) input.focus();
    const timer = setInterval(read, 5500);
    d.addEventListener(
      "close",
      () => {
        clearInterval(timer);
        update();
      },
      { once: true },
    );
  }
  function form(title, fields, submit, fn) {
    const { d, content } = dialog(shell, title),
      inputs = {},
      f = el("form", {}),
      err = el("p", { role: "status" });
    for (const [k, label] of fields) {
      inputs[k] = el("input", { required: true, maxlength: 600 });
      f.append(el("label", {}, label, inputs[k]));
    }
    const ok = el("button", { type: "submit", class: "primary" }, submit);
    f.append(el("footer", {}, ok), err);
    content.append(f);
    f.onsubmit = async (e) => {
      e.preventDefault();
      ok.disabled = true;
      try {
        await fn(
          Object.fromEntries(
            Object.entries(inputs).map(([k, input]) => [k, input.value]),
          ),
        );
        d.close();
        await update();
      } catch (e) {
        err.replaceChildren(errorLine(e));
        ok.disabled = false;
      }
    };
  }
  if (!closed || master.main)
    toolbar.append(act(closed ? "查看主会话" : "进入主会话", () => chat()));
  if (!closed) {
    const newRequest = () =>
      canAnalyze && !teamActive
        ? teamRequestForm(
            shell,
            request,
            async () => {
              await update();
              await navigate("plan", { target: "team" });
            },
            master.adviserRoles || [],
            master.teamDispatchMode || "triage",
          )
        : chat(true);
    toolbar.append(btn("新诉求", newRequest, "primary"));
  }
  const more = el(
    "details",
    { class: "round-more" },
    el("summary", {}, "更多"),
  );
  more.onkeydown = (event) => {
    if (event.key !== "Escape" || !more.open) return;
    event.preventDefault();
    more.open = false;
    more.querySelector("summary").focus();
  };
  more.onfocusout = (event) => {
    if (event.relatedTarget && !more.contains(event.relatedTarget)) more.open = false;
  };
  const lifecycle = el("div", { class: "round-more-list" }, open);
  more.append(lifecycle);
  const canFinish =
    !closed &&
    ["intake", "clarify", "goals", "review", "built", "plan"].includes(
      master.phase,
    );
  function finishRound() {
    const undecided = master.goals.filter(
      (id) => !["accepted", "carry"].includes(master.outcomes[id]),
    );
    const { d, content } = dialog(shell, "结束迭代 " + n);
    const error = el("p", { role: "alert" });
    const confirm = btn(
      "确认结束并保留未完成项",
      async () => {
        if (confirm.disabled) return;
        confirm.disabled = true;
        try {
          await request("finish", { carryRemaining: true });
          d.close();
          await update();
        } catch (e) {
          error.replaceChildren(errorLine(e));
          confirm.disabled = false;
        }
      },
      "primary",
    );
    content.append(
      el(
        "p",
        {},
        undecided.length
          ? "这些 Goal 将结转到下一轮：" + undecided.join("、")
          : "结束本轮后，可单独归档主会话；未定 Intake 将在下一轮继续。",
      ),
      confirm,
      error,
    );
  }
  if (canFinish && section !== "review")
    lifecycle.append(btn("结束迭代", finishRound));
  if (closed && master.main && !master.archived)
    lifecycle.append(action("归档本轮主会话", "archive"));
  lifecycle.addEventListener("click", (event) => {
    if (event.target.closest("button")) more.open = false;
  });
  toolbar.append(more, msg);
  if (section === "board") return components;

  if (master.lanes.length && (section === "runs" || section === "review")) {
    const picker = el(
      "select",
      { "aria-label": "查看 Goal" },
      el("option", { value: "" }, "本轮全部 Goal"),
      master.lanes.map((l) =>
        el(
          "option",
          { value: l.id },
          l.id +
            " · " +
            (model.goals.find((g) => g.id === l.id)?.title ||
              phaseStatus(l, phases)),
        ),
      ),
    );
    picker.value = lane?.id || "";
    picker.onchange = () => navigate(section, { goal: picker.value });
    const nav = el(
      "nav",
      { class: "round-goal-nav", "aria-label": "Goal 范围" },
      el("label", {}, "目标 ", picker),
    );
    if (lane)
      nav.append(
        btn(
          "查看 Goal 规划",
          () =>
            navigate("plan", { goal: lane.id, target: "goals", key: lane.id }),
          "textbtn",
        ),
        btn(
          section === "runs" ? "看这个 Goal 的验收" : "看这个 Goal 的执行",
          () =>
            navigate(section === "runs" ? "review" : "runs", {
              goal: lane.id,
              target: section === "runs" ? "guides" : "jobs",
            }),
          "textbtn",
        ),
      );
    panel.append(nav);
  }
  if (lane)
    panel.append(
      el(
        "div",
        { class: "round-heading" },
        el("strong", {}, lane.id + " · " + phaseStatus(lane, phases)),
      ),
    );
  if (r.lastError) panel.append(el("p", { class: "warning" }, r.lastError));

  const fullDesk = master.decisionDesk;
  if (fullDesk) {
    const types =
      section === "plan"
        ? ["clarify", "goal"]
        : section === "runs"
          ? ["build", "test"]
          : ["review"];
    const inScope = (item) =>
      types.includes(item.kind) &&
      (!lane ||
        item.lane === lane.id ||
        item.goal === lane.id ||
        item.resultGoal === lane.id);
    const desk = {
      ...fullDesk,
      items: (fullDesk.items || []).filter(inScope),
      receipts: (fullDesk.receipts || []).filter(inScope),
    };
    if (
      desk.items.length ||
      desk.receipts.length ||
      (section === "plan" && !closed && desk.mode === "intake")
    ) {
      const node = decisionDesk(shell, desk, "panel", request, update, closed);
      if (node) {
        for (const row of node.querySelectorAll("[data-decision-id]"))
          row.tabIndex = -1;
        panel.append(marked(node, "decisions"));
      }
    }
  }
  if (section === "plan") {
    const team = teamPanel(shell, model, request, update, (id) =>
      navigate("runs", { goal: id, target: "jobs" }),
    );
    if (team) marked(team, "team");
    const showGoal = (id) => {
      const l = master.lanes.find((x) => x.id === id);
      return l?.phase === "review"
        ? navigate("review", { goal: id, target: "guides" })
        : navigate("runs", {
            goal: id,
            target: l?.phase === "plan" ? "commitments" : "jobs",
          });
    };
    const overview = goalOverview(
      shell,
      model,
      request,
      update,
      showGoal,
      phases,
      closed,
      team,
    );
    if (team && !team.parentNode) panel.append(team);
    if (overview) panel.append(marked(overview, "goals"));
    if (r.pendingCarry)
      panel.append(
        el("p", { class: "muted" }, "正在补同步上轮主会话的最后几条 Intake。"),
      );
    const legacy = el(
      "details",
      { class: "round-box" },
      el("summary", {}, "整理已有 Intake"),
    );
    if (
      !closed &&
      !teamActive &&
      ["intake", "clarify", "goals"].includes(r.phase)
    ) {
      if (r.phase === "clarify" && r.draftRows.length) {
        if (!r.replySuggestions?.length)
          legacy.append(action("同步主会话答复", "sync"));
      } else if (r.intakes.length || r.phase === "clarify")
        legacy.append(
          action(
            r.phase === "clarify"
              ? "提交澄清给导演"
              : r.phase === "goals"
                ? "重新整理诉求"
                : "迭代启动",
            "plan",
          ),
        );
    }
    if (legacy.childElementCount > 1) panel.append(legacy);
    const intakeRows = r.intakes.map((i) => {
      const labels = {
        open: "待澄清",
        deferred: "暂缓，结转",
        dismissed: "已取消",
      };
      const line = el(
        "div",
        { class: "intake-row" },
        el("small", {}, i.id.split(":").slice(0, 3).join(" · ")),
        el("p", {}, i.text),
      );
      if (
        closed ||
        Array.isArray(i.decision) ||
        !["intake", "clarify", "goals"].includes(r.phase)
      )
        line.append(
          el(
            "small",
            {},
            Array.isArray(i.decision)
              ? i.decision.join("、")
              : labels[i.decision],
          ),
        );
      else {
        const s = el(
          "select",
          { "aria-label": "诉求处理方式" },
          Object.entries(labels).map(([v, t]) => el("option", { value: v }, t)),
        );
        s.value = i.decision;
        s.onchange = async () => {
          try {
            await request("disposition", { id: i.id, value: s.value });
            await update();
          } catch (e) {
            msg.replaceChildren(errorLine(e));
            s.value = i.decision;
          }
        };
        line.append(s);
      }
      if (
        !closed &&
        !lane &&
        canAnalyze &&
        !teamActive &&
        i.decision === "open" &&
        !i.question
      ) {
        line.append(
          action("交团队分析", "teamRequest", {
            intakeId: i.id,
            token: requestToken(),
            dispatchMode: master.teamDispatchMode || "triage",
          }),
        );
      }
      return line;
    });
    if (!lane)
      panel.append(
        el(
          "details",
          {
            class: "round-box intake-history",
            "data-round-target": "intake",
            tabindex: -1,
            open:
              r.phase === "intake" ||
              (r.phase === "clarify" && !master.draftRows.length),
          },
          el("summary", {}, "本轮 Intake · " + r.intakes.length),
          !closed && action("同步主会话", "sync"),
          ...intakeRows,
          !intakeRows.length &&
            el(
              "p",
              { class: "muted" },
              "提交第一条诉求后，这里会保留原话，团队将开始分析。",
            ),
        ),
      );
    if (!teamActive && r.late && r.phase !== "intake")
      panel.append(
        el(
          "p",
          { class: "muted" },
          "规划快照后新增 " + r.late + " 条 Intake，可补充规划，或在下轮继续。",
        ),
      );
    if (r.director?.deferred?.length)
      panel.append(
        box(
          "建议暂缓",
          list(r.director.deferred.map((x) => x.id + " · " + x.reason)),
        ),
      );
    return components;
  }
  if (section === "runs") {
    const actions = marked(
      el("div", { class: "round-actions run-actions" }),
      "commitments",
    );
    if (!closed && r.phase === "plan" && (lane || !master.lanes.length)) {
      if (r.commitment)
        actions.append(
          btn(
            "核对本轮承诺",
            () => showCommitment(shell, r, request, update),
            "primary",
          ),
        );
      if (lane && !r.plan.length)
        actions.append(action("交产品经理细化", "refineCarry"));
      if (r.stories.length)
        actions.append(
          btn("退回调整拆分", () =>
            form(
              "调整拆分",
              [["reason", "希望调整哪些任务或依赖？"]],
              "交架构师调整",
              (v) => request("revise", v),
            ),
          ),
        );
      if (!lane && r.late > 0) actions.append(action("补入新增诉求", "plan"));
    }
    if (
      !closed &&
      (lane || !master.lanes.length) &&
      (r.phase === "built" ||
        (r.phase === "review" &&
          r.goals.some(
            (id) => !["accepted", "carry"].includes(r.outcomes[id]),
          )))
    )
      actions.append(
        action(
          r.phase === "review" ? "重新测试" : "测试",
          "test",
          {},
          "primary",
        ),
      );
    if (!lane && master.lanes.length) {
      for (const child of master.lanes) {
        if (!["plan", "built", "review"].includes(child.phase)) continue;
        const review = child.phase === "review";
        actions.append(
          btn(
            child.id +
              (review
                ? " · 查看验收"
                : child.phase === "built"
                  ? " · 核对回归"
                  : " · 核对拆分"),
            () =>
              navigate(review ? "review" : "runs", {
                goal: child.id,
                target: review ? "guides" : "commitments",
              }),
            "textbtn",
          ),
        );
      }
    }
    if (actions.childElementCount) panel.append(actions);
    if (r.carried.length && (lane || !master.lanes.length))
      panel.append(
        box(
          "上轮未完成任务",
          r.carried.map((id) => {
            const c = model.cards.find((c) => c.id === id),
              picked = r.selectedCarry.includes(id),
              check = el("input", {
                type: "checkbox",
                checked: picked,
                disabled:
                  closed ||
                  !["intake", "clarify", "goals", "plan"].includes(r.phase),
              });
            check.onchange = async () => {
              try {
                await request("carrySelection", {
                  task: id,
                  include: check.checked,
                });
                await update();
              } catch (e) {
                check.checked = picked;
                msg.replaceChildren(errorLine(e));
              }
            };
            return el(
              "label",
              { class: "pick" },
              check,
              id +
                " · " +
                (c?.title || "查看原任务") +
                " · " +
                (picked ? "纳入本轮构建" : "保留待澄清"),
            );
          }),
        ),
      );
    if (r.stories.length)
      panel.append(
        box(
          "产品故事与验收用例",
          r.stories.map((s) =>
            el(
              "details",
              { class: "file", open: r.phase === "plan" },
              el("summary", {}, s.goal + " · " + s.title),
              el("p", {}, "验收 · " + s.ac),
              el("p", {}, "正向 · " + s.positive),
              el("p", {}, "反向 · " + s.negative),
            ),
          ),
        ),
      );
    if (r.plan?.length)
      panel.append(
        box(
          "任务拆分 · " + r.plan.length,
          r.plan.map((t) =>
            el(
              "details",
              { class: "file", open: r.phase === "plan" },
              el(
                "summary",
                {},
                (t.existingTask || t.key) +
                  " · " +
                  t.title +
                  " · " +
                  roles[t.role],
              ),
              el(
                "p",
                {},
                "Story · " +
                  (r.stories.find((s) => s.key === t.story)?.title || t.story),
              ),
              el("p", {}, t.work),
              el("p", {}, "验证 · " + t.method),
              el(
                "small",
                {},
                "依赖 " +
                  (t.depends.join("、") || "无") +
                  "　证据 " +
                  t.evidence.join("、"),
              ),
            ),
          ),
        ),
      );
    if (r.signedCommitment)
      panel.append(
        el(
          "details",
          { class: "round-box" },
          el("summary", {}, "已确认的本次构建承诺"),
          el("small", {}, r.signedCommitment.at),
          r.signedCommitment.rows.map((x) =>
            el(
              "p",
              {},
              (x.include ? "纳入" : "保留") +
                " · " +
                (x.taskId || x.id) +
                " · " +
                x.title +
                " · " +
                x.role,
            ),
          ),
        ),
      );
    // A carried task can be referenced by both its iteration and its Goal.
    const jobs = new Map(
      r.jobs.map((job) => [job.key, { job, goal: lane?.id }]),
    );
    if (!lane)
      for (const child of master.lanes)
        for (const job of child.jobs)
          jobs.set(job.key, { job, goal: child.id });
    if (jobs.size) {
      const summary =
        !closed && queueSummary(r.queue, lane ? "本 Goal " : "本轮");
      const runs = el(
        "details",
        {
          class: "round-box agent-runs",
          open:
            !closed &&
            ["director", "pm", "architect", "build", "test"].includes(r.phase),
        },
        el(
          "summary",
          {},
          "Agent 运行 · " + jobs.size,
          summary && el("span", { class: "queue-summary" }, summary),
        ),
      );
      const teamJobs = [
        ...(master.team?.members || []),
        master.team?.director,
      ].filter(Boolean);
      for (const { job, goal } of jobs.values()) {
        const title =
          !lane && goal && !job.title.includes(goal)
            ? goal + " · " + job.title
            : job.title;
        const row = jobRow(job, !closed, title);
        row.dataset.jobKey = job.key;
        row.tabIndex = -1;
        if (
          !closed &&
          !master.team?.pending &&
          ["analysis", "synthesis"].includes(master.team?.phase) &&
          ["adviser", "synthesis"].includes(job.kind) &&
          teamJobs.some((j) => j.key === job.key) &&
          ["error", "dispatch-error"].includes(job.status)
        )
          row.append(action("重试此岗位", "teamRetry", { key: job.key }));
        if (job.summary) row.append(el("p", {}, job.summary));
        if (job.error) row.append(el("p", { class: "error" }, job.error));
        if (
          !closed &&
          !["adviser", "synthesis"].includes(job.kind) &&
          ["error", "dispatch-error"].includes(job.status)
        )
          row.append(
            action("重试此任务", "retry", {
              key: job.key,
              ...(goal ? { lane: goal } : {}),
            }),
          );
        runs.append(row);
      }
      panel.append(marked(runs, "jobs"));
    }
    const refreshUsage = async (op, params = {}) => {
      await request(op, params);
      await update();
      const refreshed = shell.querySelector(".goal-usage");
      if (refreshed) refreshed.open = true;
    };
    const usage = usageRows(
      master.usage,
      lane?.id,
      !lane && !closed ? master.usagePolicy : null,
      (limit) => refreshUsage("setUsagePolicy", { reanalysisLimit: limit }),
      () => refreshUsage("measureUsage"),
    );
    if (usage) panel.append(marked(usage, "usage"));
    if (
      !jobs.size &&
      !actions.childElementCount &&
      !r.plan?.length &&
      !r.stories.length &&
      !r.carried.length &&
      !usage
    )
      panel.append(
        el(
          "p",
          { class: "muted" },
          "确认首个 Goal 后，这里将显示拆分和岗位运行。",
        ),
        btn("查看规划", () => navigate("plan", { target: "goals" }), "textbtn"),
      );
    return components;
  }
  const guides = marked(el("div", { class: "round-guides" }), "guides");
  const flows = lane ? [r] : [...master.lanes, master];
  const covered = new Set();
  for (const workflow of flows)
    for (const g of workflow.guide || []) {
      if (covered.has(g.id)) continue;
      covered.add(g.id);
      const goalLane = workflow.id || lane?.id || "";
      const scope = goalLane ? { lane: goalLane } : {};
      const decision = workflow.outcomes[g.id];
      const controls = el("div", { class: "round-actions" });
      if (
        !closed &&
        (goalLane || !master.lanes.length) &&
        workflow.phase === "review" &&
        decision !== "accepted"
      ) {
        const accept = action("确认验收", "review", {
          ...scope,
          goal: g.id,
          decision: "accept",
        });
        accept.disabled =
          !g.canAccept ||
          !!g.coverage?.items?.some(
            (item) => item.status !== "valid" || !item.accepted,
          );
        controls.append(
          accept,
          action("结转下轮", "review", {
            ...scope,
            goal: g.id,
            decision: "carry",
          }),
          btn("退回修复", () =>
            form(
              "退回 " + g.id,
              [
                ["reason", "实际观测及需修复的问题"],
                ["taskIds", "需退回的原 Task 编号（以空格或逗号分隔）"],
              ],
              "退回原任务",
              (v) =>
                request("review", {
                  ...scope,
                  goal: g.id,
                  decision: "repair",
                  reason: v.reason,
                  tasks: v.taskIds.trim().split(/[，,\s]+/),
                }),
            ),
          ),
        );
      }
      guides.append(
        box(
          g.id + " · Review 指南 · " + g.result,
          el("code", {}, g.ref),
          coverageRows(g.coverage),
          el("small", {}, "本次复核 Task · " + g.tasks.join("、")),
          list(
            g.checks.map((c) =>
              el(
                "div",
                {},
                el("b", {}, c.step),
                el("p", {}, "预期 · " + c.expected),
                el("p", {}, "实际 · " + c.observed),
                el("code", {}, c.evidence.join("、")),
              ),
            ),
          ),
          g.gaps.length > 0 && list(g.gaps),
          el(
            "p",
            {},
            decision
              ? { accepted: "已验收", repair: "已退回", carry: "待结转" }[
                  decision
                ]
              : "待人工 Review",
          ),
          !g.canAccept &&
            el(
              "p",
              { class: "muted" },
              "确认验收需要当前回归证据和 ANS Goal 中覆盖各项的 Owner 验收记录。",
            ),
          controls,
        ),
      );
    }
  if (!covered.size)
    guides.append(
      el("p", { class: "muted" }, "本轮尚无回归指南。"),
      btn(
        "查看执行进度",
        () => navigate("runs", { goal: lane?.id || "", target: "jobs" }),
        "textbtn",
      ),
    );
  panel.append(guides);
  if (master.followDue)
    panel.append(followUp(shell, master, request, update, closed));
  if (canFinish) panel.append(btn("结束迭代", finishRound));
  return components;
}
