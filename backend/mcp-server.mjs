// Read-only-first local MCP Server for ANS Sprint Workbench (Streamable HTTP + Legacy SSE, zero deps).
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import {
  formatMemberLabel,
  getRoomLeader,
  listGroupRooms,
  readGroupMemoryInfo,
  readGroupMessages,
  resolveGroupRoomRef,
  sanitizeNoticeText,
  stripLeadingAt,
  toJsonSafe,
} from "./group-bridge.mjs";
import { formatIterationBrief } from "./rounds.mjs";

const SERVER_INFO = {
  name: "ans-sprint-workbench",
  version: "1.12.0",
};
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-03-26", "2024-11-05", "2025-06-18"]);
const MAX_BODY_BYTES = 1024 * 1024;
const STAGE_NAMES = ["待细化", "就绪", "进行中", "待验收", "完成"];

const ROOM_LOCATOR_PROPERTIES = {
  roomId: {
    type: "string",
    description: "Group room UUID. Room titles passed here are also matched automatically.",
  },
  roomTitle: {
    type: "string",
    description: 'Group room title from <codexhost_group room="..."> when roomId is omitted.',
  },
  room: {
    type: "string",
    description: "Alias for roomTitle.",
  },
  threadId: {
    type: "string",
    description: "Optional native Thread ID (or codex://threads/<id>) to auto-discover the group room & caller.",
  },
  cwd: {
    type: "string",
    description: "Optional local ANS project directory path.",
  },
  you: {
    type: "string",
    description: 'Optional caller display name from <codexhost_group you="...">.',
  },
  actor: {
    type: "string",
    description: "Optional caller display name/role to tailor collaboration guidance.",
  },
};

export const ANS_MCP_TOOL_DEFINITIONS = [
  {
    name: "ans_rooms_list",
    description:
      "List local CodexHost Group Chat rooms, Leader/Peer mode, relayPaused state, member live activity (working/waiting/muted), and which ANS project/iteration each room is bound to. Output is strictly '@'-free.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "ans_iteration_context",
    description:
      "Single-call read-only snapshot for an ANS iteration bound to a Group Chat or project: tailored Leader Mode & ANS governance rules, live member roster, compact '@'-free engineering brief, pending human decisions, active jobs, and active skills.",
    inputSchema: {
      type: "object",
      properties: {
        ...ROOM_LOCATOR_PROPERTIES,
        includeMemory: {
          type: "boolean",
          description: "Include shared room memory (<roomId>.memory.md) excerpt (default false).",
        },
        recentMessagesLimit: {
          type: "integer",
          minimum: 0,
          maximum: 20,
          description: "Optional number of recent public group messages (default 0, max 20).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ans_task_list",
    description:
      "Read-only list of ANS tasks in the active iteration, optionally filtered by stage, goal, owner, or blocked/gap state. Returns an '@'-free Markdown summary plus structured task cards.",
    inputSchema: {
      type: "object",
      properties: {
        ...ROOM_LOCATOR_PROPERTIES,
        goal: { type: "string", description: "Optional Goal ID filter (e.g. GOAL-001)." },
        owner: { type: "string", description: "Optional owner/role filter." },
        onlyBlocked: { type: "boolean", description: "Only return tasks with blockers or missing evidence." },
        includeDone: { type: "boolean", description: "Include completed/accepted tasks (default true)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ans_task_get",
    description:
      "Read-only full engineering context for one ANS Task (e.g. TASK-001): Story acceptance criteria, upstream/downstream dependencies & readiness, recent handoffs, run result, evidence gaps, and human acceptance status.",
    inputSchema: {
      type: "object",
      properties: {
        ...ROOM_LOCATOR_PROPERTIES,
        taskId: { type: "string", description: "ANS Task ID (e.g. TASK-001)." },
      },
      required: ["taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "ans_board_brief",
    description:
      "Generate a compact, strictly '@'-free Markdown brief of the current ANS iteration safe to quote in Group Chat without accidentally waking teammates.",
    inputSchema: {
      type: "object",
      properties: {
        ...ROOM_LOCATOR_PROPERTIES,
        format: {
          type: "string",
          enum: ["markdown", "compact"],
          description: "Brief verbosity: 'markdown' (default) or 'compact'.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ans_skills_overview",
    description:
      "Read-only Skill Duck-style overview of ANS skills: which roles and harnesses equip each skill, version divergence, and honest live usage counts (separating contract-equipped, dispatched in this round, and real Hook-observed hits).",
    inputSchema: {
      type: "object",
      properties: {
        ...ROOM_LOCATOR_PROPERTIES,
        role: { type: "string", description: "Optional ANS role filter (e.g. developer_agent, director)." },
        onlyActive: { type: "boolean", description: "Only return skills dispatched or observed in this iteration." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ans_progress_report",
    description:
      "Record a strictly non-authoritative process note, blocker, needsHuman flag, candidate evidence file path, or skillsUsed for the current iteration. NEVER approves Goals, alters ACs, forges GREEN evidence, or records Owner acceptance.",
    inputSchema: {
      type: "object",
      properties: {
        ...ROOM_LOCATOR_PROPERTIES,
        taskId: { type: "string", description: "Optional related Task ID (e.g. TASK-001)." },
        role: { type: "string", description: "Optional ANS logical role (e.g. developer_agent)." },
        note: { type: "string", description: "Concise progress or blocker note (<= 500 chars)." },
        needsHuman: { type: "boolean", description: "Set true when human decision/approval is needed." },
        candidateEvidence: {
          type: "array",
          description: "Optional project-relative candidate evidence file paths for review.",
          items: { type: "string" },
        },
        skillsUsed: {
          type: "array",
          description: "Optional list of ANS skill IDs actively applied during this step.",
          items: { type: "string" },
        },
        reusedLessons: {
          type: "array",
          description: "Optional attribution records for recalled LRN-XXX lessons actually applied in this step.",
          items: {
            type: "object",
            properties: {
              lessonId: { type: "string", description: "Lesson ID such as LRN-001." },
              outcome: {
                type: "string",
                enum: ["helped", "hurt", "no_observed_effect", "confounded"],
                description: "Observed effect of applying the lesson.",
              },
              note: { type: "string", description: "Short factual note on adaptation or result." },
            },
            required: ["lessonId", "outcome"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ans_recall_lessons",
    description:
      "Read-only context-budgeted recall of role-scoped project/organization lessons (wiki/learning/LRN-*.md, <= 3 items) and recent project decision lineage (wiki/decisions/DEC-*.md & HUMAN_DECISIONS.md) so agents reuse verified experience without bloating context.",
    inputSchema: {
      type: "object",
      properties: {
        ...ROOM_LOCATOR_PROPERTIES,
        role: { type: "string", description: "ANS logical role (director, product_agent, architect_agent, developer_agent, database_agent, test_agent, ops_agent, cross_role)." },
        signals: {
          type: "array",
          description: "Optional business/technical signals (e.g. business_rule, api_contract, bugfix).",
          items: { type: "string" },
        },
        query: { type: "string", description: "Short task description or keyword query for matching applies_when." },
        includeDecisions: { type: "boolean", description: "Include compact project decision lineage summary (default true)." },
      },
      additionalProperties: false,
    },
  },
];

function isLoopbackHostHeader(hostHeader) {
  if (!hostHeader || typeof hostHeader !== "string") return false;
  const trimmed = hostHeader.trim().toLowerCase();
  return (
    /^127\.0\.0\.1(?::\d+)?$/u.test(trimmed) ||
    /^localhost(?::\d+)?$/u.test(trimmed) ||
    /^\[::1\](?::\d+)?$/u.test(trimmed)
  );
}

function isAllowedOriginHeader(originHeader) {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1" ||
      parsed.hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

function checkBearerToken(authHeader, expectedToken) {
  if (!expectedToken) return true;
  if (typeof authHeader !== "string") return false;
  const match = /^Bearer\s+(.+)$/iu.exec(authHeader.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body exceeds 1 MiB"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function writeJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(toJsonSafe(payload));
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function buildCollaborationGuidance(room, callerMember) {
  const base =
    "ANS Governance: never approve Goals, weaken ACs, forge RED/GREEN evidence, or record Owner acceptance. Omit leading '@' before teammate names in status summaries; write '@Name' only when actively handing off the next step (use [[NO_REPLY]] when silent).";
  if (!room) return base;
  const leader = getRoomLeader(room);
  if (!leader) return `Peer-to-Peer Group Mode. ${base}`;
  const leaderName = formatMemberLabel(leader);
  if (callerMember && callerMember.memberId === leader.memberId) {
    return `Leader Mode: you (${leaderName}) are the room leader. Triage & wake only required roles, respect task dependencies, and only @mention the teammate who should act now. ${base}`;
  }
  if (leader.status === "muted") {
    return `Leader Mode: ${leaderName} is the room leader (currently muted). Report status via ans_progress_report without @mentioning other teammates. ${base}`;
  }
  return `Leader Mode: ${leaderName} is the room leader. Record progress via ans_progress_report and only @mention ${leaderName} when handoff/review is needed—do not @mention other non-leader teammates. ${base}`;
}

export class AnsMcpServer {
  #hostDataDir;
  #bridge;
  #resolveProject;
  #readProject;
  #readSkills;
  #recordProgress;
  #listBoundProjects;
  #recallLessons;
  #server = null;
  #port = 0;
  #token = "";
  #startedAt = null;
  #error = null;
  #sseClients = new Map();
  #httpSessions = new Set();

  constructor({
    hostDataDir,
    bridge,
    resolveProject,
    readProject,
    readSkills,
    recordProgress,
    listBoundProjects,
    recallLessons = null,
  }) {
    this.#hostDataDir = hostDataDir;
    this.#bridge = bridge;
    this.#resolveProject = resolveProject;
    this.#readProject = readProject;
    this.#readSkills = readSkills;
    this.#recordProgress = recordProgress;
    this.#listBoundProjects = listBoundProjects;
    this.#recallLessons = recallLessons;
  }

  getStatus() {
    const running = this.#server !== null && this.#server.listening;
    return toJsonSafe({
      running,
      host: "127.0.0.1",
      port: running ? this.#port : null,
      url: running ? `http://127.0.0.1:${this.#port}/mcp` : null,
      sseUrl: running ? `http://127.0.0.1:${this.#port}/sse` : null,
      healthUrl: running ? `http://127.0.0.1:${this.#port}/health` : null,
      hasToken: Boolean(this.#token),
      startedAt: running ? this.#startedAt : null,
      error: this.#error,
      activeSseSessions: this.#sseClients.size,
    });
  }

  async start({ port = 39742, token = "" } = {}) {
    await this.stop();
    this.#token = typeof token === "string" ? token.trim() : "";
    this.#error = null;

    const server = createServer((req, res) => {
      void this.#handleHttp(req, res);
    });

    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address();
      this.#port = typeof address === "object" && address ? address.port : port;
      this.#server = server;
      this.#startedAt = new Date().toISOString();
      return this.getStatus();
    } catch (error) {
      this.#error = error instanceof Error ? error.message : String(error);
      try {
        server.close();
      } catch {
        /* ignore */
      }
      this.#server = null;
      this.#port = 0;
      this.#startedAt = null;
      return this.getStatus();
    }
  }

  async stop() {
    for (const client of this.#sseClients.values()) {
      clearInterval(client.heartbeat);
      try {
        client.res.end();
      } catch {
        /* ignore */
      }
    }
    this.#sseClients.clear();
    this.#httpSessions.clear();
    const server = this.#server;
    this.#server = null;
    this.#port = 0;
    this.#startedAt = null;
    if (!server) return;
    await new Promise((resolve) => {
      try {
        server.closeAllConnections?.();
      } catch {
        /* ignore */
      }
      server.close(() => resolve());
    });
  }

  async #locateContext(args) {
    let resolvedRoom = { scopeId: "", room: null, callerMember: null, matchedBy: "none" };
    const hasRoomHint = Boolean(args.roomId || args.roomTitle || args.room || args.threadId || args.you || args.actor);
    if (hasRoomHint || !args.cwd) {
      try {
        resolvedRoom = await resolveGroupRoomRef(this.#hostDataDir, args);
      } catch (err) {
        if (!args.cwd) {
          // Fall back to active configured ANS project even if no group room exists.
          const fallbackDir = await this.#resolveProject({ cwd: "", room: null });
          if (!fallbackDir) throw err;
        }
      }
    }
    const room = resolvedRoom.room ? await this.#bridge.enrichRoom(resolvedRoom.room) : null;
    const callerMember =
      room && resolvedRoom.callerMember
        ? room.members.find((m) => m.memberId === resolvedRoom.callerMember.memberId) ??
          resolvedRoom.callerMember
        : resolvedRoom.callerMember;
    const projectDir = await this.#resolveProject({ cwd: args.cwd || "", room });
    const snapshot = projectDir ? await this.#readProject(projectDir) : null;
    return {
      room,
      callerMember,
      matchedBy: resolvedRoom.matchedBy,
      projectDir,
      snapshot,
    };
  }

  async #executeTool(name, rawArgs) {
    const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};

    if (name === "ans_rooms_list") {
      const [rooms, runtimeMap, bindings] = await Promise.all([
        listGroupRooms(this.#hostDataDir),
        this.#bridge.getThreadRuntimeMap(),
        this.#listBoundProjects(),
      ]);
      const summaries = await Promise.all(
        rooms.map(async (rawRoom) => {
          const room = await this.#bridge.enrichRoom(rawRoom, runtimeMap);
          const bound = bindings.find((b) => b.roomId === room.roomId) || null;
          const leader = getRoomLeader(room);
          return {
            roomId: room.roomId,
            title: room.title,
            defaultCwd: room.defaultCwd,
            mode: room.mode,
            leader: leader
              ? {
                  memberId: leader.memberId,
                  displayName: leader.displayName,
                  muted: leader.status === "muted",
                }
              : null,
            relayPaused: room.relayPaused,
            liveActivity: room.liveActivity,
            boundProject: bound
              ? {
                  project: bound.project,
                  root: bound.root,
                  iterationNumber: bound.iterationNumber,
                  phase: bound.phase,
                  pendingDecisions: bound.pendingDecisions,
                }
              : null,
            members: room.members.map((m) => ({
              memberId: m.memberId,
              displayName: m.displayName,
              roleSlug: m.roleSlug,
              status: m.status,
              isLeader: m.isLeader,
              runtimeState: m.runtimeState,
              pendingKind: m.pendingKind,
            })),
          };
        }),
      );
      const lines =
        summaries.length === 0
          ? ["No local CodexHost Group Chat rooms found."]
          : summaries.map((item) => {
              const memberNames = item.members
                .map((m) => {
                  const flags = [];
                  if (m.isLeader) flags.push("leader");
                  if (m.status === "muted") flags.push("muted");
                  if (m.runtimeState === "running") flags.push("working");
                  else if (m.runtimeState === "waiting") flags.push(`waiting:${m.pendingKind || "human"}`);
                  return flags.length ? `${m.displayName} [${flags.join("/")}]` : m.displayName;
                })
                .join(", ");
              const ansTag = item.boundProject
                ? ` · ANS:${item.boundProject.project} ITER-${item.boundProject.iterationNumber} (${item.boundProject.phase}, 待决:${item.boundProject.pendingDecisions})`
                : "";
              return sanitizeNoticeText(
                `- **${item.title}** (\`${item.roomId}\`)${ansTag}${item.relayPaused ? " · RELAY_PAUSED" : ""} · members: ${memberNames || "none"}`,
              );
            });
      return { text: lines.join("\n"), structured: { rooms: summaries } };
    }

    const { room, callerMember, matchedBy, projectDir, snapshot } = await this.#locateContext(args);

    if (name === "ans_iteration_context") {
      const round = snapshot?.round || null;
      const brief = formatIterationBrief(snapshot, round, room, { compact: false });
      const guidance = buildCollaborationGuidance(room, callerMember);
      const memoryInfo =
        room && args.includeMemory === true
          ? await readGroupMemoryInfo(this.#hostDataDir, room.roomId, room)
          : null;
      const recentLimit =
        Number.isInteger(args.recentMessagesLimit) && args.recentMessagesLimit > 0
          ? Math.min(args.recentMessagesLimit, 20)
          : 0;
      const recentMessages =
        room && recentLimit > 0
          ? (await readGroupMessages(this.#hostDataDir, room.roomId, { limit: recentLimit })).messages
          : [];
      const skillsData = projectDir ? await this.#readSkills(projectDir, round) : null;
      const activeSkills = (skillsData?.skills || [])
        .filter((s) => s.observedCount > 0 || s.dispatchedCount > 0)
        .map((s) => ({
          id: s.id,
          name: s.name,
          tier: s.tier,
          dispatchedCount: s.dispatchedCount,
          observedCount: s.observedCount,
        }));

      const lines = [
        sanitizeNoticeText(
          `## ANS Iteration Context: ${snapshot?.project || room?.title || "Unbound"}`,
        ),
        `- **Project Root**: \`${projectDir || "(not bound)"}\`${round ? ` · **ITER-${round.number}** (${round.phase})` : ""}`,
        `- **Room**: ${room ? `${sanitizeNoticeText(room.title)} (\`${room.roomId}\`, matched by ${matchedBy})` : "none"}`,
        `- **Guidance**: ${guidance}`,
      ];
      if (room?.members?.length) {
        lines.push(
          "- **Group Roster (plain names without '@')**:",
          ...room.members.map((m) => {
            const flags = [];
            if (m.isLeader) flags.push("leader");
            if (m.status === "muted") flags.push("muted");
            if (m.runtimeState === "running") flags.push("working");
            else if (m.runtimeState === "waiting") flags.push(`waiting:${m.pendingKind || "human"}`);
            return sanitizeNoticeText(
              `  - ${m.displayName}${m.roleName ? ` (${m.roleName})` : ""}${flags.length ? ` [${flags.join(", ")}]` : ""}`,
            );
          }),
        );
      }
      if (activeSkills.length) {
        lines.push(
          `- **Active Skills This Round**: ${activeSkills.map((s) => `${s.id}[${s.tier}]`).join(", ")}`,
        );
      }
      lines.push("", brief);
      if (memoryInfo?.exists) {
        lines.push("", `### Shared Room Memory (v${memoryInfo.version})`, memoryInfo.content.slice(0, 1800));
      }
      if (recentMessages.length) {
        lines.push(
          "",
          `### Recent Group Messages (${recentMessages.length})`,
          ...recentMessages.map((m) =>
            sanitizeNoticeText(`- [#${m.seq}] ${m.senderName} (${m.senderType}): ${m.excerpt}`),
          ),
        );
      }
      return {
        text: lines.join("\n"),
        structured: {
          projectDir,
          matchedBy,
          room,
          callerMember,
          guidance,
          iterationNumber: round?.number || 0,
          phase: round?.phase || null,
          pendingDecisions: round?.decisionDesk?.items || [],
          activeSkills,
          brief,
          memory: memoryInfo,
          recentMessages,
        },
      };
    }

    if (!snapshot) {
      throw new Error("未找到绑定的本地 ANS 项目，请在工作台连接项目或传入 cwd。");
    }
    const round = snapshot.round || null;

    if (name === "ans_task_list") {
      let cards = (snapshot.cards || []).filter((c) =>
        round
          ? (round.tasks || []).includes(c.id) ||
            ((round.goals || []).includes(c.goal) && c.iteration === "ITER-" + round.number)
          : true,
      );
      if (args.includeDone === false) {
        cards = cards.filter((c) => c.stage < 4 && !c.accepted);
      }
      if (typeof args.goal === "string" && args.goal.trim()) {
        const g = args.goal.trim().toUpperCase();
        cards = cards.filter((c) => String(c.goal || "").toUpperCase() === g);
      }
      if (typeof args.owner === "string" && args.owner.trim()) {
        const o = stripLeadingAt(args.owner).toLowerCase();
        cards = cards.filter((c) => stripLeadingAt(c.owner || "").toLowerCase().includes(o));
      }
      if (args.onlyBlocked === true) {
        cards = cards.filter((c) => (c.blockers?.length || 0) > 0 || (c.gaps?.length || 0) > 0);
      }
      const lines = cards.length
        ? cards.map((c) =>
            sanitizeNoticeText(
              `- **${c.id}** [${STAGE_NAMES[c.stage] || c.stage}] ${c.title} (${stripLeadingAt(c.owner || "未指派")})${c.blockers?.length ? " [阻塞]" : ""}${c.gaps?.length ? " [缺证据]" : ""}${c.accepted ? " [Owner已签收]" : ""}`,
            ),
          )
        : ["_(无匹配任务)_"];
      return {
        text: lines.join("\n"),
        structured: {
          projectDir,
          iterationNumber: round?.number || 0,
          count: cards.length,
          tasks: cards,
        },
      };
    }

    if (name === "ans_task_get") {
      const wanted = String(args.taskId || "").trim().toUpperCase();
      const card = (snapshot.cards || []).find((c) => String(c.id || "").toUpperCase() === wanted);
      if (!card) throw new Error(`Task not found: ${args.taskId}`);
      const notes = (round?.agentNotes || []).filter(
        (n) => String(n.taskId || "").toUpperCase() === wanted,
      );
      const lines = [
        sanitizeNoticeText(`### ${card.id} [${STAGE_NAMES[card.stage] || card.stage}] ${card.title}`),
        `- **Goal**: ${card.goal || "未关联"} · **Priority**: ${card.priority || "-"} · **Owner**: ${stripLeadingAt(card.owner || "未指派")}`,
        `- **Canonical Ref**: \`${card.ref || "-"}\`${card.storyRef ? ` · Story: \`${card.storyRef}\`` : ""}`,
        `- **Business Acceptance**: ${card.accepted ? "Accepted by Goal Owner" : "Pending official human acceptance"}`,
      ];
      if (card.acs?.length) {
        lines.push("- **Acceptance Criteria**:", ...card.acs.map((ac) => `  - ${sanitizeNoticeText(ac)}`));
      }
      if (card.upstream?.length) {
        lines.push(
          "- **Upstream Dependencies**: " +
            card.upstream
              .map((u) => `${u.id}${u.blocking ? " [waiting]" : " [ready]"}`)
              .join(", "),
        );
      }
      if (card.blockers?.length) {
        lines.push("- **Blockers**: " + card.blockers.map(sanitizeNoticeText).join("; "));
      }
      if (card.gaps?.length) {
        lines.push("- **Evidence Gaps**: " + card.gaps.map(sanitizeNoticeText).join("; "));
      }
      if (card.evidence?.length) {
        lines.push("- **Evidence Files**: " + card.evidence.map((e) => `\`${e}\``).join(", "));
      }
      if (notes.length) {
        lines.push(
          "- **Advisory Agent Notes (non-authoritative)**:",
          ...notes.slice(-5).map((n) => sanitizeNoticeText(`  - [${n.actor}] ${n.note}`)),
        );
      }
      return {
        text: lines.join("\n"),
        structured: { projectDir, iterationNumber: round?.number || 0, task: card, notes },
      };
    }

    if (name === "ans_board_brief") {
      const brief = formatIterationBrief(snapshot, round, room, {
        compact: args.format === "compact",
      });
      return {
        text: brief,
        structured: {
          projectDir,
          iterationNumber: round?.number || 0,
          phase: round?.phase || null,
          brief,
        },
      };
    }

    if (name === "ans_skills_overview") {
      const skillsData = await this.#readSkills(projectDir, round);
      let list = skillsData.skills || [];
      if (typeof args.role === "string" && args.role.trim()) {
        const rId = args.role.trim();
        list = list.filter((s) => s.roleState?.[rId]?.kind && s.roleState[rId].kind !== "none");
      }
      if (args.onlyActive === true) {
        list = list.filter((s) => s.observedCount > 0 || s.dispatchedCount > 0);
      }
      const lines = [
        `### ANS Skills (${list.length} shown / ${skillsData.counts.inProject} project · ${skillsData.counts.activeInRound} active in ITER-${round?.number || 0})`,
        `> ${skillsData.observability.disclaimer}`,
        ...list.map((s) =>
          sanitizeNoticeText(
            `- **${s.id}** [${s.tier}] · 岗位: ${s.equippedRoles.join(", ") || "无"} · 派工:${s.dispatchedCount} · Hook观测:${s.observedCount}${s.diverged ? " · [版本不一致]" : ""}`,
          ),
        ),
      ];
      return {
        text: lines.join("\n"),
        structured: {
          projectDir,
          iterationNumber: round?.number || 0,
          counts: skillsData.counts,
          observability: skillsData.observability,
          skills: list.map(({ body: _omit, ...rest }) => rest),
        },
      };
    }

    if (name === "ans_progress_report") {
      if (!round) throw new Error("当前项目尚未开启活跃迭代，无法记录过程备注。");
      const actor =
        typeof args.actor === "string" && stripLeadingAt(args.actor)
          ? stripLeadingAt(args.actor)
          : callerMember
            ? formatMemberLabel(callerMember)
            : typeof args.you === "string" && stripLeadingAt(args.you)
              ? stripLeadingAt(args.you)
              : "agent";
      const saved = await this.#recordProgress(projectDir, round.number, {
        taskId: args.taskId || "",
        role: args.role || "",
        actor,
        note: args.note || "",
        needsHuman: args.needsHuman === true,
        candidateEvidence: args.candidateEvidence || [],
        skillsUsed: args.skillsUsed || [],
        reusedLessons: Array.isArray(args.reusedLessons) ? args.reusedLessons : [],
      });
      const leader = room ? getRoomLeader(room) : null;
      const hint =
        leader && (!callerMember || callerMember.memberId !== leader.memberId)
          ? `\nLeader Mode: report concisely to leader ${formatMemberLabel(leader)} (do not @mention other teammates; output [[NO_REPLY]] if silent).`
          : "";
      return {
        text: sanitizeNoticeText(
          `Recorded advisory progress note for ITER-${round.number}${args.taskId ? ` (${args.taskId})` : ""}. ${saved.governanceNotice}${hint}`,
        ),
        structured: saved,
      };
    }

    if (name === "ans_recall_lessons") {
      if (typeof this.#recallLessons !== "function") {
        throw new Error("当前后端未挂载经验召回服务。");
      }
      const res = await this.#recallLessons(projectDir, {
        role: typeof args.role === "string" && args.role.trim() ? args.role.trim() : "cross_role",
        signals: Array.isArray(args.signals) ? args.signals : [],
        query: typeof args.query === "string" ? args.query : "",
        includeDecisions: args.includeDecisions !== false,
      });
      const lines = [];
      if (res.recalled?.block) {
        lines.push(res.recalled.block);
      } else {
        lines.push("当前未命中与本角色及场景匹配的 LRN 经验（无需强行套用历史经验）。");
      }
      if (args.includeDecisions !== false && res.lineage) {
        const decs = (res.lineage.decisions || []).slice(-5);
        const qs = (res.lineage.questions || []).filter((q) => q.status === "answered").slice(-5);
        if (decs.length || qs.length) {
          lines.push("\n### 近期项目决策约束（只读参考）");
          for (const d of decs) {
            lines.push(sanitizeNoticeText(`- **${d.id}** [${d.stanceLabel || d.kind}|${d.outcomeStatus}] ${d.title}`));
          }
          for (const q of qs) {
            lines.push(sanitizeNoticeText(`- **${q.id}** [answered] ${q.title} => ${q.answer.slice(0, 120)}`));
          }
        }
      }
      return {
        text: lines.join("\n"),
        structured: {
          projectDir,
          recalled: res.recalled?.items || [],
          decisionsCount: res.lineage?.counts?.totalDecisions || 0,
          answeredQuestionsCount: res.lineage?.counts?.answeredQuestions || 0,
        },
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  }

  async #handleRpcMessage(msg) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: msg && typeof msg === "object" && "id" in msg ? msg.id : null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      };
    }
    const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
    const id = hasId ? msg.id : null;
    if (!hasId) return null;

    try {
      switch (msg.method) {
        case "initialize": {
          const requested =
            typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
          const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
            ? requested
            : "2025-03-26";
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
              },
              serverInfo: SERVER_INFO,
              instructions:
                "Read-only-first ANS Sprint Workbench MCP for CodexHost Group Chats. " +
                "Identify your room via roomId, roomTitle (from <codexhost_group room='...'>), threadId, or cwd. " +
                "Call ans_iteration_context / ans_task_get / ans_skills_overview before starting work. " +
                "Use ans_progress_report only for advisory progress notes, blockers, needsHuman flags, candidate evidence paths, or skillsUsed—never approve Goals, alter ACs, forge GREEN evidence, or accept on behalf of a human Owner. " +
                "Never prefix teammate names with '@' in status summaries; in Leader Mode, non-leader members only @mention the leader.",
            },
          };
        }
        case "ping":
          return { jsonrpc: "2.0", id, result: {} };
        case "tools/list":
          return { jsonrpc: "2.0", id, result: { tools: ANS_MCP_TOOL_DEFINITIONS } };
        case "tools/call": {
          const toolName = typeof msg.params?.name === "string" ? msg.params.name : "";
          if (!toolName) {
            return { jsonrpc: "2.0", id, error: { code: -32602, message: "Missing tool name" } };
          }
          try {
            const output = await this.#executeTool(toolName, msg.params?.arguments);
            return {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: output.text }],
                structuredContent: toJsonSafe(output.structured),
                isError: false,
              },
            };
          } catch (error) {
            return {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
                isError: true,
              },
            };
          }
        }
        case "resources/list": {
          const rooms = await listGroupRooms(this.#hostDataDir);
          const resources = [
            {
              uri: "ans-sprint://rooms",
              name: "ANS Group Rooms & Bindings",
              description: "JSON index of local group rooms, live member activity, and bound ANS iterations.",
              mimeType: "application/json",
            },
            ...rooms.flatMap((room) => [
              {
                uri: `ans-sprint://room/${room.roomId}/context`,
                name: `${room.title} — ANS Iteration Context`,
                description: `Live ANS iteration context, governance rules, and roster for "${room.title}".`,
                mimeType: "text/markdown",
              },
              {
                uri: `ans-sprint://room/${room.roomId}/brief`,
                name: `${room.title} — @-Free ANS Brief`,
                description: `Compact @-free ANS status brief for "${room.title}".`,
                mimeType: "text/markdown",
              },
              {
                uri: `ans-sprint://room/${room.roomId}/skills`,
                name: `${room.title} — ANS Skills Matrix`,
                description: `Role/Harness skill coverage and live iteration usage for "${room.title}".`,
                mimeType: "text/markdown",
              },
            ]),
          ];
          return { jsonrpc: "2.0", id, result: { resources } };
        }
        case "resources/read": {
          const uri = typeof msg.params?.uri === "string" ? msg.params.uri : "";
          if (uri === "ans-sprint://rooms") {
            const out = await this.#executeTool("ans_rooms_list", {});
            return {
              jsonrpc: "2.0",
              id,
              result: {
                contents: [{ uri, mimeType: "application/json", text: JSON.stringify(toJsonSafe(out.structured), null, 2) }],
              },
            };
          }
          const match = /^ans-sprint:\/\/room\/([^/]+)\/(context|brief|skills)$/u.exec(uri);
          if (match) {
            const roomId = decodeURIComponent(match[1]);
            const kind = match[2];
            const tool =
              kind === "context"
                ? "ans_iteration_context"
                : kind === "brief"
                  ? "ans_board_brief"
                  : "ans_skills_overview";
            const out = await this.#executeTool(tool, {
              roomId,
              ...(kind === "context" ? { includeMemory: true } : {}),
            });
            return {
              jsonrpc: "2.0",
              id,
              result: { contents: [{ uri, mimeType: "text/markdown", text: out.text }] },
            };
          }
          return { jsonrpc: "2.0", id, error: { code: -32002, message: `Resource not found: ${uri}` } };
        }
        default:
          return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
      }
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      };
    }
  }

  async #handleHttp(req, res) {
    if (!isLoopbackHostHeader(req.headers.host)) {
      writeJson(res, 403, { error: "Forbidden host header" });
      return;
    }
    if (!isAllowedOriginHeader(req.headers.origin)) {
      writeJson(res, 403, { error: "Forbidden origin" });
      return;
    }
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

    if (req.method === "GET" && url.pathname === "/health") {
      const rooms = await listGroupRooms(this.#hostDataDir);
      writeJson(res, 200, {
        ok: true,
        server: SERVER_INFO.name,
        version: SERVER_INFO.version,
        port: this.#port,
        roomsCount: rooms.length,
      });
      return;
    }

    if (!checkBearerToken(req.headers.authorization, this.#token)) {
      writeJson(res, 401, { error: "Unauthorized" });
      return;
    }

    if (url.pathname === "/mcp") {
      if (req.method === "DELETE") {
        const sid = req.headers["mcp-session-id"];
        if (typeof sid === "string") this.#httpSessions.delete(sid);
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === "GET") {
        const sid =
          typeof req.headers["mcp-session-id"] === "string" && req.headers["mcp-session-id"]
            ? req.headers["mcp-session-id"]
            : randomUUID();
        this.#httpSessions.add(sid);
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "mcp-session-id": sid,
        });
        res.write(": connected\n\n");
        const heartbeat = setInterval(() => {
          if (!res.writableEnded) res.write(": ping\n\n");
        }, 25_000);
        heartbeat.unref?.();
        req.on("close", () => clearInterval(heartbeat));
        return;
      }
      if (req.method !== "POST") {
        writeJson(res, 405, { error: "Method not allowed" });
        return;
      }
      let rawBody;
      try {
        rawBody = await readRequestBody(req);
      } catch (error) {
        writeJson(res, error?.statusCode ?? 400, {
          error: error instanceof Error ? error.message : "Bad request",
        });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        writeJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }
      const incomingSession =
        typeof req.headers["mcp-session-id"] === "string" && req.headers["mcp-session-id"].trim()
          ? req.headers["mcp-session-id"].trim()
          : null;
      let sessionId = incomingSession;
      if (!sessionId && !Array.isArray(parsed) && parsed?.method === "initialize") {
        sessionId = randomUUID();
        this.#httpSessions.add(sessionId);
      }
      const extraHeaders = sessionId ? { "mcp-session-id": sessionId } : {};

      if (Array.isArray(parsed)) {
        const replies = (await Promise.all(parsed.map((item) => this.#handleRpcMessage(item)))).filter(
          (item) => item !== null,
        );
        if (replies.length === 0) {
          res.writeHead(202, extraHeaders);
          res.end();
          return;
        }
        writeJson(res, 200, replies, extraHeaders);
        return;
      }
      const reply = await this.#handleRpcMessage(parsed);
      if (reply === null) {
        res.writeHead(202, extraHeaders);
        res.end();
        return;
      }
      writeJson(res, 200, reply, extraHeaders);
      return;
    }

    if (req.method === "GET" && url.pathname === "/sse") {
      const sessionId = randomUUID();
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      res.write(`event: endpoint\ndata: /messages?sessionId=${encodeURIComponent(sessionId)}\n\n`);
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(": ping\n\n");
      }, 25_000);
      heartbeat.unref?.();
      this.#sseClients.set(sessionId, { res, heartbeat });
      req.on("close", () => {
        clearInterval(heartbeat);
        this.#sseClients.delete(sessionId);
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/messages") {
      const sessionId = url.searchParams.get("sessionId") ?? "";
      const client = this.#sseClients.get(sessionId);
      if (!client) {
        writeJson(res, 404, { error: "Unknown SSE sessionId" });
        return;
      }
      let rawBody;
      try {
        rawBody = await readRequestBody(req);
      } catch (error) {
        writeJson(res, error?.statusCode ?? 400, {
          error: error instanceof Error ? error.message : "Bad request",
        });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        writeJson(res, 400, { error: "Invalid JSON" });
        return;
      }
      const reply = await this.#handleRpcMessage(parsed);
      if (reply !== null && !client.res.writableEnded) {
        client.res.write(`event: message\ndata: ${JSON.stringify(toJsonSafe(reply))}\n\n`);
      }
      res.writeHead(202);
      res.end();
      return;
    }

    writeJson(res, 404, { error: "Not found" });
  }
}
