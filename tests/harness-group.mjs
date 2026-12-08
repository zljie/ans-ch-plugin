import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { activate } from "../backend/index.mjs";
import { techTasks } from "../backend/round-plan.mjs";
import { formatOriginalIntentBlock } from "../backend/rounds.mjs";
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
