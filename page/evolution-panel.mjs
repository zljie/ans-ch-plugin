// Decision lineage, role-scoped learning, iteration ROI metrics & cross-project ANS evolution UI.
import { el, btn, dialog, errorLine } from "../shared/ui.mjs";

const ROLE_OPTIONS = [
  ["all", "全部岗位"],
  ["director", "迭代导演"],
  ["product_agent", "产品"],
  ["architect_agent", "架构"],
  ["developer_agent", "开发"],
  ["database_agent", "DBA"],
  ["test_agent", "测试"],
  ["ops_agent", "运维"],
  ["cross_role", "跨岗位通用"],
];

const TARGET_OPTIONS = [
  ["none", "仅项目内保留"],
  ["role_playbook", "角色经验卡 (Role Playbook)"],
  ["skill", "Skill 方法论补丁"],
  ["policy", "分诊与协作护栏 (policy.json)"],
  ["check_script", "自动化检查脚本 (0-Token 门禁)"],
];

const OUTCOME_LABELS = {
  validated: "已验证",
  rework_needed: "触发返工",
  carried: "已结转",
  pending: "待结果回填",
};

const STATUS_LABELS = {
  candidate: "candidate 候选",
  validated: "validated 已验证",
  deprecated: "deprecated 已废弃",
};

function fmtNum(n) {
  return Number(n || 0).toLocaleString("zh-CN");
}

async function copyClip(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback */ }
  return false;
}

export function renderEvolutionPanel({
  shell,
  invoke,
  projectDir = "",
  data = null,
  onReload = () => {},
}) {
  const root = el("div", { class: "harness-stack evo-panel" });
  const feedback = el("p", { role: "status", class: "muted" });
  let roleFilter = "all";

  if (!data) {
    root.append(
      el(
        "section",
        { class: "round-box" },
        el("p", { class: "muted" }, "正在读取决策谱系、角色经验与跨项目组织进化数据…"),
      ),
    );
    return root;
  }

  function openNewLessonDialog(prefill = {}) {
    const { d, content } = dialog(shell, prefill.title ? "确认沉淀角色经验" : "新增角色项目经验");
    const titleInp = el("input", { value: prefill.title || "", required: true, maxlength: 120 });
    const roleSel = el(
      "select",
      { "aria-label": "归属岗位" },
      ROLE_OPTIONS.filter(([id]) => id !== "all").map(([id, label]) =>
        el("option", { value: id, selected: (prefill.role || "developer_agent") === id }, label),
      ),
    );
    const catSel = el(
      "select",
      { "aria-label": "经验类型" },
      el("option", { value: "pitfall", selected: (prefill.category || "pitfall") === "pitfall" }, "pitfall · 避坑教训"),
      el("option", { value: "pattern", selected: prefill.category === "pattern" }, "pattern · 可复用模式"),
    );
    const targetSel = el(
      "select",
      { "aria-label": "潜在进化靶点" },
      TARGET_OPTIONS.map(([id, label]) =>
        el("option", { value: id, selected: (prefill.evolutionTarget || "role_playbook") === id }, label),
      ),
    );
    const sigInp = el("input", {
      value: Array.isArray(prefill.signals) ? prefill.signals.join(", ") : "",
      placeholder: "例如：business_rule, api_contract, bugfix",
    });
    const whenInp = el("textarea", {
      rows: 2,
      required: true,
      placeholder: "写清泛化后的适用场景形态（applies_when），避免绑定单项目专有名词",
    });
    whenInp.value = prefill.appliesWhen || "";
    const methodInp = el("textarea", { rows: 3, placeholder: "根因与可复用方法" });
    methodInp.value = prefill.method || "";
    const prevInp = el("textarea", { rows: 2, placeholder: "下次如何预防与验证" });
    prevInp.value = prefill.prevention || "";
    const obsInp = el("textarea", { rows: 2, placeholder: "本轮真实观察与证据路径" });
    obsInp.value = prefill.observation || "";
    const errBox = el("div", {});
    const submitBtn = el("button", { type: "submit", class: "primary" }, "写入 wiki/learning/LRN-*.md（candidate）");

    const form = el(
      "form",
      { class: "decision-form" },
      el("label", {}, "经验标题", titleInp),
      el("div", { class: "pair" }, el("label", {}, "归属岗位", roleSel), el("label", {}, "类型", catSel)),
      el("div", { class: "pair" }, el("label", {}, "潜在进化靶点", targetSel), el("label", {}, "触发信号 (signals)", sigInp)),
      el("label", {}, "适用条件 (applies_when) *", whenInp),
      el("label", {}, "根因 / 可复用方法", methodInp),
      el("label", {}, "预防与验证要点", prevInp),
      el("label", {}, "来源观察与证据", obsInp),
      el("small", { class: "muted" }, "按 ANS 治理策略，新经验默认以 status: candidate、reuse_benefit_status: unmeasured 落盘，绝不虚报提效。"),
      el("footer", {}, submitBtn),
      errBox,
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      submitBtn.disabled = true;
      errBox.replaceChildren();
      try {
        await invoke("evolutionSaveLesson", {
          projectDir: data.projectDir || projectDir,
          title: titleInp.value.trim(),
          role: roleSel.value,
          category: catSel.value,
          evolutionTarget: targetSel.value,
          signals: sigInp.value.split(/[,，\s]+/).filter(Boolean),
          decisionRefs: prefill.decisionRefs || [],
          evidence: prefill.evidence || [],
          appliesWhen: whenInp.value.trim(),
          method: methodInp.value.trim(),
          prevention: prevInp.value.trim(),
          observation: obsInp.value.trim(),
        });
        d.close();
        await onReload();
      } catch (err) {
        errBox.replaceChildren(errorLine(err));
        submitBtn.disabled = false;
      }
    };
    content.append(form);
  }

  function openProposalDialog(candidate) {
    const { d, content } = dialog(shell, `ANS 上游进化提案 · ${candidate.clusterId}`);
    let stance = "balanced";
    const preview = el("pre", { class: "harness-doc" }, "正在生成脱敏进化提案…");
    const statusLine = el("p", { class: "muted" });

    async function loadDraft(nextStance) {
      stance = nextStance;
      preview.textContent = "正在生成脱敏提案…";
      try {
        const res = await invoke("evolutionDraftProposal", {
          projectDir: data.projectDir || projectDir,
          clusterId: candidate.clusterId,
          stance,
        });
        preview.textContent = res.markdown || "";
        statusLine.textContent = res.desensitized
          ? `脱敏校验通过 · 建议靶点：${res.targetHint}`
          : `⚠ 存在待脱敏项：${(res.desensitizationIssues || []).map((i) => i.label).join("、")}`;
      } catch (err) {
        preview.textContent = String(err?.message || err);
      }
    }

    const stanceBar = el(
      "div",
      { class: "chips" },
      [
        ["conservative", "保守（先做角色经验卡）"],
        ["balanced", "均衡（小步 PR + 隔离自检）"],
        ["aggressive", "积极（合入 Skill / 0-Token 检查）"],
      ].map(([id, label]) => btn(label, () => loadDraft(id), "textbtn")),
    );
    const copyBtn = btn(
      "复制提案 Markdown",
      async () => {
        const ok = await copyClip(preview.textContent || "");
        statusLine.textContent = ok ? "已复制 ANS 进化提案 Markdown，可人工审阅后合入 AI-Native-Scrum 分支。" : "复制失败，请手动选中复制。";
      },
      "primary",
    );
    content.append(
      el("p", { class: "muted" }, "治理边界：upstream_auto_apply = false，工作台只生成脱敏提案供人工审阅，绝不静默改写上游 ANS 规则。"),
      stanceBar,
      statusLine,
      preview,
      el("footer", {}, copyBtn),
    );
    void loadDraft("balanced");
  }

  function draw() {
    const m = data.metrics || {};
    const lineage = data.lineage || { decisions: [], questions: [], counts: {} };
    const lessons = data.lessons || [];
    const suggestions = data.retroSuggestions || [];
    const org = data.orgEvolution || { scannedProjects: [], candidates: [] };

    // 1. Iteration Efficiency & Experience ROI Baseline
    const metricsBox = el(
      "section",
      { class: "round-box" },
      el(
        "div",
        { class: "round-heading" },
        el("h3", {}, "迭代效能基线与经验复用度量（面向经济模型提质降本）"),
        el("span", { class: "pill" }, "收益口径：unmeasured · 需跨项目基线对比"),
      ),
      el(
        "div",
        { class: "harness-stage-grid" },
        el("article", { class: "harness-stage-card" }, el("small", { class: "muted" }, "本轮 Token 消耗"), el("h4", {}, fmtNum(m.totalTokens)), el("small", { class: "muted" }, `共 ${m.jobCount || 0} 次运行 · 重试 ${m.retryCount || 0} 次`)),
        el("article", { class: "harness-stage-card" }, el("small", { class: "muted" }, "人工打断 / 首轮回归"), el("h4", {}, `${m.humanQuestionsCount || 0} 问 / ${m.firstPassRegression || "NOT_RUN"}`), el("small", { class: "muted" }, "目标：用前置经验降低打断与返工")),
        el("article", { class: "harness-stage-card" }, el("small", { class: "muted" }, "角色经验沉淀 / 召回"), el("h4", {}, `${m.lessonsTotal || 0} 条（已验证 ${m.lessonsValidated || 0}）`), el("small", { class: "muted" }, `本轮派工召回 ${m.recalledCount || 0} 次 · 有效复用 ${m.reusedHelped || 0}`)),
      ),
    );

    // 2. Project Decision Lineage (DEC-*.md + HUMAN_DECISIONS Q-NNN)
    const syncBtn = btn(
      "同步并回填决策正本 (DEC-*.md)",
      async () => {
        syncBtn.disabled = true;
        feedback.textContent = "正在将本轮拍板与回归结果物化到 wiki/decisions/…";
        try {
          const res = await invoke("evolutionSyncLedger", { projectDir: data.projectDir || projectDir });
          feedback.textContent = `已物化 ${res.materialized?.length || 0} 条决策 ADR，回填 ${res.retrofilled?.length || 0} 条结果，索引：${res.indexRef}`;
          await onReload();
        } catch (err) {
          feedback.replaceChildren(errorLine(err));
          syncBtn.disabled = false;
        }
      },
      "primary",
    );
    const lineageBox = el(
      "section",
      { class: "round-box" },
      el(
        "div",
        { class: "round-heading" },
        el("h3", {}, `项目决策谱系（${lineage.counts?.totalDecisions || 0} 条 ADR · ${lineage.counts?.humanQuestions || 0} 条人工决定）`),
        syncBtn,
      ),
      lineage.decisions?.length
        ? el(
            "div",
            { class: "harness-stack" },
            lineage.decisions.map((d) =>
              el(
                "article",
                { class: "decision-item" },
                el(
                  "div",
                  { class: "round-heading" },
                  el("strong", {}, `${d.id} · ${d.title}`),
                  el(
                    "span",
                    { class: "chips" },
                    d.stanceLabel && el("span", { class: `stance-pill is-${d.stance || "balanced"}` }, d.stanceLabel),
                    el("span", { class: "pill" }, OUTCOME_LABELS[d.outcomeStatus] || d.outcomeStatus),
                  ),
                ),
                d.summary && el("p", { class: "muted" }, d.summary),
                d.outcomeRetrofill && el("small", {}, `结果回填：${d.outcomeRetrofill}`),
                el("small", { class: "muted" }, d.ref),
              ),
            ),
          )
        : el("p", { class: "muted" }, "尚未生成结构化决策文件，点击右上角「同步并回填决策正本」立即落盘 wiki/decisions/DEC-*.md 与 INDEX.md。"),
      lineage.questions?.length
        ? el(
            "details",
            {},
            el("summary", {}, `执行期人工决定 HUMAN_DECISIONS (${lineage.questions.length})`),
            ...lineage.questions.map((q) =>
              el(
                "p",
                { class: "muted" },
                el("strong", {}, `${q.id} [${q.status}] `),
                `${q.title}${q.answer ? ` → ${q.answer.slice(0, 140)}` : ""}`,
              ),
            ),
          )
        : null,
    );

    // 3. Role-Scoped Learning & Retro Distillation
    const filteredLessons = roleFilter === "all" ? lessons : lessons.filter((l) => l.role === roleFilter);
    const lessonsBox = el(
      "section",
      { class: "round-box" },
      el(
        "div",
        { class: "round-heading" },
        el("h3", {}, `岗位项目经验（Role Learning · ${lessons.length} 条）`),
        btn("+ 新增角色经验", () => openNewLessonDialog(), "textbtn"),
      ),
      el(
        "div",
        { class: "chips" },
        ROLE_OPTIONS.map(([id, label]) =>
          btn(
            label,
            () => {
              roleFilter = id;
              draw();
            },
            roleFilter === id ? "selected" : "textbtn",
          ),
        ),
      ),
      suggestions.length
        ? el(
            "details",
            { open: lessons.length === 0, class: "round-box" },
            el("summary", {}, `本轮多角色复盘提炼建议（${suggestions.length} 条真实信号，一键沉淀为 candidate）`),
            ...suggestions.map((s) =>
              el(
                "article",
                { class: "decision-item" },
                el(
                  "div",
                  { class: "round-heading" },
                  el("strong", {}, `[${s.roleLabel}] ${s.title}`),
                  btn("审阅并沉淀", () => openNewLessonDialog(s), "textbtn"),
                ),
                el("p", { class: "muted" }, `适用条件：${s.appliesWhen}`),
                el("small", { class: "muted" }, `建议靶点：${s.evolutionTarget} · 来源：${(s.evidence || []).join("、")}`),
              ),
            ),
          )
        : null,
      filteredLessons.length
        ? el(
            "div",
            { class: "harness-stack" },
            filteredLessons.map((l) => {
              const promoteBtn =
                l.status === "candidate"
                  ? btn(
                      "标记 validated",
                      async () => {
                        try {
                          await invoke("evolutionUpdateLesson", {
                            projectDir: data.projectDir || projectDir,
                            lessonId: l.id,
                            status: "validated",
                            humanConfirmation: "工作台人工复核确认",
                          });
                          feedback.textContent = `${l.id} 已晋升为 validated。`;
                          await onReload();
                        } catch (err) {
                          feedback.replaceChildren(errorLine(err));
                        }
                      },
                      "textbtn",
                    )
                  : null;
              const depBtn =
                l.status !== "deprecated"
                  ? btn(
                      "废弃",
                      async () => {
                        try {
                          await invoke("evolutionUpdateLesson", {
                            projectDir: data.projectDir || projectDir,
                            lessonId: l.id,
                            status: "deprecated",
                            note: "工作台人工标记废弃",
                          });
                          feedback.textContent = `${l.id} 已标记为 deprecated，后续派工不再召回。`;
                          await onReload();
                        } catch (err) {
                          feedback.replaceChildren(errorLine(err));
                        }
                      },
                      "textbtn",
                    )
                  : null;
              return el(
                "article",
                { class: "decision-item" },
                el(
                  "div",
                  { class: "round-heading" },
                  el("strong", {}, `${l.id} · ${l.title}`),
                  el(
                    "span",
                    { class: "chips" },
                    el("span", { class: "pill" }, l.roleLabel),
                    el("span", { class: "pill" }, STATUS_LABELS[l.status] || l.status),
                    el("span", { class: "pill" }, `复用 ${l.reuseCount}`),
                    promoteBtn,
                    depBtn,
                  ),
                ),
                el("p", { class: "muted" }, `适用：${l.appliesWhen}`),
                el("small", { class: "muted" }, `归因：${l.attribution} · 靶点：${l.evolutionTargetLabel} · 文件：${l.relPath}`),
              );
            }),
          )
        : el("p", { class: "muted" }, "该岗位暂无已落盘经验，可点击上方复盘建议一键沉淀或手动新增。"),
    );

    // 4. Cross-Project Organizational Evolution Candidates -> Upstream AI-Native-Scrum
    const orgBox = el(
      "section",
      { class: "round-box" },
      el(
        "div",
        { class: "round-heading" },
        el("h3", {}, `跨项目组织进化候选池 → 上游 ANS（已扫描 ${org.scannedProjects?.length || 0} 个项目）`),
        el("span", { class: "pill" }, `上游 ANS 现有经验 ${org.ansOrgLessonsCount || 0} 条`),
      ),
      el(
        "p",
        { class: "muted" },
        "晋升门禁：跨 ≥2 个独立项目复用或单项目高危回归特批，且必须通过脱敏校验；仅生成提案供人工审阅 PR，绝不静默改写上游 ANS。",
      ),
      org.candidates?.length
        ? el(
            "div",
            { class: "harness-stack" },
            org.candidates.map((c) =>
              el(
                "article",
                { class: "decision-item" },
                el(
                  "div",
                  { class: "round-heading" },
                  el("strong", {}, `${c.clusterId} · [${c.roleLabel}] ${c.title}`),
                  el(
                    "span",
                    { class: "chips" },
                    el("span", { class: "pill" }, c.evolutionTargetLabel),
                    el("span", { class: "pill" }, c.gateLabel),
                    btn("生成 ANS 进化提案", () => openProposalDialog(c), c.eligible ? "primary" : "textbtn"),
                  ),
                ),
                el("p", { class: "muted" }, `适用：${c.appliesWhen}`),
                el(
                  "small",
                  { class: c.desensitized ? "muted" : "warning" },
                  c.desensitized
                    ? `覆盖项目：${c.projects.join("、")}（累计复用 ${c.totalReuse} 次）· 脱敏检查通过`
                    : `⚠ 脱敏拦截：${c.desensitizationIssues.map((i) => i.label).join("、")}`,
                ),
              ),
            ),
          )
        : el("p", { class: "muted" }, "暂未聚合到可进化条目。先在项目内沉淀岗位经验（wiki/learning/LRN-*.md），跨多项目后将自动聚类出组织进化候选。"),
    );

    root.replaceChildren(feedback, metricsBox, lineageBox, lessonsBox, orgBox);
  }

  draw();
  return root;
}
