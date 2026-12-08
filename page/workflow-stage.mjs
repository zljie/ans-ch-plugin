// 2.5D Isometric Live Group Agent Workflow Studio (pure inline SVG + CSS, zero external deps).
import { el, btn } from "../shared/ui.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";

const ROLE_ACCENT = {
  stone: "#78716c",
  rose: "#e11d48",
  mist: "#64748b",
  sage: "#10b981",
  amber: "#d97706",
  aqua: "#0ea5e9",
};

/** 7 canonical ANS stations laid out in a 2.5D isometric SDD pipeline from Command -> Plan -> Build -> Verify. */
const STATIONS = [
  { id: "director", label: "迭代导演", short: "导演", zone: "指挥台", cx: 145, cy: 230, color: "amber", defaultSkills: ["goal-intake", "product-director"] },
  { id: "product_agent", label: "产品", short: "产品", zone: "规划区", cx: 315, cy: 155, color: "mist", defaultSkills: ["goal-to-backlog", "story-refine"] },
  { id: "architect_agent", label: "架构", short: "架构", zone: "规划区", cx: 315, cy: 305, color: "aqua", defaultSkills: ["story-to-tasks"] },
  { id: "developer_agent", label: "开发", short: "开发", zone: "构建工坊", cx: 525, cy: 155, color: "stone", defaultSkills: ["delivery-loop"] },
  { id: "database_agent", label: "DBA", short: "DBA", zone: "构建工坊", cx: 525, cy: 305, color: "amber", defaultSkills: ["delivery-loop"] },
  { id: "test_agent", label: "测试", short: "测试", zone: "验证区", cx: 725, cy: 155, color: "sage", defaultSkills: ["tdd-director", "review-director"] },
  { id: "ops_agent", label: "运维", short: "运维", zone: "验证区", cx: 725, cy: 305, color: "rose", defaultSkills: ["delivery-loop"] },
];

const PIPELINE_EDGES = [
  ["director", "product_agent"],
  ["director", "architect_agent"],
  ["product_agent", "architect_agent"],
  ["architect_agent", "developer_agent"],
  ["architect_agent", "database_agent"],
  ["developer_agent", "test_agent"],
  ["database_agent", "test_agent"],
  ["test_agent", "ops_agent"],
];

function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (!child) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function resolveMemberForRole(group, roleId) {
  const members = group?.members || [];
  const seat = (group?.seatMap?.[roleId] || "").replace(/^@/, "").toLowerCase();
  const rebindThread = group?.rebinds?.[roleId]?.threadId || "";
  const slugHint = "ans-" + roleId.replace(/_agent$/, "");
  return (
    (rebindThread && members.find((m) => m.threadId === rebindThread)) ||
    (seat &&
      members.find(
        (m) =>
          m.memberId === seat ||
          (m.handle || "").toLowerCase() === seat ||
          (m.displayName || "").toLowerCase() === seat,
      )) ||
    members.find((m) => (m.roleSlug || m.roleSnapshot?.slug || "").toLowerCase() === slugHint) ||
    (roleId === "director" && group?.leaderMemberId
      ? members.find((m) => m.memberId === group.leaderMemberId)
      : null) ||
    null
  );
}

/** Derive unified live state per ANS station from Jobs + Group Chat members + ctx.activity + Skills + Notes. */
export function buildAgentStationStates({ round, cards = [], skillsData = null }) {
  const group = round?.mainGroup || null;
  const allJobs = [
    ...(round?.jobs || []),
    ...(round?.lanes || []).flatMap((l) => l.jobs || []),
  ].filter((j) => j && !j.superseded && j.status !== "superseded");
  const skippedMap = new Map((round?.team?.skipped || []).map((s) => [s.role, s.reason || "分诊跳过"]));
  const notes = round?.agentNotes || [];

  return STATIONS.map((st) => {
    const member = resolveMemberForRole(group, st.id);
    const jobs = allJobs.filter(
      (j) =>
        j.role === st.id ||
        (st.id === "director" && ["director", "triage", "synthesis"].includes(j.kind)) ||
        (st.id === "product_agent" && j.kind === "pm") ||
        (st.id === "architect_agent" && j.kind === "architect") ||
        (st.id === "test_agent" && j.kind === "test"),
    );
    const activeJob =
      jobs.find((j) => j.active && ["running", "error", "dispatch-error", "queued"].includes(j.status)) ||
      jobs.at(-1) ||
      null;
    const roleNotes = notes.filter(
      (n) => n.role === st.id || (member && n.actor === member.displayName),
    );
    const latestNote = roleNotes.at(-1) || null;
    const assignedCards = cards.filter(
      (c) => c.owner === st.id || c.owner === st.label || (member && c.owner === member.displayName),
    );

    const runtimeState = activeJob?.runtimeState || member?.runtimeState || "idle";
    const pendingKind = activeJob?.pendingKind || member?.pendingKind || null;
    const skippedReason = skippedMap.get(st.id) || "";

    let state = "idle";
    let statusText = "待命";
    if (member?.status === "muted") {
      state = "muted";
      statusText = "群内静音";
    } else if (activeJob && (activeJob.status === "error" || activeJob.status === "dispatch-error")) {
      state = "error";
      statusText = "运行异常";
    } else if (runtimeState === "waiting" || activeJob?.queueState === "human" || activeJob?.waitingFor || latestNote?.needsHuman) {
      state = "waiting";
      statusText = pendingKind === "question" ? "等人工回答" : "等人工审批";
    } else if (runtimeState === "running" || activeJob?.status === "running") {
      state = "running";
      statusText = "正在执行";
    } else if (activeJob?.status === "queued") {
      state = activeJob.queueState === "dependency" ? "blocked" : "queued";
      statusText = activeJob.queueState === "dependency" ? "等待前置依赖" : "排队待派工";
    } else if (activeJob?.status === "done") {
      state = "done";
      statusText = "本轮已交付";
    } else if (skippedReason) {
      state = "skipped";
      statusText = "分诊已跳过";
    }

    // Active skills for this station
    const activeSkills = (skillsData?.skills || [])
      .filter((sk) => ["observed", "dispatched"].includes(sk.roleState?.[st.id]?.kind))
      .map((sk) => sk.id);
    const equippedSkills = (skillsData?.skills || [])
      .filter((sk) => (sk.roleState?.[st.id]?.kind || "none") !== "none")
      .map((sk) => sk.id);

    const bubble =
      state === "waiting"
        ? activeJob?.waitingFor || latestNote?.note || statusText
        : state === "error"
          ? activeJob?.error || statusText
          : state === "running"
            ? activeJob?.title || activeJob?.task || "处理群聊任务…"
            : state === "blocked"
              ? activeJob?.dependencyReasons?.[0] || "等待前置任务交付"
              : state === "done"
                ? activeJob?.summary || activeJob?.title || "已完成交付"
                : state === "skipped"
                  ? skippedReason
                  : latestNote?.note || "";

    return {
      ...st,
      accentHex: ROLE_ACCENT[member?.accentColor || st.color] || "#387451",
      member,
      isLeader: Boolean(member?.isLeader || (st.id === "director" && group?.mode === "leader" && !group?.leaderMemberId)),
      harness: member?.harnessName || member?.harnessId || activeJob?.harnessName || activeJob?.harness || "codex",
      hostRole: activeJob?.hostRole || member?.roleSlug || "",
      worktree: activeJob?.worktree || "",
      threadId: activeJob?.thread || member?.threadId || "",
      state,
      statusText,
      pendingKind,
      bubble: String(bubble || "").slice(0, 42),
      activeJob,
      jobs,
      latestNote,
      assignedCards,
      activeSkills: activeSkills.length ? activeSkills : state === "running" || state === "done" ? st.defaultSkills : [],
      equippedSkills,
    };
  });
}

/** Build an isometric 2.5D extruded platform slab centered at (cx, cy). */
function isoPlatform(cx, cy, rx, ry, depth, topFill, leftFill, rightFill, stroke) {
  const top = `${cx},${cy - ry} ${cx + rx},${cy} ${cx},${cy + ry} ${cx - rx},${cy}`;
  const left = `${cx - rx},${cy} ${cx},${cy + ry} ${cx},${cy + ry + depth} ${cx - rx},${cy + depth}`;
  const right = `${cx + rx},${cy} ${cx},${cy + ry} ${cx},${cy + ry + depth} ${cx + rx},${cy + depth}`;
  return svgEl("g", { class: "ws-slab" }, [
    svgEl("polygon", { points: left, fill: leftFill, stroke, "stroke-width": 1 }),
    svgEl("polygon", { points: right, fill: rightFill, stroke, "stroke-width": 1 }),
    svgEl("polygon", { points: top, fill: topFill, stroke, "stroke-width": 1.2 }),
  ]);
}

function openThreadSafe(api, threadId) {
  if (!threadId) return;
  if (api?.navigate && typeof api.navigate.openThread === "function") {
    void Promise.resolve(api.navigate.openThread(threadId)).catch(() => {
      window.open("codex://threads/" + encodeURIComponent(threadId), "_blank");
    });
    return;
  }
  const a = document.createElement("a");
  a.href = "codex://threads/" + encodeURIComponent(threadId);
  a.click();
}

/**
 * Render the interactive 2.5D Isometric Live Group Workflow Stage + Agent Inspector.
 */
export function renderWorkflowStage({
  model,
  api = null,
  skillsData = null,
  onSyncMemory = null,
  onPostBrief = null,
  onFollowUp = null,
  onOpenCard = null,
  compact = false,
}) {
  const round = model?.round || null;
  const group = round?.mainGroup || null;
  const stations = buildAgentStationStates({
    round,
    cards: model?.cards || [],
    skillsData,
  });
  const byId = new Map(stations.map((s) => [s.id, s]));

  // Default selected station: first waiting -> error -> running -> director
  let selectedId =
    stations.find((s) => s.state === "waiting")?.id ||
    stations.find((s) => s.state === "error")?.id ||
    stations.find((s) => s.state === "running")?.id ||
    "director";

  const root = el("section", {
    class: "round-box ws-studio" + (compact ? " is-compact" : ""),
    "data-round-target": "workflow-stage",
  });
  const feedback = el("p", { class: "muted ws-feedback", role: "status" });
  const stageSlot = el("div", { class: "ws-stage-layout" });

  const runningCount = stations.filter((s) => s.state === "running").length;
  const waitingCount = stations.filter((s) => s.state === "waiting").length;
  const errorCount = stations.filter((s) => s.state === "error").length;
  const doneCount = stations.filter((s) => s.state === "done").length;

  const hudActions = el("div", { class: "ws-hud-actions" });
  if (group?.roomId && onSyncMemory) {
    const synced = group.memoryInfo?.hasAnsProtocol;
    hudActions.append(
      btn(
        synced ? `✓ 群规已同步 v${group.memoryInfo?.version || group.memoryVersion || 0}` : "一键同步 ANS 群规到共享记忆",
        async (e) => {
          e.currentTarget.disabled = true;
          feedback.textContent = "正在通过乐观锁写入群共享记忆…";
          try {
            const res = await onSyncMemory(group.roomId);
            feedback.textContent = res?.updated
              ? `已将 ANS 协作规范同步到群记忆（v${res.memoryVersion}，${res.bytes}/${res.maxBytes} B）。`
              : "群共享记忆中的 ANS 协作规范已是最新版本。";
          } catch (err) {
            feedback.textContent = "同步失败：" + String(err?.message || err);
          } finally {
            e.currentTarget.disabled = false;
          }
        },
        synced ? "" : "primary",
      ),
    );
  }
  if (group?.roomId && onPostBrief) {
    hudActions.append(
      btn("发 0-Token 战报", async (e) => {
        e.currentTarget.disabled = true;
        feedback.textContent = "正在发送去 @ 精简战报…";
        try {
          const res = await onPostBrief(group.roomId);
          feedback.textContent = `已发去 @ 战报至群时间线${res?.seq ? ` (#${res.seq})` : ""}，0 Token 不误唤醒成员。`;
        } catch (err) {
          feedback.textContent = "发送战报失败：" + String(err?.message || err);
        } finally {
          e.currentTarget.disabled = false;
        }
      }),
    );
  }

  const hud = el(
    "div",
    { class: "ws-hud" },
    el(
      "div",
      { class: "ws-hud-left" },
      el("h3", {}, "2.5D 群体协同实时工坊"),
      group
        ? el(
            "span",
            { class: "pill ws-pill-leader" },
            group.mode === "leader"
              ? `★ 领队模式 · ${group.leaderDisplayName || "领队"}${group.leaderMuted ? "（静音）" : ""}`
              : `群聊 · ${group.roomTitle || group.roomId.slice(0, 8)}`,
          )
        : el("span", { class: "pill" }, "经典迭代模式"),
      group?.relayPaused && el("span", { class: "pill ws-pill-danger" }, "⏸ 群接力已暂停"),
      el("span", { class: "pill ws-pill-run" }, `运行 ${runningCount}`),
      waitingCount > 0 && el("span", { class: "pill ws-pill-wait" }, `等审批 ${waitingCount}`),
      errorCount > 0 && el("span", { class: "pill ws-pill-danger" }, `异常 ${errorCount}`),
      doneCount > 0 && el("span", { class: "pill" }, `已交付 ${doneCount}`),
    ),
    hudActions,
  );

  function renderStageAndInspector() {
    const svg = svgEl("svg", {
      viewBox: "0 0 960 440",
      class: "ws-svg",
      role: "img",
      "aria-label": "2.5D 群体协同工作流态势图",
    });

    // Defs: gradients, glow filters, arrowheads
    const defs = svgEl("defs", {}, [
      svgEl("marker", { id: "ws-arrow", viewBox: "0 0 10 10", refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: "auto-start-reverse" }, [
        svgEl("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: "currentColor" }),
      ]),
      svgEl("linearGradient", { id: "ws-floor-grad", x1: "0%", y1: "0%", x2: "100%", y2: "100%" }, [
        svgEl("stop", { offset: "0%", "stop-color": "#eef4ef", "stop-opacity": "0.9" }),
        svgEl("stop", { offset: "100%", "stop-color": "#e2ebe6", "stop-opacity": "0.6" }),
      ]),
    ]);
    svg.append(defs);

    // Isometric studio base floor diamond + subtle architectural grid
    const floorGroup = svgEl("g", { class: "ws-floor" }, [
      svgEl("polygon", {
        points: "480,22 930,220 480,418 30,220",
        fill: "url(#ws-floor-grad)",
        stroke: "var(--edge, #cfd6cc)",
        "stroke-width": 1.4,
      }),
    ]);
    // 4 zone labels along the isometric floor
    const zones = [
      { label: "01 指挥台 · 分诊", x: 145, y: 120 },
      { label: "02 规划区 · Story / Task", x: 315, y: 66 },
      { label: "03 构建工坊 · Code / Data", x: 525, y: 66 },
      { label: "04 验证与运维", x: 725, y: 66 },
    ];
    for (const z of zones) {
      floorGroup.append(
        svgEl("text", { x: z.x, y: z.y, "text-anchor": "middle", class: "ws-zone-label" }, [z.label]),
      );
    }
    svg.append(floorGroup);

    // Pipeline edges (animated handoff beams)
    const edgesGroup = svgEl("g", { class: "ws-edges" });
    for (const [fromId, toId] of PIPELINE_EDGES) {
      const a = byId.get(fromId);
      const b = byId.get(toId);
      if (!a || !b) continue;
      const activeFlow =
        (a.state === "done" && ["running", "queued", "waiting"].includes(b.state)) ||
        (a.state === "running" && b.state !== "skipped");
      const blockedFlow = b.state === "blocked" || a.state === "error";
      const cls =
        "ws-edge" +
        (activeFlow ? " is-flowing" : "") +
        (blockedFlow ? " is-blocked" : "") +
        (a.state === "done" && b.state === "done" ? " is-done" : "");
      const mx = (a.cx + b.cx) / 2;
      const my = (a.cy + b.cy) / 2 - (a.cy === b.cy ? 14 : 0);
      edgesGroup.append(
        svgEl("path", {
          d: `M ${a.cx} ${a.cy} Q ${mx} ${my} ${b.cx} ${b.cy}`,
          class: cls,
          fill: "none",
          "marker-end": "url(#ws-arrow)",
        }),
      );
    }

    // Final Human Owner Acceptance Gate pillar on the far right (x=870, y=230)
    const pendingReview = (round?.decisionDesk?.items || []).some((d) => d.kind === "review");
    const allAccepted =
      (round?.goals || []).length > 0 &&
      (round.goals || []).every((gid) => round?.outcomes?.[gid] === "accepted");
    edgesGroup.append(
      svgEl("path", {
        d: "M 725 155 Q 805 185 865 225",
        class: "ws-edge" + (pendingReview ? " is-flowing" : allAccepted ? " is-done" : ""),
        fill: "none",
        "marker-end": "url(#ws-arrow)",
      }),
      svgEl("path", {
        d: "M 725 305 Q 805 275 865 235",
        class: "ws-edge" + (allAccepted ? " is-done" : ""),
        fill: "none",
        "marker-end": "url(#ws-arrow)",
      }),
    );
    svg.append(edgesGroup);

    // Render Owner Acceptance Gate Pillar
    const gateGroup = svgEl("g", { class: "ws-gate-pillar" }, [
      isoPlatform(
        870,
        232,
        46,
        26,
        14,
        allAccepted ? "#d1fae5" : pendingReview ? "#fef3c7" : "#f3f4f6",
        allAccepted ? "#6ee7b7" : pendingReview ? "#fcd34d" : "#d1d5db",
        allAccepted ? "#34d399" : pendingReview ? "#f59e0b" : "#9ca3af",
        allAccepted ? "#059669" : pendingReview ? "#d97706" : "#94a3b8",
      ),
      svgEl("text", { x: 870, y: 229, "text-anchor": "middle", class: "ws-gate-title" }, [
        allAccepted ? "✓ 已签收" : pendingReview ? "待人工" : "Owner",
      ]),
      svgEl("text", { x: 870, y: 243, "text-anchor": "middle", class: "ws-gate-sub" }, [
        allAccepted ? "Goal 通过" : "人工签收门",
      ]),
    ]);
    svg.append(gateGroup);

    // Render all 7 isometric 2.5D Agent Workstations
    for (const st of stations) {
      const isSelected = st.id === selectedId;
      const g = svgEl("g", {
        class: `ws-station is-${st.state}${isSelected ? " is-selected" : ""}`,
        role: "button",
        tabindex: "0",
        "aria-label": `${st.label} · ${st.statusText}`,
        "data-station-id": st.id,
      });

      // State-colored glow ring beneath desk when running/waiting/error
      if (["running", "waiting", "error"].includes(st.state)) {
        g.append(
          svgEl("ellipse", {
            cx: st.cx,
            cy: st.cy + 14,
            rx: 68,
            ry: 34,
            class: `ws-pulse-ring is-${st.state}`,
          }),
        );
      }

      // 2.5D Isometric Desk Slab
      const topFill =
        st.state === "running"
          ? "#ecfdf5"
          : st.state === "waiting"
            ? "#fffbeb"
            : st.state === "error"
              ? "#fef2f2"
              : st.state === "done"
                ? "#f0fdf4"
                : st.state === "skipped" || st.state === "muted"
                  ? "#f3f4f6"
                  : "#ffffff";
      const leftFill = isSelected ? "#cbd5e1" : "#dbe3dc";
      const rightFill = isSelected ? "#94a3b8" : "#c4cfc7";
      const stroke = isSelected
        ? "#1f2937"
        : st.state === "running"
          ? "#10b981"
          : st.state === "waiting"
            ? "#f59e0b"
            : st.state === "error"
              ? "#ef4444"
              : "#94a3b8";

      g.append(isoPlatform(st.cx, st.cy + 8, 58, 30, 14, topFill, leftFill, rightFill, stroke));

      // 2.5D Monitor screen rising off the desk
      const monX = st.cx + 10;
      const monY = st.cy - 22;
      const screenFill =
        st.state === "running"
          ? "#065f46"
          : st.state === "waiting"
            ? "#92400e"
            : st.state === "error"
              ? "#991b1b"
              : st.state === "done"
                ? "#14532d"
                : "#334155";
      g.append(
        svgEl("polygon", {
          points: `${monX - 18},${monY + 6} ${monX + 22},${monY - 12} ${monX + 22},${monY + 10} ${monX - 18},${monY + 26}`,
          fill: screenFill,
          stroke: "#1e293b",
          "stroke-width": 1.3,
        }),
      );
      // Animated activity bars on the isometric monitor when working
      if (st.state === "running") {
        g.append(
          svgEl("line", { x1: monX - 11, y1: monY + 8, x2: monX + 12, y2: monY - 2, stroke: "#34d399", "stroke-width": 2.4, class: "ws-code-line" }),
          svgEl("line", { x1: monX - 11, y1: monY + 15, x2: monX + 6, y2: monY + 7, stroke: "#a7f3d0", "stroke-width": 2, class: "ws-code-line" }),
        );
      }

      // Agent Avatar Badge (left side of desk) with 6-color CodexHost accent + Leader crown
      g.append(
        svgEl("circle", {
          cx: st.cx - 24,
          cy: st.cy - 8,
          r: 16,
          fill: st.accentHex,
          stroke: "#fff",
          "stroke-width": 2.2,
        }),
        svgEl("text", { x: st.cx - 24, y: st.cy - 3, "text-anchor": "middle", class: "ws-avatar-text" }, [
          st.short.slice(0, 2),
        ]),
      );
      if (st.isLeader) {
        g.append(
          svgEl("text", { x: st.cx - 24, y: st.cy - 28, "text-anchor": "middle", class: "ws-leader-crown" }, ["★"]),
        );
      }

      // Role name + live status pill beneath desk
      g.append(
        svgEl("text", { x: st.cx, y: st.cy + 50, "text-anchor": "middle", class: "ws-station-name" }, [
          `${st.label} · ${st.statusText}`,
        ]),
      );

      // Floating skill / worktree tag pill
      const tagText = st.activeSkills.length
        ? st.activeSkills[0]
        : st.worktree
          ? "worktree"
          : st.harness;
      if (tagText) {
        g.append(
          svgEl("rect", {
            x: st.cx - 38,
            y: st.cy + 56,
            width: 76,
            height: 16,
            rx: 8,
            class: "ws-skill-tag-bg" + (st.activeSkills.length ? " is-active" : ""),
          }),
          svgEl("text", { x: st.cx, y: st.cy + 67, "text-anchor": "middle", class: "ws-skill-tag-text" }, [
            tagText.slice(0, 12),
          ]),
        );
      }

      // Floating speech bubble when working/waiting/error
      if (st.bubble && ["running", "waiting", "error", "blocked"].includes(st.state)) {
        const bw = Math.min(168, Math.max(88, st.bubble.length * 7 + 22));
        g.append(
          svgEl("g", { class: `ws-bubble is-${st.state}` }, [
            svgEl("rect", {
              x: st.cx - bw / 2,
              y: st.cy - 60,
              width: bw,
              height: 22,
              rx: 7,
              class: "ws-bubble-rect",
            }),
            svgEl("text", { x: st.cx, y: st.cy - 45, "text-anchor": "middle", class: "ws-bubble-text" }, [
              st.bubble.slice(0, 18) + (st.bubble.length > 18 ? "…" : ""),
            ]),
          ]),
        );
      }

      const selectStation = () => {
        selectedId = st.id;
        renderStageAndInspector();
      };
      g.addEventListener("click", selectStation);
      g.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectStation();
        }
      });
      svg.append(g);
    }

    // Selected Agent Live Inspector Panel
    const sel = byId.get(selectedId) || stations[0];
    const inspector = el(
      "aside",
      { class: "ws-inspector", "aria-label": "当前选中岗位实时详情" },
      el(
        "div",
        { class: "round-heading" },
        el("span", { class: "sd-role-dot", style: "background:" + sel.accentHex }),
        el("strong", {}, sel.label),
        el("span", { class: `pill ws-state-${sel.state}` }, sel.statusText),
        sel.isLeader && el("span", { class: "pill ws-pill-leader" }, "★ 领队"),
        sel.worktree && el("span", { class: "pill" }, "Worktree"),
      ),
      el(
        "p",
        { class: "muted" },
        `区位：${sel.zone} · Harness：${sel.harness}${sel.hostRole ? ` · Role：${sel.hostRole}` : ""}${sel.member ? ` · 群成员：${sel.member.displayName}` : ""}`,
      ),
      sel.activeJob
        ? el(
            "div",
            { class: "callout" },
            el("strong", {}, sel.activeJob.title || sel.activeJob.task || sel.activeJob.kind),
            sel.activeJob.summary && el("p", {}, sel.activeJob.summary),
            sel.activeJob.error && el("p", { class: "error" }, sel.activeJob.error),
            sel.activeJob.waitingFor && el("p", {}, "等待人工：" + sel.activeJob.waitingFor),
          )
        : el("p", { class: "muted" }, sel.bubble || "该岗位当前暂无运行中任务。"),
      sel.latestNote &&
        el(
          "p",
          { class: "muted" },
          `过程备注（非正式验收）：${sel.latestNote.note}${sel.latestNote.needsHuman ? " [需人类拍板]" : ""}`,
        ),
      el(
        "div",
        { class: "ws-inspector-skills" },
        el("small", { class: "muted" }, "关联 Skills："),
        ...(sel.activeSkills.length
          ? sel.activeSkills.map((sk) => el("span", { class: "sd-tier is-dispatched" }, sk))
          : sel.equippedSkills.length
            ? sel.equippedSkills.slice(0, 5).map((sk) => el("span", { class: "sd-tier is-equipped" }, sk))
            : [el("span", { class: "muted" }, "无")]),
      ),
      sel.assignedCards.length > 0 &&
        el(
          "div",
          { class: "ws-inspector-cards" },
          el("small", { class: "muted" }, "名下任务："),
          ...sel.assignedCards.slice(0, 4).map((c) =>
            onOpenCard
              ? btn(`${c.id} · ${c.title.slice(0, 16)}`, () => onOpenCard(c.id), "textbtn")
              : el("span", { class: "pill" }, c.id),
          ),
        ),
      el(
        "div",
        { class: "round-actions" },
        sel.threadId &&
          btn("跳转成员原生 Thread ↗", () => openThreadSafe(api, sel.threadId), "primary"),
        group?.roomId &&
          onFollowUp &&
          btn("直发 @跟进", async (e) => {
            e.currentTarget.disabled = true;
            try {
              const res = await onFollowUp({
                roomId: group.roomId,
                targetMemberId: sel.member?.memberId || "",
                targetMode: sel.isLeader ? "leader" : "",
                taskId: sel.activeJob?.task || sel.assignedCards[0]?.id || "",
                taskTitle: sel.activeJob?.title || sel.assignedCards[0]?.title || "",
              });
              feedback.textContent = res?.targetName
                ? `已向 ${res.targetName} 发送 @跟进${res.seq ? ` (#${res.seq})` : ""}。`
                : "已向群聊发送跟进消息。";
            } catch (err) {
              feedback.textContent = "跟进发送失败：" + String(err?.message || err);
            } finally {
              e.currentTarget.disabled = false;
            }
          }),
      ),
    );

    stageSlot.replaceChildren(el("div", { class: "ws-canvas-wrap" }, svg), inspector);
  }

  renderStageAndInspector();
  root.append(hud, stageSlot, feedback);
  return root;
}
