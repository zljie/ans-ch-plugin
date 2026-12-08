import { attentionBar } from "./attention.mjs";
import { coverageRows } from "./review.mjs";
import { standupPanel, retroPanel } from "./agile.mjs";
import { chooseProject } from "./projects.mjs";
import { openHarnessStudio } from "./harness.mjs";
import { renderWorkflowStage } from "./workflow-stage.mjs";
import { renderCompactSkillStrip } from "./skill-matrix.mjs";
import {
  el,
  btn,
  dialog,
  errorLine,
  backendClient,
  stages,
  showChanges,
} from "../shared/ui.mjs";
import { roundPanel } from "./rounds.mjs";
export function mount(root, api) {
  const shell = el("main", { class: "ans" }),
    body = el("div", { class: "ans-body" });
  const status = el("div", {
    class: "live",
    role: "status",
    "aria-live": "polite",
  });
  const recovery = el("section", { class: "read-notice", "aria-label": "看板读取状态" });
  shell.append(recovery, body, status);
  body.addEventListener("pointerdown", event => {
    const menu = body.querySelector(".round-more[open]");
    if (menu && !menu.contains(event.target)) menu.open = false;
  });
  root.append(shell);
  let model,
    goalId = "",
    mode = "current",
    blocked = false,
    section = "board",
    sequence = 0,
    readsInFlight = 0,
    phase = "review",
    sampleMode = false,
    afterSelection = null;
  const history = new Map();
  const navId = "ans-module-" + Math.random().toString(36).slice(2);
  const laneScroll = new Map();
  const expanded = new Map();
  const syncNotice = el("div", {
    role: "status",
    "aria-live": "polite",
    class: "sync-notice",
  });
  let syncing = null,
    lastSyncKey = "",
    lastSyncAt = 0;
  let skillsCache = { key: "", data: null, loading: false };
  let selectedRound = 0,
    focusedGoal = "";
  let context = 0, directory, lastRead = null, stale = false, mounted = true;
  const rpc = backendClient(api, () => context);
  const stamp = (date) => date.toLocaleString("zh-CN", { hour12: false });
  function clearView() {
    context++;
    sequence++;
    if (model?.root) history.set(model.root, goalId);
    model = null;
    lastRead = null;
    stale = false;
    focusedGoal = goalId = lastSyncKey = "";
    skillsCache = { key: "", data: null, loading: false };
    mode = "current";
    section = "board";
    blocked = false;
    laneScroll.clear();
    expanded.clear();
    syncNotice.replaceChildren();
    recovery.replaceChildren();
    body.replaceChildren();
    for (const d of shell.querySelectorAll("dialog[open]")) d.close();
  }
  function chooseDirectory(next) {
    if (next === directory) return;
    clearView();
    directory = next;
    selectedRound = 0;
  }
  const invoke = (method, params, prepare) => {
    if (!mounted || stale) return Promise.reject(Error("请先重新读取当前看板，再提交操作。"));
    return rpc(method, params, prepare);
  };
  function projectDialog(afterConnect) {
    return chooseProject(
      shell,
      api,
      rpc,
      async (projectId, dir) => {
        if (!mounted) return;
        chooseDirectory(dir);
        sampleMode = false;
        afterSelection = { projectId, afterConnect };
        await refresh();
      },
      model?.root
        ? async () => {
            chooseDirectory("");
            sampleMode = true;
            afterSelection = null;
            await api.storage.set({ projectDir: "" });
            await refresh();
          }
        : null,
    );
  }
  async function landing(seq) {
    const open = btn("选择项目 ▾", () => projectDialog(), "project-trigger");
    const harnessBtn = btn(
      "驾驭资产",
      () => openHarnessStudio(shell, rpc, { onChanged: () => refresh() }),
      "textbtn",
    );
    const msg = el("p", { role: "status" }, "正在读取本机 Codex 项目…");
    body.replaceChildren(
      el("div", { class: "project-bar" }, open, harnessBtn),
      el(
        "section",
        { class: "welcome" },
        el("h1", {}, "开始软件工程迭代"),
        msg,
        btn(
          "查看设备审计样例",
          () => {
            sampleMode = true;
            refresh();
          },
          "textbtn",
        ),
      ),
    );
    try {
      const projects = await rpc("projects");
      if (seq !== sequence) return;
      msg.textContent = projects.some((p) => p.roots.length)
        ? "选择左上角的本地 Codex Project，接入后开启迭代，进入本轮主会话。"
        : "请先在 Codex 项目区创建一个软件工程 Project 并添加本地代码目录，然后刷新项目列表。";
      if (!projects.some((p) => p.roots.length))
        msg.after(btn("刷新项目列表", () => refresh()));
    } catch (e) {
      if (seq === sequence)
        msg.replaceChildren(
          errorLine(e),
          btn("重试", () => refresh()),
        );
    }
  }
  async function refresh(select, readOnly = false) {
    if (!mounted || api.signal.aborted) return;
    if (Number.isSafeInteger(select) && select !== selectedRound) {
      clearView();
      selectedRound = select;
    }
    let seq = ++sequence;
    readsInFlight++;
    status.textContent = "正在读取 ANS 正本…";
    // Settings and iteration are part of the identity of a cached board.
    let verifiedDirectory = typeof api.storage.get !== "function";
    try {
      if (!verifiedDirectory) {
        const settings = await api.storage.get();
        if (seq !== sequence || !mounted || api.signal.aborted) return;
        const dir = String(settings?.projectDir || "").trim();
        if (directory !== dir) {
          chooseDirectory(dir);
          seq = ++sequence;
        }
        verifiedDirectory = true;
      }
      const number = selectedRound;
      const next = await rpc("read", { phase, number });
      if (seq !== sequence || !mounted || api.signal.aborted) return;
      const observed = next.settingsRoot ?? next.root;
      if (directory !== undefined && observed !== directory) {
        verifiedDirectory = false;
        throw Error("项目设置已变化，请重新读取当前项目。");
      }
      if (number && number !== next.selectedNumber) throw Error("所选迭代已变化，请重新选择迭代。");
      directory ??= observed;
      stale = false;
      recovery.replaceChildren();
      if (model && model.root !== next.root) {
        clearView();
        seq = ++sequence;
        goalId = history.get(next.root) || "";
      }
      model = next;
      if (next.sample && !sampleMode) {
        await landing(seq);
        if (seq === sequence) status.textContent = "";
        return;
      }
      selectedRound = next.selectedNumber || 0;
      if (!model.goals.some((g) => g.id === goalId))
        goalId = model.goals[0]?.id || "";
      draw();
      lastRead = { context, directory, number: selectedRound, at: new Date() };
      status.textContent = "最近成功读取 · " + stamp(lastRead.at);
      const key = model.root + "/" + selectedRound;
      if (
        !readOnly && key !== lastSyncKey &&
        model.round?.main &&
        !model.round.archived &&
        ["clarify", "goals", "intake"].includes(model.round.phase)
      )
        void syncReplies();
      if (afterSelection && afterSelection.projectId === next.projectId) {
        const { afterConnect } = afterSelection;
        afterSelection = null;
        if (typeof afterConnect === "function") afterConnect();
      }
    } catch (e) {
      if (seq !== sequence || !mounted || api.signal.aborted) return;
      const keep = verifiedDirectory && model && lastRead?.context === context &&
        lastRead.directory === directory && lastRead.number === selectedRound;
      stale = true;
      for (const d of shell.querySelectorAll("dialog[open]")) d.close();
      if (keep) {
        // Detach old event handlers as well as disabling controls. Earlier promises
        // can still finish and re-enable their own (now detached) buttons.
        body.replaceChildren(...Array.from(body.children, (node) => node.cloneNode(true)));
        for (const control of body.querySelectorAll("button, input, textarea, select"))
          control.disabled = true;
      } else {
        model = null;
        lastRead = null;
        body.replaceChildren();
      }
      recovery.replaceChildren(
        el("strong", {}, keep ? "看板刷新失败" : "暂时无法读取看板"),
        keep && el("p", {}, "正在查看上次成功读取的 " + model.project +
          (selectedRound ? " · 迭代 " + selectedRound : "") + "（" + stamp(lastRead.at) + "）。恢复连接后可继续操作。"),
        errorLine(e), btn("重试读取看板", () => refresh()), btn("选择项目 ▾", () => projectDialog()),
        !keep && selectedRound > 0 && btn("返回该项目最新迭代", () => refresh(0)),
      );
      status.textContent = "";
    } finally {
      readsInFlight--;
    }
  }
  function detail(first, relatedCards) {
    const { d, content } = dialog(shell, first.title, true);
    const trail = [];
    function show(c, back = false) {
      const scroll = d.querySelector(".dialog-content");
      const heading = d.querySelector("h2");
      heading.textContent = c.title;
      d.setAttribute("aria-label", c.title);
      content.replaceChildren();
      if (trail.length) content.append(btn("‹ 返回 " + trail.at(-1).id, () => show(trail.pop(), true)));
      if (c !== first || back) {
        heading.tabIndex = -1;
        heading.focus();
        if (scroll) scroll.scrollTop = 0;
      }
      if (!c.ref) {
        content.append(el("p", {}, "此处保留上一轮结束时的状态，当前 Work Graph 中已没有对应 Task 正本。"));
        return;
      }
      const section = (name, ...nodes) =>
        el("section", {}, el("h3", {}, name), ...nodes);
      const lines = (list, empty) =>
        list.length
          ? el(
              "ul",
              {},
              list.map((x) => el("li", {}, x)),
            )
          : el("p", { class: "muted" }, empty);
      const ref = (s) =>
        /^https?:\/\//i.test(s)
          ? el("a", { href: s, target: "_blank", rel: "noopener noreferrer" }, s)
          : el("code", {}, s);
      const relation = (item) => {
        const target = item.kind === "task" && relatedCards.find((x) => x.id === item.id);
        const label = item.id + (item.title ? " · " + item.title : "");
        return el("span", {}, target ? btn(label, () => { trail.push(c); show(target); }, "textbtn") : el("span", {}, label),
          typeof item.blocking === "boolean" && el("small", {}, item.blocking ? " · 等待前置交付" : " · 前置条件已满足"));
      };
      const upstream = c.upstream || (c.dependencies || []).map((id) => ({ id, kind: "task" }));
      const downstream = c.downstream
        ? c.downstream.filter((item) => relatedCards.some((card) => card.id === item.id))
        : relatedCards.filter((card) => card.dependencies?.includes(c.id)).map((card) => ({id:card.id,title:card.title,kind:"task"}));
      content.append(
        el(
          "div",
          { class: "chips" },
          el("span", { class: "pill" }, c.id),
          el("span", { class: "pill" }, stages[c.stage]),
          el("span", { class: "pill" }, c.priority),
          el("span", {}, c.owner),
        ),
        section("验收标准", lines(c.acs, "尚未关联 Story 验收条件。")),
        coverageRows(c.coverage),
        section(
          "依赖与阻塞",
          el("h4", {}, "此任务依赖"), lines(upstream.map(relation), "无已记录的前置依赖。"),
          el("h4", {}, "依赖此任务的本轮任务"), lines(downstream.map(relation), "本轮没有引用它的后续任务。"),
          c.blockers.length > 0 && lines(c.blockers, ""),
        ),
        section(
          "Agent 交接",
          c.handoffPlan && el("p", {}, c.handoffPlan),
          ...c.handoffs.map((h) =>
            el(
              "article",
              { class: "callout" },
              el("b", {}, h.fromRole + " → " + h.who),
              el("p", {}, (h.what || []).join("、") + " · " + h.time),
              lines(
                [...(h.input || []), ...(h.output || []), h.ref].map(ref),
                "无文件引用",
              ),
            ),
          ),
          !c.handoffs.length && el("p", { class: "muted" }, "尚无实际交接记录。"),
        ),
        section(
          "最近一次运行",
          c.run
            ? el(
                "article",
                { class: "callout" },
                el("b", {}, c.run.result + " · " + c.run.id),
                el(
                  "p",
                  {},
                  [c.run.actor, c.run.provider, c.run.time]
                    .filter(Boolean)
                    .join(" · "),
                ),
                el(
                  "p",
                  {},
                  c.run.missing.length
                    ? "卡在产物交付：" + c.run.missing.join("、")
                    : c.run.result === "SUCCEEDED"
                      ? "本次运行已结束。"
                      : "退出码 " + (c.run.exit ?? "未知") + "，详见运行记录。",
                ),
                ref(c.run.ref),
              )
            : el("p", { class: "muted" }, "未运行"),
        ),
        section(
          "PR、CI 与测试证据",
          c.gaps.length > 0 &&
            el(
              "div",
              { class: "warning" },
              el("strong", {}, "仍缺少"),
              lines(c.gaps, ""),
            ),
          lines(c.evidence.map(ref), "暂无证据引用。"),
        ),
        section(
          "业务验收",
          el(
            "strong",
            { class: c.accepted ? "" : "muted" },
            c.accepted ? "已由 Goal Owner 验收" : "等待有效的人工验收",
          ),
          lines(
            [...c.signed, ...c.acceptanceNotes],
            "由有权人在 ANS Goal 的 Acceptance Record 中记录。",
          ),
          ref(model.goals.find((g) => g.id === c.goal)?.ref || "未关联 Goal"),
        ),
        section(
          "ANS 正本",
          lines([c.storyRef, c.ref].filter(Boolean).map(ref), ""),
        ),
      );
    }
    show(first);
  }
  function draw() {
    if (!model || stale) return;
    const round = model.round;
    const full = !!(round && model.writeable && !model.sample);
    const modules = full
      ? [["board", "迭代看板"], ["plan", "决策与规划"], ["runs", "执行与交接"], ["review", "Review / Retro"]]
      : [["board", "迭代看板"], ["review", "Review / Retro"]];
    if (!modules.some(([key]) => key === section)) section = "board";
    const review = section === "review";
    const activeElement = shell.getRootNode().activeElement;
    const openedMenu = body.querySelector(".round-more[open]");
    const priorTab = activeElement?.getAttribute("data-module");
    const priorCard = activeElement?.getAttribute("data-card-id");
    const focusAnchor = activeElement?.closest?.("[data-job-key], [data-decision-id], [data-goal-key], [data-round-target]");
    const anchorAttr = focusAnchor && ["data-job-key","data-decision-id","data-goal-key","data-round-target"].find(attr => focusAnchor.hasAttribute(attr));
    for (const box of body.querySelectorAll(".lane-items[data-scroll-key]"))
      laneScroll.set(box.dataset.scrollKey, box.scrollTop);
    const previous = body.querySelector(".module-content[data-view-key]");
    if (previous) for (const box of previous.querySelectorAll("details[data-round-target]"))
      expanded.set(previous.dataset.viewKey + "/" + box.dataset.roundTarget, box.open);
    const drawing = context, rootAtDraw = model.root;
    const sameBoard = () => mounted && context === drawing && !stale;
    const call = (method, params, prepare) => sameBoard() ? invoke(method, params, prepare) : Promise.reject(Error("请重新打开当前看板。"));
    const reload = (number) => sameBoard() ? refresh(number) : undefined;

    const visibleGoals = model.sample
      ? model.goals
      : model.goals.filter((g) =>
          round ? round.goals.includes(g.id) : g.number === selectedRound,
        );
    const g = visibleGoals.find((x) => x.id === goalId) || visibleGoals[0];
    const current = (c) =>
      model.sample
        ? !!g && c.goal === g.id && c.iteration === g.iteration
        : round
          ? round.tasks.includes(c.id) ||
            (round.goals.includes(c.goal) &&
              c.iteration === "ITER-" + round.number)
          : model.goals.some(
              (g) =>
                g.number === selectedRound &&
                c.goal === g.id &&
                c.iteration === g.iteration,
            );
    const sprint = round?.history
        ? round.history.map((snapshot) => ({
            ...model.cards.find((c) => c.id === snapshot.id),
            ...snapshot,
          }))
        : model.cards.filter(current),
      count = sprint.filter((c) => c.accepted).length,
      stuck = sprint.filter((c) => c.blockers.length).length;
    const backlog = (c) => !c.iteration && (!c.goal || c.goal === g?.id);
    const cards = (
      mode === "current" ? sprint : model.cards.filter(backlog)
    ).filter((c) => !blocked || c.blockers.length);
    const select = el(
      "select",
      { "aria-label": "选择 Sprint 目标" },
      visibleGoals.map((x) =>
        el(
          "option",
          { value: x.id },
          (x.number ? "迭代 " + x.number + " · " : "") + x.id + " · " + x.title,
        ),
      ),
    );
    if (review && !model.sample && round) select.prepend(el("option", {value:""}, "本轮全部 Goal"));
    select.value = review && !model.sample && round ? focusedGoal : g?.id || "";
    select.onchange = () => {
      if (review && !model.sample && round) focusedGoal = select.value;
      else goalId = select.value;
      draw();
    };
    const top = el(
      "header",
      { class: "summary" },
      el(
        "div",
        { class: "headline" },
        model.sample && el("small", {}, g?.id || "SPRINT"),
        el(
          "h1",
          {},
          model.sample
            ? g?.title
            : selectedRound
              ? "迭代 " + selectedRound
              : "开始第一轮迭代",
        ),
        el(
          "p",
          { class: "muted" },
          model.sample
            ? "设备审计样例"
            : round
              ? (visibleGoals.length === 1 && round.goals.length === 1
                  ? "目标 · " + visibleGoals[0].title : round.goals.length + " 个已关联 Goal") +
                (round.draftRows.some((g) => !g.approved) &&
                ["goals", "clarify"].includes(round.phase)
                  ? " · " +
                    round.draftRows.filter((g) => !g.approved).length +
                    " 个待确认草案"
                  : "") +
                " · " +
                sprint.length +
                " 项任务"
              : selectedRound
                ? "历史迭代"
                : "先开轮，进入主会话表达诉求。",
        ),
      ),
      el(
        "div",
        { class: "stats" },
        el(
          "div",
          {},
          el("strong", {}, String(count)),
          el("span", {}, "已验收"),
        ),
        el("div", {}, el("strong", {}, String(stuck)), el("span", {}, "阻塞")),
      ),
    );
    const timeline = model.sample
      ? el(
          "select",
          { "aria-label": "隔离样例回放" },
          Object.entries({
            handoff: "研发已交接",
            review: "证据已齐",
            accepted: "Owner 已确认",
            missing: "移除编辑证据",
          }).map(([v, t]) => el("option", { value: v }, "回放 · " + t)),
        )
      : null;
    if (timeline) {
      timeline.value = phase;
      timeline.onchange = () => {
        phase = timeline.value;
        refresh();
      };
    }
    const menu = el(
      "div",
      { class: "context" },

      timeline,
      (model.sample || review) && visibleGoals.length > 1 && select,

      model.sample && btn("刷新", () => refresh(), "textbtn"),
    );
    function navigate(next, options = {}) {
      if (!sameBoard() || !modules.some(([key]) => key === next)) return;
      section = next;
      focusedGoal = options.goal || "";
      draw();
      const content = body.querySelector(".module-content");
      if (!content) return;
      const group = [...content.querySelectorAll("[data-round-target]")].find(n => n.dataset.roundTarget === options.target);
      const match = options.key && [...(group || content).querySelectorAll("[data-job-key], [data-decision-id], [data-goal-key], [data-goal-id]")].find(n =>
        [n.dataset.jobKey,n.dataset.decisionId,n.dataset.goalKey,n.dataset.goalId].includes(options.key));
      const target = match || group;
      if (target) {
        for (let n = target; n && n !== content; n = n.parentElement) if (n.tagName === "DETAILS") n.open = true;
        const focus = target.tagName === "DETAILS" ? target.querySelector("summary") : target;
        if (focus) {
          if (!focus.hasAttribute("tabindex") && focus.tagName !== "SUMMARY") focus.tabIndex = -1;
          focus.focus({preventScroll:true});
          focus.scrollIntoView({block:"nearest",inline:"nearest"});
        }
      } else {
        const tab = body.querySelector('[role="tab"][aria-selected="true"]');
        tab?.focus({preventScroll:true});
        tab?.scrollIntoView({block:"nearest",inline:"nearest"});
      }
    }

    const tabs = el("div", { class:"tabs module-nav", role:"tablist", "aria-label":"迭代功能" },
      modules.map(([key,label],index) => el("button", {
        type:"button", role:"tab", id:navId+"-"+key, "data-module":key,
        tabindex:section===key ? 0 : -1, class:section===key ? "on" : "",
        "aria-selected":String(section===key), "aria-controls":navId+"-pane-"+key,
        onclick:() => navigate(key),
        onkeydown:event => {
          let dest;
          if (event.key === "ArrowRight") dest = (index+1)%modules.length;
          else if (event.key === "ArrowLeft") dest = (index+modules.length-1)%modules.length;
          else if (event.key === "Home") dest = 0;
          else if (event.key === "End") dest = modules.length-1;
          else return;
          event.preventDefault();
          navigate(modules[dest][0]);
        },
      },label))
    );
    let panel;
    if (section === "board") {
      const flag = el("input", { type: "checkbox" });
      flag.checked = blocked;
      flag.onchange = () => {
        blocked = flag.checked;
        draw();
      };
      const filters = el(
        "div",
        { class: "filters" },
        el(
          "div",
          { class: "segment" },
          ["current", "backlog"].map((m, i) =>
            btn(
              ["本轮", "积压"][i],
              () => {
                mode = m;
                draw();
              },
              mode === m ? "selected" : "",
            ),
          ),
        ),
        el("label", { class: "check" }, flag, "只看阻塞"),
      );
      const cols = stages.map((stage, i) => {
        const items = cards.filter((c) => c.stage === i);
        return el(
          "section",
          { class: "lane s" + i, "aria-label": stage },
          el(
            "header",
            {},
            el("i", { class: "stage-dot" }),
            el("h3", {}, stage),
            el("span", { class: "counter" }, String(items.length)),
          ),
          el("div", {class:"lane-items", role:"group", "data-scroll-key":[mode,blocked,i].join("/"), "aria-label": stage + "任务"},
          ...items.map((c) =>
            el(
              "button",
              { type: "button", class: "card", "data-card-id":c.id, onclick: () => detail(c, sprint) },
              el(
                "span",
                { class: "card-top" },
                el("code", {}, c.id),
                el("b", { class: "priority" }, c.priority),
              ),
              el("strong", {}, c.title),
              el(
                "span",
                { class: "owner" },
                el("i", {}, c.owner.slice(0, 1)),
                c.owner,
              ),
              c.blockers.length || c.gaps.length
                ? el(
                    "span",
                    { class: "signals" },
                    c.blockers.length > 0 && el("em", {}, "阻塞"),
                    c.gaps.length > 0 &&
                      el("em", { class: "missing" }, "缺证据"),
                  )
                : null,
            ),
          ),
          !items.length && el("p", { class: "empty" }, "暂无卡片")),
        );
      });
      panel = el(
        "div",
        {},
        filters,
        model.sample &&
          g &&
          !g.iteration &&
          mode === "current" &&
          el(
            "p",
            { class: "muted" },
            "启动会中选择本轮迭代标识，即可纳入已有卡片。",
          ),
        el("div", { class: "board" }, cols),
      );
    } else if (review) {
      const reviewGoals = full && focusedGoal ? visibleGoals.filter(x=>x.id===focusedGoal) : visibleGoals;
      const reviewCards = full && focusedGoal ? sprint.filter(c=>c.goal===focusedGoal) : sprint;
      const guided = new Set(full ? [round, ...round.lanes].flatMap(r=>(r.guide || []).map(row=>row.id)) : []);
      const group = (title, list, key) =>
        el(
          "details",
          { class: "review-block", "data-round-target":key },
          el("summary", {}, title + " · " + list.length),
          ...list.map((c) =>
            btn(c.id + "　" + c.title, () => detail(c, sprint), "row"),
          ),
          !list.length && el("p", { class: "muted" }, "暂无交付项"),
        );
      const edit = async () => {
        const editRoot = model.root;
        const { d, content } = dialog(shell, "下轮改进");
        const input = el("input", {
          value: g.retro || "",
          required: true,
          maxlength: 600,
        });
        const form = el(
          "form",
          {},
          el("label", {}, "下一轮只改哪一条流程？", input),
          el("button", { type: "submit", class: "primary" }, "预览"),
        );
        form.onsubmit = async (e) => {
          e.preventDefault();
          try {
            const p = await call("retro", {
              expectedRoot: editRoot,
              goalId: g.id,
              improvement: input.value,
            });
            showChanges(
              content,
              p,
              async (token) => {
                await call("commit", { token });
                d.close();
                await refresh();
              },
              () => content.replaceChildren(form),
            );
          } catch (err) {
            form.append(errorLine(err));
          }
        };
        content.append(form);
      };
      panel = el(
        "div",
        { class: "review-grid" },
        ...reviewGoals.filter(goal => goal.coverage?.items?.length && !guided.has(goal.id)).map(goal =>
          el("details", {class:"review-block","data-round-target":"coverage-"+goal.id,open:reviewGoals.length===1},
            el("summary", {}, goal.id+" · "+goal.title+" · 证据 "+goal.coverage.valid+"/"+goal.coverage.total),
            coverageRows(goal.coverage))),
        group(
          "验收通过",
          reviewCards.filter((c) => c.accepted), "accepted",
        ),
        group(
          "待结转",
          reviewCards.filter((c) => !c.accepted), "carry",
        ),
        round
          ? el(
              "section",
              { class: "review-block", "data-round-target": "evolution" },
              el("h3", {}, "决策谱系与角色经验沉淀"),
              el("p", { class: "muted" }, "把本轮拍板（DEC-*.md）、结果回填与各岗位踩坑沉淀为可召回经验，持续反哺上游 ANS。"),
              btn(
                "打开组织进化与角色经验台",
                () =>
                  openHarnessStudio(shell, rpc, {
                    expectedRoot: rootAtDraw,
                    initialTab: "evolution",
                    onChanged: () => reload(),
                  }),
                "textbtn",
              ),
            )
          : null,
        round
          ? retroPanel(
              shell,
              round,
              (op, p) =>
                call("roundAction", {
                  expectedRoot: rootAtDraw,
                  number: round.number,
                  op,
                  ...p,
                }),
              () => refresh(),
              ["closed", "rolled"].includes(round.phase),
              visibleGoals.filter((g) => g.retro),
            )
          : el(
              "section",
              { class: "review-block" },
              el("h3", {}, "下轮流程改进"),
              el("p", {}, g?.retro || "尚未记录"),
              g?.reviewRef && el("code", {}, g.reviewRef),
              model.writeable && g && btn("编辑一条改进", edit),
            ),
      );
    }
    const projectBar = el(
      "div",
      { class: "project-bar" },
      btn(
        (model.sample ? "选择项目" : model.project) + " ▾",
        () => projectDialog(),
        "project-trigger",
      ),
      el(
        "span",
        {},
        model.sample
          ? "设备审计样例"
          : g?.number
            ? "迭代 " + g.number
            : "待启动迭代 " + model.nextNumber,
      ),
    );
    if (!model.sample && model.rounds.length) {
      const history = el(
        "select",
        { "aria-label": "迭代历史" },
        model.rounds.map((x) =>
          el(
            "option",
            { value: x.number },
            "迭代 " + x.number + (x.legacy ? " · 历史" : ""),
          ),
        ),
      );
      history.value = String(selectedRound);
      history.onchange = () => reload(Number(history.value));
      projectBar.replaceChild(history, projectBar.lastChild);
    }
    const flow = !model.sample && model.writeable
      ? roundPanel(shell, model, call, reload, focusedGoal, id => navigate(id ? "runs" : "plan", {goal:id}), {section,navigate,api})
      : null;
    const openCard = id => {
      const card = model.cards.find(c => c.id === id);
      if (card && sameBoard()) detail(card,sprint);
    };
    const skillsKey = model.root + "/" + selectedRound;
    function ensureSkillsLoaded(redrawAfter = true) {
      if (model.sample || !model.root) return Promise.resolve(null);
      if (skillsCache.key === skillsKey && skillsCache.data) return Promise.resolve(skillsCache.data);
      if (skillsCache.key === skillsKey && skillsCache.loading) return Promise.resolve(null);
      skillsCache = { key: skillsKey, data: null, loading: true };
      return rpc("skillsOverview", { number: selectedRound, scope: "project" })
        .then((res) => {
          if (sameBoard() && skillsCache.key === skillsKey) {
            skillsCache = { key: skillsKey, data: res, loading: false };
            if (redrawAfter && section === "runs") draw();
          }
          return res;
        })
        .catch(() => {
          if (skillsCache.key === skillsKey) skillsCache.loading = false;
          return null;
        });
    }
    const buildStudio = (skillsOverride = null) =>
      renderWorkflowStage({
        model,
        api,
        skillsData: skillsOverride || (skillsCache.key === skillsKey ? skillsCache.data : null),
        onSyncMemory: (roomId) =>
          rpc("groupSyncMemory", {
            roomId,
            projectDir: model.root,
            iterationNumber: selectedRound,
          }).then((res) => {
            void refresh();
            return res;
          }),
        onPostBrief: (roomId) =>
          rpc("groupPostBrief", { roomId, projectDir: model.root }),
        onFollowUp: (args) =>
          rpc("groupFollowUp", { ...args, projectDir: model.root }),
        onOpenCard: openCard,
      });
    const openStudioDialog = async () => {
      const { d, content: dc } = dialog(shell, "2.5D 群体协同实时工坊", true);
      d.classList.add("harness-studio-dialog");
      const loadedSkills = await ensureSkillsLoaded(false);
      if (!d.open) return;
      dc.replaceChildren(
        buildStudio(loadedSkills),
        loadedSkills &&
          renderCompactSkillStrip(shell, loadedSkills, () => {
            d.close();
            void openHarnessStudio(shell, rpc, {
              expectedRoot: model.root,
              initialTab: "skills",
              onChanged: () => refresh(),
            });
          }),
      );
    };
    const attention = full ? attentionBar(round,navigate,openCard) : null;
    if (!model.sample)
      projectBar.append(
        btn("刷新", () => refresh(), "textbtn"),
        btn("2.5D 协同", () => void openStudioDialog(), "textbtn"),
        btn(
          "驾驭资产",
          () =>
            openHarnessStudio(shell, rpc, {
              expectedRoot: model.root,
              onChanged: () => refresh(),
            }),
          "textbtn",
        ),
      );
    const viewKey = [context, selectedRound, section, focusedGoal].join("/");
    const standup = section === "runs" && !focusedGoal && standupPanel(round,openCard);
    if (section === "runs" && !model.sample && model.root) {
      void ensureSkillsLoaded(true);
    }
    const liveStudio = section === "runs" && !model.sample && round ? buildStudio() : null;
    const liveSkills =
      section === "runs" && !model.sample && skillsCache.key === skillsKey && skillsCache.data
        ? renderCompactSkillStrip(shell, skillsCache.data, () =>
            openHarnessStudio(shell, rpc, {
              expectedRoot: model.root,
              initialTab: "skills",
              onChanged: () => refresh(),
            }),
          )
        : null;
    const content = el("section", {
      id: navId+"-pane-"+section, role:"tabpanel", class:"module-content", tabindex:0,
      "data-section":section, "data-view-key":viewKey, "aria-labelledby":navId+"-"+section,
    }, (model.sample || (review && visibleGoals.length>1)) && menu,
       flow?.content, panel, liveStudio, liveSkills,
       standup && el("details", {class:"round-box","data-round-target":"standup"},
         el("summary", {}, "站会待办明细"), standup));
    body.replaceChildren(...[
      el("div", {class:"workspace-head"}, projectBar,flow?.toolbar), top, attention,
      round && !model.sample && syncNotice, tabs,
      ...modules.map(([key]) => key === section ? content : el("section", {
        id: navId+"-pane-"+key, role:"tabpanel", "aria-labelledby":navId+"-"+key, hidden:true,
      })),
    ].filter(Boolean));
    for (const box of content.querySelectorAll("details[data-round-target]")) {
      const key = viewKey + "/" + box.dataset.roundTarget;
      if (expanded.has(key)) box.open = expanded.get(key);
    }
    for (const box of content.querySelectorAll(".lane-items[data-scroll-key]"))
      box.scrollTop = laneScroll.get(box.dataset.scrollKey) || 0;
    if (openedMenu && previous?.dataset.viewKey === viewKey) {
      const menu = body.querySelector(".round-more");
      if (menu) {
        menu.open = true;
        if (openedMenu.contains(activeElement)) [...menu.querySelectorAll("summary,button")]
          .find(n => n.textContent === activeElement.textContent)?.focus({preventScroll:true});
      }
    }
    if (priorTab === section) tabs.querySelector('[aria-selected="true"]')?.focus({preventScroll:true});
    if (priorCard) [...content.querySelectorAll("[data-card-id]")].find(n=>n.dataset.cardId===priorCard)?.focus({preventScroll:true});
    if (anchorAttr && previous?.dataset.viewKey === viewKey && previous.contains(activeElement)) {
      const anchor = [...content.querySelectorAll("["+anchorAttr+"]")].find(n => n.getAttribute(anchorAttr) === focusAnchor.getAttribute(anchorAttr));
      if (anchor) {
        const copy = activeElement === focusAnchor ? anchor :
          [...anchor.querySelectorAll("button,summary,a")].find(n => n.tagName === activeElement.tagName && n.textContent === activeElement.textContent);
        if (copy && !copy.disabled) copy.focus({preventScroll:true});
      }
    }
  }
  function canSync() {
    return (
      !document.hidden &&
      !api.signal.aborted && !stale && mounted &&
      model?.root &&
      model.round?.main &&
      !model.round.archived &&
      !["closed", "rolled"].includes(model.round.phase) &&
      !shell.querySelector("dialog[open]")
    );
  }
  async function syncReplies(force = false) {
    if (!canSync()) return;
    const root = model.root,
      number = selectedRound,
      key = root + "/" + number;
    if (syncing) {
      if (syncing.key !== key) await syncing.promise;
      else return syncing.promise;
      if (!canSync() || model.root !== root || selectedRound !== number) return;
    }
    if (!force && key === lastSyncKey && Date.now() - lastSyncAt < 3500) return;
    lastSyncKey = key;
    lastSyncAt = Date.now();
    const current = () =>
      !api.signal.aborted && model?.root === root && selectedRound === number;
    syncNotice.textContent = "正在同步主会话并整理答复…";
    const promise = (async () => {
      try {
        await invoke("roundAction", { op: "sync", expectedRoot: root, number });
        if (!current()) return;
        // Do not replace an active decision form when a background sync finishes.
        if (!shell.querySelector("dialog[open]")) await refresh();
        if (current()) syncNotice.replaceChildren();
      } catch (e) {
        if (current())
          syncNotice.replaceChildren(
            el("span", { class: "error" }, "答复整理失败 · " + e.message),
            btn("重试整理", () => syncReplies(true)),
          );
      }
    })();
    syncing = { key, promise };
    try {
      await promise;
    } finally {
      if (syncing?.promise === promise) syncing = null;
    }
  }
  const timer = setInterval(() => {
    if (
      document.hidden || readsInFlight || stale ||
      shell.querySelector("dialog[open]") ||
      api.signal.aborted
    )
      return;
    const team = model?.round?.team;
    if (["triage", "analysis", "synthesis"].includes(team?.phase) || team?.pending) {
      void refresh();
      return;
    }
    if (
      model?.round?.main &&
      model.round.phase === "clarify" &&
      !model.round.archived
    )
      void syncReplies();
    else if (
      [model?.round, ...(model?.round?.lanes || [])].some((r) =>
        ["director", "pm", "architect", "build", "test", "clarify"].includes(
          r?.phase,
        ),
      )
    )
      void refresh();
  }, 6000);
  let lastRecovery = 0;
  const regainFocus = () => {
    if (!mounted || api.signal.aborted || document.hidden || readsInFlight || shell.querySelector("dialog[open]")) return;
    if (stale) {
      if (Date.now() - lastRecovery < 2000) return;
      lastRecovery = Date.now();
      void refresh(undefined, true);
    } else if (canSync()) void syncReplies(true);
  };
  document.addEventListener("visibilitychange", regainFocus, {
    signal: api.signal,
  });
  window.addEventListener("focus", regainFocus, { signal: api.signal });
  window.addEventListener("online", regainFocus, { signal: api.signal });
  const unsub = api.storage.onChange((settings) => {
    if (!mounted) return;
    if (settings && Object.hasOwn(settings, "projectDir")) {
      const dir = String(settings.projectDir || "").trim();
      if (directory === dir) return;
      chooseDirectory(dir);
    } else {
      clearView();
      directory = undefined;
      selectedRound = 0;
    }
    void refresh();
  });
  refresh();
  return () => {
    mounted = false;
    ++context;
    ++sequence;
    clearInterval(timer);
    unsub?.();
    shell.querySelectorAll("dialog").forEach((d) => d.close());
    shell.remove();
  };
}
