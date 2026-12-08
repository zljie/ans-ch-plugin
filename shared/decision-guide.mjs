// Shared 3-stance (保守 / 均衡 / 积极) AI guided decision builder & human-focus work classifier (zero deps).

export const STANCE_META = {
  conservative: {
    id: "conservative",
    label: "保守",
    badge: "低风险 · 稳妥优先",
    tone: "conservative",
  },
  balanced: {
    id: "balanced",
    label: "均衡",
    badge: "推荐 · 效率与质量平衡",
    tone: "balanced",
  },
  aggressive: {
    id: "aggressive",
    label: "积极",
    badge: "提速 · 一步到位",
    tone: "aggressive",
  },
};

export const KIND_LABEL = {
  clarify: "澄清确认",
  goal: "Goal 定向",
  build: "启动构建",
  test: "独立回归",
  review: "业务 Review",
};

const STANCE_ORDER = ["conservative", "balanced", "aggressive"];

function inferGoalStances(rawOptions, recommendedId) {
  const assigned = new Map();
  const used = new Set();
  for (const o of rawOptions) {
    if (o.stance && STANCE_ORDER.includes(o.stance) && !used.has(o.stance)) {
      assigned.set(o.id, o.stance);
      used.add(o.stance);
    }
  }
  const remainingStances = STANCE_ORDER.filter((s) => !used.has(s));
  // If recommended has no stance yet and "balanced" is free, prefer balanced for recommended.
  if (recommendedId && !assigned.has(recommendedId) && remainingStances.includes("balanced")) {
    assigned.set(recommendedId, "balanced");
    remainingStances.splice(remainingStances.indexOf("balanced"), 1);
  }
  for (const o of rawOptions) {
    if (!assigned.has(o.id)) {
      assigned.set(o.id, remainingStances.shift() || "balanced");
    }
  }
  return assigned;
}

/**
 * Build a 3-stance (保守 / 均衡 / 积极) guided decision model for any ANS decisionDesk item.
 * Strictly preserves ANS governance: never unlocks disabled options or fakes Owner approval.
 */
export function buildDecisionGuide(item) {
  if (!item) return null;
  const c = item.context || {};
  const opts = Array.isArray(item.options) ? item.options : [];
  const findOpt = (id) => opts.find((o) => o.id === id) || null;

  if (item.kind === "goal") {
    const rawOpts = Array.isArray(c.options) ? c.options : [];
    const stanceMap = inferGoalStances(rawOpts, c.recommended);
    const choices = rawOpts.map((o) => {
      const optDef = findOpt(o.id) || { id: o.id, label: o.title };
      const stance = stanceMap.get(o.id) || "balanced";
      const meta = STANCE_META[stance];
      const aiQuestions = Array.isArray(o.questions) && o.questions.length
        ? o.questions
        : [
            `确认将「${o.title}」的交付范围作为本轮 Goal 目标边界吗？`,
            o.verify ? `验收将以「${o.verify}」为基准，是否有补充约束？` : "是否认同该路线的成本取舍与验收方式？",
          ];
      return {
        key: `${stance}:${o.id}`,
        stance,
        stanceLabel: meta.label,
        stanceBadge: meta.badge,
        actionType: "resolve",
        optionId: o.id,
        title: `方案 ${o.id} · ${o.title}`,
        summary: o.outcome || optDef.description || "",
        scope: o.scope || "",
        tradeoff: o.tradeoff || "",
        verify: o.verify || "",
        recommended: c.recommended === o.id,
        disabledReason: optDef.disabledReason || "",
        requiresText: false,
        needsOwner: true,
        defaultOwner: c.owner || "本轮项目管理者",
        questions: aiQuestions.map((prompt, idx) => ({
          id: `q${idx + 1}`,
          prompt,
          kind: idx === 0 ? "confirm" : "note",
          defaultAnswer: idx === 0 ? `确认采用方案 ${o.id}（${meta.label}）范围` : "",
          placeholder: idx === 0 ? "确认目标范围或写明边界前提" : "补充关注点（如需修改方案本身请切至下方自定义修订）",
          required: idx === 0,
        })),
      };
    });
    // Sort consistently: 保守 -> 均衡 -> 积极
    choices.sort((a, b) => STANCE_ORDER.indexOf(a.stance) - STANCE_ORDER.indexOf(b.stance));
    const customOpt = findOpt("__custom");
    return {
      decisionId: item.id,
      version: item.version,
      kind: item.kind,
      kindLabel: KIND_LABEL[item.kind] || item.kind,
      title: item.title,
      goal: item.goal || "",
      scope: item.scope || c.request || "",
      reason: c.reason || "",
      gaps: [],
      choices,
      allowCustom: Boolean(customOpt),
      customOption: customOpt,
      candidate: item.candidate || null,
    };
  }

  if (item.kind === "review") {
    const repairOpt = findOpt("repair");
    const carryOpt = findOpt("carry");
    const acceptOpt = findOpt("accept");
    const guide = c.guide || {};
    const tasks = Array.isArray(c.tasks) ? c.tasks : [];
    const problemTasks = tasks.filter((t) => (t.gaps?.length || t.blockers?.length || !t.accepted));
    const defaultRepairTasks = (problemTasks.length ? problemTasks : tasks).slice(0, 3).map((t) => t.id);
    const hasPass = guide.result === "PASS" && !acceptOpt?.disabledReason;

    const choices = [
      {
        key: "conservative:repair",
        stance: "conservative",
        stanceLabel: STANCE_META.conservative.label,
        stanceBadge: "先修清缺口 · 零遗留风险",
        actionType: "resolve",
        optionId: "repair",
        title: "退回返工修复缺口",
        summary: "把回归未通过或缺少证据的任务退回开发/测试闭环修复，再二次独立回归。",
        tradeoff: "本轮需增加一轮修复与回归耗时，但可确保 AC 100% 闭环不带债上线。",
        verify: "修复后重跑独立回归直到 PASS 且补齐全部绑定证据。",
        recommended: !hasPass && !repairOpt?.disabledReason,
        disabledReason: repairOpt?.disabledReason || "",
        requiresText: true,
        textLabel: "退回原因与修复要求（将记入决策留痕）",
        textPlaceholder: "例如：请优先修复回归暴露的边界缺陷，并补齐绑定证据后重新回归",
        defaultText: guide.gaps?.[0] ? `依据回归缺口退回修复：${String(guide.gaps[0]).slice(0, 140)}` : "",
        needsTasks: true,
        tasks,
        defaultTasks: defaultRepairTasks,
        questions: [
          {
            id: "q1",
            prompt: `当前回归结论为 ${guide.result || "待核对"}，确认优先在本轮把问题任务退回闭环吗？`,
            kind: "confirm",
            defaultAnswer: "确认优先本轮返工修复，不带缺陷验收",
            required: true,
          },
        ],
      },
      {
        key: "balanced:carry",
        stance: "balanced",
        stanceLabel: STANCE_META.balanced.label,
        stanceBadge: "控节奏 · 未闭环项结转下轮",
        actionType: "resolve",
        optionId: "carry",
        title: "保留现有成果并结转下轮",
        summary: "保持本轮迭代节奏收口，把尚未通过的边界问题与剩余范围显式结转至下一轮迭代。",
        tradeoff: "不阻塞当前迭代复盘与收尾，但需在下一轮承接未完成目标。",
        verify: "工作台记录结转台账，下轮启动时自动带入未闭环任务。",
        recommended: false,
        disabledReason: carryOpt?.disabledReason || "",
        requiresText: false,
        textLabel: "结转说明（选填，写入工作台留痕）",
        textPlaceholder: "说明结转到下轮的优先级或前提条件",
        defaultText: "",
        questions: [
          {
            id: "q1",
            prompt: "确认将本目标未闭环项结转到下轮，而非本轮继续返工吗？",
            kind: "confirm",
            defaultAnswer: "确认按节奏结转下轮处理",
            required: true,
          },
          {
            id: "q2",
            prompt: "对下轮承接的优先级或范围补充说明（选填）",
            kind: "note",
            placeholder: "例如：下轮首个任务优先修复精度边界",
            required: false,
          },
        ],
      },
      {
        key: "aggressive:accept",
        stance: "aggressive",
        stanceLabel: STANCE_META.aggressive.label,
        stanceBadge: "直接通过 · 须满足 ANS 门禁",
        actionType: "resolve",
        optionId: "accept",
        title: "核对 Owner 签收并正式通过",
        summary: "直接确认 Goal 业务验收通过并关闭该目标（严格受 ANS 证据与 Owner 签收门禁约束）。",
        tradeoff: "交付最快收口；若回归未 PASS 或缺少 Owner 正本签收将被门禁自动锁定。",
        verify: guide.ref ? `核对回归报告 ${guide.ref} 及 Owner 签收记录。` : "核对回归报告与正本签收记录。",
        recommended: hasPass,
        disabledReason: acceptOpt?.disabledReason || "",
        requiresText: false,
        questions: [
          {
            id: "q1",
            prompt: `确认已逐项核对 ${item.goal || "Goal"} 的回归证据与 Owner（${c.owner || "未指定"}）正本签收吗？`,
            kind: "confirm",
            defaultAnswer: "已核对回归报告与 Owner 签收，确认验收通过",
            required: true,
          },
        ],
      },
    ];

    return {
      decisionId: item.id,
      version: item.version,
      kind: item.kind,
      kindLabel: KIND_LABEL[item.kind] || item.kind,
      title: item.title,
      goal: item.goal || "",
      scope: item.scope || "",
      reason: guide.result ? `当前独立回归结论：${guide.result}${guide.ref ? `（${guide.ref}）` : ""}` : "",
      gaps: Array.isArray(guide.gaps) ? guide.gaps : [],
      choices,
      allowCustom: false,
      candidate: item.candidate || null,
    };
  }

  if (item.kind === "test") {
    const startOpt = findOpt("start");
    const taskCount = Array.isArray(c.tasks) ? c.tasks.length : 0;
    const choices = [
      {
        key: "conservative:consult",
        stance: "conservative",
        stanceLabel: STANCE_META.conservative.label,
        stanceBadge: "先排查缺口 · 暂缓启动",
        actionType: "consult",
        optionId: "consult",
        title: "先请 AI 领队核查缺口，暂缓回归",
        summary: "暂不消耗全量回归 Token，先在群聊唤醒领队梳理现有任务证据与已知失败项。",
        tradeoff: "多一轮沟通确认，但可避免在明显缺口未修前盲目重跑回归。",
        verify: "群聊领队给出缺口清单与建议后，再回到工作台拍板。",
        recommended: false,
        disabledReason: "",
        requiresText: false,
        questions: [
          {
            id: "q1",
            prompt: "希望 AI 领队优先核查哪类风险或任务缺口？",
            kind: "note",
            defaultAnswer: "请先汇总本轮仍缺证据或已有失败记录的任务，再决定是否重跑回归",
            placeholder: "输入你希望领队先排查的问题",
            required: true,
          },
        ],
      },
      {
        key: "balanced:start",
        stance: "balanced",
        stanceLabel: STANCE_META.balanced.label,
        stanceBadge: "推荐 · 标准全量独立回归",
        actionType: "resolve",
        optionId: "start",
        title: "确认并启动标准独立回归",
        summary: `派发独立测试 Agent 对本轮 ${taskCount} 项纳入任务逐项执行正反用例回归并生成 Review 指南。`,
        tradeoff: "覆盖完整、证据严谨，按 ANS 标准门禁推进。",
        verify: "产出 wiki/reviews/ 回归报告与逐项 AC 覆盖结果。",
        recommended: !startOpt?.disabledReason,
        disabledReason: startOpt?.disabledReason || "",
        requiresText: false,
        questions: [
          {
            id: "q1",
            prompt: `确认对本轮纳入的 ${taskCount} 项任务发起独立测试回归吗？`,
            kind: "confirm",
            defaultAnswer: `确认按标准口径对 ${taskCount} 项任务启动独立回归`,
            required: true,
          },
          {
            id: "q2",
            prompt: "本轮回归需要额外留意的边界场景或风险（选填，写入留痕）",
            kind: "note",
            placeholder: "例如：重点核对并发边界与异常回滚",
            required: false,
          },
        ],
      },
      {
        key: "aggressive:start",
        stance: "aggressive",
        stanceLabel: STANCE_META.aggressive.label,
        stanceBadge: "快速闭环 · 聚焦核心验收",
        actionType: "resolve",
        optionId: "start",
        title: "立即回归并聚焦主路径加速进入 Review",
        summary: "立即启动独立回归，并在决策留痕与群聊战报中标注主路径验收重点，加快进入 Review 拍板。",
        tradeoff: "仍由独立测试执行真实校验（不跳过门禁），优先把主流程与阻断性缺陷最先暴露出来。",
        verify: "回归完成后自动进入 Review 门禁供 Owner 拍板。",
        recommended: false,
        disabledReason: startOpt?.disabledReason || "",
        requiresText: false,
        questions: [
          {
            id: "q1",
            prompt: "请确认本轮最核心、必须优先通过的业务主路径（写入留痕）",
            kind: "note",
            defaultAnswer: "优先保障核心业务主路径与反例拒绝行为全部通过，尽快进入 Review",
            placeholder: "写明你最关心的核心验收目标",
            required: true,
          },
        ],
      },
    ];
    return {
      decisionId: item.id,
      version: item.version,
      kind: item.kind,
      kindLabel: KIND_LABEL[item.kind] || item.kind,
      title: item.title,
      goal: item.goal || "",
      scope: item.scope || `本轮纳入 ${taskCount} 项任务`,
      reason: `共有 ${taskCount} 项任务待独立测试核验，由测试 Agent 独立执行并产出验收指南。`,
      gaps: [],
      choices,
      allowCustom: false,
      candidate: item.candidate || null,
    };
  }

  if (item.kind === "build") {
    const startOpt = findOpt("start");
    const rows = c.commitment?.rows || [];
    const includedCount = rows.filter((r) => r.include).length;
    const choices = [
      {
        key: "conservative:consult",
        stance: "conservative",
        stanceLabel: STANCE_META.conservative.label,
        stanceBadge: "先复核拆分 · 暂缓派工",
        actionType: "consult",
        optionId: "consult",
        title: "先请 AI 领队复核并收敛任务范围",
        summary: "暂不启动构建派工，先请领队与架构在群聊确认是否可以削减非核心任务。",
        tradeoff: "推迟编码启动，但能减少不必要范围的 Token 与开发成本。",
        verify: "确认拆分边界后再启动构建。",
        recommended: false,
        disabledReason: "",
        requiresText: false,
        questions: [
          {
            id: "q1",
            prompt: "希望领队重点复核或收敛哪部分任务？",
            kind: "note",
            defaultAnswer: "请领队核对当前任务清单是否存在可合并或可后置的非核心项",
            required: true,
          },
        ],
      },
      {
        key: "balanced:start",
        stance: "balanced",
        stanceLabel: STANCE_META.balanced.label,
        stanceBadge: "推荐 · 按承诺范围稳步 TDD 构建",
        actionType: "resolve",
        optionId: "start",
        title: `按当前承诺范围启动构建（${includedCount} 项）`,
        summary: "冻结本轮承诺范围，由开发与测试按依赖链逐项 RED→GREEN 推进。",
        tradeoff: "节奏清晰、每项任务均留存可核验的测试与交接证据。",
        verify: "全部任务进入 built 后自动提醒启动独立回归。",
        recommended: !startOpt?.disabledReason,
        disabledReason: startOpt?.disabledReason || "",
        requiresText: false,
        questions: [
          {
            id: "q1",
            prompt: `确认承诺范围（纳入 ${includedCount}/${rows.length} 项任务）并授权 Agent 自主构建吗？`,
            kind: "confirm",
            defaultAnswer: `确认纳入 ${includedCount} 项任务并启动 TDD 构建`,
            required: true,
          },
        ],
      },
      {
        key: "aggressive:start",
        stance: "aggressive",
        stanceLabel: STANCE_META.aggressive.label,
        stanceBadge: "全速推进 · 同步群聊加速交付",
        actionType: "resolve",
        optionId: "start",
        title: "立即全量派工并广播群聊优先级",
        summary: "立即启动全部纳入任务的构建，并向群聊同步本轮交付目标与关键路径约束。",
        tradeoff: "最快启动交付；若遇人工决策卡点，工作台会第一时间拉回「待我处理」。",
        verify: "全部构建任务完成后汇总验收证据。",
        recommended: false,
        disabledReason: startOpt?.disabledReason || "",
        requiresText: false,
        questions: [
          {
            id: "q1",
            prompt: "本次全速构建需特别叮嘱开发/测试守住哪条底线？（写入留痕）",
            kind: "note",
            defaultAnswer: "确保关键契约与核心反例全部自动化验证通过，遇决策阻塞立即回报",
            required: true,
          },
        ],
      },
    ];
    return {
      decisionId: item.id,
      version: item.version,
      kind: item.kind,
      kindLabel: KIND_LABEL[item.kind] || item.kind,
      title: item.title,
      goal: item.goal || "",
      scope: item.scope || `承诺纳入 ${includedCount} 项任务`,
      reason: `共拆出 ${rows.length} 项工程任务（纳入 ${includedCount} 项），确认后由 Agent 自主完成编码与自测。`,
      gaps: [],
      choices,
      allowCustom: false,
      candidate: item.candidate || null,
    };
  }

  // clarify (and fallback for any future kind)
  const deferOpt = findOpt("defer");
  const answerOpt = findOpt("answer");
  const scopeOpt = findOpt("scope");
  const q = c.question || {};
  const choices = [];
  if (deferOpt) {
    choices.push({
      key: "conservative:defer",
      stance: "conservative",
      stanceLabel: STANCE_META.conservative.label,
      stanceBadge: "先暂缓 · 避免模糊开工",
      actionType: "resolve",
      optionId: "defer",
      title: deferOpt.label || "暂缓本项澄清",
      summary: "暂不纳入本轮开发范围，等待业务口径进一步明确。",
      tradeoff: "保护本轮目标不膨胀，但该诉求延后处理。",
      verify: "在工作台保留暂缓原因留痕。",
      recommended: false,
      disabledReason: deferOpt.disabledReason || "",
      requiresText: true,
      textLabel: "暂缓原因",
      textPlaceholder: "说明为何暂缓以及何时重启",
      defaultText: "",
      questions: [
        {
          id: "q1",
          prompt: "确认暂缓该问题并将其排除出当前 Goal 承诺范围吗？",
          kind: "confirm",
          defaultAnswer: "确认暂缓本项，优先聚焦已清晰目标",
          required: true,
        },
      ],
    });
  } else {
    choices.push({
      key: "conservative:consult",
      stance: "conservative",
      stanceLabel: STANCE_META.conservative.label,
      stanceBadge: "先请 AI 展开分析",
      actionType: "consult",
      optionId: "consult",
      title: "先请 AI 领队补充背景与影响",
      summary: "在群聊请领队把该问题的上下文、影响面与候选答复展开后再拍板。",
      tradeoff: "多一轮问答确认，降低误判验收口径的风险。",
      verify: "领队补充说明后再回工作台确认。",
      recommended: false,
      disabledReason: "",
      requiresText: false,
      questions: [
        {
          id: "q1",
          prompt: "最想让 AI 领队先厘清哪一点？",
          kind: "note",
          defaultAnswer: "请列出该澄清项对现有 Goal 范围和验收标准的具体影响",
          required: true,
        },
      ],
    });
  }
  if (answerOpt) {
    choices.push({
      key: "balanced:answer",
      stance: "balanced",
      stanceLabel: STANCE_META.balanced.label,
      stanceBadge: "推荐 · 明确口径并继续推进",
      actionType: "resolve",
      optionId: "answer",
      title: answerOpt.label || "确认澄清答复",
      summary: "给出明确业务答复并锁定受影响 Goal 的验收标准，推动流程继续前进。",
      tradeoff: "兼顾效率与清晰度，答复原文写入工作台留痕。",
      verify: "受影响 Goal 的验收口径同步更新。",
      recommended: !answerOpt.disabledReason,
      disabledReason: answerOpt.disabledReason || "",
      requiresText: true,
      textLabel: "你的明确答复",
      textPlaceholder: "请输入可直接作为验收依据的明确答复",
      defaultText: item.candidate?.option === "answer" ? item.candidate.text || "" : "",
      questions: [
        {
          id: "q1",
          prompt: q.criterion ? `确认以「${q.criterion}」作为本项验收判断基准吗？` : "确认你的答复已足以消除歧义并可作为后续测试依据吗？",
          kind: "confirm",
          defaultAnswer: "确认答复口径明确，可作为验收基准",
          required: true,
        },
      ],
    });
  }
  if (scopeOpt) {
    choices.push({
      key: "aggressive:scope",
      stance: "aggressive",
      stanceLabel: STANCE_META.aggressive.label,
      stanceBadge: "扩展核查 · 关联完整影响面",
      actionType: "resolve",
      optionId: "scope",
      title: scopeOpt.label || "关联影响范围",
      summary: "把该问题显式关联到受影响的 Goal 与 Intake，全量收口验收标准。",
      tradeoff: "覆盖面最广，但会同步影响关联 Goal 的审批进度。",
      verify: "所有关联 Goal 共享同一澄清边界。",
      recommended: false,
      disabledReason: scopeOpt.disabledReason || "",
      requiresText: true,
      textLabel: "受影响的验收条件",
      textPlaceholder: "描述关联后的统一验收条件",
      defaultText: q.criterion || "",
      questions: [
        {
          id: "q1",
          prompt: "确认需要将该问题扩大关联到多个 Goal/Intake 统一管理吗？",
          kind: "confirm",
          defaultAnswer: "确认关联完整影响范围",
          required: true,
        },
      ],
    });
  } else {
    choices.push({
      key: "aggressive:consult",
      stance: "aggressive",
      stanceLabel: STANCE_META.aggressive.label,
      stanceBadge: "一步到位 · 让领队出完整建议",
      actionType: "consult",
      optionId: "consult",
      title: "请 AI 领队直接给出 3 套完整口径建议",
      summary: "唤醒领队结合上下文直接草拟保守/均衡/积极三套口径，供你一键拍板。",
      tradeoff: "减少手写答复成本，仍由你在工作台最终确认。",
      verify: "领队产出候选答复后在工作台落盘留痕。",
      recommended: false,
      disabledReason: "",
      requiresText: false,
      questions: [
        {
          id: "q1",
          prompt: "希望 AI 领队重点围绕什么业务目标起草建议？",
          kind: "note",
          defaultAnswer: "请给出可直接落盘的明确验收口径建议",
          required: true,
        },
      ],
    });
  }

  return {
    decisionId: item.id,
    version: item.version,
    kind: item.kind,
    kindLabel: KIND_LABEL[item.kind] || item.kind,
    title: item.title,
    goal: item.goal || "",
    scope: item.scope || "",
    reason: q.criterion ? `关联验收口径：${q.criterion}` : "",
    gaps: [],
    choices,
    allowCustom: false,
    candidate: item.candidate || null,
  };
}

/**
 * Separate round work cleanly into:
 * 1) Human-in-the-loop items (pending decisions + tasks/jobs waiting on human answer/approval, un-superseded errors, or explicit blockers)
 * 2) Autonomous Agent items (everything Agents can execute/complete themselves -> rolled into dedicated "Agent 自主" tab!)
 */
export function classifySidebarWork(snapshot, round, room) {
  const decisions = (round?.decisionDesk?.items || []).filter(
    (d) => !d.status || ["open", "pending"].includes(d.status),
  );
  const receipts = Array.isArray(round?.decisionDesk?.receipts) ? round.decisionDesk.receipts : [];

  const allCards = (snapshot?.cards || []).filter((c) =>
    round
      ? (round.tasks || []).includes(c.id) ||
        ((round.goals || []).includes(c.goal) && c.iteration === "ITER-" + round.number)
      : true,
  );

  // Collect only live (non-superseded) jobs across round and lanes
  const rawJobs = [
    ...(round?.jobs || []),
    ...(round?.lanes || []).flatMap((l) => l.jobs || []),
  ].filter((j) => j && !j.superseded && j.status !== "superseded");

  // Index the latest non-superseded job per taskId
  const latestJobByTask = new Map();
  for (const j of rawJobs) {
    if (j.task) latestJobByTask.set(j.task, j);
  }

  // Group chat members waiting on approval/question
  const waitingMembers = (room?.members || []).filter((m) => m.runtimeState === "waiting");

  const humanInterventions = [];
  const humanTaskIds = new Set();

  // 1. Check live jobs needing human input/approval or un-superseded failure
  for (const j of rawJobs) {
    const isWaiting = j.runtimeState === "waiting" || Boolean(j.waitingFor) || j.queueState === "human";
    const isError = (j.status === "error" || j.status === "dispatch-error") && j.active !== false;
    if (!isWaiting && !isError) continue;
    const taskId = j.task || "";
    if (taskId) humanTaskIds.add(taskId);
    const card = taskId ? allCards.find((c) => c.id === taskId) : null;
    humanInterventions.push({
      id: taskId || j.key,
      taskId,
      title: card?.title || j.title || j.kind,
      owner: card?.owner || j.role || "",
      kind: isWaiting ? "waiting" : "error",
      reason: isWaiting
        ? j.waitingFor || (j.pendingKind === "question" ? "Agent 提出问题等待你回答" : "Agent 等待你审批授权")
        : j.error || "任务运行异常，等待人工确认或重试",
      threadId: j.thread || "",
      stage: card?.stage ?? null,
    });
  }

  // 2. Check cards explicitly blocked (e.g. blocked_by: [Q-NNN]) not already added
  for (const c of allCards) {
    if (humanTaskIds.has(c.id)) continue;
    if (Array.isArray(c.blockers) && c.blockers.length > 0) {
      humanTaskIds.add(c.id);
      const job = latestJobByTask.get(c.id);
      humanInterventions.push({
        id: c.id,
        taskId: c.id,
        title: c.title,
        owner: c.owner || "",
        kind: "blocked",
        reason: c.blockers.join("；"),
        threadId: job?.thread || "",
        stage: c.stage,
      });
    }
  }

  // 3. Check ONLY the latest MCP agentNote per task/actor; ignore resolved needsHuman or completed jobs
  const latestNoteByKey = new Map();
  for (const n of round?.agentNotes || []) {
    if (!n) continue;
    const key = n.taskId || `actor:${n.role || n.actor || ""}`;
    latestNoteByKey.set(key, n);
  }
  for (const n of latestNoteByKey.values()) {
    if (!n?.needsHuman) continue;
    const tid = n.taskId || "";
    if (tid && humanTaskIds.has(tid)) continue;
    if (tid && latestJobByTask.get(tid)?.status === "done") continue;
    if (tid) humanTaskIds.add(tid);
    humanInterventions.push({
      id: tid || `note-${n.at || humanInterventions.length}`,
      taskId: tid,
      title: n.actor ? `${n.actor} 请求人工介入` : "Agent 请求人工介入",
      owner: n.role || n.actor || "",
      kind: "waiting",
      reason: n.note || "Agent 上报需要人工协助",
      threadId: "",
      stage: null,
    });
  }

  // 4. Waiting room members not already tied to a job card
  const seenThreads = new Set(humanInterventions.map((x) => x.threadId).filter(Boolean));
  for (const m of waitingMembers) {
    if (m.threadId && seenThreads.has(m.threadId)) continue;
    humanInterventions.push({
      id: `member-${m.memberId}`,
      taskId: "",
      title: `${m.displayName} 等待人工响应`,
      owner: m.roleName || m.displayName,
      kind: "waiting",
      reason: m.pendingKind === "question" ? "在会话中发起了提问，点击前往回答" : "等待审批确认，点击前往处理",
      threadId: m.threadId || "",
      stage: null,
    });
  }

  // Everything else is autonomous Agent work -> roll into dedicated "Agent 自主" tab!
  const autonomousTasks = allCards
    .filter((c) => !humanTaskIds.has(c.id))
    .map((c) => {
      const job = latestJobByTask.get(c.id) || null;
      return {
        ...c,
        jobStatus: job?.status || "",
        runtimeState: job?.runtimeState || "",
        threadId: job?.thread || "",
      };
    });

  const autonomousRunningJobs = rawJobs.filter(
    (j) =>
      (j.status === "running" || j.status === "queued") &&
      j.runtimeState !== "waiting" &&
      !j.waitingFor &&
      j.queueState !== "human",
  );

  return {
    decisions,
    receipts,
    humanInterventions,
    autonomousTasks,
    autonomousRunningJobs,
    counts: {
      decisions: decisions.length,
      interventions: humanInterventions.length,
      humanTotal: decisions.length + humanInterventions.length,
      autonomousTasks: autonomousTasks.length,
      autonomousRunning: autonomousRunningJobs.filter((j) => j.status === "running").length,
      totalCards: allCards.length,
      receipts: receipts.length,
    },
  };
}
