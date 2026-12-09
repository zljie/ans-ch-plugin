import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { activate } from "../backend/index.mjs";
import { techTasks } from "../backend/round-plan.mjs";
import {
  formatOriginalIntentBlock,
  resolveBuildRuntimeBinding,
  resolveEscalatedRetryBinding,
  findWarmBuildCandidate,
  evaluateWarmBuildCandidate,
  WARM_REUSE_MAX_PRIOR_TOKENS,
  ESCALATION_STRIKE_THRESHOLD,
} from "../backend/rounds.mjs";
import { canonicalDecisionText, disk, hash, projectView } from "../backend/project.mjs";
import { computeIterationMetrics, retrofillDecisionOutcomes } from "../backend/evolution.mjs";
import {
  BUILTIN_AVATARS,
  DEFAULT_ROLE_PRESETS,
  extractInitdirFiles,
  listHostRoles,
  readBindings,
} from "../backend/harness.mjs";

const base = fileURLToPath(new URL("../", import.meta.url));
const kit = process.argv[2] || process.env.ANS_TEST_PROJECT;
if (!kit) throw Error("Usage: node tests/harness-group.mjs /path/to/ANS-project");

function createMockAnsSource(dir) {
  fs.mkdirSync(path.join(dir, "collaboration"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "00_AI_WARMUP.md"),
    "# AI Warmup\nFollow ANS governance.\n",
  );
  fs.writeFileSync(
    path.join(dir, "AGENTS.md"),
    "# ANS Bootstrap\nUse schema and skills.\n",
  );
  fs.writeFileSync(
    path.join(dir, "dev-flow.yaml"),
    [
      "apiVersion: harness.example/v1alpha1",
      "kind: DevFlow",
      "metadata:",
      "  name: goal-constrained-dev-flow",
      "  version: 1.2.0",
      "spec:",
      "  traceability:",
      "    mainLine: [goal, story, task]",
      "    chain: [goal, story, acceptanceCriterion, test, evidence]",
      "  stages:",
      "    - id: PM",
      "      owner: ProductManagerAgent",
      "      dependsOn: [GOAL_BASELINE]",
      "      outputs: [docs/product/user-story-map.md]",
      "      gate:",
      "        id: PM_GATE",
      "        checks: [files_exist, every_story_has_goal_ref]",
      "    - id: TECH",
      "      owner: TechArchitectAgent",
      "      dependsOn: [PM_GATE]",
      "      outputs: [docs/architecture/platform.mmd]",
      "      gate:",
      "        id: TECH_GATE",
      "        checks: [api_contract_valid, no_unapproved_goal_changes]",
      "  finalGate:",
      "    id: GOAL_ACCEPTANCE",
      "    owner: GoalExecutive",
      "    require: [TECH_GATE]",
      "    humanApprovalRequired: true",
      "  policies:",
      "    devMayEditTestExpectations: false",
    ].join("\n") + "\n",
  );
  fs.writeFileSync(
    path.join(dir, "collaboration/registry.json"),
    JSON.stringify(
      {
        schema: "agent-capabilities/v1",
        roles: {
          product_agent: {
            enabled: true,
            priority: 10,
            capabilities: ["product_contract"],
            contract_ref: "schema/agent-roles.yaml",
            profile_ref: ".codex/agents/product_agent.toml",
            skill_refs: [".ai/skills/product-director/SKILL.md"],
          },
          architect_agent: {
            enabled: true,
            priority: 20,
            capabilities: ["architecture_review"],
            contract_ref: "schema/agent-roles.yaml",
            profile_ref: ".codex/agents/architect_agent.toml",
            skill_refs: [".ai/skills/story-to-tasks/SKILL.md"],
          },
          developer_agent: {
            enabled: true,
            priority: 20,
            capabilities: ["implementation"],
            contract_ref: "schema/agent-roles.yaml",
            profile_ref: ".codex/agents/developer_agent.toml",
            skill_refs: [".ai/skills/delivery-loop/SKILL.md"],
          },
          security_agent: {
            enabled: true,
            priority: 15,
            capabilities: ["security_review"],
            contract_ref: "schema/agent-roles.yaml",
            profile_ref: ".codex/agents/security_agent.toml",
            skill_refs: [],
          },
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(dir, "collaboration/policy.json"),
    JSON.stringify(
      {
        schema: "activation-policy/v1",
        signals: ["copy_only", "business_rule", "api_contract"],
        steps: [
          {
            id: "product",
            capability: "product_contract",
            signals: ["business_rule"],
            depends_on: [],
            phase: "design",
          },
          {
            id: "architecture_pre",
            capability: "architecture_review",
            signals: ["api_contract"],
            depends_on: ["product"],
            phase: "design",
          },
        ],
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(dir, "initdir.sh"),
    [
      "#!/usr/bin/env bash",
      "cat > schema/agent-roles.yaml <<'AGENT_ROLES_YAML'",
      "apiVersion: ai-native-scrum/v1alpha1",
      "kind: AgentRoleContracts",
      "roles:",
      "  architect_agent:",
      "    stage: TECH",
      "    description: Design technical boundaries and interfaces.",
      "    skills: [story-to-tasks]",
      "    reads: [raw/goals/, wiki/workitems/]",
      "    writes: [docs/architecture/, wiki/workitems/]",
      "    gate: TECH_GATE",
      "    cannot: [change_goal_or_story_ac_silently]",
      "AGENT_ROLES_YAML",
      "cat > .codex/agents/architect_agent.toml <<'ARCH_TOML'",
      'name = "architect_agent"',
      'developer_instructions = "Follow TECH_GATE."',
      "ARCH_TOML",
      "cat > .ai/skills/story-to-tasks/SKILL.md <<'SKILL_EOF'",
      "---",
      "name: story-to-tasks",
      "description: Break approved stories into executable engineering tasks.",
      "---",
      "# Story to Tasks",
      "Split stories with clear dependencies.",
      "SKILL_EOF",
      "cat > .ai/skills/product-director/SKILL.md <<'PD_EOF'",
      "---",
      "name: product-director",
      "description: Clarify product options one decision at a time.",
      "---",
      "# Product Director",
      "Guide product decisions.",
      "PD_EOF",
    ].join("\n") + "\n",
  );
}

function makeSandbox(opts = {}) {
  const temp = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ans-harness-")),
  );
  const root = path.join(temp, "demo-project");
  const dataDir = path.join(temp, "plugin-data");
  const codexDataDir = path.join(temp, "codexhost-data");
  const sourceRepo = path.join(temp, "mock-ans-repo");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(codexDataDir, { recursive: true });
  createMockAnsSource(sourceRepo);

  for (const dir of [".ai/tools", "raw/goals", "wiki/workitems"])
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const tool of ["agent_handoff", "evidence", "work_graph"]) {
    fs.copyFileSync(
      path.join(kit, ".ai/tools/" + tool + ".py"),
      path.join(root, ".ai/tools/" + tool + ".py"),
    );
  }
  const put = (rel, value) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(
      p,
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    );
  };
  put(
    "schema/collaboration/registry.json",
    JSON.parse(
      fs.readFileSync(path.join(sourceRepo, "collaboration/registry.json"), "utf8"),
    ),
  );
  put(
    "schema/collaboration/policy.json",
    JSON.parse(
      fs.readFileSync(path.join(sourceRepo, "collaboration/policy.json"), "utf8"),
    ),
  );
  put("dev-flow.yaml", fs.readFileSync(path.join(sourceRepo, "dev-flow.yaml"), "utf8"));
  const extracted = extractInitdirFiles(path.join(sourceRepo, "initdir.sh"));
  for (const [rel, body] of Object.entries(extracted)) put(rel, body);
  // Real ANS projects include non-directory files like .ai/skills/README.md inside .ai/skills/.
  put(".ai/skills/README.md", "# Skills index\n");
  put("AGENTS.md", "# Demo Project\n");

  const roomId = "11111111-2222-4333-8444-555555555555";
  const groupMessages = [
    {
      seq: 1,
      senderType: "agent",
      senderDisplayName: "架构师",
      senderHandle: "architect",
      senderThreadId: "thr-arch-0",
      content: "群聊已就绪，随时 @ 我讨论技术边界。",
    },
  ];
  const groupPosts = [];
  const groupRebinds = [];
  const startedJobs = [];
  const threads = new Map();

  const host = {
    async start(project, job, parent) {
      assert.equal(project, root);
      const id = "thr-" + (startedJobs.length + 1);
      const rec = { ...job, id, parent };
      startedJobs.push(rec);
      threads.set(id, rec);
      return id;
    },
    async result(_project, id) {
      const job = threads.get(id);
      if (typeof opts.onResult === "function") {
        const custom = opts.onResult(job);
        if (custom) {
          return {
            threadId: id,
            harnessId: job.harness || "codex",
            status: "completed",
            result: { availability: "available", text: JSON.stringify(custom) },
          };
        }
      }
      if (job.kind === "triage") {
        const line = job.prompt.split("\n").findLast((s) => s.startsWith("{"));
        const { packet } = JSON.parse(line);
        if (/总结|文档|实践方案/.test(packet.request)) {
          return {
            threadId: id,
            harnessId: "codex",
            status: "completed",
            result: {
              availability: "available",
              text: JSON.stringify({
                signals: ["docs_or_summary"],
                summary: "纯实践方案总结，无需拉起研发、DBA、测试或运维岗位。",
                selectedRoles: [],
                skipped: {
                  product_agent: "纯内部实践总结",
                  architect_agent: "无架构变更",
                  developer_agent: "无代码实现",
                  security_agent: "无安全面改动",
                },
                directResult: {
                  goal: {
                    title: "总结 ANS 实践方案",
                    outcome: "沉淀可复用的三件套落地手册",
                    scope: "近期迭代实践复盘",
                    constraints: "仅沉淀文档，不改业务代码",
                    success: "输出结构化实践文档并完成团队审阅",
                  },
                  options: [
                    {
                      id: "A",
                      title: "一页速查卡",
                      outcome: "快速对齐核心工作流",
                      scope: "关键命令与角色职责表",
                      tradeoff: "不含案例细节",
                      verify: "新人 5 分钟可读懂",
                      roles: ["director"],
                    },
                    {
                      id: "B",
                      title: "完整实践手册",
                      outcome: "覆盖三层架构与踩坑复盘",
                      scope: "架构图、流程 SOP、典型案例",
                      tradeoff: "整理耗时适中",
                      verify: "覆盖选案/构建/回归/验收全链路",
                      roles: ["director"],
                    },
                    {
                      id: "C",
                      title: "可执行模板包",
                      outcome: "文档加可复用的项目模板",
                      scope: "手册 + Role 模板 + 校验清单",
                      tradeoff: "维护面稍广",
                      verify: "可直接用于下个新项目冷启动",
                      roles: ["director"],
                    },
                  ],
                  recommended: "B",
                  reason: "结构完整且维护成本可控",
                  revisionNote: "主管分诊直出三方案",
                },
              }),
            },
          };
        }
        // High-risk request: deliberately omit architect_agent to verify policy.json guardrail enforcement!
        return {
          threadId: id,
          harnessId: "codex",
          status: "completed",
          result: {
            availability: "available",
            text: JSON.stringify({
              signals: ["api_contract"],
              summary: "涉及接口契约变化，按需唤醒必要岗位。",
              selectedRoles: ["product_agent"],
              skipped: {
                developer_agent: "先收敛接口边界后再进入实现",
                security_agent: "不涉及鉴权边界变更",
              },
              directResult: null,
            }),
          },
        };
      }
      if (job.kind === "adviser") {
        return {
          threadId: id,
          harnessId: job.hostRole ? "claude" : "codex",
          status: "completed",
          result: {
            availability: "available",
            text: JSON.stringify({
              finding: job.role + " 核对完成",
              advice: "按契约实施",
              check: "验证通过",
            }),
          },
        };
      }
      if (job.kind === "synthesis") {
        const line = job.prompt.split("\n").findLast((s) => s.startsWith("{"));
        const { reports } = JSON.parse(line);
        const roleList = reports.map((r) => r.role);
        return {
          threadId: id,
          harnessId: "codex",
          status: "completed",
          result: {
            availability: "available",
            text: JSON.stringify({
              goal: {
                title: "群聊协作交付",
                outcome: "完成多角色方案对比",
                scope: "核心模块",
                constraints: "不破坏现有契约",
                success: "全量测试通过",
              },
              options: [
                {
                  id: "A",
                  title: "最小方案",
                  outcome: "最快落地",
                  scope: "模块 A",
                  tradeoff: "扩展性有限",
                  verify: "单测通过",
                  roles: [roleList[0]],
                },
                {
                  id: "B",
                  title: "标准方案",
                  outcome: "结构清晰可维护",
                  scope: "模块 A 与接口",
                  tradeoff: "需补集成测试",
                  verify: "集成回归通过",
                  roles: roleList.slice(0, 2),
                },
                {
                  id: "C",
                  title: "完整方案",
                  outcome: "含安全加固与审计",
                  scope: "全链路模块",
                  tradeoff: "工期较长",
                  verify: "安全与回归全部通过",
                  roles: roleList,
                },
              ],
              recommended: "B",
              reason: "兼顾质量与交付节奏",
              revisionNote: "首版三方案",
            }),
          },
        };
      }
      if (job.kind === "pm") {
        const [g] = JSON.parse(job.prompt.split("\n").findLast((s) => s.startsWith("[{")));
        return {
          threadId: id,
          harnessId: "codex",
          status: "completed",
          result: {
            availability: "available",
            text: JSON.stringify({
              stories: [
                {
                  key: "S1",
                  goal: g.id,
                  title: "核心交付故事",
                  area: "核心模块",
                  ac: g.goal.success,
                  positive: "正向验证通过",
                  negative: "非法输入被拒绝",
                  surface: "本地页面",
                },
              ],
            }),
          },
        };
      }
      if (job.kind === "architect") {
        return {
          threadId: id,
          harnessId: "codex",
          status: "completed",
          result: {
            availability: "available",
            text: JSON.stringify({
              tasks: [
                {
                  key: "T1",
                  story: "S1",
                  role: "developer_agent",
                  title: "核心实现",
                  work: "实现功能",
                  method: "运行单元测试",
                  handoff: "提交测试输出",
                  priority: "P1",
                  evidence: ["src/index.js"],
                  depends: [],
                },
              ],
            }),
          },
        };
      }
      return {
        threadId: id,
        harnessId: "codex",
        status: "running",
        result: { availability: "pending" },
      };
    },
    async send() {},
    async messages(_project, id) {
      return { threadId: id, totalTurns: 0, turns: [] };
    },
    async archive() {},
    async groupList() {
      return {
        cliSupported: true,
        rooms: [
          {
            roomId,
            title: "ANS 迭代主群",
            defaultCwd: root,
            lastSeq: groupMessages.at(-1)?.seq || 0,
            members: [
              {
                memberId: "mem-arch",
                handle: "architect",
                displayName: "架构师",
                threadId: "thr-arch-0",
                harnessId: "claude",
                status: "active",
                roleSnapshot: { slug: "ans-architect" },
              },
              {
                memberId: "mem-prod",
                handle: "product",
                displayName: "产品经理",
                threadId: "thr-prod-0",
                harnessId: "codex",
                status: "active",
                roleSnapshot: { slug: "ans-product" },
              },
              {
                memberId: "mem-dev",
                handle: "dev",
                displayName: "开发",
                threadId: "thr-dev-0",
                harnessId: "codex",
                status: "active",
                roleSnapshot: { slug: "ans-developer" },
              },
            ],
          },
        ],
      };
    },
    async groupRead(_project, targetRoomId, fromSeq = 1, limit = 100) {
      assert.equal(targetRoomId, roomId);
      const sliced = groupMessages.filter((m) => m.seq >= fromSeq).slice(0, limit);
      return { roomId, messages: sliced, hasMore: false };
    },
    async groupPost(_project, targetRoomId, payload) {
      assert.equal(targetRoomId, roomId);
      groupPosts.push(payload);
      const seq = (groupMessages.at(-1)?.seq || 0) + 1;
      groupMessages.push({
        seq,
        senderType: payload.notice ? "system" : "user",
        senderDisplayName: payload.notice ? "System" : "用户",
        senderHandle: payload.notice ? "" : "user",
        senderThreadId: "",
        content: payload.message,
      });
      return { seq };
    },
    async groupRebind(_project, targetRoomId, payload) {
      assert.equal(targetRoomId, roomId);
      groupRebinds.push(payload);
      return { ok: true, ...payload };
    },
  };

  const prevCodexDir = process.env.CODEXHOST_DATA_DIR;
  process.env.CODEXHOST_DATA_DIR = codexDataDir;

  const handlers = new Map();
  let settings = { projectDir: root };
  const stop = activate(
    {
      dataDir,
      extensionDir: base,
      handle: (name, fn) => handlers.set(name, fn),
      readSettings: async () => settings,
    },
    async () => [],
    host,
  );

  async function rpc(method, params = {}) {
    let res = await handlers.get(method)(params);
    while (res?.ansOperation) {
      await new Promise((r) => setTimeout(r, 15));
      const status = await handlers.get("operationStatus")({
        token: res.ansOperation,
        expectedRoot: params.expectedRoot,
      });
      if (status.state === "done") return status.value;
      if (status.state === "error") throw Error(status.message);
    }
    return res;
  }

  return {
    temp,
    root,
    dataDir,
    codexDataDir,
    sourceRepo,
    roomId,
    groupPosts,
    groupRebinds,
    startedJobs,
    rpc,
    cleanup() {
      stop();
      if (prevCodexDir === undefined) delete process.env.CODEXHOST_DATA_DIR;
      else process.env.CODEXHOST_DATA_DIR = prevCodexDir;
      fs.rmSync(temp, { recursive: true, force: true });
    },
  };
}

test("ANS source loader, asset visualization, and CodexHost Role import + binding", async () => {
  // All built-in role presets must use universal CodexHost >=0.33.0 avatars (16-avatar set).
  assert.equal(BUILTIN_AVATARS.length, 16);
  for (const [roleId, preset] of Object.entries(DEFAULT_ROLE_PRESETS)) {
    assert.ok(
      preset.avatar.startsWith("builtin:") &&
        BUILTIN_AVATARS.includes(preset.avatar.slice("builtin:".length)),
      roleId + " preset avatar must be compatible with CodexHost 0.33.0: " + preset.avatar,
    );
  }
  const s = makeSandbox();
  try {
    await assert.rejects(
      () => s.rpc("harnessSaveSource", { mode: "local", localPath: "/nonexistent/ans" }),
      /不存在/,
    );
    const saved = await s.rpc("harnessSaveSource", {
      mode: "local",
      localPath: s.sourceRepo,
    });
    assert.equal(saved.mode, "local");
    assert.equal(saved.valid, true);

    const fromSource = await s.rpc("harnessInspect", { scope: "source" });
    assert.equal(fromSource.scope, "source");
    assert.ok(fromSource.roles.some((r) => r.id === "architect_agent"));
    assert.ok(fromSource.roles.some((r) => r.id === "security_agent"));
    assert.ok(fromSource.skills.some((sk) => sk.id === "story-to-tasks"));
    assert.ok(fromSource.prompts.some((p) => p.id === "AGENTS.md"));
    assert.equal(fromSource.sdd.devFlow.stages.length, 2);
    assert.equal(fromSource.sdd.policy.signals.length, 3);

    const previewRef = await s.rpc("harnessPreviewRole", {
      scope: "project",
      roleId: "architect_agent",
      slug: "ans-architect",
      name: "ANS 架构师",
      contentMode: "reference",
      harnessId: "claude",
      model: "claude-opus-4-6",
      thinkingOptionId: "high",
      avatar: "builtin:architect-otter",
      accentColor: "aqua",
    });
    assert.equal(previewRef.exists, false);
    assert.match(previewRef.markdown, /harnessId: claude/);
    assert.match(previewRef.markdown, /model: claude-opus-4-6/);
    assert.match(previewRef.markdown, /\.ai\/skills\/story-to-tasks\/SKILL\.md/);

    const imported = await s.rpc("harnessImportRole", {
      scope: "project",
      roleId: "architect_agent",
      slug: "ans-architect",
      name: "ANS 架构师",
      contentMode: "reference",
      harnessId: "claude",
      model: "claude-opus-4-6",
      thinkingOptionId: "high",
      avatar: "builtin:architect-otter",
      accentColor: "aqua",
      bindToProject: true,
    });
    assert.equal(imported.slug, "ans-architect");
    assert.equal(imported.overwritten, false);
    assert.ok(fs.existsSync(imported.filePath));
    assert.equal(
      imported.bindings.roleBindings.architect_agent.hostRole,
      "ans-architect",
    );

    // Duplicate import without overwrite fails cleanly.
    await assert.rejects(
      () =>
        s.rpc("harnessImportRole", {
          scope: "project",
          roleId: "architect_agent",
          slug: "ans-architect",
          contentMode: "inline",
          harnessId: "codex",
        }),
      /已存在同名角色/,
    );

    // Overwrite with preserveRuntime keeps original harnessId/model while updating body to inline.
    const updated = await s.rpc("harnessImportRole", {
      scope: "project",
      roleId: "architect_agent",
      slug: "ans-architect",
      contentMode: "inline",
      harnessId: "codex",
      overwrite: true,
      preserveRuntime: true,
    });
    assert.equal(updated.overwritten, true);
    const roles = listHostRoles();
    const archRole = roles.find((r) => r.slug === "ans-architect");
    assert.equal(archRole.harnessId, "claude");
    assert.equal(archRole.model, "claude-opus-4-6");
    assert.match(archRole.instructions, /Split stories with clear dependencies/);

    // Verify bindings persisted cleanly on disk.
    const savedBindings = await s.rpc("harnessSaveBindings", {
      expectedRoot: s.root,
      roleBindings: {
        developer_agent: { hostRole: "ans-dev", worktree: true },
        security_agent: { hostRole: "ans-sec" },
      },
      director: { hostRole: "ans-director" },
      groupChat: { defaultRoomId: s.roomId, autoNotice: true, autoRebind: true },
    });
    assert.equal(savedBindings.roleBindings.developer_agent.worktree, true);
    assert.equal(savedBindings.groupChat.defaultRoomId, s.roomId);
    assert.equal(readBindings({ read: (rel) => fs.readFileSync(path.join(s.root, rel), "utf8") }).director.hostRole, "ans-director");
  } finally {
    s.cleanup();
  }
});

test("Group-chat main conversation, dynamic roles with --role binding, auto-rebind, and --notice", async () => {
  const s = makeSandbox();
  try {
    await s.rpc("harnessSaveBindings", {
      expectedRoot: s.root,
      roleBindings: {
        architect_agent: { hostRole: "ans-architect" },
        security_agent: { hostRole: "ans-security" },
      },
      director: { hostRole: "ans-director" },
      groupChat: {
        defaultRoomId: s.roomId,
        autoNotice: true,
        autoRebind: true,
        seatMap: { architect_agent: "architect", product_agent: "product" },
      },
    });

    // Opening a round automatically attaches the configured default group room.
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "open",
    });
    const chatInit = await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "chat",
    });
    assert.equal(chatInit.mainKind, "group");
    assert.equal(chatInit.group.roomId, s.roomId);
    assert.equal(chatInit.group.members.length, 3);
    assert.equal(chatInit.turns.length, 1);

    // Send a message into the group room mentioning @architect and verify idempotent retry.
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "say",
      text: "请设计群聊融合方案并核对安全边界",
      token: "grp-msg-1",
      to: ["@architect"],
    });
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "say",
      text: "请设计群聊融合方案并核对安全边界",
      token: "grp-msg-1",
      to: ["@architect"],
    });
    assert.equal(
      s.groupPosts.filter((p) => !p.notice).length,
      1,
      "idempotent say posts once",
    );
    assert.deepEqual(s.groupPosts[0].to, ["@architect"]);

    // Submit the synced group intake to team analysis -> includes dynamic security_agent + role bindings!
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamRequest",
      text: "请设计群聊融合方案并核对安全边界",
      token: "team-req-1",
      chatToken: "grp-msg-1",
    });

    for (let i = 0; i < 20; i++) {
      const board = await s.rpc("read", { number: 1 });
      if (board.round?.team?.phase === "choice") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const afterTeam = await s.rpc("read", { number: 1 });
    assert.equal(afterTeam.round.team.phase, "choice");
    assert.ok(
      afterTeam.round.team.members.some((m) => m.role === "security_agent"),
      "dynamic custom role from registry.json participates in team analysis",
    );

    const archJob = s.startedJobs.find((j) => j.role === "architect_agent");
    const secJob = s.startedJobs.find((j) => j.role === "security_agent");
    const dirJob = s.startedJobs.find((j) => j.role === "director");
    assert.equal(archJob.hostRole, "ans-architect");
    assert.equal(secJob.hostRole, "ans-security");
    assert.equal(dirJob.hostRole, "ans-director");

    // Verify group seat auto-rebind ran for architect_agent and product_agent!
    assert.ok(
      s.groupRebinds.some(
        (r) => r.member === "@architect" && r.threadId === archJob.id,
      ),
      "architect seat rebound to active thread",
    );
    // Verify quiet --notice broadcast was posted when team choices completed!
    assert.ok(
      s.groupPosts.some(
        (p) => p.notice === true && p.message.includes("方案评估"),
      ),
      "team choice milestone posted as --notice",
    );

    // Pick option B and verify Goal approval notice + PM thread launch with seat rebind!
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamPick",
      option: "B",
      hash: afterTeam.round.team.hash,
      owner: "项目负责人",
    });
    assert.ok(
      s.groupPosts.some(
        (p) => p.notice === true && p.message.includes("Goal 已确认"),
      ),
      "goal approval posted as --notice",
    );

    // Unbind back to classic thread mode cleanly, and verify archive works in group mode.
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "bindGroup",
      roomId: "",
    });
    const unbound = await s.rpc("read", { number: 1 });
    assert.equal(unbound.round.mainKind, "thread");
  } finally {
    s.cleanup();
  }
});

test("Director triage: docs summary skips all 6 specialists with direct synthesis; policy guardrails enforce required roles; teamAddRole wakes one role without rerunning done roles", async () => {
  const s = makeSandbox();
  try {
    await s.rpc("roundAction", { expectedRoot: s.root, number: 1, op: "open" });

    // Case 1: Pure summary request -> 0 specialist threads, direct 3 options in 1 triage call!
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamRequest",
      text: "总结最近我们 ans 的实践方案",
      token: "triage-docs-1",
      dispatchMode: "triage",
    });
    for (let i = 0; i < 10; i++) {
      const b = await s.rpc("read", { number: 1 });
      if (b.round?.team?.phase === "choice") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const docsBoard = await s.rpc("read", { number: 1 });
    assert.equal(docsBoard.round.team.phase, "choice");
    assert.equal(docsBoard.round.team.members.length, 0, "no unnecessary specialists spawned");
    assert.equal(docsBoard.round.team.skipped.length, 4, "all 4 enabled roles skipped with reasons");
    assert.equal(s.startedJobs.filter((j) => j.kind === "adviser").length, 0);
    assert.equal(s.startedJobs.filter((j) => j.kind === "triage").length, 1);
    assert.equal(docsBoard.round.team.result.options.length, 3);

    // Case 2: API contract request -> triage picks product_agent, policy.json guardrail auto-enforces architect_agent!
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamRequest",
      text: "调整对外开放 API 契约版本",
      token: "triage-api-1",
      replace: true,
      dispatchMode: "triage",
    });
    for (let i = 0; i < 20; i++) {
      const b = await s.rpc("read", { number: 1 });
      if (b.round?.team?.phase === "choice") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const apiBoard = await s.rpc("read", { number: 1 });
    assert.equal(apiBoard.round.team.phase, "choice");
    const activeRoles = apiBoard.round.team.members.map((m) => m.role).sort();
    assert.deepEqual(
      activeRoles,
      ["architect_agent", "product_agent"],
      "only product + guardrail-enforced architect woken; developer and security stayed silent",
    );
    assert.deepEqual(apiBoard.round.team.triage.enforcedRoles, ["architect_agent"]);
    assert.ok(apiBoard.round.team.skipped.some((x) => x.role === "developer_agent"));

    // Case 3: Human clicks "+ 补充唤醒" for developer_agent -> only 1 new adviser job spawned, prior 2 reused!
    const adviserCountBefore = s.startedJobs.filter((j) => j.kind === "adviser").length;
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamAddRole",
      role: "developer_agent",
    });
    for (let i = 0; i < 15; i++) {
      const b = await s.rpc("read", { number: 1 });
      if (b.round?.team?.phase === "choice") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const afterAdd = await s.rpc("read", { number: 1 });
    assert.equal(afterAdd.round.team.phase, "choice");
    assert.equal(
      s.startedJobs.filter((j) => j.kind === "adviser").length,
      adviserCountBefore + 1,
      "only the newly added developer_agent ran; prior completed roles were reused",
    );
    assert.ok(!afterAdd.round.team.skipped.some((x) => x.role === "developer_agent"));

    // Case 4: Manual mode with 1 role skips triage completely!
    const triageBefore = s.startedJobs.filter((j) => j.kind === "triage").length;
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamRequest",
      text: "只请安全岗位核查权限模型",
      token: "manual-sec-1",
      replace: true,
      dispatchMode: "manual",
      roles: ["security_agent"],
    });
    for (let i = 0; i < 15; i++) {
      const b = await s.rpc("read", { number: 1 });
      if (b.round?.team?.phase === "choice") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const manualBoard = await s.rpc("read", { number: 1 });
    assert.equal(manualBoard.round.team.phase, "choice");
    assert.equal(s.startedJobs.filter((j) => j.kind === "triage").length, triageBefore);
    assert.deepEqual(manualBoard.round.team.members.map((m) => m.role), ["security_agent"]);
    assert.equal(manualBoard.round.team.skipped.length, 3);

    // Case 5: Adopting a triaged/manual goal projects bound hostRole onto queued jobs immediately
    // AND forwards triage skipped-roles context into architectPrompt!
    await s.rpc("harnessSaveBindings", {
      expectedRoot: s.root,
      roleBindings: {
        product_agent: { hostRole: "ans-product" },
        architect_agent: { hostRole: "ans-architect" },
        developer_agent: { hostRole: "ans-developer", worktree: true },
      },
    });
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamPick",
      option: "B",
      hash: manualBoard.round.team.hash,
      owner: "测试负责人",
    });
    const afterPick = await s.rpc("read", { number: 1 });
    const pmProjected = afterPick.round.lanes[0].jobs.find((j) => j.kind === "pm");
    assert.equal(pmProjected.hostRole, "ans-product", "queued/active PM job projects bound hostRole");

    for (let i = 0; i < 15; i++) {
      const b = await s.rpc("read", { number: 1 });
      if (b.round.lanes[0].phase === "plan") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const archJob = s.startedJobs.find((j) => j.kind === "architect");
    assert.ok(archJob, "architect job ran");
    assert.equal(archJob.hostRole, "ans-architect");
    const archPayload = JSON.parse(archJob.prompt.split("\n").findLast((l) => l.startsWith("{")));
    assert.ok(archPayload.triageContext, "triageContext forwarded to architectPrompt");
    assert.equal(archPayload.triageContext.skipped.length, 3, "skipped roles forwarded to architect");
  } finally {
    s.cleanup();
  }
});

test("Split triage vs director bindings: triage uses local decision role while synthesis keeps cloud director, with automatic fallback when triage is unbound", async () => {
  const s = makeSandbox();
  try {
    const view0 = await s.rpc("harnessInspect", { scope: "project" });
    assert.ok(view0.triageRole, "harnessInspect exposes triageRole alongside orchestrator");
    assert.equal(view0.triageRole.id, "triage");
    assert.equal(view0.triageRole.defaultSlug, "ans-local-triage");

    // Import dedicated local triage role using omp harness and auto-bind to project.
    const importedTriage = await s.rpc("harnessImportRole", {
      scope: "project",
      roleId: "triage",
      slug: "ans-local-triage",
      name: "ANS 本地分诊模型",
      harnessId: "omp",
      model: "ollama/qwen3.5:9b",
      bindToProject: true,
    });
    assert.equal(importedTriage.slug, "ans-local-triage");
    assert.equal(importedTriage.bindings.triage.hostRole, "ans-local-triage");
    const savedRole = listHostRoles().find((r) => r.slug === "ans-local-triage");
    assert.equal(savedRole.harnessId, "omp");
    assert.equal(savedRole.model, "ollama/qwen3.5:9b");
    assert.match(savedRole.instructions, /严格只读/);

    // Bind director to cloud ans-director while keeping triage on ans-local-triage.
    await s.rpc("harnessSaveBindings", {
      expectedRoot: s.root,
      director: { hostRole: "ans-director" },
      roleBindings: {
        product_agent: { hostRole: "ans-product" },
        architect_agent: { hostRole: "ans-architect" },
      },
    });

    await s.rpc("roundAction", { expectedRoot: s.root, number: 1, op: "open" });
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamRequest",
      text: "调整对外开放 API 契约版本",
      token: "split-triage-1",
      dispatchMode: "triage",
    });

    // Before first tick, queued triage job already projects ans-local-triage in teamView.
    const queuedBoard = await s.rpc("read", { number: 1 });
    assert.equal(queuedBoard.round.team.triageJob.hostRole, "ans-local-triage");

    for (let i = 0; i < 20; i++) {
      const b = await s.rpc("read", { number: 1 });
      if (b.round?.team?.phase === "choice") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const splitBoard = await s.rpc("read", { number: 1 });
    assert.equal(splitBoard.round.team.phase, "choice");
    const triageJob = s.startedJobs.find((j) => j.kind === "triage");
    const synthJob = s.startedJobs.find((j) => j.kind === "synthesis");
    assert.equal(triageJob.hostRole, "ans-local-triage", "triage runs on local decision role");
    assert.equal(synthJob.hostRole, "ans-director", "synthesis stays on cloud director role");
    assert.equal(splitBoard.round.team.triageJob.hostRole, "ans-local-triage");
    assert.equal(splitBoard.round.team.director.hostRole, "ans-director");

    // Clear triage binding -> next triage request falls back seamlessly to director (ans-director).
    await s.rpc("harnessSaveBindings", {
      expectedRoot: s.root,
      triage: { hostRole: "" },
    });
    const beforeFallback = s.startedJobs.length;
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamRequest",
      text: "总结最近我们 ans 的实践方案",
      token: "fallback-triage-1",
      replace: true,
      dispatchMode: "triage",
    });
    for (let i = 0; i < 10; i++) {
      const b = await s.rpc("read", { number: 1 });
      if (b.round?.team?.phase === "choice") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const fallbackTriage = s.startedJobs.slice(beforeFallback).find((j) => j.kind === "triage");
    assert.equal(fallbackTriage.hostRole, "ans-director", "unbound triage falls back to director");
  } finally {
    s.cleanup();
  }
});

test("Architect 1-shot self-healing auto-repair uses setJob cleanly and preserves role bindings", async () => {
  let archCalls = 0;
  const s = makeSandbox({
    onResult: (job) => {
      if (job.kind === "architect") {
        archCalls++;
        if (archCalls === 1) {
          // Deliberately emit an invalid forward dependency to trigger 1-shot auto-repair in finish()
          return {
            tasks: [
              {
                key: "T1",
                story: "S1",
                role: "developer_agent",
                title: "首个任务引用不存在前置",
                work: "触发契约自愈",
                method: "验证 setJob 自愈不报 ReferenceError",
                priority: "P1",
                handoff: "交测试验证",
                evidence: ["raw/attachments/t1.txt"],
                depends: ["T99-placeholder"],
              },
            ],
          };
        }
        return {
          tasks: [
            {
              key: "T1",
              story: "S1",
              role: "developer_agent",
              title: "自愈修复后的首个任务",
              work: "交付有效垂直切片",
              method: "运行自动化测试验证",
              priority: "P1",
              handoff: "交测试验证",
              evidence: ["raw/attachments/t1.txt"],
              depends: [],
            },
          ],
        };
      }
      return null;
    },
  });
  try {
    await s.rpc("harnessSaveBindings", {
      expectedRoot: s.root,
      director: { hostRole: "ans-director" },
      roleBindings: {
        product_agent: { hostRole: "ans-product" },
        architect_agent: { hostRole: "ans-architect", model: "gpt-6.2-sol", thinking: "high" },
        developer_agent: { hostRole: "ans-developer" },
      },
    });
    await s.rpc("roundAction", { expectedRoot: s.root, number: 1, op: "open" });
    await s.rpc("roundAction", { expectedRoot: s.root, number: 1, op: "chat" });
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamRequest",
      text: "需要新增业务规则与接口",
      token: "auto-repair-1",
      dispatchMode: "manual",
      roles: ["product_agent"],
    });
    for (let i = 0; i < 15; i++) {
      const b = await s.rpc("read", { number: 1 });
      if (b.round?.team?.phase === "choice") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const choiceBoard = await s.rpc("read", { number: 1 });
    await s.rpc("roundAction", {
      expectedRoot: s.root,
      number: 1,
      op: "teamPick",
      option: "B",
      hash: choiceBoard.round.team.hash,
      owner: "自愈测试负责人",
    });
    for (let i = 0; i < 20; i++) {
      const b = await s.rpc("read", { number: 1 });
      if (b.round?.lanes?.[0]?.phase === "plan") break;
      await s.rpc("roundTick", { expectedRoot: s.root, number: 1 });
    }
    const finalBoard = await s.rpc("read", { number: 1 });
    assert.equal(finalBoard.round.lanes[0].phase, "plan", "auto-repair recovered cleanly to plan phase");
    assert.equal(archCalls, 2, "architect ran once with invalid depends and once via 1-shot auto-repair");
    const archJobs = s.startedJobs.filter((j) => j.kind === "architect");
    assert.equal(archJobs.length, 2);
    assert.equal(archJobs[1].hostRole, "ans-architect", "repaired architect preserves hostRole");
    assert.equal(archJobs[1].model, "gpt-6.2-sol", "repaired architect preserves model");
    assert.equal(archJobs[1].thinking, "high", "repaired architect preserves thinking");
    assert.match(archJobs[1].prompt, /\[工作台自动校验纠错\]/);
  } finally {
    s.cleanup();
  }
});

test("ANS V2 guardrails: reject horizontal RED wall & micro-task explosion, accept vertical playable slices, and inject original intent + UI visual gate", () => {
  const stories = [
    { key: "S1", goal: "GOAL-001", title: "核心渲染与探索" },
    { key: "S2", goal: "GOAL-001", title: "战斗图鉴与成长" },
    { key: "S3", goal: "GOAL-001", title: "十层通关与存档" },
  ];
  const mk = (key, story, role, depends = []) => ({
    key,
    story,
    role,
    title: `${key} 标题`,
    work: "垂直切片交付内容",
    method: "运行可复核校验",
    handoff: "交接下一环节",
    priority: "P1",
    evidence: [`reports/test-results/${key.toLowerCase()}.md`],
    depends,
  });

  // 1. Horizontal RED wall (>= 3 consecutive test_agent tasks upfront) MUST be rejected
  assert.throws(
    () =>
      techTasks(
        {
          tasks: [
            mk("T1", "S1", "developer_agent", []),
            mk("T2", "S1", "test_agent", ["T1"]),
            mk("T3", "S2", "test_agent", ["T1"]),
            mk("T4", "S3", "test_agent", ["T1"]),
            mk("T5", "S1", "developer_agent", ["T2"]),
          ],
        },
        stories,
        [],
      ),
    /禁止水平红测墙/,
  );

  // 2. Micro-task explosion (> 8 tasks on a 3-story Goal) MUST be rejected
  const exploded = [mk("T1", "S1", "developer_agent", [])];
  for (let i = 2; i <= 10; i++) {
    exploded.push(mk(`T${i}`, `S${((i - 1) % 3) + 1}`, "developer_agent", [`T${i - 1}`]));
  }
  assert.throws(() => techTasks({ tasks: exploded }, stories, []), /任务拆分过碎/);

  // 3. Clean ANS V2 4-task vertical playable slice plan MUST pass
  const v2Plan = techTasks(
    {
      tasks: [
        mk("T1", "S1", "developer_agent", []),
        mk("T2", "S1", "test_agent", ["T1"]),
        mk("T3", "S2", "developer_agent", ["T2"]),
        mk("T4", "S3", "developer_agent", ["T3"]),
      ],
    },
    stories,
    [],
  );
  assert.equal(v2Plan.length, 4);

  // 4. Original user intent anti-laundering & UI visual gate block
  const uiBlock = formatOriginalIntentBlock({
    team: {
      packet: { request: "构建 2.5D 10 层魔塔迷宫 Canvas 浏览器游戏" },
      triage: { signals: ["ui_flow", "business_rule"] },
    },
  });
  assert.match(uiBlock, /\[ANS V2 用户原始诉求与体验防稀释锚点\]/);
  assert.match(uiBlock, /2\.5D 10 层魔塔/);
  assert.match(uiBlock, /\[ANS V2 前端视觉与真实浏览器门禁\]/);
  assert.match(uiBlock, /1280×800/);

  const cliBlock = formatOriginalIntentBlock({
    team: {
      packet: { request: "新增后端对账命令行工具，输出 JSON" },
      triage: { signals: ["business_rule"] },
    },
  });
  assert.match(cliBlock, /\[ANS V2 用户原始诉求与体验防稀释锚点\]/);
  assert.doesNotMatch(cliBlock, /\[ANS V2 前端视觉与真实浏览器门禁\]/);
});

test("ANS V2.1: verify-phase evidence, ADR Outcome Retrofill canonical hash parity, UI T1 routing, and warm thread reuse", async () => {
  // 1. Canonical ADR decision hashing ignores Outcome Retrofill bookkeeping but catches real decision edits
  const adrRef = "wiki/decisions/DEC-ITER-1-AAA12345.md";
  const adrBefore = [
    "---",
    "id: DEC-ITER-1-AAA12345",
    "type: adr",
    "title: 方案拍板",
    "status: accepted",
    "goal: GOAL-001",
    "outcome_status: pending",
    "created_at: '2026-12-08'",
    "updated_at: '2026-12-08'",
    "---",
    "# Context",
    "",
    "构建 10 层 2.5D 魔塔。",
    "",
    "# Decision",
    "",
    "- **采纳选项**：`B` · 均衡方案",
    "",
    "## Outcome Retrofill",
    "",
    "- 待本目标完成独立回归或人工 Review 后自动回填结果。",
    "",
    "# Related WorkItems",
    "",
    "- Goal: `GOAL-001`",
    "",
  ].join("\n");
  const adrAfterRetrofill = adrBefore
    .replace("outcome_status: pending", "outcome_status: validated")
    .replace("updated_at: '2026-12-08'", "updated_at: '2026-12-09'")
    .replace(
      "- 待本目标完成独立回归或人工 Review 后自动回填结果。",
      "- [2026-12-09 01:00Z] 阶段 `independent-regression` · 实测结论：**PASS**",
    );
  const adrTampered = adrAfterRetrofill.replace("均衡方案", "篡改后的激进方案");

  const canonBefore = canonicalDecisionText(adrRef, adrBefore);
  const canonAfter = canonicalDecisionText(adrRef, adrAfterRetrofill);
  const canonTampered = canonicalDecisionText(adrRef, adrTampered);
  assert.equal(canonBefore, canonAfter, "Outcome Retrofill must not change canonical ADR hash");
  assert.notEqual(canonBefore, canonTampered, "Real decision edit must change canonical ADR hash");

  // 2. Cross-language SHA-256 parity against real AI-Native-Scrum evidence.py (when sibling repo is present)
  const siblingAns = path.resolve(base, "../../AI-Native-Scrum/codexhost_task_board");
  const ansCandidates = [siblingAns, path.resolve(base, "../AI-Native-Scrum")];
  const ansWithInit = ansCandidates.find((d) => fs.existsSync(path.join(d, "initdir.sh")));
  if (ansWithInit) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ans-v21-parity-"));
    try {
      const embedded = extractInitdirFiles(path.join(ansWithInit, "initdir.sh"));
      const evScript = embedded[".ai/tools/evidence.py"];
      assert.ok(evScript, "initdir.sh embeds evidence.py");
      const evPath = path.join(tmp, "evidence.py");
      fs.writeFileSync(evPath, evScript);
      fs.mkdirSync(path.join(tmp, "wiki/decisions"), { recursive: true });
      fs.writeFileSync(path.join(tmp, adrRef), adrBefore);
      const pyHashBefore = execFileSync(
        "python3",
        [
          "-c",
          "import importlib.util,pathlib,sys;s=importlib.util.spec_from_file_location('e',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(m.digest_inputs(pathlib.Path(sys.argv[2]).resolve(),[sys.argv[3]])[sys.argv[3]])",
          evPath,
          tmp,
          adrRef,
        ],
        { encoding: "utf8" },
      ).trim();
      assert.equal(
        pyHashBefore,
        hash(canonBefore),
        "Python evidence.py and Node project.mjs must compute byte-for-byte identical ADR canonical SHA-256",
      );
      fs.writeFileSync(path.join(tmp, adrRef), adrAfterRetrofill);
      const pyHashAfter = execFileSync(
        "python3",
        [
          "-c",
          "import importlib.util,pathlib,sys;s=importlib.util.spec_from_file_location('e',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(m.digest_inputs(pathlib.Path(sys.argv[2]).resolve(),[sys.argv[3]])[sys.argv[3]])",
          evPath,
          tmp,
          adrRef,
        ],
        { encoding: "utf8" },
      ).trim();
      assert.equal(pyHashAfter, pyHashBefore, "Python evidence.py hash must stay stable after Outcome Retrofill");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // 3. projectView recognizes phase="verify" evidence and survives Outcome Retrofill on DEC-*.md
  const s = makeSandbox();
  try {
    fs.writeFileSync(
      path.join(s.root, "raw/goals/GOAL-001.md"),
      "---\nid: GOAL-001\nstatus: approved\ngoal_owner: Owner\napproval:\n  by: Owner\n  at: 2026-12-08\n  ref: chat\n---\n# Goal\n## GSC-01\n可玩验证\n## Acceptance Record\n| At | Scope | Decision | By | Ref |\n|---|---|---|---|---|\n",
    );
    fs.writeFileSync(
      path.join(s.root, "wiki/workitems/STORY-001.md"),
      [
        "---",
        "id: STORY-001",
        "status: ready",
        "goal_success_criteria: [GOAL-001#GSC-01]",
        "---",
        "# Story",
        "## AC-01",
        "可运行",
        "```json requirement-contract",
        JSON.stringify({ links: { "AC-01": { goal: ["GOAL-001#GSC-01"], tests: ["TC-P-01"] } } }),
        "```",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(s.root, "wiki/workitems/TASK-001.md"),
      [
        "---",
        "id: TASK-001",
        "status: review",
        "parent_story: STORY-001",
        "goal_success_criteria: [GOAL-001#GSC-01]",
        "acceptance_criteria: [AC-01]",
        "agent_role: developer_agent",
        "required_evidence: []",
        "---",
        "# Task 1",
      ].join("\n"),
    );
    fs.mkdirSync(path.join(s.root, "wiki/decisions"), { recursive: true });
    fs.mkdirSync(path.join(s.root, "src"), { recursive: true });
    fs.mkdirSync(path.join(s.root, "tests"), { recursive: true });
    fs.mkdirSync(path.join(s.root, "raw/evidence/TASK-001"), { recursive: true });
    fs.writeFileSync(path.join(s.root, "src/app.mjs"), "export const ok = true;\n");
    fs.writeFileSync(path.join(s.root, "tests/app.test.mjs"), "import '../src/app.mjs';\n");
    fs.writeFileSync(path.join(s.root, adrRef), adrBefore);
    const logRel = "raw/evidence/TASK-001/20261208T010000Z-verify.log";
    const evRel = "raw/evidence/TASK-001/20261208T010000Z-verify.json";
    fs.writeFileSync(path.join(s.root, logRel), "PASS 1\n");
    const srcDisk = disk(s.root);
    fs.writeFileSync(
      path.join(s.root, evRel),
      JSON.stringify({
        task: "TASK-001",
        phase: "verify",
        valid: true,
        result: "PASS",
        exit_code: 0,
        started_at: "2026-12-08T01:00:00Z",
        log: logRel,
        covers: ["STORY-001#TC-P-01"],
        tests: [{ path: "tests/app.test.mjs", sha256: srcDisk.digest("tests/app.test.mjs") }],
        inputs: [
          { path: "src/app.mjs", sha256: srcDisk.digest("src/app.mjs") },
          { path: adrRef, sha256: hash(canonBefore) },
        ],
      }),
    );
    const graphStub = {
      schema: "work-graph/v1",
      human_acceptance_inferred: false,
      generated_at: "2026-12-08T01:00:00Z",
      findings: [],
      nodes: [
        { id: "goal:GOAL-001", kind: "goal", ref: "raw/goals/GOAL-001.md" },
        { id: "workitem:STORY-001", kind: "workitem", ref: "wiki/workitems/STORY-001.md" },
        { id: "workitem:TASK-001", kind: "workitem", ref: "wiki/workitems/TASK-001.md" },
        { id: "evidence:TASK-001:1", kind: "evidence", ref: evRel },
      ],
      edges: [
        { source: "workitem:TASK-001", target: "evidence:TASK-001:1", relation: "proved_by" },
      ],
    };
    const stubSrc = { ...srcDisk, graph: () => graphStub };
    const viewBefore = projectView(stubSrc);
    assert.deepEqual(viewBefore.cards[0].gaps, [], "phase=verify with current hashes must produce zero gaps");
    assert.equal(viewBefore.goals[0].coverage.valid, 1);

    // Run real Outcome Retrofill on DEC-ITER-1-AAA12345.md -> must remain 0 gaps!
    retrofillDecisionOutcomes(s.root, 1, "GOAL-001", {
      stage: "independent-regression",
      result: "PASS",
      ref: "wiki/reviews/REV-GOAL-001-ITER-1-1.md",
      summary: "全部通过",
    });
    const viewAfterRetro = projectView(stubSrc);
    assert.deepEqual(
      viewAfterRetro.cards[0].gaps,
      [],
      "Outcome Retrofill on DEC-*.md must NOT invalidate phase=verify evidence",
    );

    // Tampering with actual # Decision text MUST immediately trigger gap!
    fs.writeFileSync(path.join(s.root, adrRef), adrTampered);
    const viewTampered = projectView(stubSrc);
    assert.ok(viewTampered.cards[0].gaps.length > 0, "Tampering with ADR decision body must invalidate evidence");

    // 4. UI Hybrid Visual Foundation routing (architect tier escalation vs same-tier retention)
    const hostRolesMock = [
      { slug: "role-arch-high", harnessId: "codex", model: "gpt-6.2-sol", thinkingOptionId: "high" },
      { slug: "role-dev-low", harnessId: "codex", model: "gpt-5.6-luna", thinkingOptionId: "low" },
      { slug: "role-dev-high", harnessId: "codex", model: "gpt-6.2-sol", thinkingOptionId: "high" },
    ];
    fs.mkdirSync(path.join(s.root, ".ai"), { recursive: true });
    // Hybrid team: arch=high, dev=low
    fs.writeFileSync(
      path.join(s.root, ".ai/runtime-bindings.json"),
      JSON.stringify({
        roleBindings: {
          architect_agent: { hostRole: "role-arch-high" },
          developer_agent: { hostRole: "role-dev-low" },
        },
      }),
    );
    const uiLane = {
      team: {
        packet: { request: "构建 2.5D 10 层魔塔 Canvas 浏览器游戏" },
        triage: { signals: ["ui_flow", "business_rule"] },
      },
      tasks: ["TASK-001", "TASK-002", "TASK-003"],
      implementation: {
        "TASK-001": { role: "developer_agent", depends: [] },
        "TASK-002": { role: "test_agent", depends: ["TASK-001"] },
        "TASK-003": { role: "developer_agent", depends: ["TASK-002"] },
      },
    };
    const rT1 = resolveBuildRuntimeBinding(
      srcDisk,
      uiLane,
      { kind: "build", role: "developer_agent", task: "TASK-001" },
      "developer_agent",
      hostRolesMock,
    );
    assert.equal(rT1.routedFromRole, "architect_agent");
    assert.equal(rT1.routeReason, "ui_visual_foundation");
    assert.equal(rT1.binding.hostRole, "role-arch-high");

    // Downstream T3 must stay on eco developer_agent!
    const rT3 = resolveBuildRuntimeBinding(
      srcDisk,
      uiLane,
      { kind: "build", role: "developer_agent", task: "TASK-003" },
      "developer_agent",
      hostRolesMock,
    );
    assert.equal(rT3.routedFromRole, "");
    assert.equal(rT3.binding.hostRole, "role-dev-low");

    // Non-UI goal must keep T1 on developer_agent!
    const cliLane = {
      ...uiLane,
      team: { packet: { request: "实现后台对账 CLI 工具" }, triage: { signals: ["business_rule"] } },
    };
    const rCliT1 = resolveBuildRuntimeBinding(
      srcDisk,
      cliLane,
      { kind: "build", role: "developer_agent", task: "TASK-001" },
      "developer_agent",
      hostRolesMock,
    );
    assert.equal(rCliT1.routedFromRole, "");
    assert.equal(rCliT1.binding.hostRole, "role-dev-low");

    // Same-tier Full High team: arch=high, dev=high -> keep T1 on developer_agent so T1..T5 share 1 warm thread!
    fs.writeFileSync(
      path.join(s.root, ".ai/runtime-bindings.json"),
      JSON.stringify({
        roleBindings: {
          architect_agent: { hostRole: "role-arch-high" },
          developer_agent: { hostRole: "role-dev-high" },
        },
      }),
    );
    const rSameTier = resolveBuildRuntimeBinding(
      srcDisk,
      uiLane,
      { kind: "build", role: "developer_agent", task: "TASK-001" },
      "developer_agent",
      hostRolesMock,
    );
    assert.equal(rSameTier.routedFromRole, "");
    assert.equal(rSameTier.binding.hostRole, "role-dev-high");

    // 5. Cross-slice warm thread candidate matching, isolation, error exclusion, and max depth cap
    const warmLane = {
      jobs: {
        j1: {
          key: "j1", kind: "build", task: "TASK-001", role: "developer_agent",
          hostRole: "role-arch-high", status: "done", thread: "thr-t1",
          finished: "2026-12-08T01:00:00Z", reuseDepth: 0, completedTurnId: "turn-1",
        },
        j2: {
          key: "j2", kind: "build", task: "TASK-002", role: "test_agent",
          hostRole: "role-test-high", status: "done", thread: "thr-t2",
          finished: "2026-12-08T01:05:00Z", reuseDepth: 0, completedTurnId: "turn-2",
        },
        j3: {
          key: "j3", kind: "build", task: "TASK-003", role: "developer_agent",
          hostRole: "role-dev-low", status: "done", thread: "thr-eco",
          finished: "2026-12-08T01:10:00Z", reuseDepth: 0, completedTurnId: "turn-3",
        },
      },
    };
    // T4 (role-dev-low) reuses thr-eco (NOT thr-t1 which had role-arch-high, and NOT thr-t2 test_agent)
    const candT4 = findWarmBuildCandidate(warmLane, {
      key: "j4", kind: "build", task: "TASK-004", role: "developer_agent", hostRole: "role-dev-low",
    });
    assert.equal(candT4?.thread, "thr-eco");
    assert.equal(candT4?.task, "TASK-003");
    // test_agent never reuses threads
    assert.equal(
      findWarmBuildCandidate(warmLane, {
        key: "jTest", kind: "build", task: "TASK-009", role: "test_agent", hostRole: "role-test-high",
      }),
      null,
    );
    // Worktree job never reuses threads
    assert.equal(
      findWarmBuildCandidate(warmLane, {
        key: "jWt", kind: "build", task: "TASK-004", role: "developer_agent", hostRole: "role-dev-low", worktree: "ans/iter-1",
      }),
      null,
    );
    // Max depth cap (depth 3 = 4 slices on same thread -> stops reusing)
    warmLane.jobs.j4 = {
      key: "j4", kind: "build", task: "TASK-004", role: "developer_agent",
      hostRole: "role-dev-low", status: "done", thread: "thr-eco",
      finished: "2026-12-08T01:15:00Z", reuseDepth: 3, completedTurnId: "turn-4",
    };
    assert.equal(
      findWarmBuildCandidate(warmLane, {
        key: "j5", kind: "build", task: "TASK-005", role: "developer_agent", hostRole: "role-dev-low",
      }),
      null,
      "Must roll over to a fresh thread after 4 slices (reuseDepth >= 3)",
    );
    // Errored latest turn on thread excludes that thread from reuse
    warmLane.jobs.j4.reuseDepth = 1;
    warmLane.jobs.j4.status = "error";
    assert.equal(
      findWarmBuildCandidate(warmLane, {
        key: "j5", kind: "build", task: "TASK-005", role: "developer_agent", hostRole: "role-dev-low",
      }),
      null,
      "Must not reuse a thread whose latest turn errored",
    );

    // 6. computeIterationMetrics deduplicates tokens across warm-reused jobs sharing a threadId
    const metrics = computeIterationMetrics(s.root, {
      number: 1,
      phase: "review",
      jobs: {},
      lanes: {
        "GOAL-001": {
          jobs: {
            a: { role: "developer_agent", thread: "thr-shared", usage: { totalTokens: 100000 } },
            b: { role: "developer_agent", thread: "thr-shared", reusedThread: true, usage: { totalTokens: 180000 } },
            c: { role: "test_agent", thread: "thr-test", usage: { totalTokens: 50000 } },
          },
        },
      },
    });
    assert.equal(metrics.totalTokens, 230000, "Must take max cumulative tokens per shared threadId instead of double-counting");
    assert.equal(metrics.warmReusedJobs, 1);
  } finally {
    s.cleanup();
  }
});

test("ANS V2.1 end-to-end: rounds.mjs escalates UI T1 to architect tier, reuses warm eco thread across T3->T4 with stale-turn guard, and falls back on THREAD_BUSY for T5", async () => {
  const s = makeSandbox();
  try {
    // Write fake CodexHost role specs for hybrid tier resolution (arch=high, dev=low)
    const rolesDir = path.join(s.codexDataDir, "roles");
    fs.mkdirSync(rolesDir, { recursive: true });
    fs.writeFileSync(
      path.join(rolesDir, "v21-arch-high.md"),
      "---\nname: V21 Arch\nharnessId: codex\nmodel: gpt-6.2-sol\nthinkingOptionId: high\n---\nArch\n",
    );
    fs.writeFileSync(
      path.join(rolesDir, "v21-dev-low.md"),
      "---\nname: V21 Dev\nharnessId: codex\nmodel: gpt-5.6-luna\nthinkingOptionId: low\n---\nDev\n",
    );
    fs.writeFileSync(
      path.join(rolesDir, "v21-test-high.md"),
      "---\nname: V21 Test\nharnessId: codex\nmodel: gpt-6.2-sol\nthinkingOptionId: high\n---\nTest\n",
    );
    fs.mkdirSync(path.join(s.root, "reports/test-results"), { recursive: true });
    for (const f of ["t1.md", "t2.md", "t3.md", "t4.md", "t5.md"]) {
      fs.writeFileSync(path.join(s.root, "reports/test-results", f), "ok\n");
    }

    const startLog = [];
    const continueLog = [];
    const threadState = new Map();
    let seq = 0;

    const customHost = {
      async start(_root, job) {
        seq++;
        const id = "thr-v21-" + seq;
        const turnId = "turn-" + seq + "-1";
        startLog.push({ id, kind: job.kind, task: job.task, role: job.role, hostRole: job.hostRole, prompt: job.prompt });
        let output;
        if (job.kind === "adviser") {
          output = {
            finding: "UI 2.5D 魔塔评估完成",
            advice: "采用垂直可玩切片并保留立体视觉标准",
            check: "1280x800 与 1440x900 浏览器实测通过",
          };
        } else if (job.kind === "synthesis") {
          output = {
            goal: {
              title: "2.5D 魔塔",
              outcome: "可玩的 10 层 2.5D 魔塔",
              scope: "Canvas + 战斗 + 存档",
              constraints: "零外部依赖",
              success: "双视口浏览器通关",
            },
            options: [
              { id: "A", title: "最小原型", outcome: "先跑通 3 层", scope: "3F", tradeoff: "内容少", verify: "浏览器通过", roles: ["product_agent"] },
              { id: "B", title: "垂直切片", outcome: "10 层可玩切片", scope: "10F", tradeoff: "均衡稳健", verify: "双视口浏览器通关", roles: ["product_agent"] },
              { id: "C", title: "完整强化", outcome: "全功能扩展", scope: "10F+", tradeoff: "周期较长", verify: "全量回归通过", roles: ["product_agent"] },
            ],
            recommended: "B",
            reason: "均衡质量与节奏",
            revisionNote: "V2.1 首版方案",
          };
        } else if (job.kind === "pm") {
          const [g] = JSON.parse(job.prompt.split("\n").findLast((s) => s.startsWith("[{")));
          output = {
            stories: [
              { key: "S1", goal: g.id, title: "视觉与探索", area: "UI", ac: "真 2.5D", positive: "可玩", negative: "撞墙阻拦", surface: "Canvas" },
              { key: "S2", goal: g.id, title: "战斗与通关", area: "Game", ac: "确定性战斗", positive: "击败 Boss", negative: "战死重开", surface: "HUD" },
            ],
          };
        } else if (job.kind === "architect") {
          output = {
            tasks: [
              { key: "T1", story: "S1", role: "developer_agent", title: "2.5D 视觉基座", work: "渲染引擎", method: "浏览器校验", handoff: "交测试", priority: "P1", evidence: ["reports/test-results/t1.md"], depends: [] },
              { key: "T2", story: "S1", role: "test_agent", title: "可执行黑盒规格", work: "E2E套件", method: "node --test", handoff: "交开发", priority: "P1", evidence: ["reports/test-results/t2.md"], depends: ["T1"] },
              { key: "T3", story: "S2", role: "developer_agent", title: "战斗与图鉴", work: "战斗结算", method: "node --test", handoff: "交下切片", priority: "P1", evidence: ["reports/test-results/t3.md"], depends: ["T2"] },
              { key: "T4", story: "S2", role: "developer_agent", title: "成长与10层", work: "10层通关", method: "node --test", handoff: "交下切片", priority: "P1", evidence: ["reports/test-results/t4.md"], depends: ["T3"] },
              { key: "T5", story: "S2", role: "developer_agent", title: "存档与终局", work: "本地存档", method: "node --test", handoff: "交回归", priority: "P1", evidence: ["reports/test-results/t5.md"], depends: ["T4"] },
            ],
          };
        } else if (job.kind === "build") {
          const idx = job.task.slice(-1);
          output = { outcome: "delivered", summary: job.task + " done", evidence: [`reports/test-results/t${idx}.md`] };
        } else {
          output = { ok: true };
        }
        threadState.set(id, {
          turnId,
          stalePollsLeft: 0,
          output,
          usage: { totalTokens: 10000 },
        });
        return id;
      },
      async continue(_root, threadId, job) {
        continueLog.push({ threadId, task: job.task, role: job.role, hostRole: job.hostRole, prompt: job.prompt });
        // Simulate THREAD_BUSY on T5 to test automatic fallback to host.start()
        if (job.task === "TASK-005") {
          throw Error("CodexHost：THREAD_BUSY");
        }
        const st = threadState.get(threadId);
        const prevTurnId = st.turnId;
        const nextTurnId = prevTurnId + "-cont";
        // Simulate 1 stale poll returning the previous completed turn before new turn completes!
        st.pendingNext = {
          turnId: nextTurnId,
          output: { outcome: "delivered", summary: job.task + " warm-reused", evidence: ["reports/test-results/t4.md"] },
          usage: { totalTokens: 14500 },
        };
        st.stalePollsLeft = 1;
        return { threadId, turnId: nextTurnId, delivery: "started", previousTurnId: prevTurnId };
      },
      async result(_root, id) {
        const st = threadState.get(id);
        if (st.pendingNext) {
          if (st.stalePollsLeft > 0) {
            st.stalePollsLeft--;
            // Return the OLD completed turn snapshot — poll() MUST ignore this stale snapshot!
            return {
              threadId: id,
              harnessId: "codex",
              status: "completed",
              turn: { turnId: st.turnId, status: "completed" },
              result: { availability: "available", text: JSON.stringify(st.output) },
              usage: st.usage,
            };
          }
          st.turnId = st.pendingNext.turnId;
          st.output = st.pendingNext.output;
          st.usage = st.pendingNext.usage;
          delete st.pendingNext;
        }
        return {
          threadId: id,
          harnessId: "codex",
          status: "completed",
          turn: { turnId: st.turnId, status: "completed" },
          result: { availability: "available", text: JSON.stringify(st.output) },
          usage: st.usage,
        };
      },
      async send() {},
      async messages(_root, id) { return { threadId: id, totalTurns: 0, turns: [] }; },
      async archive() {},
    };

    const handlers2 = new Map();
    const stop2 = activate(
      {
        dataDir: s.dataDir,
        extensionDir: base,
        handle: (name, fn) => handlers2.set(name, fn),
        readSettings: async () => ({ projectDir: s.root }),
      },
      async () => [],
      customHost,
    );
    const rpc2 = async (method, params = {}) => {
      let res = await handlers2.get(method)(params);
      while (res?.ansOperation) {
        await new Promise((r) => setTimeout(r, 10));
        const st = await handlers2.get("operationStatus")({ token: res.ansOperation, expectedRoot: params.expectedRoot });
        if (st.state === "done") return st.value;
        if (st.state === "error") throw Error(st.message);
      }
      return res;
    };
    try {
      await rpc2("harnessSaveBindings", {
        expectedRoot: s.root,
        director: { hostRole: "v21-arch-high" },
        roleBindings: {
          product_agent: { hostRole: "v21-dev-low" },
          architect_agent: { hostRole: "v21-arch-high" },
          developer_agent: { hostRole: "v21-dev-low" },
          test_agent: { hostRole: "v21-test-high" },
        },
      });
      await rpc2("roundAction", { expectedRoot: s.root, number: 1, op: "open" });
      await rpc2("roundAction", { expectedRoot: s.root, number: 1, op: "chat" });
      await rpc2("roundAction", {
        expectedRoot: s.root,
        number: 1,
        op: "teamRequest",
        text: "构建 2.5D 10 层魔塔 Canvas 浏览器游戏",
        token: "v21-e2e-1",
        dispatchMode: "manual",
        roles: ["product_agent"],
      });
      for (let i = 0; i < 15; i++) {
        const b = await rpc2("read", { number: 1 });
        if (b.round?.team?.phase === "choice") break;
        await rpc2("roundTick", { expectedRoot: s.root, number: 1 });
      }
      const ch = await rpc2("read", { number: 1 });
      await rpc2("roundAction", {
        expectedRoot: s.root,
        number: 1,
        op: "teamPick",
        option: "B",
        hash: ch.round.team.hash,
        owner: "V21Owner",
      });
      for (let i = 0; i < 20; i++) {
        const b = await rpc2("read", { number: 1 });
        if (b.round?.lanes?.[0]?.phase === "plan") break;
        await rpc2("roundTick", { expectedRoot: s.root, number: 1 });
      }
      const pl = await rpc2("read", { number: 1 });
      const lane0 = pl.round.lanes[0];
      await rpc2("roundAction", {
        expectedRoot: s.root,
        number: 1,
        lane: lane0.goals[0],
        op: "build",
        hash: lane0.planHash,
        included: lane0.plan.map((t) => t.key),
      });
      for (let i = 0; i < 40; i++) {
        const b = await rpc2("read", { number: 1 });
        if (b.round?.lanes?.[0]?.phase === "built") break;
        await rpc2("roundTick", { expectedRoot: s.root, number: 1 });
      }
      const built = await rpc2("read", { number: 1 });
      assert.equal(built.round.lanes[0].phase, "built", "All 5 slices completed to built");
      const laneJobs = built.round.lanes[0].jobs.filter((j) => j.kind === "build");
      const byTask = Object.fromEntries(laneJobs.map((j) => [j.task, j]));

      // T1 escalated to v21-arch-high (architect_agent)!
      assert.equal(byTask["TASK-001"].hostRole, "v21-arch-high");
      assert.equal(byTask["TASK-001"].routedFromRole, "architect_agent");
      assert.equal(byTask["TASK-001"].routeReason, "ui_visual_foundation");
      assert.match(startLog.find((x) => x.task === "TASK-001").prompt, /\[ANS V2\.1 UI 视觉基座升级路由\]/);

      // T2 isolated test_agent on v21-test-high!
      assert.equal(byTask["TASK-002"].hostRole, "v21-test-high");
      assert.notEqual(byTask["TASK-002"].thread, byTask["TASK-001"].thread);

      // T3 started eco developer thread on v21-dev-low!
      assert.equal(byTask["TASK-003"].hostRole, "v21-dev-low");
      assert.notEqual(byTask["TASK-003"].thread, byTask["TASK-001"].thread);
      assert.equal(byTask["TASK-003"].reusedThread, undefined);

      // T4 reused T3's warm thread via host.continue() AND waited past stale previousTurnId!
      assert.equal(byTask["TASK-004"].thread, byTask["TASK-003"].thread);
      assert.equal(byTask["TASK-004"].reusedThread, true);
      assert.equal(byTask["TASK-004"].reusedFromTask, "TASK-003");
      assert.equal(byTask["TASK-004"].summary, "TASK-004 warm-reused");
      assert.match(continueLog.find((x) => x.task === "TASK-004").prompt, /\[ANS V2\.1 热会话接续\]/);

      // T5 attempted continue(), hit THREAD_BUSY, and gracefully fell back to fresh host.start()!
      assert.equal(continueLog.some((x) => x.task === "TASK-005"), true);
      assert.notEqual(byTask["TASK-005"].thread, byTask["TASK-004"].thread);
      assert.equal(byTask["TASK-005"].reusedThread, undefined);
      assert.equal(byTask["TASK-005"].status, "done");
    } finally {
      stop2();
    }
  } finally {
    s.cleanup();
  }
});

test("ANS V2.2: warm-thread prior-token circuit breaker (<2M) and hybrid 2-strike auto-escalation", async () => {
  assert.equal(WARM_REUSE_MAX_PRIOR_TOKENS, 2_000_000);
  assert.equal(ESCALATION_STRIKE_THRESHOLD, 2);

  const s = makeSandbox();
  try {
    const srcDisk = disk(s.root);
    const rolesDir = path.join(s.codexDataDir, "roles");
    fs.mkdirSync(rolesDir, { recursive: true });
    fs.writeFileSync(
      path.join(rolesDir, "v22-arch-high.md"),
      "---\nname: V22 Arch\nharnessId: codex\nmodel: gpt-6.2-sol\nthinkingOptionId: high\n---\nArch\n",
    );
    fs.writeFileSync(
      path.join(rolesDir, "v22-dev-low.md"),
      "---\nname: V22 Dev\nharnessId: codex\nmodel: gpt-5.6-luna\nthinkingOptionId: low\n---\nDev\n",
    );
    fs.writeFileSync(
      path.join(rolesDir, "v22-test-high.md"),
      "---\nname: V22 Test\nharnessId: codex\nmodel: gpt-6.2-sol\nthinkingOptionId: high\n---\nTest\n",
    );

    // 1. Unit checks for evaluateWarmBuildCandidate prior-token threshold
    const heavyLane = {
      jobs: {
        j3: {
          key: "j3", kind: "build", task: "TASK-003", role: "developer_agent",
          hostRole: "v22-dev-low", status: "done", thread: "thr-heavy",
          finished: "2026-12-08T01:00:00Z", reuseDepth: 0, usage: { totalTokens: 3_650_000 },
        },
      },
    };
    const overEval = evaluateWarmBuildCandidate(heavyLane, {
      key: "j4", kind: "build", task: "TASK-004", role: "developer_agent", hostRole: "v22-dev-low",
    });
    assert.equal(overEval.candidate, null, "Heavy prior thread (>=2M) must not be reused");
    assert.equal(overEval.skippedReason, "prior_tokens_exceeded");
    assert.equal(overEval.skippedTask, "TASK-003");
    assert.equal(overEval.skippedTokens, 3_650_000);

    const leanLane = {
      jobs: {
        j3: {
          key: "j3", kind: "build", task: "TASK-003", role: "developer_agent",
          hostRole: "v22-dev-low", status: "done", thread: "thr-lean",
          finished: "2026-12-08T01:00:00Z", reuseDepth: 0, usage: { totalTokens: 1_200_000 },
        },
      },
    };
    const leanEval = evaluateWarmBuildCandidate(leanLane, {
      key: "j4", kind: "build", task: "TASK-004", role: "developer_agent", hostRole: "v22-dev-low",
    });
    assert.equal(leanEval.candidate?.thread, "thr-lean", "Lean prior thread (<2M) must be reused");
    assert.equal(leanEval.skippedReason, "");

    // 2. Unit checks for resolveEscalatedRetryBinding (1 strike vs 2 strikes vs dispatch-error vs same-tier)
    fs.mkdirSync(path.join(s.root, ".ai"), { recursive: true });
    fs.writeFileSync(
      path.join(s.root, ".ai/runtime-bindings.json"),
      JSON.stringify({
        roleBindings: {
          architect_agent: { hostRole: "v22-arch-high" },
          developer_agent: { hostRole: "v22-dev-low" },
        },
      }),
    );
    const hostRolesMock = [
      { slug: "v22-arch-high", harnessId: "codex", model: "gpt-6.2-sol", thinkingOptionId: "high" },
      { slug: "v22-dev-low", harnessId: "codex", model: "gpt-5.6-luna", thinkingOptionId: "low" },
    ];
    const fail1 = {
      key: "f1", kind: "build", task: "TASK-003", role: "developer_agent",
      hostRole: "v22-dev-low", status: "error",
    };
    const dispErr = {
      key: "d1", kind: "build", task: "TASK-003", role: "developer_agent",
      hostRole: "v22-dev-low", status: "dispatch-error",
    };
    const strike1 = resolveEscalatedRetryBinding(srcDisk, { jobs: { f1: fail1, d1: dispErr } }, fail1, hostRolesMock);
    assert.equal(strike1.escalate, false, "1 execution error + 1 dispatch-error must not escalate yet");
    assert.equal(strike1.priorStrikes, 1);

    const fail2 = {
      key: "f2", kind: "build", task: "TASK-003", role: "developer_agent",
      hostRole: "v22-dev-low", status: "error",
    };
    const strike2 = resolveEscalatedRetryBinding(srcDisk, { jobs: { f1: fail1, f2: fail2 } }, fail2, hostRolesMock);
    assert.equal(strike2.escalate, true, "2 consecutive execution errors on eco tier must auto-escalate");
    assert.equal(strike2.routedFromRole, "architect_agent");
    assert.equal(strike2.routeReason, "two_strike_escalation");
    assert.equal(strike2.binding.hostRole, "v22-arch-high");
    assert.equal(strike2.priorStrikes, 2);

    // 3. End-to-end rounds.mjs flow: T3 fails 2x on eco -> attempt 3 escalates to arch;
    //    T4 finishes heavy (2.6M) -> T5 rolls over to fresh thread (0.6M) -> T6 reuses T5's warm thread!
    fs.mkdirSync(path.join(s.root, "reports/test-results"), { recursive: true });
    for (const f of ["t1.md", "t2.md", "t3.md", "t4.md", "t5.md", "t6.md"]) {
      fs.writeFileSync(path.join(s.root, "reports/test-results", f), "ok\n");
    }
    const starts = [];
    const continues = [];
    const tState = new Map();
    let seq = 0;
    let t3Attempts = 0;

    const host22 = {
      async start(_root, job) {
        seq++;
        const id = "thr-v22-" + seq;
        const turnId = "turn-" + seq + "-1";
        starts.push({ id, kind: job.kind, task: job.task, hostRole: job.hostRole, prompt: job.prompt });
        let output;
        let tokens = 400_000;
        if (job.kind === "adviser") {
          output = { finding: "OK", advice: "垂直切片", check: "通过" };
        } else if (job.kind === "synthesis") {
          output = {
            goal: { title: "CLI 规则引擎", outcome: "核心引擎", scope: "核心模块", constraints: "零依赖", success: "单测全绿" },
            options: [
              { id: "A", title: "最小", outcome: "最小", scope: "A", tradeoff: "少", verify: "过", roles: ["product_agent"] },
              { id: "B", title: "均衡", outcome: "均衡", scope: "B", tradeoff: "稳", verify: "过", roles: ["product_agent"] },
              { id: "C", title: "完整", outcome: "完整", scope: "C", tradeoff: "重", verify: "过", roles: ["product_agent"] },
            ],
            recommended: "B", reason: "均衡", revisionNote: "V2.2",
          };
        } else if (job.kind === "pm") {
          const [g] = JSON.parse(job.prompt.split("\n").findLast((x) => x.startsWith("[{")));
          output = {
            stories: [
              { key: "S1", goal: g.id, title: "核心与测试", area: "Core", ac: "核心", positive: "过", negative: "拒", surface: "CLI" },
              { key: "S2", goal: g.id, title: "扩展模块", area: "Core", ac: "扩展", positive: "过", negative: "拒", surface: "CLI" },
            ],
          };
        } else if (job.kind === "architect") {
          output = {
            tasks: [
              { key: "T1", story: "S1", role: "developer_agent", title: "基座", work: "基座", method: "测试", handoff: "交测", priority: "P1", evidence: ["reports/test-results/t1.md"], depends: [] },
              { key: "T2", story: "S1", role: "test_agent", title: "黑盒规格", work: "测试", method: "测试", handoff: "交开", priority: "P1", evidence: ["reports/test-results/t2.md"], depends: ["T1"] },
              { key: "T3", story: "S2", role: "developer_agent", title: "难啃切片", work: "实现", method: "测试", handoff: "交下", priority: "P1", evidence: ["reports/test-results/t3.md"], depends: ["T2"] },
              { key: "T4", story: "S2", role: "developer_agent", title: "重调试切片", work: "实现", method: "测试", handoff: "交下", priority: "P1", evidence: ["reports/test-results/t4.md"], depends: ["T3"] },
              { key: "T5", story: "S2", role: "developer_agent", title: "轻量切片", work: "实现", method: "测试", handoff: "交下", priority: "P1", evidence: ["reports/test-results/t5.md"], depends: ["T4"] },
              { key: "T6", story: "S2", role: "developer_agent", title: "收尾切片", work: "实现", method: "测试", handoff: "交回", priority: "P1", evidence: ["reports/test-results/t6.md"], depends: ["T5"] },
            ],
          };
        } else if (job.kind === "build") {
          if (job.task === "TASK-001") {
            tokens = 2_500_000; // Heavy T1 so T3 starts fresh
            output = { outcome: "delivered", summary: "T1 ok", evidence: ["reports/test-results/t1.md"] };
          } else if (job.task === "TASK-002") {
            output = { outcome: "delivered", summary: "T2 ok", evidence: ["reports/test-results/t2.md"] };
          } else if (job.task === "TASK-003") {
            t3Attempts++;
            if (t3Attempts <= 2) {
              output = { outcome: "blocked", summary: `T3 fail attempt ${t3Attempts}`, evidence: ["reports/test-results/t3.md"] };
            } else {
              output = { outcome: "delivered", summary: "T3 fixed by escalated arch", evidence: ["reports/test-results/t3.md"] };
            }
          } else if (job.task === "TASK-004") {
            tokens = 2_600_000; // Over 2M threshold -> MUST trigger rollover on T5!
            output = { outcome: "delivered", summary: "T4 heavy ok", evidence: ["reports/test-results/t4.md"] };
          } else if (job.task === "TASK-005") {
            tokens = 600_000; // Under 2M threshold -> MUST be warm-reused by T6!
            output = { outcome: "delivered", summary: "T5 lean ok", evidence: ["reports/test-results/t5.md"] };
          } else {
            output = { outcome: "delivered", summary: job.task + " ok", evidence: ["reports/test-results/t6.md"] };
          }
        } else {
          output = { ok: true };
        }
        tState.set(id, { turnId, output, usage: { totalTokens: tokens } });
        return id;
      },
      async continue(_root, threadId, job) {
        continues.push({ threadId, task: job.task, hostRole: job.hostRole, prompt: job.prompt });
        const st = tState.get(threadId);
        const prevTurnId = st.turnId;
        const nextTurnId = prevTurnId + "-c";
        st.turnId = nextTurnId;
        st.output = { outcome: "delivered", summary: job.task + " warm-ok", evidence: ["reports/test-results/t6.md"] };
        st.usage = { totalTokens: (st.usage?.totalTokens || 0) + 300_000 };
        return { threadId, turnId: nextTurnId, delivery: "started", previousTurnId: prevTurnId };
      },
      async result(_root, id) {
        const st = tState.get(id);
        return {
          threadId: id, harnessId: "codex", status: "completed",
          turn: { turnId: st.turnId, status: "completed" },
          result: { availability: "available", text: JSON.stringify(st.output) },
          usage: st.usage,
        };
      },
      async send() {},
      async messages(_root, id) { return { threadId: id, totalTurns: 0, turns: [] }; },
      async archive() {},
    };

    const h2 = new Map();
    const stop2 = activate(
      {
        dataDir: s.dataDir,
        extensionDir: base,
        handle: (name, fn) => h2.set(name, fn),
        readSettings: async () => ({ projectDir: s.root }),
      },
      async () => [],
      host22,
    );
    const rpc2 = async (method, params = {}) => {
      let res = await h2.get(method)(params);
      while (res?.ansOperation) {
        await new Promise((r) => setTimeout(r, 10));
        const st = await h2.get("operationStatus")({ token: res.ansOperation, expectedRoot: params.expectedRoot });
        if (st.state === "done") return st.value;
        if (st.state === "error") throw Error(st.message);
      }
      return res;
    };
    try {
      await rpc2("harnessSaveBindings", {
        expectedRoot: s.root,
        director: { hostRole: "v22-arch-high" },
        roleBindings: {
          product_agent: { hostRole: "v22-dev-low" },
          architect_agent: { hostRole: "v22-arch-high" },
          developer_agent: { hostRole: "v22-dev-low" },
          test_agent: { hostRole: "v22-test-high" },
        },
      });
      await rpc2("roundAction", { expectedRoot: s.root, number: 1, op: "open" });
      await rpc2("roundAction", { expectedRoot: s.root, number: 1, op: "chat" });
      await rpc2("roundAction", {
        expectedRoot: s.root, number: 1, op: "teamRequest",
        text: "实现后台对账 CLI 规则引擎", token: "v22-e2e-1",
        dispatchMode: "manual", roles: ["product_agent"],
      });
      for (let i = 0; i < 15; i++) {
        const b = await rpc2("read", { number: 1 });
        if (b.round?.team?.phase === "choice") break;
        await rpc2("roundTick", { expectedRoot: s.root, number: 1 });
      }
      const ch = await rpc2("read", { number: 1 });
      await rpc2("roundAction", {
        expectedRoot: s.root, number: 1, op: "teamPick",
        option: "B", hash: ch.round.team.hash, owner: "V22Owner",
      });
      for (let i = 0; i < 20; i++) {
        const b = await rpc2("read", { number: 1 });
        if (b.round?.lanes?.[0]?.phase === "plan") break;
        await rpc2("roundTick", { expectedRoot: s.root, number: 1 });
      }
      const pl = await rpc2("read", { number: 1 });
      const lane0 = pl.round.lanes[0];
      const goalId = lane0.goals[0];
      await rpc2("roundAction", {
        expectedRoot: s.root, number: 1, lane: goalId, op: "build",
        hash: lane0.planHash, included: lane0.plan.map((t) => t.key),
      });
      for (let i = 0; i < 60; i++) {
        const b = await rpc2("read", { number: 1 });
        const ln = b.round?.lanes?.[0];
        if (ln?.phase === "built") break;
        const errJob = (ln?.jobs || []).find((j) => j.kind === "build" && j.active && j.status === "error");
        if (errJob) {
          await rpc2("roundAction", { expectedRoot: s.root, number: 1, lane: goalId, op: "retry", key: errJob.key });
        } else {
          await rpc2("roundTick", { expectedRoot: s.root, number: 1 });
        }
      }
      const finalBoard = await rpc2("read", { number: 1 });
      const finalLane = finalBoard.round.lanes[0];
      assert.equal(finalLane.phase, "built", "All 6 slices reached built");

      const t3Starts = starts.filter((x) => x.task === "TASK-003");
      assert.equal(t3Starts.length, 3, "T3 ran 2 failed eco attempts + 1 escalated arch attempt");
      assert.equal(t3Starts[0].hostRole, "v22-dev-low", "T3 attempt 1 uses eco dev");
      assert.equal(t3Starts[1].hostRole, "v22-dev-low", "T3 attempt 2 (after 1 strike) stays on eco dev");
      assert.equal(t3Starts[2].hostRole, "v22-arch-high", "T3 attempt 3 (after 2 strikes) auto-escalates to arch high");
      assert.match(t3Starts[2].prompt, /\[ANS V2\.2 两败自动升档破局（2-Strike Escalation）\]/);

      const t3Done = finalLane.jobs.find((j) => j.task === "TASK-003" && j.status === "done");
      assert.equal(t3Done.routedFromRole, "architect_agent");
      assert.equal(t3Done.routeReason, "two_strike_escalation");
      assert.equal(t3Done.escalatedAfterStrikes, 2);

      // T4 ran fresh on v22-dev-low with 2.6M tokens -> T5 MUST roll over (NOT reuse T4's heavy thread!)
      const t4Done = finalLane.jobs.find((j) => j.task === "TASK-004" && j.status === "done");
      const t5Done = finalLane.jobs.find((j) => j.task === "TASK-005" && j.status === "done");
      const t6Done = finalLane.jobs.find((j) => j.task === "TASK-006" && j.status === "done");
      assert.notEqual(t5Done.thread, t4Done.thread, "T5 must NOT reuse T4's 2.6M heavy thread");
      assert.equal(t5Done.reusedThread, undefined);
      assert.equal(t5Done.warmReuseSkippedReason, "prior_tokens_exceeded");
      assert.equal(t5Done.warmReuseSkippedTokens, 2_600_000);
      assert.match(starts.find((x) => x.task === "TASK-005").prompt, /\[ANS V2\.2 热会话阈值换新\]/);

      // T5 ended lean (0.6M < 2M) -> T6 MUST reuse T5's warm thread!
      assert.equal(t6Done.thread, t5Done.thread, "T6 must reuse T5's lean 0.6M warm thread");
      assert.equal(t6Done.reusedThread, true);
      assert.equal(t6Done.reusedFromTask, "TASK-005");
      assert.equal(continues.some((x) => x.task === "TASK-006"), true);
      assert.equal(continues.some((x) => x.task === "TASK-005"), false);
    } finally {
      stop2();
    }
  } finally {
    s.cleanup();
  }
});

// If the sibling real AI-Native-Scrum repository is present, verify read-only parsing against it too!
const realAnsRepo = path.resolve(base, "../AI-Native-Scrum");
if (fs.existsSync(path.join(realAnsRepo, "initdir.sh"))) {
  test("real local AI-Native-Scrum repository loads cleanly and extracts all roles, skills, prompts, and SDD", async () => {
    const s = makeSandbox();
    try {
      const saved = await s.rpc("harnessSaveSource", {
        mode: "local",
        localPath: realAnsRepo,
      });
      assert.equal(saved.valid, true);
      const view = await s.rpc("harnessInspect", { scope: "source" });
      assert.ok(view.roles.length >= 6, "extracts all 6+ ANS roles");
      assert.ok(view.skills.length >= 10, "extracts all embedded ANS skills");
      assert.ok(view.sdd.devFlow.stages.length >= 6, "parses all dev-flow.yaml stages");
      assert.ok(view.sdd.policy.signals.length >= 10, "parses collaboration/policy.json signals");
      const prev = await s.rpc("harnessPreviewRole", {
        scope: "source",
        roleId: "product_agent",
        contentMode: "reference",
      });
      assert.match(prev.markdown, /# 产品（ANS product_agent）/);
      assert.match(prev.markdown, /PM_GATE/);

      // Also verify offline project initialization via local AI-Native-Scrum source!
      const freshDir = path.join(s.temp, "fresh-repo");
      fs.mkdirSync(freshDir, { recursive: true });
      fs.writeFileSync(path.join(freshDir, "package.json"), '{"name":"fresh"}\n');
      const handlers2 = new Map();
      const stop2 = activate(
        {
          dataDir: s.dataDir,
          extensionDir: base,
          handle: (name, fn) => handlers2.set(name, fn),
          readSettings: async () => ({ projectDir: freshDir }),
        },
        async () => [{ id: "proj-local-ans", name: "Fresh Local", roots: [freshDir] }],
      );
      try {
        const call2 = async (method, params = {}) => {
          let r = await handlers2.get(method)(params);
          while (r?.ansOperation) {
            await new Promise((res) => setTimeout(res, 25));
            const st = await handlers2.get("operationStatus")({ token: r.ansOperation });
            if (st.state === "done") return st.value;
            if (st.state === "error") throw Error(st.message);
          }
          return r;
        };
        let init = await call2("enterProject", {
          id: "proj-local-ans",
          root: freshDir,
          confirm: true,
          projectType: "Code",
          repository: "Single Repo",
        });
        while (init.token) {
          await new Promise((res) => setTimeout(res, 80));
          const status = await call2("projectStatus", { token: init.token });
          if (status.ready) {
            init = status.result;
            break;
          }
        }
        assert.equal(init.ready, true);
        assert.ok(fs.existsSync(path.join(freshDir, ".ai/tools/work_graph.py")));
        assert.ok(fs.existsSync(path.join(freshDir, "schema/agent-roles.yaml")));
      } finally {
        stop2();
      }
    } finally {
      s.cleanup();
    }
  });
}
