// Skill Duck-inspired interactive Skill Matrix & honest ANS live usage radar (zero deps).
import { el, btn, dialog } from "../shared/ui.mjs";

const ROLE_ACCENT = {
  stone: "#78716c",
  rose: "#e11d48",
  mist: "#64748b",
  sage: "#10b981",
  amber: "#d97706",
  aqua: "#0ea5e9",
};

const HARNESS_GLYPH = {
  codex: "CX",
  "claude-code": "CC",
  grok: "GK",
  opencode: "OC",
  antigravity: "AG",
  "cursor-cli": "CU",
  pi: "PI",
  workbuddy: "WB",
  copilot: "CP",
};

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

function harnessBadge(h) {
  if (typeof h?.icon === "string" && h.icon.startsWith("data:")) {
    return el("img", { src: h.icon, alt: "", class: "sd-hicon-img", width: 16, height: 16 });
  }
  return el(
    "span",
    { class: "sd-hicon-glyph", "aria-hidden": "true" },
    HARNESS_GLYPH[h?.id] || String(h?.name || "?").slice(0, 2).toUpperCase(),
  );
}

function roleDot(color) {
  return el("span", {
    class: "sd-role-dot",
    style: "background:" + (ROLE_ACCENT[color] || "#387451"),
    "aria-hidden": "true",
  });
}

function tierBadge(sk) {
  if (sk.observedCount > 0) {
    return el("span", { class: "sd-tier is-observed" }, `Hook 命中 ×${sk.observedCount}`);
  }
  if (sk.dispatchedCount > 0) {
    return el("span", { class: "sd-tier is-dispatched" }, `本轮派工 ×${sk.dispatchedCount}`);
  }
  if (sk.inProject) {
    return el("span", { class: "sd-tier is-equipped" }, "项目装配");
  }
  return el("span", { class: "sd-tier is-global" }, "本机全局");
}

function openSkillDetailDrawer(shell, data, sk) {
  const { content } = dialog(shell, sk.name || sk.id, true);
  const roleById = new Map((data.roles || []).map((r) => [r.id, r]));

  content.append(
    el(
      "div",
      { class: "sd-drawer-head" },
      el("div", { class: "chips" }, tierBadge(sk), sk.diverged && el("span", { class: "sd-tier is-diverged" }, `${sk.versions.length} 个版本不一致`), sk.path && el("code", {}, sk.path)),
      sk.description && el("p", { class: "sd-drawer-desc" }, sk.description),
      el(
        "p",
        { class: "muted" },
        `${sk.lines || 0} 行 · ${formatBytes(sk.bytes)} · 装配岗位 ${sk.equippedRoles?.length || 0} 个 · 本轮派工 ${sk.dispatchedCount || 0} 次 · Hook 真实命中 ${sk.observedCount || 0} 次`,
      ),
    ),
  );

  // Version mismatch callout (Skill Duck style)
  if (sk.diverged && sk.versions?.length > 1) {
    content.append(
      el(
        "section",
        { class: "sd-version-box" },
        el("h3", {}, "版本不一致（项目副本与本机 Harness 目录存在差异）"),
        el(
          "ul",
          { class: "sd-version-list" },
          sk.versions.map((v) =>
            el(
              "li",
              {},
              el("strong", {}, `版本 ${v.versionLabel}`),
              " · ",
              el("code", {}, v.fingerprint),
              " · ",
              (v.sources || []).join("、"),
              v.mtime && el("small", { class: "muted" }, " · " + v.mtime.slice(0, 10)),
            ),
          ),
        ),
      ),
    );
  }

  // Live iteration usage section (honestly separating Hook vs Dispatch vs Self-report)
  const usageBox = el("section", { class: "round-box" }, el("h3", {}, "本轮使用轨迹"));
  if (sk.observedCount > 0) {
    usageBox.append(
      el(
        "p",
        {},
        el("strong", {}, `真实 Hook 观测命中 ${sk.observedCount} 次`),
        sk.observedProviders?.length ? `（来源：${sk.observedProviders.join("、")}）` : "",
        sk.observedLastAt ? ` · 最近 ${sk.observedLastAt.slice(0, 19).replace("T", " ")}` : "",
      ),
    );
  }
  if (sk.dispatches?.length) {
    usageBox.append(
      el(
        "ul",
        { class: "sd-usage-list" },
        sk.dispatches.map((hit) =>
          el(
            "li",
            {},
            el("span", { class: "pill" }, hit.source === "self_report" ? "过程上报" : "派工下发"),
            " ",
            el("strong", {}, roleById.get(hit.role)?.label || hit.role || hit.actor || "岗位"),
            " · ",
            hit.task ? `${hit.task} · ` : "",
            hit.title,
            hit.status && el("small", { class: "muted" }, ` (${hit.status})`),
          ),
        ),
      ),
    );
  } else if (!sk.observedCount) {
    usageBox.append(
      el(
        "p",
        { class: "muted" },
        data.observability?.enabled
          ? "本轮暂未观测到派工或 Hook 命中记录。"
          : "本轮尚未派工触发；且项目尚未开启 V1.3 Hook 观测（未观测不代表未使用）。",
      ),
    );
  }
  usageBox.append(el("p", { class: "muted" }, data.observability?.disclaimer || ""));
  content.append(usageBox);

  // Role coverage list
  const roleBox = el("section", { class: "round-box" }, el("h3", {}, "ANS 岗位装配"));
  roleBox.append(
    el(
      "ul",
      { class: "sd-cov-list" },
      (data.roles || []).map((role) => {
        const st = sk.roleState?.[role.id] || { kind: "none" };
        const label =
          st.kind === "observed"
            ? "Hook 真实命中"
            : st.kind === "dispatched"
              ? `本轮已派工 (${st.dispatchedCount})`
              : st.kind === "explicit"
                ? "岗位契约显式装配"
                : st.kind === "implicit"
                  ? "工作流提示词引用"
                  : "未装配";
        return el(
          "li",
          { class: st.kind === "none" ? "is-dim" : "is-lit" },
          el("span", { class: "sd-cov-name" }, roleDot(role.accentColor), role.label),
          el("span", { class: "muted" }, label),
        );
      }),
    ),
  );
  content.append(roleBox);

  // Harness coverage list
  if ((data.harnesses || []).length) {
    const hBox = el("section", { class: "round-box" }, el("h3", {}, "本机 Harness 可用状态"));
    hBox.append(
      el(
        "ul",
        { class: "sd-cov-list" },
        data.harnesses.map((h) => {
          const st = sk.harnessState?.[h.id] || { kind: "none" };
          const label =
            st.kind === "own"
              ? st.diverged
                ? "可用 · 独立副本（与项目版本不一致）"
                : "可用 · 独立副本"
              : st.kind === "inherited"
                ? `可用 · 继承自 ${st.from === "agents" ? "通用目录" : st.from}`
                : "全局未安装（通过项目 .ai/skills 读取）";
          return el(
            "li",
            { class: st.kind === "none" ? "is-dim" : "is-lit" },
            el("span", { class: "sd-cov-name" }, harnessBadge(h), h.name),
            el("span", { class: "muted" }, label),
          );
        }),
      ),
    );
    content.append(hBox);
  }

  if (sk.body) {
    content.append(
      el(
        "details",
        { class: "file", open: true },
        el("summary", {}, "SKILL.md 正文"),
        el("pre", { class: "harness-doc" }, sk.body),
      ),
    );
  }
}

/**
 * Mount the full Skill Duck-style Skill Matrix inside a container (used in Harness Studio -> Skills tab
 * and standalone modal).
 */
export function renderSkillMatrix({
  shell,
  data,
  onReload,
  initialIncludeGlobal = false,
}) {
  const wrap = el("div", { class: "sd-wrap" });
  const state = {
    axis: "roles", // "roles" | "harnesses"
    query: "",
    focusCol: "",
    location: "",
    filter: "all", // all | active | observed | diverged | unequipped
    placesOpen: false,
    includeGlobal: initialIncludeGlobal,
  };

  function draw() {
    if (!data) {
      wrap.replaceChildren(el("p", { class: "muted" }, "正在扫描项目与本机 Skills…"));
      return;
    }
    const cols = state.axis === "roles" ? data.roles || [] : data.harnesses || [];
    const q = state.query.trim().toLowerCase();

    let rows = (data.skills || []).filter((sk) => {
      if (!state.includeGlobal && !sk.inProject && sk.observedCount === 0 && sk.dispatchedCount === 0) {
        return false;
      }
      if (state.filter === "active" && sk.observedCount === 0 && sk.dispatchedCount === 0) return false;
      if (state.filter === "observed" && sk.observedCount === 0) return false;
      if (state.filter === "diverged" && !sk.diverged) return false;
      if (state.filter === "unequipped" && (sk.equippedRoles?.length || 0) > 0) return false;
      if (state.location === "project" && !sk.inProject) return false;
      if (state.location && state.location !== "project") {
        const hit = Object.values(sk.harnessState || {}).some(
          (st) => st.kind !== "none" && st.from === state.location,
        );
        if (!hit) return false;
      }
      if (state.focusCol) {
        if (state.axis === "roles") {
          if ((sk.roleState?.[state.focusCol]?.kind || "none") === "none") return false;
        } else {
          if ((sk.harnessState?.[state.focusCol]?.kind || "none") === "none") return false;
        }
      }
      if (q) {
        const hay = `${sk.id} ${sk.name} ${sk.description} ${(sk.equippedRoles || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Sort active (observed -> dispatched -> project -> global) first
    const rank = (s) => (s.observedCount > 0 ? 0 : s.dispatchedCount > 0 ? 1 : s.inProject ? 2 : 3);
    rows = [...rows].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));

    const searchInput = el("input", {
      type: "search",
      class: "sd-search-input",
      placeholder: "搜索 Skill / 岗位…",
      value: state.query,
      "aria-label": "搜索 Skill",
      oninput: (e) => {
        state.query = e.target.value;
        draw();
        const next = wrap.querySelector(".sd-search-input");
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      },
    });

    const head = el(
      "div",
      { class: "sd-head" },
      el(
        "div",
        { class: "sd-titles" },
        el("h3", {}, "Skill 装配与使用矩阵"),
        el(
          "p",
          { class: "muted" },
          `${data.counts?.inProject || 0} 个项目 Skill · ${(data.roles || []).length} 个岗位 · 本轮已用 ${data.counts?.activeInRound || 0} 个（派工 ${data.counts?.dispatched || 0} · Hook 命中 ${data.counts?.observed || 0}）`,
        ),
      ),
      el(
        "div",
        { class: "sd-head-controls" },
        searchInput,
        el(
          "div",
          { class: "segment" },
          btn("按岗位", () => { state.axis = "roles"; state.focusCol = ""; draw(); }, state.axis === "roles" ? "selected" : ""),
          btn("按 Harness", () => { state.axis = "harnesses"; state.focusCol = ""; draw(); }, state.axis === "harnesses" ? "selected" : ""),
        ),
        btn(
          state.includeGlobal ? "仅项目 Skills" : "+ 显示本机全局",
          () => {
            state.includeGlobal = !state.includeGlobal;
            if (onReload) onReload({ includeGlobal: state.includeGlobal });
            else draw();
          },
          state.includeGlobal ? "selected" : "",
        ),
      ),
    );

    // Skill Duck style top focus chips (Roles or Harnesses with live counts)
    const chipsRow = el(
      "nav",
      { class: "sd-chips", "aria-label": state.axis === "roles" ? "按岗位筛选" : "按 Harness 筛选" },
      btn(
        `全部 ${data.counts?.total || 0}`,
        () => { state.focusCol = ""; draw(); },
        !state.focusCol ? "sd-chip is-on" : "sd-chip",
      ),
      ...cols.map((col) => {
        const count = state.axis === "roles" ? col.skillCount : col.availableCount;
        const used = state.axis === "roles" ? col.usedCount : 0;
        const active = state.focusCol === col.id;
        return el(
          "button",
          {
            type: "button",
            class: active ? "sd-chip is-on" : "sd-chip",
            onclick: () => {
              state.focusCol = active ? "" : col.id;
              draw();
            },
          },
          state.axis === "roles" ? roleDot(col.accentColor) : harnessBadge(col),
          el("span", {}, col.label || col.name),
          el("small", { class: "sd-chip-count" }, used > 0 ? `${used}/${count}` : String(count || 0)),
        );
      }),
    );

    // Collapsible Locations bar (Skill Duck style)
    const locations = data.locations || [];
    const locSection = el(
      "div",
      { class: "sd-places" },
      btn(
        (state.placesOpen ? "▾ " : "▸ ") + `存放位置 (${locations.length})`,
        () => { state.placesOpen = !state.placesOpen; draw(); },
        "textbtn sd-places-toggle",
      ),
      state.placesOpen &&
        el(
          "div",
          { class: "sd-places-row" },
          ...locations.map((loc) =>
            btn(
              `${loc.name} · ${loc.count}`,
              () => {
                state.location = state.location === loc.id ? "" : loc.id;
                draw();
              },
              state.location === loc.id ? "sd-chip is-on" : "sd-chip",
            ),
          ),
        ),
    );

    // Quick status filters + legend
    const filterBar = el(
      "div",
      { class: "sd-bar" },
      el(
        "div",
        { class: "chips" },
        [
          ["all", `全部 ${data.counts?.total || 0}`],
          ["active", `本轮已用 ${data.counts?.activeInRound || 0}`],
          ["observed", `Hook 命中 ${data.counts?.observed || 0}`],
          ["diverged", `版本不一致 ${data.counts?.diverged || 0}`],
          ["unequipped", "未装配岗位"],
        ].map(([id, label]) =>
          btn(label, () => { state.filter = id; draw(); }, state.filter === id ? "selected" : ""),
        ),
      ),
      el(
        "div",
        { class: "sd-legend" },
        el("span", {}, el("i", { class: "sd-dot is-obs" }), "Hook 命中"),
        el("span", {}, el("i", { class: "sd-dot is-disp" }), "本轮派工"),
        el("span", {}, el("i", { class: "sd-dot is-lit" }), "已装配/可用"),
        el("span", {}, el("i", { class: "sd-dot is-div" }), "版本不一致"),
      ),
    );

    // Matrix Table
    const tableHead = el(
      "div",
      { class: "sd-row sd-thead" },
      el("div", { class: "sd-skill-col" }, "Skill（点击查看详情与使用轨迹）"),
      el(
        "div",
        { class: "sd-cells" },
        cols.map((col) =>
          el(
            "button",
            {
              type: "button",
              class: state.focusCol === col.id ? "sd-colhead is-focus" : "sd-colhead",
              title: col.label || col.name,
              onclick: () => {
                state.focusCol = state.focusCol === col.id ? "" : col.id;
                draw();
              },
            },
            state.axis === "roles" ? roleDot(col.accentColor) : harnessBadge(col),
            el("span", {}, (col.label || col.name).slice(0, 4)),
          ),
        ),
      ),
    );

    const tableRows = rows.length
      ? rows.map((sk) =>
          el(
            "div",
            { class: "sd-row", "data-skill-id": sk.id },
            el(
              "button",
              {
                type: "button",
                class: "sd-skill-col sd-skill-btn",
                onclick: () => openSkillDetailDrawer(shell, data, sk),
              },
              el(
                "div",
                { class: "sd-skill-title" },
                el("strong", {}, sk.id),
                tierBadge(sk),
                sk.diverged && el("span", { class: "sd-tier is-diverged" }, "版本差异"),
              ),
              el("div", { class: "sd-skill-desc" }, sk.description || sk.path || "—"),
            ),
            el(
              "div",
              { class: "sd-cells" },
              cols.map((col) => {
                if (state.axis === "roles") {
                  const st = sk.roleState?.[col.id] || { kind: "none" };
                  const lit = st.kind !== "none";
                  const cls =
                    "sd-cell" +
                    (lit ? " is-lit" : " is-off") +
                    (st.kind === "observed" ? " is-observed" : "") +
                    (st.kind === "dispatched" ? " is-dispatched" : "") +
                    (state.focusCol === col.id ? " is-focus" : "");
                  return el(
                    "button",
                    {
                      type: "button",
                      class: cls,
                      title: `${col.label} · ${sk.id}：${st.kind}`,
                      onclick: () => openSkillDetailDrawer(shell, data, sk),
                    },
                    roleDot(col.accentColor),
                    st.kind === "observed" && el("i", { class: "sd-cell-pip is-obs" }),
                    st.kind === "dispatched" && el("i", { class: "sd-cell-pip is-disp" }),
                    st.explicit && st.kind === "explicit" && el("i", { class: "sd-cell-pip is-own" }),
                  );
                }
                const st = sk.harnessState?.[col.id] || { kind: "none" };
                const lit = st.kind === "own" || st.kind === "inherited";
                const cls =
                  "sd-cell" +
                  (lit ? " is-lit" : " is-off") +
                  (st.diverged ? " is-diverged" : "") +
                  (state.focusCol === col.id ? " is-focus" : "");
                return el(
                  "button",
                  {
                    type: "button",
                    class: cls,
                    title: `${col.name} · ${sk.id}：${st.kind}${st.diverged ? "（与项目版本不一致）" : ""}`,
                    onclick: () => openSkillDetailDrawer(shell, data, sk),
                  },
                  harnessBadge(col),
                  st.kind === "own" && !st.diverged && el("i", { class: "sd-cell-pip is-own" }),
                  st.diverged && el("i", { class: "sd-cell-pip is-div" }),
                );
              }),
            ),
          ),
        )
      : [el("p", { class: "empty sd-empty" }, "没有匹配的 Skill，试试清空搜索或切换筛选条件。")];

    const disclaimer = el(
      "p",
      { class: "muted sd-disclaimer" },
      data.observability?.disclaimer || "",
    );

    wrap.replaceChildren(
      head,
      chipsRow,
      locSection,
      filterBar,
      el("div", { class: "sd-table" }, tableHead, ...tableRows),
      disclaimer,
    );
  }

  draw();
  return wrap;
}

/** Compact live Skill strip embedded in 「执行与交接」and sidebars to show which skills ran this round. */
export function renderCompactSkillStrip(shell, skillsData, onOpenFullMatrix) {
  if (!skillsData) return null;
  const active = (skillsData.skills || []).filter(
    (s) => s.observedCount > 0 || s.dispatchedCount > 0,
  );
  const equipped = (skillsData.skills || []).filter((s) => s.inProject);
  const shown = active.length ? active : equipped.slice(0, 8);
  return el(
    "section",
    { class: "round-box sd-compact-card", "data-round-target": "skills" },
    el(
      "div",
      { class: "round-heading" },
      el("h3", {}, "本轮 Skill 使用概览"),
      el(
        "span",
        { class: "pill" },
        `已用 ${skillsData.counts?.activeInRound || 0} / 项目 ${skillsData.counts?.inProject || 0}`,
      ),
      skillsData.counts?.observed > 0 &&
        el("span", { class: "sd-tier is-observed" }, `Hook 实测 ${skillsData.counts.observed}`),
      skillsData.counts?.diverged > 0 &&
        el("span", { class: "sd-tier is-diverged" }, `版本差异 ${skillsData.counts.diverged}`),
      onOpenFullMatrix && btn("打开完整 Skill 矩阵", onOpenFullMatrix, "textbtn"),
    ),
    shown.length
      ? el(
          "div",
          { class: "sd-compact-pills" },
          shown.map((sk) =>
            el(
              "button",
              {
                type: "button",
                class:
                  "sd-compact-pill" +
                  (sk.observedCount > 0
                    ? " is-observed"
                    : sk.dispatchedCount > 0
                      ? " is-dispatched"
                      : ""),
                title: sk.description || sk.id,
                onclick: () => openSkillDetailDrawer(shell, skillsData, sk),
              },
              el("strong", {}, sk.id),
              sk.observedCount > 0
                ? el("small", {}, `Hook ×${sk.observedCount}`)
                : sk.dispatchedCount > 0
                  ? el("small", {}, `派工 ×${sk.dispatchedCount}`)
                  : el("small", {}, `${sk.equippedRoles?.length || 0} 岗位`),
            ),
          ),
        )
      : el("p", { class: "muted" }, "当前项目尚未发现 .ai/skills/*/SKILL.md。"),
    el("p", { class: "muted sd-disclaimer" }, skillsData.observability?.disclaimer || ""),
  );
}
