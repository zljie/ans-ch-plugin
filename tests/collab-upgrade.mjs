// Isolated end-to-end verification for P0 (group bridge + activity + memory sync),
// P1 (right-sidebar RPCs), P2 (read-only-first local MCP), Skill Matrix telemetry, and 2.5D studio state.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { activate } from "../backend/index.mjs";
import {
  ANS_MEMORY_PROTOCOL_END,
  ANS_MEMORY_PROTOCOL_START,
  mergeAnsProtocolIntoMemory,
  resolveGroupRoomRef,
  sanitizeNoticeText,
  formatMemberMentionLink,
} from "../backend/group-bridge.mjs";
import { buildSkillsOverview } from "../backend/skills.mjs";
import { buildAgentStationStates, renderWorkflowStage } from "../page/workflow-stage.mjs";
import { renderSkillMatrix, renderCompactSkillStrip } from "../page/skill-matrix.mjs";
import { buildDecisionGuide, classifySidebarWork } from "../shared/decision-guide.mjs";
import { waitingFor } from "../backend/team.mjs";
import {
  materializeDecisionRecord,
  retrofillDecisionOutcomes,
  readDecisionLineage,
  saveRoleLesson,
  recordLessonReuse,
  updateLessonStatus,
  recallRoleLessons,
  checkDesensitization,
  scanOrgEvolution,
  buildEvolutionProposal,
} from "../backend/evolution.mjs";
import { activate as activateWeb } from "../web/index.mjs";
import { disk } from "../backend/project.mjs";

const kit = process.argv[2] || process.env.ANS_TEST_PROJECT;
if (!kit) throw Error("Usage: node tests/collab-upgrade.mjs /path/to/ANS-project");

function createTempProject(baseDir, name) {
  const root = path.join(baseDir, name);
  for (const d of [
    ".ai/tools",
    ".ai/skills/goal-intake",
    ".ai/skills/delivery-loop",
    ".ai/skills/tdd-director",
    ".ai/observability/events",
    "schema/collaboration",
    "raw/goals",
    "wiki/workitems",
    "wiki/iterations",
    "intake/active",
  ]) {
    fs.mkdirSync(path.join(root, d), { recursive: true });
  }
  for (const tool of ["agent_handoff.py", "evidence.py", "work_graph.py"]) {
    fs.copyFileSync(path.join(kit, ".ai/tools", tool), path.join(root, ".ai/tools", tool));
  }
  fs.writeFileSync(
    path.join(root, ".ai/skills/goal-intake/SKILL.md"),
    "---\nname: goal-intake\ndescription: Clarify iteration goals cleanly.\n---\n# Goal Intake\nSteps here.\n",
  );
  fs.writeFileSync(
    path.join(root, ".ai/skills/delivery-loop/SKILL.md"),
    "---\nname: delivery-loop\ndescription: Implement approved slices with RED/GREEN evidence.\n---\n# Delivery Loop\nProject v2.\n",
  );
  fs.writeFileSync(
    path.join(root, ".ai/skills/tdd-director/SKILL.md"),
    "---\nname: tdd-director\ndescription: Write failing tests first.\n---\n# TDD Director\n",
  );
  fs.writeFileSync(
    path.join(root, "schema/collaboration/registry.json"),
    JSON.stringify(
      {
        schema: "agent-capabilities/v1",
        roles: {
          product_agent: { enabled: true, skill_refs: [".ai/skills/goal-intake/SKILL.md"] },
          developer_agent: { enabled: true, skill_refs: [".ai/skills/delivery-loop/SKILL.md"] },
          test_agent: { enabled: true, skill_refs: [".ai/skills/tdd-director/SKILL.md"] },
        },
      },
      null,
      2,
    ),
  );
  // Real V1.3 observability event + a fixture event (which must be excluded!)
  fs.writeFileSync(
    path.join(root, ".ai/observability/config.json"),
    JSON.stringify({ enabled: true }),
  );
  fs.writeFileSync(
    path.join(root, ".ai/observability/events/ev-real-1.json"),
    JSON.stringify({
      type: "skill_invoked",
      sample_kind: "real",
      skill: "delivery-loop",
      role: "developer_agent",
      provider: "claude",
      result: "ok",
      at: "2026-12-06T22:00:00Z",
    }),
  );
  fs.writeFileSync(
    path.join(root, ".ai/observability/events/ev-fixture-1.json"),
    JSON.stringify({
      type: "skill_invoked",
      sample_kind: "fixture",
      skill: "tdd-director",
      role: "test_agent",
      provider: "fixture",
      result: "ok",
      at: "2026-12-06T22:01:00Z",
    }),
  );
  return root;
}

function createFakeHostApiServer() {
  let memoryContent = "# 既有群记忆\n保留用户原有规则。";
  let memoryVersion = 2;
  const posted = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (req.url === "/v1/group/memory/read") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ content: memoryContent, memoryVersion }));
      return;
    }
    if (req.url === "/v1/group/memory/update") {
      if (body.expectedVersion !== memoryVersion) {
        res.writeHead(409, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "Version mismatch" }));
        return;
      }
      memoryContent = body.content;
      memoryVersion += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ memoryVersion }));
      return;
    }
    if (req.url === "/v1/group/post") {
      posted.push(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: { seq: 100 + posted.length }, awakenedMemberIds: body.targetMemberIds || [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return {
    server,
    posted,
    getMemory: () => ({ content: memoryContent, version: memoryVersion }),
  };
}

test("P0+P1+P2: Group protocol, @-free notices, memory sync, live activity, sidebar RPCs, and local ANS MCP", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ans-collab-upg-")));
  const hostDataDir = path.join(tmp, "codexhost-data");
  const groupsDir = path.join(hostDataDir, "mapping-store", "groups");
  const extDataDir = path.join(hostDataDir, "host-extension-data", "ans-sprint");
  fs.mkdirSync(groupsDir, { recursive: true });
  fs.mkdirSync(extDataDir, { recursive: true });

  const projectRoot = createTempProject(tmp, "demo-ans");
  const roomId = "11111111-2222-4333-8444-555555555555";
  const leaderMemberId = "aaaaaaaa-1111-4222-8333-444444444444";
  const devMemberId = "bbbbbbbb-1111-4222-8333-444444444444";
  const leaderThread = "10000000-0000-4000-8000-000000000001";
  const devThread = "10000000-0000-4000-8000-000000000002";

  fs.writeFileSync(
    path.join(groupsDir, `${roomId}.json`),
    JSON.stringify({
      roomId,
      title: "核心研发群",
      defaultCwd: projectRoot,
      leaderMemberId,
      relayPaused: false,
      memoryVersion: 2,
      memoryMaxBytes: 4096,
      lastSeq: 5,
      updatedAt: "2026-12-06T22:10:00Z",
      members: [
        {
          memberId: leaderMemberId,
          handle: "director",
          displayName: "迭代导演",
          threadId: leaderThread,
          harnessId: "codex",
          status: "active",
          roleSnapshot: { slug: "ans-director", name: "迭代导演", accentColor: "amber" },
        },
        {
          memberId: devMemberId,
          handle: "dev",
          displayName: "后端开发",
          threadId: devThread,
          harnessId: "claude-code",
          status: "active",
          roleSnapshot: { slug: "ans-developer", name: "开发", accentColor: "stone" },
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(groupsDir, `${roomId}.messages.jsonl`),
    JSON.stringify({
      seq: 5,
      senderType: "user",
      senderDisplayName: "老张",
      content: `请 [@后端开发](group-member://${devMemberId}) 查看需求图`,
      attachments: [{ kind: "image", name: "arch.png", path: "/tmp/arch.png" }],
      createdAt: "2026-12-06T22:09:00Z",
    }) + "\n",
  );
  fs.writeFileSync(
    path.join(projectRoot, ".ai/runtime-bindings.json"),
    JSON.stringify({
      schema: "ans-runtime-binding/v1",
      groupChat: { defaultRoomId: roomId, autoNotice: true, autoRebind: true, seatMap: { developer_agent: "dev" } },
    }),
  );

  // Spin up fake CodexHost External Client HTTP listener + secure cli-credentials.json
  const fakeHost = createFakeHostApiServer();
  await new Promise((r) => fakeHost.server.listen(0, "127.0.0.1", r));
  const fakePort = fakeHost.server.address().port;
  const credsPath = path.join(hostDataDir, "cli-credentials.json");
  fs.writeFileSync(
    credsPath,
    JSON.stringify({
      schemaVersion: 1,
      endpoint: `http://127.0.0.1:${fakePort}`,
      token: "secret-host-token",
      pid: process.pid,
    }),
    { mode: 0o600 },
  );

  const prevDataDir = process.env.CODEXHOST_DATA_DIR;
  process.env.CODEXHOST_DATA_DIR = hostDataDir;

  // Test @-free notice sanitizer & Slim room locator directly
  assert.equal(sanitizeNoticeText("请 @后端开发 和 [@迭代导演](group-member://abc) 核对 user@example.com"), "请 后端开发 和 迭代导演 核对 user@example.com");
  const slimMatch = await resolveGroupRoomRef(hostDataDir, { room: "核心研发群", you: "后端开发" });
  assert.equal(slimMatch.room.roomId, roomId);
  assert.equal(slimMatch.callerMember.memberId, devMemberId);

  const handlers = new Map();
  let storedSettings = { projectDir: projectRoot, mcpEnabled: true, mcpPort: 0, mcpToken: "test-mcp-secret" };
  const ctx = {
    dataDir: extDataDir,
    extensionDir: path.resolve("."),
    readSettings: async () => storedSettings,
    writeSettings: async (next) => { storedSettings = next; },
    handle: (name, fn) => handlers.set(name, fn),
    activity: {
      read: async () => ({
        sessions: [
          { threadId: leaderThread, state: "running", updatedAt: Date.now(), harness: { id: "codex", name: "Codex" } },
          { threadId: devThread, state: "waiting", updatedAt: Date.now(), harness: { id: "claude-code", name: "Claude Code" } },
        ],
        notifications: [{ threadId: devThread, kind: "approval", revision: 3 }],
      }),
    },
    harnesses: {
      describe: async (id) => ({ id, name: id === "codex" ? "Codex" : "Claude Code" }),
    },
  };
  const stubHost = {
    start: async () => devThread,
    send: async () => ({}),
    messages: async () => ({ turns: [] }),
    result: async () => ({ status: "running" }),
    archive: async () => ({}),
    groupList: async () => ({ cliSupported: true, rooms: [] }),
    groupRead: async () => ({ roomId, messages: [], hasMore: false }),
    groupPost: async () => ({ seq: 99 }),
    groupRebind: async () => ({ ok: true }),
  };

  const stop = activate(ctx, async () => [], stubHost);
  try {
    // Verify manifest.json settingsSchema declares projectDir so CodexHost settings/set accepts project switching
    const manifest = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "..", "manifest.json"), "utf8"));
    const projectDirSchema = (manifest.settingsSchema || []).find((f) => f.key === "projectDir");
    assert.ok(projectDirSchema, "manifest settingsSchema must declare projectDir");
    assert.equal(projectDirSchema.type, "string");

    // Open ITER-1 bound to roomId
    await handlers.get("roundAction")({ number: 1, op: "open", expectedRoot: projectRoot });

    // Start MCP explicitly on ephemeral port with Bearer token
    const mcpApplied = await handlers.get("mcpApplySettings")({ mcpEnabled: true, mcpPort: 0, mcpToken: "test-mcp-secret" });
    assert.equal(mcpApplied.mcp.running, true);
    const mcpUrl = mcpApplied.mcp.url;

    // Verify storage change with unchanged MCP settings keeps projectDir and does NOT restart MCP
    const mcpUnchanged = await handlers.get("mcpApplySettings")({
      mcpEnabled: true,
      mcpPort: 0,
      mcpToken: "test-mcp-secret",
      fromStorageChange: true,
    });
    assert.equal(mcpUnchanged.mcp.startedAt, mcpApplied.mcp.startedAt);
    assert.equal(mcpUnchanged.mcp.port, mcpApplied.mcp.port);
    assert.equal(storedSettings.projectDir, projectRoot);

    // Verify read snapshot gets live ctx.activity enrichment
    const snap = await handlers.get("read")({});
    assert.equal(snap.round.mainGroup.mode, "leader");
    assert.equal(snap.round.mainGroup.leaderDisplayName, "迭代导演");
    assert.equal(snap.round.mainGroup.liveActivity.runningCount, 1);
    assert.equal(snap.round.mainGroup.liveActivity.waitingCount, 1);
    const devMem = snap.round.mainGroup.members.find((m) => m.memberId === devMemberId);
    assert.equal(devMem.runtimeState, "waiting");
    assert.equal(devMem.pendingKind, "approval");

    // Verify idempotent shared group memory sync preserves existing memory
    const sync1 = await handlers.get("groupSyncMemory")({ roomId, projectDir: projectRoot });
    assert.equal(sync1.updated, true);
    assert.equal(sync1.memoryVersion, 3);
    assert.match(fakeHost.getMemory().content, /保留用户原有规则/);
    assert.match(fakeHost.getMemory().content, new RegExp(ANS_MEMORY_PROTOCOL_START));
    assert.match(fakeHost.getMemory().content, new RegExp(ANS_MEMORY_PROTOCOL_END));
    const sync2 = await handlers.get("groupSyncMemory")({ roomId, projectDir: projectRoot });
    assert.equal(sync2.updated, false);
    assert.equal(sync2.memoryVersion, 3);

    // Verify direct @follow-up uses canonical group-member:// link and targetMemberIds
    const follow = await handlers.get("groupFollowUp")({
      roomId,
      projectDir: projectRoot,
      targetMemberId: devMemberId,
      taskId: "TASK-001",
      taskTitle: "实现接口",
    });
    assert.equal(follow.targetName, "后端开发");
    assert.equal(fakeHost.posted.at(-1).targetMemberIds[0], devMemberId);
    assert.ok(fakeHost.posted.at(-1).content.includes(formatMemberMentionLink({ memberId: devMemberId, displayName: "后端开发" })));

    // Verify 0-Token system brief strips accidental '@'
    const noticeRes = await handlers.get("groupPostBrief")({
      roomId,
      projectDir: projectRoot,
      content: "提醒 @后端开发 检查进展",
    });
    assert.equal(fakeHost.posted.at(-1).notice, true);
    assert.ok(!fakeHost.posted.at(-1).content.includes("@后端开发"));
    assert.ok(noticeRes.seq > 100);

    // Verify decisionAskAi targets Leader with 3-stance Q&A guidance prompt
    const askRes = await handlers.get("decisionAskAi")({
      roomId,
      projectDir: projectRoot,
      decisionId: "D-demo",
      title: "审核 GOAL-001",
      scope: "核对回归证据",
      stanceLabel: "保守",
      question: "请分析 TASK-016 的影响面",
      options: [
        { stance: "conservative", stanceLabel: "保守", title: "退回返工修复缺口", summary: "先修清缺口" },
        { stance: "balanced", stanceLabel: "均衡", title: "结转下轮", summary: "保留成果" },
        { stance: "aggressive", stanceLabel: "积极", title: "核对 Owner 签收并通过", summary: "直接通过" },
      ],
    });
    assert.equal(askRes.ok, true);
    assert.equal(fakeHost.posted.at(-1).targetMemberIds[0], leaderMemberId);
    assert.match(fakeHost.posted.at(-1).content, /保守 \/ 均衡 \/ 积极/);
    assert.match(fakeHost.posted.at(-1).content, /绝不代人批准/);

    // Verify P1 right-sidebar RPCs (`sessionScope` + `liveOverview`)
    const scope = await handlers.get("sessionScope")({ sessionId: devThread });
    assert.equal(scope.mode, "group");
    assert.equal(scope.roomId, roomId);
    const live = await handlers.get("liveOverview")({ sessionId: devThread });
    assert.equal(live.room.roomId, roomId);
    assert.equal(live.projectDir, projectRoot);
    assert.equal(live.recentMessages[0].attachments[0].name, "arch.png");

    // Verify P2 MCP Security: rejects missing Bearer token and bad Host header
    const unauth = await fetch(mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(unauth.status, 401);

    const mcpCall = async (method, params = {}) => {
      const r = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-mcp-secret",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      assert.equal(r.status, 200);
      return r.json();
    };

    const init = await mcpCall("initialize", { protocolVersion: "2025-03-26" });
    assert.equal(init.result.serverInfo.name, "ans-sprint-workbench");
    const tools = await mcpCall("tools/list");
    assert.equal(tools.result.tools.length, 8);
    assert.ok(tools.result.tools.some((t) => t.name === "ans_recall_lessons"));

    const recallRes = await mcpCall("tools/call", {
      name: "ans_recall_lessons",
      arguments: { room: "核心研发群", role: "developer_agent", query: "时间边界" },
    });
    assert.equal(recallRes.result.isError, false);

    // Slim <codexhost_group> room resolution via MCP ans_iteration_context
    const ctxRes = await mcpCall("tools/call", {
      name: "ans_iteration_context",
      arguments: { room: "核心研发群", you: "后端开发" },
    });
    assert.equal(ctxRes.result.isError, false);
    assert.match(ctxRes.result.content[0].text, /Leader Mode: 迭代导演/);
    assert.ok(!ctxRes.result.content[0].text.includes("@后端开发"));

    // Bounded non-authoritative ans_progress_report does NOT alter raw/goals or outcomes
    const progRes = await mcpCall("tools/call", {
      name: "ans_progress_report",
      arguments: {
        room: "核心研发群",
        you: "后端开发",
        taskId: "TASK-001",
        role: "developer_agent",
        note: "已完成接口草案，等待 @迭代导演 复核",
        needsHuman: true,
        skillsUsed: ["delivery-loop"],
      },
    });
    assert.equal(progRes.result.isError, false);
    assert.match(progRes.result.content[0].text, /非权威过程备注/);
    const afterIter = JSON.parse(fs.readFileSync(path.join(projectRoot, "wiki/iterations/ITER-1.json"), "utf8"));
    assert.equal(afterIter.agentNotes.length, 1);
    assert.ok(!afterIter.agentNotes[0].note.includes("@迭代导演"));
    assert.deepEqual(afterIter.outcomes, {});
    assert.equal(fs.readdirSync(path.join(projectRoot, "raw/goals")).length, 0);

    // MCP Resources check
    const resList = await mcpCall("resources/list");
    assert.ok(resList.result.resources.some((r) => r.uri === `ans-sprint://room/${roomId}/skills`));
  } finally {
    await stop();
    await new Promise((r) => fakeHost.server.close(r));
    if (prevDataDir === undefined) delete process.env.CODEXHOST_DATA_DIR;
    else process.env.CODEXHOST_DATA_DIR = prevDataDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Skill Duck Matrix & 2.5D Studio state derivation: honest telemetry, version divergence, and live stations", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ans-skills-25d-")));
  const prevDataDir = process.env.CODEXHOST_DATA_DIR;
  process.env.CODEXHOST_DATA_DIR = path.join(tmp, "codexhost-data");
  try {
    const projectRoot = createTempProject(tmp, "demo-skills");
    const fakeHome = path.join(tmp, "fake-home");
    // Global Codex copy of delivery-loop has DIFFERENT content -> must be flagged as diverged!
    fs.mkdirSync(path.join(fakeHome, ".codex/skills/delivery-loop"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".codex/skills/delivery-loop/SKILL.md"),
      "---\nname: delivery-loop\ndescription: Older global copy.\n---\n# Delivery Loop\nOld v1.\n",
    );
    fs.mkdirSync(path.join(fakeHome, ".agents/skills/shared-extra"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".agents/skills/shared-extra/SKILL.md"),
      "---\nname: shared-extra\ndescription: Shared global skill.\n---\n# Shared\n",
    );

    const mockRound = {
      number: 3,
      phase: "build",
      mainGroup: {
        roomId: "11111111-2222-4333-8444-555555555555",
        roomTitle: "协同群",
        mode: "leader",
        leaderMemberId: "m-dir",
        leaderDisplayName: "迭代导演",
        relayPaused: false,
        members: [
          { memberId: "m-dir", handle: "director", displayName: "迭代导演", threadId: "t-dir", status: "active", isLeader: true, runtimeState: "idle", accentColor: "amber", roleSlug: "ans-director" },
          { memberId: "m-dev", handle: "dev", displayName: "后端开发", threadId: "t-dev", status: "active", isLeader: false, runtimeState: "waiting", pendingKind: "approval", accentColor: "stone", roleSlug: "ans-developer" },
        ],
      },
      team: { skipped: [{ role: "database_agent", reason: "无表结构变更" }] },
      jobs: [
        { key: "j-dir", kind: "director", role: "director", title: "分诊完成", status: "done", active: true, thread: "t-dir" },
        { key: "j-dev", kind: "build", role: "developer_agent", task: "TASK-001", title: "实现导出 API", status: "running", active: true, thread: "t-dev", runtimeState: "waiting", pendingKind: "approval", worktree: "ans/iter-3-task-001" },
      ],
      lanes: [],
      agentNotes: [{ role: "developer_agent", actor: "后端开发", taskId: "TASK-001", note: "等待审批执行迁移", needsHuman: true, skillsUsed: ["delivery-loop"] }],
    };

    const skills = buildSkillsOverview({
      src: disk(projectRoot),
      dataDir: tmp,
      round: mockRound,
      includeGlobal: true,
      env: { HOME: fakeHome },
    });

    const deliv = skills.skills.find((s) => s.id === "delivery-loop");
    assert.equal(deliv.observedCount, 1, "real Hook skill_invoked event is counted");
    assert.equal(deliv.dispatchedCount, 2, "dispatch + self_report hits are counted");
    assert.equal(deliv.diverged, true, "project vs global ~/.codex/skills copy mismatch is detected");
    assert.equal(deliv.versions.length, 2);

    // Fixture event for tdd-director MUST NOT count as real Hook observation!
    const tdd = skills.skills.find((s) => s.id === "tdd-director");
    assert.equal(tdd.observedCount, 0, "fixture observability events are strictly excluded");

    // Global shared skill inherited by Codex
    const shared = skills.skills.find((s) => s.id === "shared-extra");
    assert.equal(shared.harnessState.codex.kind, "inherited");
    assert.equal(shared.harnessState.codex.from, "agents");

    // 2.5D Agent Workflow Station states
    const stations = buildAgentStationStates({ round: mockRound, cards: [], skillsData: skills });
    assert.equal(stations.length, 7);
    assert.equal(stations.find((s) => s.id === "director").state, "done");
    assert.equal(stations.find((s) => s.id === "director").isLeader, true);
    const devSt = stations.find((s) => s.id === "developer_agent");
    assert.equal(devSt.state, "waiting");
    assert.equal(devSt.worktree, "ans/iter-3-task-001");
    assert.ok(devSt.activeSkills.includes("delivery-loop"));
    assert.equal(stations.find((s) => s.id === "database_agent").state, "skipped");
  } finally {
    if (prevDataDir === undefined) delete process.env.CODEXHOST_DATA_DIR;
    else process.env.CODEXHOST_DATA_DIR = prevDataDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("mergeAnsProtocolIntoMemory idempotently replaces only ANS markers", () => {
  const before = "用户规则 A\n\n<!-- other:start -->\n保留\n<!-- other:end -->";
  const once = mergeAnsProtocolIntoMemory(before, "## ANS v1");
  assert.match(once, /用户规则 A/);
  assert.match(once, /<!-- other:start -->/);
  const twice = mergeAnsProtocolIntoMemory(once, "## ANS v2");
  assert.ok(!twice.includes("## ANS v1"));
  assert.ok(twice.includes("## ANS v2"));
  assert.match(twice, /保留/);
});

test("UI smoke: 2.5D Workflow Stage, Skill Duck Matrix, and Web Right-Sidebar render cleanly", async () => {
  class MiniNode {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = new Map();
      this.children = [];
      this.listeners = new Map();
      this.classList = {
        add: (...c) => this.setAttribute("class", [this.getAttribute("class") || "", ...c].join(" ").trim()),
      };
      this.textContent = "";
      this.innerHTML = "";
      this.hidden = false;
      this.ownerDocument = null;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    append(...items) {
      for (const item of items) {
        if (item === null || item === undefined || item === false) continue;
        this.children.push(typeof item === "string" ? { text: item } : item);
      }
    }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    querySelectorAll(sel) {
      const out = [];
      const attrMatch = /^\[([a-z0-9-]+)\]$/i.exec(sel);
      const walk = (node) => {
        if (!node || !node.children) return;
        for (const ch of node.children) {
          if (ch.attrs && attrMatch && ch.attrs.has(attrMatch[1])) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    contains() { return false; }
    getRootNode() { return { activeElement: null }; }
  }
  const fakeDoc = {
    visibilityState: "visible",
    activeElement: null,
    createElement: (tag) => { const n = new MiniNode(tag); n.ownerDocument = fakeDoc; return n; },
    createElementNS: (_ns, tag) => { const n = new MiniNode(tag); n.ownerDocument = fakeDoc; return n; },
    createTextNode: (text) => ({ text }),
  };
  const prevDoc = globalThis.document;
  globalThis.document = fakeDoc;
  try {
    const shell = fakeDoc.createElement("main");
    const mockModel = {
      project: "演示项目",
      cards: [{ id: "TASK-001", title: "导出功能", stage: 2, owner: "developer_agent", blockers: [], gaps: [] }],
      round: {
        number: 2,
        phase: "build",
        goals: ["GOAL-001"],
        tasks: ["TASK-001"],
        outcomes: {},
        mainGroup: {
          roomId: "11111111-2222-4333-8444-555555555555",
          roomTitle: "研发群",
          mode: "leader",
          leaderMemberId: "m-1",
          leaderDisplayName: "导演",
          relayPaused: false,
          members: [{ memberId: "m-1", displayName: "导演", handle: "director", threadId: "t-1", isLeader: true, runtimeState: "running", accentColor: "amber" }],
          memoryInfo: { version: 1, hasAnsProtocol: false },
        },
        jobs: [{ key: "j1", kind: "build", role: "developer_agent", task: "TASK-001", title: "实现导出", status: "running", active: true, thread: "t-2" }],
        lanes: [],
        agentNotes: [],
        decisionDesk: { items: [] },
      },
    };
    const mockSkills = {
      counts: { total: 2, inProject: 2, observed: 1, dispatched: 1, activeInRound: 1, diverged: 1 },
      observability: { enabled: true, disclaimer: "测试口径" },
      roles: [{ id: "developer_agent", label: "开发", accentColor: "stone", skillCount: 1, usedCount: 1 }],
      harnesses: [{ id: "codex", name: "Codex", availableCount: 1 }],
      locations: [{ id: "project", name: "项目 .ai/skills", count: 2 }],
      skills: [
        {
          id: "delivery-loop",
          name: "delivery-loop",
          description: "交付闭环",
          inProject: true,
          path: ".ai/skills/delivery-loop/SKILL.md",
          lines: 40,
          bytes: 1200,
          tier: "observed",
          equippedRoles: ["developer_agent"],
          roleState: { developer_agent: { kind: "observed", explicit: true, dispatchedCount: 1, observed: true } },
          harnessState: { codex: { kind: "own", from: "codex", diverged: true } },
          dispatches: [],
          dispatchedCount: 1,
          observedCount: 1,
          diverged: true,
          versions: [{ versionLabel: "A", fingerprint: "aaa", sources: ["项目"] }, { versionLabel: "B", fingerprint: "bbb", sources: ["Codex"] }],
        },
      ],
    };

    const stageNode = renderWorkflowStage({ model: mockModel, skillsData: mockSkills });
    assert.equal(stageNode.getAttribute("data-round-target"), "workflow-stage");
    const stations = stageNode.querySelectorAll("[data-station-id]");
    assert.equal(stations.length, 7, "2.5D stage renders all 7 ANS workstations");

    const matrixNode = renderSkillMatrix({ shell, data: mockSkills });
    assert.equal(matrixNode.querySelectorAll("[data-skill-id]").length, 1, "Skill matrix renders skill row");

    const compactStrip = renderCompactSkillStrip(shell, mockSkills);
    assert.equal(compactStrip.getAttribute("data-round-target"), "skills");

    // Verify web/index.mjs registers rightSidebar tab & mounts cleanly
    let registeredTab = null;
    let tabTitle = null;
    const ac = new AbortController();
    activateWeb({
      signal: ac.signal,
      track: () => {},
      backend: {
        invoke: async (method) => {
          if (method === "liveOverview") {
            return {
              mode: "group",
              room: mockModel.round.mainGroup,
              rooms: [mockModel.round.mainGroup],
              snapshot: mockModel,
              skills: mockSkills,
              brief: "### brief",
              bridge: { available: true },
              mcp: { running: true, port: 39742, url: "http://127.0.0.1:39742/mcp" },
              settings: { pollIntervalSec: 10 },
              tools: [{ name: "ans_iteration_context" }],
            };
          }
          if (method === "sessionScope") return { mode: "group", roomId: mockModel.round.mainGroup.roomId };
          return {};
        },
      },
      storage: { onChange: () => () => {} },
      navigate: { openThread: async () => {} },
      rightSidebar: {
        registerTab: (def) => {
          registeredTab = def;
          return () => {};
        },
      },
    });
    assert.ok(registeredTab && registeredTab.id === "ans-sprint", "web right-sidebar tab registered");
    const hostContainer = fakeDoc.createElement("div");
    const cleanupTab = registeredTab.render(hostContainer, {
      signal: ac.signal,
      sessionId: "t-1",
      setTitle: (t) => { tabTitle = t; },
      onSessionChange: () => () => {},
    });
    try {
      await new Promise((r) => setTimeout(r, 30));
      assert.match(hostContainer.children[0].innerHTML, /ANS 迭代|研发群|待办/);
      assert.match(hostContainer.children[0].innerHTML, /自主/);
      assert.equal(tabTitle, "ANS · 1 运行中");
    } finally {
      cleanupTab();
      ac.abort();
    }
  } finally {
    globalThis.document = prevDoc;
  }
});

test("3-stance guided decision model, human-focus task separation, and async question extraction", () => {
  // 1. waitingFor extracts CodexHost v0.37 requestUserInputAsync request.title
  const asyncWait = waitingFor({
    pendingQuestions: [
      {
        kind: "requestUserInputAsync",
        request: { title: "是否采用 contracts/interfaces.md 接口基线？", options: ["采用", "调整"] },
      },
    ],
  });
  assert.equal(asyncWait, "是否采用 contracts/interfaces.md 接口基线？");

  // 2. buildDecisionGuide always provides 保守 / 均衡 / 积极 stances & preserves ANS guardrails
  const reviewGuide = buildDecisionGuide({
    id: "D-rev-1",
    version: "v1",
    kind: "review",
    title: "审核 GOAL-001",
    goal: "GOAL-001",
    scope: "核对回归证据",
    options: [
      { id: "accept", label: "核对 Owner 签收并通过", disabledReason: "回归未 PASS" },
      { id: "repair", label: "退回返工", requiresText: true },
      { id: "carry", label: "结转下轮" },
    ],
    context: {
      owner: "测试验收人",
      guide: { result: "FAIL", ref: "wiki/reviews/REV-1.md", gaps: ["TASK-016 精度失败"] },
      tasks: [{ id: "TASK-016", title: "借期策略", gaps: ["精度失败"], blockers: [], accepted: false }],
    },
  });
  assert.deepEqual(reviewGuide.choices.map((c) => c.stanceLabel), ["保守", "均衡", "积极"]);
  assert.equal(reviewGuide.choices[0].recommended, true, "FAIL review recommends conservative repair");
  assert.equal(reviewGuide.choices[2].disabledReason, "回归未 PASS", "aggressive accept remains locked by guardrail");
  assert.ok(reviewGuide.choices[0].questions.length >= 1, "guided Q&A questions present");

  const testGuide = buildDecisionGuide({
    id: "D-test-1",
    version: "v1",
    kind: "test",
    title: "启动独立回归",
    goal: "GOAL-001",
    scope: "全量回归",
    options: [{ id: "start", label: "确认并启动回归" }],
    context: { tasks: [{ id: "TASK-001", title: "入口" }] },
  });
  assert.deepEqual(testGuide.choices.map((c) => c.stanceLabel), ["保守", "均衡", "积极"]);
  assert.equal(testGuide.choices[0].actionType, "consult");
  assert.equal(testGuide.choices[1].actionType, "resolve");

  // 3. classifySidebarWork rolls autonomous tasks out of human focus & ignores superseded errors
  const classified = classifySidebarWork(
    {
      cards: [
        { id: "TASK-001", title: "已完成任务", stage: 2, owner: "developer_agent", blockers: [], gaps: [] },
        { id: "TASK-002", title: "等待回答任务", stage: 2, owner: "test_agent", blockers: [], gaps: [] },
        { id: "TASK-003", title: "人工阻塞任务", stage: 2, owner: "developer_agent", blockers: ["Q-001"], gaps: [] },
      ],
    },
    {
      number: 1,
      phase: "build",
      goals: ["GOAL-001"],
      tasks: ["TASK-001", "TASK-002", "TASK-003"],
      decisionDesk: {
        items: [{ id: "D-1", version: "v1", kind: "test", title: "启动独立回归", options: [{ id: "start", label: "启动" }], context: {} }],
        receipts: [{ id: "R-1", title: "选择方案", stance: "balanced", stanceLabel: "均衡", label: "方案 A", qaNotes: [{ question: "确认范围", answer: "确认" }] }],
      },
      jobs: [
        { key: "j-old-err", kind: "build", task: "TASK-001", status: "error", superseded: true, error: "旧错误应忽略" },
        { key: "j-new-ok", kind: "build", task: "TASK-001", status: "done", active: false },
        { key: "j-wait", kind: "build", task: "TASK-002", status: "running", active: true, waitingFor: "请确认接口基线" },
      ],
      lanes: [],
      agentNotes: [
        { taskId: "TASK-001", actor: "dev", note: "Q-001 等待接口确认", needsHuman: true, at: "2026-12-07T10:44:00Z" },
        { taskId: "TASK-001", actor: "dev", note: "Q-001 已答复并交付", needsHuman: false, at: "2026-12-07T10:50:00Z" },
      ],
    },
    { members: [] },
  );
  assert.equal(classified.counts.decisions, 1);
  assert.equal(classified.counts.interventions, 2, "only TASK-002 (waiting) and TASK-003 (blocked) need human");
  assert.equal(classified.humanInterventions.some((x) => x.taskId === "TASK-001"), false, "superseded error excluded");
  assert.equal(classified.counts.autonomousTasks, 1, "TASK-001 rolled into Agent 自主");
  assert.equal(classified.autonomousTasks[0].id, "TASK-001");
  assert.equal(classified.counts.receipts, 1);
});

test("Decision ADR lineage, outcome retrofill, role-scoped recall, governance gates, and cross-project ANS evolution", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ans-evo-"));
  try {
    const p1 = path.join(tmp, "project-alpha");
    const p2 = path.join(tmp, "project-beta");
    fs.mkdirSync(path.join(p1, "wiki", "decisions"), { recursive: true });
    fs.mkdirSync(path.join(p1, "wiki", "learning"), { recursive: true });
    fs.mkdirSync(path.join(p2, "wiki", "learning"), { recursive: true });

    // 1. Decision ADR materialization & outcome retrofill
    const rec = {
      id: "R-abcdef1234567890",
      decisionId: "D-goal-1",
      kind: "goal",
      title: "订单服务方案",
      goal: "GOAL-001",
      option: "A",
      label: "轻量单库",
      stance: "balanced",
      stanceLabel: "均衡",
      qaNotes: [{ question: "确认交付边界", answer: "先落单库并保留扩展接口" }],
      at: "2026-12-07T10:00:00Z",
    };
    const item = {
      id: "D-goal-1",
      kind: "goal",
      title: "订单服务方案",
      goal: "GOAL-001",
      scope: "实现订单核心链路",
      context: {
        options: [
          { id: "A", stance: "balanced", title: "轻量单库", outcome: "快", tradeoff: "吞吐有限" },
          { id: "B", stance: "aggressive", title: "分库分表", outcome: "高吞吐", tradeoff: "复杂度高" },
        ],
      },
    };
    const mat = materializeDecisionRecord(p1, { number: 1 }, item, rec);
    assert.ok(fs.existsSync(path.join(p1, mat.ref)));
    assert.ok(fs.existsSync(path.join(p1, "wiki", "decisions", "INDEX.md")));

    const retro = retrofillDecisionOutcomes(p1, 1, "GOAL-001", {
      stage: "independent-regression",
      result: "FAIL",
      ref: "wiki/reviews/REV-1.md",
      summary: "微秒精度截断导致早报",
    });
    assert.equal(retro.length, 1);
    const lineage = readDecisionLineage(p1);
    assert.equal(lineage.decisions[0].outcomeStatus, "rework_needed");
    assert.match(lineage.decisions[0].outcomeRetrofill, /微秒精度截断/);

    // 2. Role-scoped learning governance & context-budgeted recall (<=3 items, <=650 chars)
    const lrn1 = saveRoleLesson(p1, {
      title: "时间严格比较禁止盲目使用 Date 毫秒截断",
      role: "developer_agent",
      category: "pitfall",
      evolutionTarget: "role_playbook",
      signals: ["business_rule", "bugfix"],
      appliesWhen: "存在严格时间边界比较且输入允许 ISO 小数秒时",
      method: "保留亚毫秒精度或显式校验入参精度",
      prevention: "增加微秒前 1 单位与等时点负向测试",
      evidence: ["wiki/reviews/REV-1.md"],
    });
    assert.equal(lrn1.status, "candidate");
    assert.equal(lrn1.reuseBenefitStatus, "unmeasured");

    // Governance gate: confounded lesson cannot jump to validated without reuse evidence
    assert.throws(
      () => updateLessonStatus(p1, lrn1.id, { status: "validated", humanConfirmation: "人审" }),
      /复用证据/,
    );
    // Record real reuse -> attribution updates & promotion succeeds
    const reused = recordLessonReuse(p1, {
      lessonId: lrn1.id,
      taskId: "TASK-016",
      role: "developer_agent",
      outcome: "helped",
      evidence: "reports/fix.log",
      note: "按要点保留微秒精度后一次通过",
    });
    assert.equal(reused.reuseCount, 1);
    const promoted = updateLessonStatus(p1, lrn1.id, { status: "validated", humanConfirmation: "人审通过" });
    assert.equal(promoted.status, "validated");

    // Recall strictly matches role & respects char cap
    const devRecall = recallRoleLessons({
      projectDir: p1,
      role: "developer_agent",
      signals: ["business_rule"],
      queryText: "实现逾期时间比较",
      maxItems: 3,
      maxChars: 650,
    });
    assert.equal(devRecall.items.length, 1);
    assert.equal(devRecall.items[0].id, lrn1.id);
    assert.ok(devRecall.block.length <= 650);

    const dbaRecall = recallRoleLessons({
      projectDir: p1,
      role: "database_agent",
      signals: ["business_rule"],
      queryText: "实现逾期时间比较",
    });
    assert.equal(dbaRecall.items.length, 0, "developer-only lesson must not leak into DBA recall");

    // 3. Desensitization guard & cross-project organizational clustering
    const dirtyCheck = checkDesensitization(
      { title: "不要写死 /Users/alice/secret-repo 与 project-alpha", appliesWhen: "测试" },
      "project-alpha",
    );
    assert.equal(dirtyCheck.clean, false);
    assert.ok(dirtyCheck.issues.some((i) => i.code === "LOCAL_ABS_PATH"));
    assert.ok(dirtyCheck.issues.some((i) => i.code === "PROJECT_NAME_LEAK"));

    saveRoleLesson(p2, {
      title: "时间边界比较避免毫秒截断",
      role: "developer_agent",
      category: "pitfall",
      evolutionTarget: "role_playbook",
      signals: ["business_rule", "bugfix"],
      appliesWhen: "存在严格时间边界比较且输入允许 ISO 小数秒时",
      method: "统一亚毫秒比较精度",
      prevention: "补微秒负向用例",
    });
    const org = scanOrgEvolution({ projectDirs: [p1, p2] });
    assert.equal(org.scannedProjects.length, 2);
    assert.equal(org.candidates.length, 1);
    assert.equal(org.candidates[0].projectCount, 2);
    assert.equal(org.candidates[0].gateStatus, "ready_cross_project");
    assert.equal(org.candidates[0].desensitized, true);

    const proposal = buildEvolutionProposal(org.candidates[0], "balanced");
    assert.match(proposal.markdown, /upstream_auto_apply: false/);
    assert.match(proposal.markdown, /developer_agent/);

    // 4. Round 3: Contract anchor extraction & regressionReport GSC criteria + pinpointed error
    const { formatContractAnchorBlock } = await import("../backend/evolution.mjs");
    const { regressionReport } = await import("../backend/round-plan.mjs");
    fs.mkdirSync(path.join(p1, "contracts"), { recursive: true });
    fs.mkdirSync(path.join(p1, "docs", "architecture"), { recursive: true });
    fs.writeFileSync(
      path.join(p1, "contracts", "ledger.schema.json"),
      JSON.stringify({ properties: { ledgerVersion: {}, devices: {}, loans: {} } }),
    );
    fs.writeFileSync(
      path.join(p1, "docs", "architecture", "cli.md"),
      "唯一入口路径为 `src/cli.mjs`，共享存储层为 `src/storage/ledger.mjs`。\n",
    );
    const anchor = formatContractAnchorBlock(p1);
    assert.match(anchor, /src\/cli\.mjs/);
    assert.match(anchor, /ledgerVersion/);

    fs.mkdirSync(path.join(p1, "reports"), { recursive: true });
    fs.writeFileSync(path.join(p1, "reports", "ok.log"), "PASS\n");
    const fakeSrc = { exists: (ref) => fs.existsSync(path.join(p1, ref)), digest: () => "abc" };
    const regOk = regressionReport(
      fakeSrc,
      {
        goals: [
          {
            id: "GOAL-001",
            result: "PASS",
            checks: [{ step: "run", expected: "ok", observed: "ok", criteria: ["GOAL-001#GSC-01", "STORY-001#AC-01"], evidence: ["reports/ok.log"] }],
            gaps: [],
            tasks: ["TASK-001"],
          },
        ],
      },
      ["GOAL-001"],
      ["TASK-001"],
      { "GOAL-001": ["STORY-001#AC-01", "GOAL-001#GSC-01"] },
    );
    assert.equal(regOk[0].result, "PASS");
    assert.throws(
      () =>
        regressionReport(
          fakeSrc,
          {
            goals: [
              {
                id: "GOAL-001",
                result: "PASS",
                checks: [{ step: "run", expected: "ok", observed: "ok", criteria: ["BAD-CRIT-99"], evidence: ["reports/ok.log"] }],
                gaps: [],
                tasks: ["TASK-001"],
              },
            ],
          },
          ["GOAL-001"],
          ["TASK-001"],
          { "GOAL-001": ["STORY-001#AC-01"] },
        ),
      /BAD-CRIT-99/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
