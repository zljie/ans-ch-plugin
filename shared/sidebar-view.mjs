// Compact Group Chat right-sidebar companion view for ANS Sprint Workbench (zero deps).
import { buildDecisionGuide, classifySidebarWork, KIND_LABEL } from "./decision-guide.mjs";

const STAGE_LABELS = ["待细化", "就绪", "进行中", "待验收", "完成"];
const PHASE_LABELS = {
  intake: "收集诉求",
  director: "导演分析中",
  clarify: "等待澄清",
  goals: "核对 Goal",
  pm: "产品拆解中",
  architect: "架构拆解中",
  plan: "核对拆分",
  build: "构建中",
  built: "待手动回归",
  test: "回归测试中",
  review: "人工 Review",
  closed: "已结束",
  rolled: "已结转",
};
const RECEIPT_STAGE_LABELS = {
  recorded: "已留痕",
  queued: "待派工",
  running: "运行中",
  done: "已结束",
  attention: "需关注",
};
const ROLE_COLOR = {
  stone: "#78716c",
  rose: "#e11d48",
  mist: "#64748b",
  sage: "#10b981",
  amber: "#d97706",
  aqua: "#0ea5e9",
};

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtTime(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function stateSignature(data) {
  if (!data) return "";
  const room = data.room;
  const round = data.snapshot?.round;
  const members = (room?.members || [])
    .map((m) => `${m.memberId}:${m.status}:${m.runtimeState || ""}:${m.pendingKind || ""}:${m.isLeader ? 1 : 0}`)
    .join(",");
  const jobs = [...(round?.jobs || []), ...(round?.lanes || []).flatMap((l) => l.jobs || [])]
    .filter((j) => j && !j.superseded && (j.active || j.waitingFor || j.runtimeState === "waiting"))
    .map((j) => `${j.key}:${j.status}:${j.runtimeState || ""}:${j.pendingKind || ""}:${j.waitingFor || ""}`)
    .join(",");
  const decisions = (round?.decisionDesk?.items || []).map((d) => `${d.id}@${d.version}`).join(",");
  const receipts = (round?.decisionDesk?.receipts || []).map((r) => `${r.id}:${r.stage || ""}`).join(",");
  return [
    room?.roomId || "",
    room?.relayPaused ? 1 : 0,
    room?.memoryInfo?.version || 0,
    room?.memoryInfo?.hasAnsProtocol ? 1 : 0,
    members,
    data.projectDir || "",
    round?.number || 0,
    round?.phase || "",
    jobs,
    decisions,
    receipts,
    (round?.agentNotes || []).length,
    data.skills?.counts?.activeInRound || 0,
    data.skills?.counts?.observed || 0,
    data.mcp?.running ? data.mcp.port : 0,
  ].join("|");
}

export function mountAnsSidebarView({
  root,
  invoke,
  signal,
  initialSessionId = null,
  onNavigateThread = null,
  onTitleChange = null,
}) {
  const state = {
    sessionId: initialSessionId,
    roomId: null,
    manualOverride: false,
    tab: "live", // live (human focus) | auto (agent autonomous roll-in) | skills | mcp
    autoFilter: "all", // all | active | review | done
    snippetTab: "codex",
    data: null,
    sig: "",
    pendingUpdate: false,
    expandedSkillId: "",
    // Interactive 3-stance guided decision wizard state
    activeDecisionId: "",
    selectedChoiceKey: "",
    useCustomGoal: false,
    draftOwner: "",
    draftText: "",
    draftBaseOption: "",
    draftQa: {},
    draftChecks: {},
    draftTasks: new Set(),
    submittingDecision: false,
    decisionError: "",
    trailOpen: false,
    loading: true,
    error: "",
    toast: "",
  };

  let pollTimer = null;
  let toastTimer = null;
  let disposed = false;

  function showToast(msg) {
    state.toast = msg;
    const el = root.querySelector("[data-asb-toast]");
    if (el) {
      el.textContent = msg;
      el.hidden = !msg;
    }
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      state.toast = "";
      const cur = root.querySelector("[data-asb-toast]");
      if (cur) cur.hidden = true;
    }, 3000);
  }

  function isEditing() {
    if (state.activeDecisionId) return true;
    const active = root.getRootNode?.()?.activeElement ?? document.activeElement;
    if (!active || !root.contains(active)) return false;
    const tag = active.tagName?.toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  }

  function resetDecisionDraft() {
    state.activeDecisionId = "";
    state.selectedChoiceKey = "";
    state.useCustomGoal = false;
    state.draftOwner = "";
    state.draftText = "";
    state.draftBaseOption = "";
    state.draftQa = {};
    state.draftChecks = {};
    state.draftTasks = new Set();
    state.submittingDecision = false;
    state.decisionError = "";
  }

  function initChoiceDraft(guide, choice) {
    state.selectedChoiceKey = choice?.key || "";
    state.useCustomGoal = false;
    state.decisionError = "";
    state.draftOwner = choice?.defaultOwner || "";
    state.draftText = choice?.defaultText || "";
    state.draftQa = {};
    state.draftChecks = {};
    state.draftTasks = new Set(choice?.defaultTasks || []);
    for (const q of choice?.questions || []) {
      state.draftQa[q.id] = q.defaultAnswer || "";
      state.draftChecks[q.id] = q.kind === "confirm";
    }
  }

  function openDecisionWizard(item) {
    const guide = buildDecisionGuide(item);
    if (!guide) return;
    state.activeDecisionId = item.id;
    const preferred =
      guide.choices.find((ch) => ch.recommended && !ch.disabledReason) ||
      guide.choices.find((ch) => !ch.disabledReason) ||
      guide.choices[0];
    initChoiceDraft(guide, preferred);
    render();
  }

  function notifyTitle() {
    if (!onTitleChange) return;
    const round = state.data?.snapshot?.round;
    const work = classifySidebarWork(state.data?.snapshot, round, state.data?.room);
    const running = state.data?.room?.liveActivity?.runningCount || work.counts.autonomousRunning || 0;
    if (work.counts.humanTotal > 0) {
      onTitleChange(`ANS · ${work.counts.humanTotal} 待处理`);
    } else if (running > 0) {
      onTitleChange(`ANS · ${running} 运行中`);
    } else {
      onTitleChange(null);
    }
  }

  async function load({ silent = false } = {}) {
    if (disposed || signal?.aborted) return;
    if (!silent) {
      state.loading = true;
      state.error = "";
      render();
    }
    try {
      const payload = await invoke("liveOverview", {
        ...(state.sessionId ? { sessionId: state.sessionId } : {}),
        ...(state.manualOverride && state.roomId ? { roomId: state.roomId } : {}),
      });
      if (disposed) return;
      const nextSig = stateSignature(payload);
      if (silent && nextSig === state.sig) return;
      if (silent && isEditing()) {
        state.pendingUpdate = true;
        const banner = root.querySelector("[data-asb-banner]");
        if (banner) banner.hidden = false;
        return;
      }
      state.data = payload;
      state.sig = nextSig;
      state.roomId = payload?.room?.roomId || state.roomId;
      state.pendingUpdate = false;
      state.loading = false;
      state.error = "";
      // If active decision disappeared after refresh, exit wizard cleanly
      if (state.activeDecisionId) {
        const stillOpen = (payload?.snapshot?.round?.decisionDesk?.items || []).some(
          (d) => d.id === state.activeDecisionId,
        );
        if (!stillOpen) resetDecisionDraft();
      }
      notifyTitle();
      render();
      restartPoll();
    } catch (err) {
      if (disposed) return;
      state.loading = false;
      if (!silent) {
        state.error = String(err?.message || err);
        render();
      }
    }
  }

  function restartPoll() {
    if (pollTimer) clearInterval(pollTimer);
    if (disposed) return;
    const sec = Math.max(2, Math.min(30, Number(state.data?.settings?.pollIntervalSec) || 3));
    pollTimer = setInterval(() => {
      if (disposed || document.visibilityState === "hidden") return;
      void load({ silent: true });
    }, sec * 1000);
  }

  function renderDecisionWizard(item, room) {
    const guide = buildDecisionGuide(item);
    if (!guide) return "";
    const selectedChoice =
      !state.useCustomGoal
        ? guide.choices.find((ch) => ch.key === state.selectedChoiceKey) || guide.choices[0]
        : null;
    const isLockedChoice = Boolean(selectedChoice?.disabledReason);

    const stanceCardsHtml = guide.choices
      .map((ch) => {
        const active = !state.useCustomGoal && selectedChoice?.key === ch.key;
        const locked = Boolean(ch.disabledReason);
        return `<button type="button" class="asb-stance-card is-${esc(ch.stance)}${active ? " is-selected" : ""}${locked ? " is-locked" : ""}" data-asb-pick-stance="${esc(ch.key)}">
          <div class="asb-stance-head">
            <span class="asb-stance-pill is-${esc(ch.stance)}">${esc(ch.stanceLabel)}</span>
            ${ch.recommended ? '<span class="asb-tag is-ok">AI 推荐</span>' : ""}
            ${locked ? '<span class="asb-tag is-danger">门禁锁定</span>' : ""}
          </div>
          <div class="asb-stance-title">${esc(ch.title)}</div>
          <div class="asb-muted">${esc(ch.summary)}</div>
          ${ch.tradeoff ? `<div class="asb-stance-meta">取舍：${esc(ch.tradeoff)}</div>` : ""}
          ${locked ? `<div class="asb-lock-note">⚠ ${esc(ch.disabledReason)}</div>` : ""}
        </button>`;
      })
      .join("");

    let qaBodyHtml = "";
    if (state.useCustomGoal && guide.allowCustom) {
      qaBodyHtml = `
        <div class="asb-qa-box">
          <div class="asb-step-label">第 2 步 · 提出自定义方向（团队将据此重算三方案）</div>
          <label class="asb-field">
            <span>基于哪个已有方案补充（可选）</span>
            <select class="asb-select" data-asb-base-option>
              <option value="">独立提出新方向</option>
              ${(item.context?.options || [])
                .map(
                  (o) =>
                    `<option value="${esc(o.id)}"${state.draftBaseOption === o.id ? " selected" : ""}>基于方案 ${esc(o.id)} · ${esc(o.title)}</option>`,
                )
                .join("")}
            </select>
          </label>
          <label class="asb-field">
            <span>你的自定义目标或补充约束（必填）</span>
            <textarea class="asb-textarea" rows="3" data-asb-decision-text placeholder="写清希望保留什么、去掉什么或新增的验收条件">${esc(state.draftText)}</textarea>
          </label>
        </div>
      `;
    } else if (selectedChoice) {
      const qaItemsHtml = (selectedChoice.questions || [])
        .map((q) => {
          const val = state.draftQa[q.id] ?? "";
          const checked = Boolean(state.draftChecks[q.id]);
          return `<div class="asb-qa-item">
            <div class="asb-qa-q">Q：${esc(q.prompt)}</div>
            ${
              q.kind === "confirm"
                ? `<label class="asb-check-row">
                    <input type="checkbox" data-asb-qa-check="${esc(q.id)}"${checked ? " checked" : ""} />
                    <span>已核对并确认此目标边界</span>
                  </label>`
                : ""
            }
            <input type="text" class="asb-input asb-full-input" data-asb-qa-input="${esc(q.id)}" value="${esc(val)}" placeholder="${esc(q.placeholder || "填写你的确认意见（将写入工作台决策留痕）")}" />
          </div>`;
        })
        .join("");

      const ownerHtml = selectedChoice.needsOwner
        ? `<label class="asb-field">
            <span>Goal 负责人 / 签收人（必填）</span>
            <input type="text" class="asb-input asb-full-input" data-asb-decision-owner value="${esc(state.draftOwner)}" placeholder="例如：测试验收人" />
          </label>`
        : "";

      const tasksHtml = selectedChoice.needsTasks && (selectedChoice.tasks || []).length
        ? `<div class="asb-field">
            <span>选择退回返工的任务（已默认勾选缺口/未验收项）</span>
            <div class="asb-task-picks">
              ${selectedChoice.tasks
                .map((t) => {
                  const checked = state.draftTasks.has(t.id);
                  const hasGap = Boolean(t.gaps?.length || t.blockers?.length);
                  return `<label class="asb-check-row">
                    <input type="checkbox" data-asb-repair-task="${esc(t.id)}"${checked ? " checked" : ""} />
                    <span><code>${esc(t.id)}</code> ${esc(t.title)}${hasGap ? ' <em class="asb-tag is-warn">有缺口</em>' : ""}</span>
                  </label>`;
                })
                .join("")}
            </div>
          </div>`
        : "";

      const textHtml = selectedChoice.requiresText || selectedChoice.textLabel
        ? `<label class="asb-field">
            <span>${esc(selectedChoice.textLabel || "决策说明（写入留痕）")}${selectedChoice.requiresText ? " *" : ""}</span>
            <textarea class="asb-textarea" rows="2" data-asb-decision-text placeholder="${esc(selectedChoice.textPlaceholder || "")}">${esc(state.draftText)}</textarea>
          </label>`
        : "";

      qaBodyHtml = `
        <div class="asb-qa-box">
          <div class="asb-step-label">第 2 步 · 问答引导确认目标（立场：${esc(selectedChoice.stanceLabel)}）</div>
          ${selectedChoice.verify ? `<div class="asb-verify-tip"><strong>可验证口径：</strong>${esc(selectedChoice.verify)}</div>` : ""}
          ${qaItemsHtml}
          ${ownerHtml}
          ${tasksHtml}
          ${textHtml}
        </div>
      `;
    }

    const submitLabel = state.submittingDecision
      ? "正在写入工作台留痕…"
      : state.useCustomGoal
        ? "提交自定义补充并让团队重算"
        : selectedChoice?.actionType === "consult"
          ? "发给 AI 领队先复核（暂不派工）"
          : `确认「${selectedChoice?.stanceLabel || ""}」决定并保留留痕`;

    return `
      <section class="asb-sec asb-wizard" data-asb-wizard="${esc(item.id)}">
        <div class="asb-wizard-bar">
          <button type="button" class="asb-mini-btn" data-asb-close-decision>‹ 返回列表</button>
          <span class="asb-pill">${esc(guide.kindLabel)}${guide.goal ? ` · ${esc(guide.goal)}` : ""}</span>
          ${
            room?.roomId
              ? `<button type="button" class="asb-mini-btn is-accent" data-asb-ask-ai>问 AI 领队分析</button>`
              : ""
          }
        </div>
        <div class="asb-wizard-title">${esc(guide.title)}</div>
        ${guide.reason ? `<p class="asb-muted">${esc(guide.reason)}</p>` : ""}
        ${
          guide.gaps.length
            ? `<div class="asb-gap-box">${guide.gaps
                .slice(0, 2)
                .map((g) => `<div>• ${esc(g)}</div>`)
                .join("")}</div>`
            : ""
        }
        <div class="asb-step-label">第 1 步 · 选择 AI 提供的 3 种策略立场（保守 / 均衡 / 积极）</div>
        <div class="asb-stance-grid">${stanceCardsHtml}</div>
        ${
          guide.allowCustom
            ? `<button type="button" class="asb-mini-btn${state.useCustomGoal ? " is-active" : ""}" data-asb-custom-goal>都不合适？补充/自定义目标方向</button>`
            : ""
        }
        ${qaBodyHtml}
        ${state.decisionError ? `<div class="asb-error" role="alert">${esc(state.decisionError)}</div>` : ""}
        <div class="asb-wizard-foot">
          <button type="button" class="asb-submit-btn" data-asb-submit-decision${state.submittingDecision || isLockedChoice ? " disabled" : ""}>
            ${esc(submitLabel)}
          </button>
          <div class="asb-muted">所有确认与问答内容将记录到工作台决策留痕，AI 绝不代人批准。</div>
        </div>
      </section>
    `;
  }

  function renderTrailSection(receipts) {
    if (!receipts.length) return "";
    return `<details class="asb-trail" data-asb-trail${state.trailOpen ? " open" : ""}>
      <summary class="asb-trail-summary">工作台决策留痕 (${receipts.length})</summary>
      <div class="asb-trail-list">
        ${receipts
          .slice(0, 8)
          .map((r) => {
            const qaHtml = Array.isArray(r.qaNotes) && r.qaNotes.length
              ? `<div class="asb-trail-qa">${r.qaNotes
                  .map((x) => `<div><strong>Q:</strong> ${esc(x.question)}<br/><strong>A:</strong> ${esc(x.answer)}</div>`)
                  .join("")}</div>`
              : "";
            return `<article class="asb-trail-item">
              <div class="asb-card-top">
                <strong>${esc(r.title || r.label)}</strong>
                <span>
                  ${r.stanceLabel ? `<span class="asb-stance-pill is-${esc(r.stance || "balanced")}">${esc(r.stanceLabel)}</span>` : ""}
                  <span class="asb-pill">${esc(RECEIPT_STAGE_LABELS[r.stage] || r.stage || "已留痕")}</span>
                </span>
              </div>
              <div class="asb-muted">${esc(r.label)} · ${esc(r.by || "工作台确认")}${r.at ? ` · ${esc(fmtTime(r.at))}` : ""}</div>
              ${r.text ? `<div class="asb-trail-note">说明：${esc(r.text)}</div>` : ""}
              ${qaHtml}
            </article>`;
          })
          .join("")}
      </div>
    </details>`;
  }

  function renderLiveTab(data, work) {
    const room = data?.room;
    const snap = data?.snapshot;
    const round = snap?.round;
    const members = (room?.members || []).slice().sort((a, b) => (b.isLeader ? 1 : 0) - (a.isLeader ? 1 : 0));
    const canBridge = data?.bridge?.available === true;

    const hudHtml = room
      ? `<div class="asb-hud">
          <div class="asb-hud-pills">
            ${
              room.mode === "leader"
                ? `<span class="asb-pill is-leader">★ 领队: ${esc(room.leaderDisplayName || "领队")}${room.leaderMuted ? " (静音)" : ""}</span>`
                : `<span class="asb-pill">自由群聊</span>`
            }
            ${room.relayPaused ? `<span class="asb-pill is-danger">⏸ 接力已暂停</span>` : ""}
            ${
              canBridge
                ? `<button type="button" class="asb-mini-btn${room.memoryInfo?.hasAnsProtocol ? " is-ok" : " is-accent"}" data-asb-sync-mem>
                    ${room.memoryInfo?.hasAnsProtocol ? `✓ 群规 v${room.memoryInfo.version}` : "同步 ANS 群规"}
                  </button>`
                : ""
            }
            <button type="button" class="asb-mini-btn" data-asb-post-brief>发 0-Token 战报</button>
            <button type="button" class="asb-mini-btn" data-asb-copy-brief>复制简报</button>
          </div>
          <div class="asb-roster">
            ${members
              .map((m) => {
                const color = ROLE_COLOR[m.accentColor] || "#387451";
                const rt = m.runtimeState || "idle";
                return `<div class="asb-member-tile is-${esc(rt)}${m.status === "muted" ? " is-muted" : ""}">
                  <div class="asb-member-top">
                    <span class="asb-dot" style="background:${esc(color)}"></span>
                    ${m.isLeader ? '<span class="asb-star">★</span>' : ""}
                    <strong class="asb-member-name">${esc(m.displayName)}</strong>
                    ${rt === "running" ? '<span class="asb-pulse is-run" title="运行中"></span>' : ""}
                    ${rt === "waiting" ? `<span class="asb-pulse is-wait" title="等待人工: ${esc(m.pendingKind || "approval")}"></span>` : ""}
                  </div>
                  <div class="asb-member-sub">
                    <span>${esc(m.roleName || m.harnessName || (rt === "running" ? "工作中" : rt === "waiting" ? "等审批" : "待命"))}</span>
                    ${
                      m.threadId && onNavigateThread
                        ? `<button type="button" class="asb-link-btn" data-asb-open-thread="${esc(m.threadId)}" title="跳转成员 Thread">↗</button>`
                        : ""
                    }
                  </div>
                </div>`;
              })
              .join("")}
          </div>
        </div>`
      : `<p class="asb-muted">尚未检测到本地群聊房间，以下显示当前 ANS 项目态。</p>`;

    const iterHtml = round
      ? `<div class="asb-iter-bar">
          <strong>${esc(snap?.project || "ANS 项目")} · ITER-${round.number}</strong>
          <span class="asb-pill">${esc(PHASE_LABELS[round.phase] || round.phase)}</span>
        </div>`
      : `<div class="asb-iter-bar"><span class="asb-muted">${data?.projectDir ? "项目已绑定，尚未开启本轮迭代" : "请在完整工作台选择本地 ANS 项目"}</span></div>`;

    // If user clicked a decision card, show the focused 3-stance guided Q&A wizard right in place!
    const activeDecision = state.activeDecisionId
      ? work.decisions.find((d) => d.id === state.activeDecisionId)
      : null;
    if (activeDecision) {
      return hudHtml + iterHtml + renderDecisionWizard(activeDecision, room);
    }

    const decisionsHtml = work.decisions.length
      ? `<section class="asb-sec" data-asb-decisions>
          <div class="asb-sec-head">
            <strong>等我拍板 (${work.decisions.length})</strong>
            <span class="asb-muted">点击进入 保守/均衡/积极 问答引导</span>
          </div>
          ${work.decisions
            .map(
              (d) => `<button type="button" class="asb-card asb-decision-trigger is-warn" data-asb-open-decision="${esc(d.id)}">
                <div class="asb-card-top">
                  <span class="asb-card-title">${esc(d.title)}</span>
                  <span class="asb-cta-pill">问答拍板 ›</span>
                </div>
                <div class="asb-card-meta">
                  <span>${esc(KIND_LABEL[d.kind] || d.kind)}</span>${d.goal ? ` · <span>${esc(d.goal)}</span>` : ""}
                </div>
                <div class="asb-stance-preview">
                  <span class="asb-stance-pill is-conservative">保守</span>
                  <span class="asb-stance-pill is-balanced">均衡</span>
                  <span class="asb-stance-pill is-aggressive">积极</span>
                  <span class="asb-muted">AI 引导确认并留痕</span>
                </div>
              </button>`,
            )
            .join("")}
        </section>`
      : `<section class="asb-sec">
          <div class="asb-sec-head"><strong>等我拍板 (0)</strong></div>
          <div class="asb-calm-box">当前暂无需要拍板的里程碑决策。</div>
        </section>`;

    const interventionsHtml = `<section class="asb-sec" data-asb-human-tasks>
      <div class="asb-sec-head">
        <strong>需我介入的环节 (${work.counts.interventions})</strong>
      </div>
      ${
        work.humanInterventions.length === 0
          ? `<div class="asb-rollup-card">
              <div class="asb-muted">当前无阻塞在人工环节的任务${
                work.counts.autonomousTasks
                  ? `，其余 <strong>${work.counts.autonomousTasks}</strong> 项由 Agent 自主执行已收纳至独立页签。`
                  : "。"
              }</div>
              ${
                work.counts.autonomousTasks > 0
                  ? `<button type="button" class="asb-mini-btn is-accent" data-asb-tab="auto">查看 Agent 自主 (${work.counts.autonomousTasks}) →</button>`
                  : ""
              }
            </div>`
          : work.humanInterventions
              .map((h) => {
                const tag =
                  h.kind === "waiting"
                    ? '<span class="asb-tag is-warn">等我答复/审批</span>'
                    : h.kind === "error"
                      ? '<span class="asb-tag is-danger">运行异常</span>'
                      : '<span class="asb-tag is-danger">人工阻塞</span>';
                return `<article class="asb-card ${h.kind === "waiting" ? "is-warn" : "is-danger"}">
                  <div class="asb-card-top">
                    <span>${h.taskId ? `<code>${esc(h.taskId)}</code> ` : ""}${tag}</span>
                    <span class="asb-muted">${esc(h.owner || "")}</span>
                  </div>
                  <div class="asb-card-title">${esc(h.title)}</div>
                  <div class="asb-muted">${esc(h.reason)}</div>
                  <div class="asb-card-actions">
                    ${
                      h.threadId && onNavigateThread
                        ? `<button type="button" class="asb-mini-btn is-accent" data-asb-open-thread="${esc(h.threadId)}">前往会话处理 ↗</button>`
                        : ""
                    }
                    ${
                      room?.roomId && h.taskId
                        ? `<button type="button" class="asb-mini-btn" data-asb-followup="${esc(h.taskId)}" data-asb-title="${esc(h.title)}" data-asb-owner="${esc(h.owner || "")}">@跟进</button>`
                        : ""
                    }
                  </div>
                </article>`;
              })
              .join("")
      }
    </section>`;

    return hudHtml + iterHtml + decisionsHtml + interventionsHtml + renderTrailSection(work.receipts);
  }

  function renderAutonomousTab(data, work) {
    const room = data?.room;
    const list = work.autonomousTasks;
    const filtered = list.filter((c) => {
      if (state.autoFilter === "active") return c.stage <= 2;
      if (state.autoFilter === "review") return c.stage === 3;
      if (state.autoFilter === "done") return c.stage >= 4;
      return true;
    });
    const activeCount = list.filter((c) => c.stage <= 2).length;
    const reviewCount = list.filter((c) => c.stage === 3).length;
    const doneCount = list.filter((c) => c.stage >= 4).length;

    const runningHtml = work.autonomousRunningJobs.length
      ? `<section class="asb-sec">
          <div class="asb-sec-head"><strong>Agent 正在自主执行 (${work.autonomousRunningJobs.length})</strong></div>
          ${work.autonomousRunningJobs
            .slice(0, 6)
            .map(
              (j) => `<article class="asb-card">
                <div class="asb-card-top">
                  <span><span class="asb-pulse is-run"></span> <strong>${esc(j.title || j.task || j.kind)}</strong></span>
                  <span class="asb-pill">${j.status === "running" ? "运行中" : "排队"}</span>
                </div>
                <div class="asb-card-actions">
                  <span class="asb-muted">${esc(j.role || "")}</span>
                  ${
                    j.thread && onNavigateThread
                      ? `<button type="button" class="asb-mini-btn" data-asb-open-thread="${esc(j.thread)}">查看会话 ↗</button>`
                      : ""
                  }
                </div>
              </article>`,
            )
            .join("")}
        </section>`
      : "";

    return `
      ${runningHtml}
      <section class="asb-sec" data-asb-auto-tasks>
        <div class="asb-sec-head">
          <strong>Agent 自主推进任务 (${list.length})</strong>
          <span class="asb-muted">无需人工盯守</span>
        </div>
        <div class="asb-tabs-row">
          ${[
            ["all", `全部 (${list.length})`],
            ["active", `执行中 (${activeCount})`],
            ["review", `待验收 (${reviewCount})`],
            ["done", `已完成 (${doneCount})`],
          ]
            .map(
              ([id, label]) =>
                `<button type="button" class="asb-mini-btn${state.autoFilter === id ? " is-active" : ""}" data-asb-auto-filter="${id}">${label}</button>`,
            )
            .join("")}
        </div>
        ${
          filtered.length === 0
            ? `<p class="asb-muted">当前筛选下没有自主任务。</p>`
            : filtered
                .map(
                  (c) => `<article class="asb-card">
                    <div class="asb-card-top">
                      <span><code>${esc(c.id)}</code> <span class="asb-pill">${esc(STAGE_LABELS[c.stage] || c.stage)}</span></span>
                      <span class="asb-muted">${esc(c.owner || "未指派")}</span>
                    </div>
                    <div class="asb-card-title">${esc(c.title)}</div>
                    <div class="asb-card-actions">
                      ${c.jobStatus === "running" ? '<span class="asb-tag is-ok">Agent 运行中</span>' : ""}
                      ${c.jobStatus === "done" ? '<span class="asb-tag is-ok">交付完成</span>' : ""}
                      ${c.gaps?.length ? '<span class="asb-tag is-warn">待闭环证据</span>' : ""}
                      ${
                        c.threadId && onNavigateThread
                          ? `<button type="button" class="asb-mini-btn" data-asb-open-thread="${esc(c.threadId)}">会话 ↗</button>`
                          : ""
                      }
                      ${
                        room?.roomId
                          ? `<button type="button" class="asb-mini-btn" data-asb-followup="${esc(c.id)}" data-asb-title="${esc(c.title)}" data-asb-owner="${esc(c.owner || "")}">@跟进</button>`
                          : ""
                      }
                    </div>
                  </article>`,
                )
                .join("")
        }
      </section>
    `;
  }

  function renderSkillsTab(data) {
    const sk = data?.skills;
    if (!sk) return `<p class="asb-muted">暂无项目 Skill 矩阵数据。</p>`;
    const list = (sk.skills || []).filter((s) => s.inProject || s.observedCount > 0 || s.dispatchedCount > 0);
    return `
      <div class="asb-sec">
        <div class="asb-sec-head">
          <strong>项目 Skills (${sk.counts?.inProject || 0}) · 本轮已用 ${sk.counts?.activeInRound || 0}</strong>
        </div>
        <p class="asb-muted">${esc(sk.observability?.disclaimer || "")}</p>
        ${
          list.length === 0
            ? `<p class="asb-muted">未发现 .ai/skills/*/SKILL.md。</p>`
            : list
                .map((s) => {
                  const open = state.expandedSkillId === s.id;
                  const badge =
                    s.observedCount > 0
                      ? `<span class="asb-tag is-ok">Hook ×${s.observedCount}</span>`
                      : s.dispatchedCount > 0
                        ? `<span class="asb-tag is-info">派工 ×${s.dispatchedCount}</span>`
                        : `<span class="asb-tag">装配 ${s.equippedRoles?.length || 0} 岗</span>`;
                  return `<article class="asb-card">
                    <button type="button" class="asb-skill-toggle" data-asb-skill="${esc(s.id)}">
                      <strong>${esc(s.id)}</strong>
                      <span>${badge}${s.diverged ? ' <span class="asb-tag is-warn">版本差异</span>' : ""}</span>
                    </button>
                    <div class="asb-muted asb-ellipsis">${esc(s.description || s.path)}</div>
                    ${
                      open
                        ? `<div class="asb-skill-more">
                            <div><strong>装配岗位：</strong>${esc((s.equippedRoles || []).join("、") || "无")}</div>
                            <div><strong>文件路径：</strong><code>${esc(s.path || "-")}</code></div>
                          </div>`
                        : ""
                    }
                  </article>`;
                })
                .join("")
        }
      </div>
    `;
  }

  function renderMcpTab(data) {
    const mcp = data?.mcp || { running: false, port: 39742, url: null, error: null };
    const port = mcp.port || data?.settings?.mcpPort || 39742;
    const url = mcp.url || `http://127.0.0.1:${port}/mcp`;
    const snippets = {
      codex: `[mcp_servers.ans-sprint]\nurl = "${url}"`,
      claude: `claude mcp add --transport http ans-sprint "${url}"`,
      json: JSON.stringify({ mcpServers: { "ans-sprint": { url } } }, null, 2),
      stdio: JSON.stringify(
        {
          mcpServers: {
            "ans-sprint": {
              command: "node",
              args: [data?.stdioBridgePath || "~/.codexhost/host-extension-data/ans-sprint/mcp-stdio-bridge.mjs"],
            },
          },
        },
        null,
        2,
      ),
    };
    return `
      <div class="asb-sec">
        <div class="asb-sec-head">
          <strong>本地 ANS MCP（只读优先）</strong>
          <span class="asb-pill ${mcp.running ? "is-ok" : ""}">${mcp.running ? `在线 :${mcp.port}` : "未启动"}</span>
        </div>
        <form class="asb-port-row" data-asb-port-form>
          <input type="number" min="1024" max="65535" value="${esc(port)}" data-asb-port-input class="asb-input" />
          <button type="submit" class="asb-mini-btn is-accent">重启端口</button>
          <button type="button" class="asb-mini-btn" data-asb-copy-snippet>复制配置</button>
        </form>
        <div class="asb-tabs-row">
          ${[
            ["codex", "Codex"],
            ["claude", "Claude"],
            ["json", "JSON"],
            ["stdio", "Stdio"],
          ]
            .map(
              ([id, label]) =>
                `<button type="button" class="asb-mini-btn${state.snippetTab === id ? " is-active" : ""}" data-asb-snippet="${id}">${label}</button>`,
            )
            .join("")}
        </div>
        <pre class="asb-code" data-asb-code>${esc(snippets[state.snippetTab] || snippets.codex)}</pre>
        <div class="asb-tools">
          ${(data?.tools || [])
            .map((t) => `<div class="asb-tool-item"><code>${esc(t.name)}</code></div>`)
            .join("")}
        </div>
      </div>
    `;
  }

  function render() {
    if (disposed) return;
    const data = state.data;
    const rooms = data?.rooms || [];
    const work = classifySidebarWork(data?.snapshot, data?.snapshot?.round, data?.room);
    const showBackToBound =
      state.manualOverride &&
      data?.boundSessionRoomId &&
      data.boundSessionRoomId !== state.roomId;

    const roomPicker = rooms.length
      ? `<select class="asb-select" data-asb-room-select aria-label="选择群聊">
          ${rooms
            .map(
              (r) =>
                `<option value="${esc(r.roomId)}"${r.roomId === state.roomId ? " selected" : ""}>${
                  r.mode === "leader" ? "★ " : ""
                }${esc(r.title)}</option>`,
            )
            .join("")}
        </select>`
      : `<strong class="asb-title">ANS 迭代协同</strong>`;

    const bodyHtml = state.loading
      ? `<p class="asb-muted">正在加载 ANS 群体协同态…</p>`
      : state.tab === "live"
        ? renderLiveTab(data, work)
        : state.tab === "auto"
          ? renderAutonomousTab(data, work)
          : state.tab === "skills"
            ? renderSkillsTab(data)
            : renderMcpTab(data);

    root.innerHTML = `
      <div class="asb-shell">
        <header class="asb-head">
          <div class="asb-head-row">
            ${roomPicker}
            <div class="asb-head-btns">
              ${showBackToBound ? `<button type="button" class="asb-mini-btn is-accent" data-asb-back-bound>↩ 当前群</button>` : ""}
              <button type="button" class="asb-mini-btn" data-asb-refresh>刷新</button>
            </div>
          </div>
          <nav class="asb-nav asb-nav-4">
            <button type="button" class="asb-tab${state.tab === "live" ? " is-active" : ""}" data-asb-tab="live" title="待我处理：仅展示等我拍板与需人工介入环节">
              待办${work.counts.humanTotal > 0 ? ` (${work.counts.humanTotal})` : ""}
            </button>
            <button type="button" class="asb-tab${state.tab === "auto" ? " is-active" : ""}" data-asb-tab="auto" title="Agent 自主推进任务（无需人工盯守）">
              自主${work.counts.autonomousTasks > 0 ? ` (${work.counts.autonomousTasks})` : ""}
            </button>
            <button type="button" class="asb-tab${state.tab === "skills" ? " is-active" : ""}" data-asb-tab="skills" title="项目 Skills (${data?.skills?.counts?.activeInRound || 0}/${data?.skills?.counts?.inProject || 0})">
              Skills
            </button>
            <button type="button" class="asb-tab${state.tab === "mcp" ? " is-active" : ""}" data-asb-tab="mcp" title="本地只读优先 ANS MCP">MCP</button>
          </nav>
        </header>
        <div class="asb-banner" data-asb-banner${state.pendingUpdate ? "" : " hidden"}>
          <span>看板有最新进展</span>
          <button type="button" class="asb-mini-btn is-accent" data-asb-apply-update>应用更新</button>
        </div>
        ${state.error ? `<div class="asb-error" role="alert">${esc(state.error)}</div>` : ""}
        <div class="asb-body">${bodyHtml}</div>
        <div class="asb-toast" data-asb-toast${state.toast ? "" : " hidden"}>${esc(state.toast)}</div>
      </div>
    `;
    bindEvents(work);
  }

  function bindEvents(work) {
    root.querySelector("[data-asb-room-select]")?.addEventListener("change", (e) => {
      state.roomId = e.target.value;
      state.manualOverride = state.roomId !== state.data?.boundSessionRoomId;
      resetDecisionDraft();
      void load();
    });
    root.querySelector("[data-asb-back-bound]")?.addEventListener("click", () => {
      state.manualOverride = false;
      state.roomId = state.data?.boundSessionRoomId || null;
      resetDecisionDraft();
      void load();
    });
    for (const b of root.querySelectorAll("[data-asb-refresh]")) {
      b.addEventListener("click", () => void load());
    }
    root.querySelector("[data-asb-apply-update]")?.addEventListener("click", () => {
      resetDecisionDraft();
      void load();
    });
    for (const b of root.querySelectorAll("[data-asb-tab]")) {
      b.addEventListener("click", () => {
        state.tab = b.getAttribute("data-asb-tab") || "live";
        render();
      });
    }
    for (const b of root.querySelectorAll("[data-asb-auto-filter]")) {
      b.addEventListener("click", () => {
        state.autoFilter = b.getAttribute("data-asb-auto-filter") || "all";
        render();
      });
    }
    for (const b of root.querySelectorAll("[data-asb-snippet]")) {
      b.addEventListener("click", () => {
        state.snippetTab = b.getAttribute("data-asb-snippet") || "codex";
        render();
      });
    }
    for (const b of root.querySelectorAll("[data-asb-skill]")) {
      b.addEventListener("click", () => {
        const id = b.getAttribute("data-asb-skill") || "";
        state.expandedSkillId = state.expandedSkillId === id ? "" : id;
        render();
      });
    }
    for (const b of root.querySelectorAll("[data-asb-open-thread]")) {
      b.addEventListener("click", () => {
        const tid = b.getAttribute("data-asb-open-thread");
        if (tid && onNavigateThread) void Promise.resolve(onNavigateThread(tid)).catch(() => {});
      });
    }
    root.querySelector("[data-asb-trail]")?.addEventListener("toggle", (e) => {
      state.trailOpen = Boolean(e.target?.open);
    });

    // Interactive Decision Wizard bindings
    for (const b of root.querySelectorAll("[data-asb-open-decision]")) {
      b.addEventListener("click", () => {
        const id = b.getAttribute("data-asb-open-decision") || "";
        const item = work.decisions.find((d) => d.id === id);
        if (item) openDecisionWizard(item);
      });
    }
    root.querySelector("[data-asb-close-decision]")?.addEventListener("click", () => {
      resetDecisionDraft();
      render();
    });

    const activeItem = state.activeDecisionId
      ? work.decisions.find((d) => d.id === state.activeDecisionId)
      : null;
    const activeGuide = activeItem ? buildDecisionGuide(activeItem) : null;

    for (const b of root.querySelectorAll("[data-asb-pick-stance]")) {
      b.addEventListener("click", () => {
        if (!activeGuide) return;
        const key = b.getAttribute("data-asb-pick-stance") || "";
        const choice = activeGuide.choices.find((ch) => ch.key === key);
        if (choice) {
          initChoiceDraft(activeGuide, choice);
          render();
        }
      });
    }
    root.querySelector("[data-asb-custom-goal]")?.addEventListener("click", () => {
      state.useCustomGoal = !state.useCustomGoal;
      state.decisionError = "";
      if (state.useCustomGoal) state.draftText = "";
      render();
    });
    root.querySelector("[data-asb-base-option]")?.addEventListener("change", (e) => {
      state.draftBaseOption = e.target.value || "";
    });
    root.querySelector("[data-asb-decision-owner]")?.addEventListener("input", (e) => {
      state.draftOwner = e.target.value;
    });
    root.querySelector("[data-asb-decision-text]")?.addEventListener("input", (e) => {
      state.draftText = e.target.value;
    });
    for (const cb of root.querySelectorAll("[data-asb-qa-check]")) {
      cb.addEventListener("change", () => {
        const qid = cb.getAttribute("data-asb-qa-check") || "";
        state.draftChecks[qid] = Boolean(cb.checked);
      });
    }
    for (const inp of root.querySelectorAll("[data-asb-qa-input]")) {
      inp.addEventListener("input", () => {
        const qid = inp.getAttribute("data-asb-qa-input") || "";
        state.draftQa[qid] = inp.value;
      });
    }
    for (const cb of root.querySelectorAll("[data-asb-repair-task]")) {
      cb.addEventListener("change", () => {
        const tid = cb.getAttribute("data-asb-repair-task") || "";
        if (cb.checked) state.draftTasks.add(tid);
        else state.draftTasks.delete(tid);
      });
    }

    root.querySelector("[data-asb-ask-ai]")?.addEventListener("click", async () => {
      if (!activeGuide || !state.roomId) return;
      const chosen = activeGuide.choices.find((ch) => ch.key === state.selectedChoiceKey);
      const userQuestion = Object.values(state.draftQa).filter(Boolean).join("；") || state.draftText || "";
      try {
        const res = await invoke("decisionAskAi", {
          roomId: state.roomId,
          projectDir: state.data?.projectDir || "",
          decisionId: activeGuide.decisionId,
          title: activeGuide.title,
          scope: activeGuide.scope,
          stanceLabel: chosen?.stanceLabel || "",
          question: userQuestion,
          options: activeGuide.choices.map((ch) => ({
            stance: ch.stance,
            stanceLabel: ch.stanceLabel,
            title: ch.title,
            summary: ch.summary,
          })),
        });
        showToast(res?.targetName ? `已召唤 ${res.targetName} 在群聊做问答引导` : "已发送至群聊请求 AI 领队分析");
      } catch (err) {
        state.decisionError = String(err?.message || err);
        render();
      }
    });

    root.querySelector("[data-asb-submit-decision]")?.addEventListener("click", async () => {
      if (!activeItem || !activeGuide || state.submittingDecision) return;
      const chosen = !state.useCustomGoal
        ? activeGuide.choices.find((ch) => ch.key === state.selectedChoiceKey) || activeGuide.choices[0]
        : null;
      if (!state.useCustomGoal && chosen?.disabledReason) {
        state.decisionError = chosen.disabledReason;
        render();
        return;
      }

      // Collect Q&A notes for workbench decision trail
      const qaNotes = [];
      if (!state.useCustomGoal && chosen) {
        for (const q of chosen.questions || []) {
          if (q.kind === "confirm" && q.required && !state.draftChecks[q.id]) {
            state.decisionError = `请先勾选确认：${q.prompt}`;
            render();
            return;
          }
          const ans = String(state.draftQa[q.id] || "").trim();
          if (q.required && !ans) {
            state.decisionError = `请填写确认意见：${q.prompt}`;
            render();
            return;
          }
          if (ans) qaNotes.push({ question: q.prompt, answer: ans });
        }
      }

      if (state.useCustomGoal && !state.draftText.trim()) {
        state.decisionError = "请填写你的自定义方案或补充要求。";
        render();
        return;
      }
      if (!state.useCustomGoal && chosen?.requiresText && !state.draftText.trim()) {
        state.decisionError = `请填写：${chosen.textLabel || "决策说明"}`;
        render();
        return;
      }
      if (!state.useCustomGoal && chosen?.needsOwner && !state.draftOwner.trim()) {
        state.decisionError = "请填写 Goal 负责人姓名。";
        render();
        return;
      }

      state.submittingDecision = true;
      state.decisionError = "";
      render();

      try {
        // Conservative "consult" stance asks Leader AI in Group Chat first without forcing dispatch
        if (!state.useCustomGoal && chosen?.actionType === "consult") {
          if (!state.roomId) throw Error("当前未绑定群聊房间，无法发送给 AI 领队复核。");
          const qText = qaNotes.map((x) => x.answer).join("；") || state.draftText.trim();
          const res = await invoke("decisionAskAi", {
            roomId: state.roomId,
            projectDir: state.data?.projectDir || "",
            decisionId: activeGuide.decisionId,
            title: activeGuide.title,
            scope: activeGuide.scope,
            stanceLabel: chosen.stanceLabel,
            question: qText,
            options: activeGuide.choices.map((ch) => ({
              stance: ch.stance,
              stanceLabel: ch.stanceLabel,
              title: ch.title,
              summary: ch.summary,
            })),
          });
          resetDecisionDraft();
          showToast(res?.targetName ? `已按「保守」立场请 ${res.targetName} 先复核` : "已发给 AI 领队先复核");
          render();
          return;
        }

        const optionId = state.useCustomGoal ? "__custom" : chosen.optionId;
        // Important ANS invariant: for goal pick (A/B/C), keep modification text separate (use qaNotes, not text)
        const shouldSendText = state.useCustomGoal || activeItem.kind !== "goal";
        const payload = {
          roomId: state.roomId || "",
          projectDir: state.data?.projectDir || "",
          number: state.data?.snapshot?.round?.number || 0,
          decisionId: activeItem.id,
          version: activeItem.version,
          title: activeItem.title,
          option: optionId,
          ...(chosen?.stance ? { stance: chosen.stance } : {}),
          ...(qaNotes.length ? { qaNotes } : {}),
          ...(chosen?.needsOwner ? { owner: state.draftOwner.trim() } : {}),
          ...(state.useCustomGoal && state.draftBaseOption ? { baseOption: state.draftBaseOption } : {}),
          ...(shouldSendText && state.draftText.trim() ? { text: state.draftText.trim() } : {}),
          ...(chosen?.needsTasks ? { tasks: [...state.draftTasks] } : {}),
        };
        await invoke("sidebarResolveDecision", payload);
        resetDecisionDraft();
        state.trailOpen = true;
        showToast(
          state.useCustomGoal
            ? "已提交自定义方向并保留决策留痕"
            : `已确认「${chosen?.stanceLabel || ""}」决定并写入工作台留痕`,
        );
        await load();
      } catch (err) {
        state.submittingDecision = false;
        state.decisionError = String(err?.message || err);
        render();
      }
    });

    root.querySelector("[data-asb-sync-mem]")?.addEventListener("click", async () => {
      if (!state.roomId) return;
      try {
        const res = await invoke("groupSyncMemory", {
          roomId: state.roomId,
          projectDir: state.data?.projectDir || "",
        });
        showToast(res?.updated ? `已同步 ANS 群规 v${res.memoryVersion}` : "群规已是最新");
        void load({ silent: true });
      } catch (err) {
        showToast("同步失败：" + String(err?.message || err));
      }
    });
    root.querySelector("[data-asb-post-brief]")?.addEventListener("click", async () => {
      if (!state.roomId) return;
      try {
        const res = await invoke("groupPostBrief", {
          roomId: state.roomId,
          projectDir: state.data?.projectDir || "",
        });
        showToast(`已发去 @ 战报${res?.seq ? ` (#${res.seq})` : ""}`);
      } catch (err) {
        showToast("发送失败：" + String(err?.message || err));
      }
    });
    root.querySelector("[data-asb-copy-brief]")?.addEventListener("click", async () => {
      const ok = await copyText(state.data?.brief || "");
      showToast(ok ? "已复制 @-free 简报" : "复制失败");
    });
    root.querySelector("[data-asb-copy-snippet]")?.addEventListener("click", async () => {
      const code = root.querySelector("[data-asb-code]")?.textContent || "";
      const ok = await copyText(code);
      showToast(ok ? "已复制 MCP 配置" : "复制失败");
    });
    root.querySelector("[data-asb-port-form]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const port = Number.parseInt(root.querySelector("[data-asb-port-input]")?.value || "", 10);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
      try {
        await invoke("mcpApplySettings", { mcpEnabled: true, mcpPort: port });
        showToast(`MCP 已在端口 ${port} 重启`);
        void load();
      } catch (err) {
        showToast("重启失败：" + String(err?.message || err));
      }
    });
    for (const b of root.querySelectorAll("[data-asb-followup]")) {
      b.addEventListener("click", async () => {
        if (!state.roomId) return;
        const taskId = b.getAttribute("data-asb-followup") || "";
        const taskTitle = b.getAttribute("data-asb-title") || "";
        const owner = b.getAttribute("data-asb-owner") || "";
        try {
          const res = await invoke("groupFollowUp", {
            roomId: state.roomId,
            projectDir: state.data?.projectDir || "",
            taskId,
            taskTitle,
            target: owner,
          });
          showToast(res?.targetName ? `已 @${res.targetName} 跟进 ${taskId}` : `已发送 ${taskId} 跟进`);
        } catch {
          const fallback = `${owner ? "@" + owner.replace(/^@+/, "") + " " : ""}请跟进 ${taskId}「${taskTitle}」并同步 ANS 进展。`;
          await copyText(fallback);
          showToast("已复制跟进文案（外部桥未就绪）");
        }
      });
    }
  }

  async function setSession(nextSessionId) {
    if (disposed || !nextSessionId || nextSessionId === state.sessionId) return;
    state.sessionId = nextSessionId;
    if (state.manualOverride) return;
    try {
      const scope = await invoke("sessionScope", { sessionId: nextSessionId });
      if (disposed) return;
      if (scope?.roomId && scope.roomId === state.roomId) return;
      state.roomId = scope?.roomId || null;
      resetDecisionDraft();
      void load();
    } catch {
      void load({ silent: true });
    }
  }

  if (signal) {
    signal.addEventListener("abort", () => {
      disposed = true;
      if (pollTimer) clearInterval(pollTimer);
      if (toastTimer) clearTimeout(toastTimer);
    });
  }

  void load();

  return {
    setSession,
    refresh: () => void load(),
    dispose() {
      disposed = true;
      if (pollTimer) clearInterval(pollTimer);
      if (toastTimer) clearTimeout(toastTimer);
      root.replaceChildren();
    },
  };
}
