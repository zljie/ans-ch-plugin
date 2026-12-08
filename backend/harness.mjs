import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dump, load, JSON_SCHEMA } from "./lib/yaml.mjs";
import { hash } from "./project.mjs";
import { atomic, commit } from "./transaction.mjs";
import {
  mainPrompt,
  intakeGuidance,
  decisionGuidance,
} from "./prompts.mjs";
import {
  listGroupRoomsSync,
  sanitizeStoredMessage,
  resolveHostDataDir,
} from "./group-bridge.mjs";

export const BINDINGS_REF = ".ai/runtime-bindings.json";
export const SOURCE_FILE = "ans-source.json";
export const DEFAULT_ANS_REPO = "zljie/AI-Native-Scrum";
export const DEFAULT_ANS_REVISION = "78be107c2a6b271c48d37d7cb8a12c3655dc3f2b";

export const ACCENT_COLORS = ["stone", "rose", "mist", "sage", "amber", "aqua"];
// Keep strictly to the 16 universal builtin otter avatars supported across CodexHost >=0.33.0.
export const BUILTIN_AVATARS = [
  "pm-otter",
  "frontend-otter",
  "backend-otter",
  "reviewer-otter",
  "idea-otter",
  "researcher-otter",
  "writer-otter",
  "architect-otter",
  "debugger-otter",
  "tester-otter",
  "classic-otter",
  "ops-otter",
  "security-otter",
  "audio-otter",
  "scholar-otter",
  "data-otter",
];

export const DEFAULT_ROLE_PRESETS = {
  director: {
    label: "迭代导演",
    slug: "ans-director",
    avatar: "builtin:idea-otter",
    accentColor: "amber",
    seat: "director",
    summary: "收敛需求澄清、统筹团队多方案评估并把关 Goal 合同边界。",
  },
  triage: {
    label: "主管分诊（决策路由）",
    slug: "ans-local-triage",
    avatar: "builtin:scholar-otter",
    accentColor: "mist",
    seat: "triage",
    summary: "轻量识别需求信号、按需唤醒专业岗位并产出严格 JSON 分诊决策（未单独绑定时自动回退到迭代导演）。",
  },
  product_agent: {
    label: "产品",
    slug: "ans-product",
    avatar: "builtin:pm-otter",
    accentColor: "mist",
    seat: "product",
    summary: "将已批准 Goal 转化为方案包、用户故事与可核验验收标准。",
  },
  architect_agent: {
    label: "架构",
    slug: "ans-architect",
    avatar: "builtin:architect-otter",
    accentColor: "aqua",
    seat: "architect",
    summary: "设计系统边界、接口契约、数据方案并拆分带依赖的工程任务。",
  },
  developer_agent: {
    label: "开发",
    slug: "ans-developer",
    avatar: "builtin:backend-otter",
    accentColor: "stone",
    seat: "dev",
    summary: "在授权范围内按稳定测试与契约实现交付切片并产出真实证据。",
  },
  database_agent: {
    label: "DBA",
    slug: "ans-database",
    avatar: "builtin:data-otter",
    accentColor: "amber",
    seat: "dba",
    summary: "核对数据结构、版本、权限与可回滚迁移方案，守护数据一致性。",
  },
  test_agent: {
    label: "测试",
    slug: "ans-test",
    avatar: "builtin:tester-otter",
    accentColor: "sage",
    seat: "test",
    summary: "先建可复现 RED 行为测试，再独立执行 GREEN 回归与覆盖核查。",
  },
  ops_agent: {
    label: "运维",
    slug: "ans-ops",
    avatar: "builtin:ops-otter",
    accentColor: "rose",
    seat: "ops",
    summary: "评估运行稳定性、发布回滚、观测告警与故障恢复方案。",
  },
};

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HARNESS_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF_RE = /^[A-Za-z0-9._/-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEAT_RE = /^@?[a-z0-9][a-z0-9_-]{0,63}$/i;

export function codexhostDataDir() {
  const custom = String(process.env.CODEXHOST_DATA_DIR || "").trim();
  return custom ? path.resolve(custom) : path.join(os.homedir(), ".codexhost");
}

function rolesDir() {
  return path.join(codexhostDataDir(), "roles");
}

function groupsStoreDir() {
  return path.join(codexhostDataDir(), "mapping-store", "groups");
}

function safeJsonRead(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

function plainLocal(base, rel) {
  let p = base;
  for (const part of rel.split("/")) {
    if (!part || part === "." || part === "..")
      throw Error("非法相对路径：" + rel);
    p = path.join(p, part);
    const s = fs.lstatSync(p, { throwIfNoEntry: false });
    if (s?.isSymbolicLink()) throw Error("路径包含符号链接：" + rel);
  }
  return p;
}

export function getAnsSource(dataDir) {
  const saved = dataDir ? safeJsonRead(path.join(dataDir, SOURCE_FILE)) : null;
  if (!saved || typeof saved !== "object") {
    return {
      mode: "builtin",
      localPath: "",
      repo: DEFAULT_ANS_REPO,
      ref: DEFAULT_ANS_REVISION,
    };
  }
  const mode = ["builtin", "local", "remote"].includes(saved.mode)
    ? saved.mode
    : "builtin";
  return {
    mode,
    localPath: typeof saved.localPath === "string" ? saved.localPath : "",
    repo:
      typeof saved.repo === "string" && REPO_RE.test(saved.repo)
        ? saved.repo
        : DEFAULT_ANS_REPO,
    ref:
      typeof saved.ref === "string" && REF_RE.test(saved.ref)
        ? saved.ref
        : DEFAULT_ANS_REVISION,
    updatedAt: saved.updatedAt || "",
  };
}

export function validateLocalAnsRepo(dir) {
  const raw = String(dir || "").trim();
  if (!raw || !path.isAbsolute(raw))
    throw Error("本地 AI-Native-Scrum 路径必须为绝对路径。");
  let resolved;
  try {
    resolved = fs.realpathSync(raw);
  } catch {
    throw Error("本地 AI-Native-Scrum 目录不存在：" + raw);
  }
  if (!fs.statSync(resolved).isDirectory())
    throw Error("本地 AI-Native-Scrum 路径不是目录：" + resolved);
  const initScript = plainLocal(resolved, "initdir.sh");
  const warmupDoc = plainLocal(resolved, "00_AI_WARMUP.md");
  if (!fs.statSync(initScript, { throwIfNoEntry: false })?.isFile())
    throw Error("所选目录缺少 initdir.sh，请确认是 AI-Native-Scrum 仓库。");
  if (!fs.statSync(warmupDoc, { throwIfNoEntry: false })?.isFile())
    throw Error("所选目录缺少 00_AI_WARMUP.md，请确认是 AI-Native-Scrum 仓库。");
  return resolved;
}

export function saveAnsSource(dataDir, input = {}) {
  const mode = String(input.mode || "builtin").trim();
  if (!["builtin", "local", "remote"].includes(mode))
    throw Error("无效的 ANS 仓库源类型：" + mode);
  const next = {
    mode,
    localPath: "",
    repo: DEFAULT_ANS_REPO,
    ref: DEFAULT_ANS_REVISION,
    updatedAt: new Date().toISOString(),
  };
  if (mode === "local") {
    next.localPath = validateLocalAnsRepo(input.localPath);
  } else if (mode === "remote") {
    const repo = String(input.repo || DEFAULT_ANS_REPO).trim();
    const ref = String(input.ref || "main").trim();
    if (!REPO_RE.test(repo))
      throw Error("远程仓库格式应为 owner/repo，例如 zljie/AI-Native-Scrum。");
    if (!REF_RE.test(ref) || ref.includes(".."))
      throw Error("远程分支/Tag/Commit 格式无效。");
    next.repo = repo;
    next.ref = ref;
  }
  fs.mkdirSync(dataDir, { recursive: true });
  atomic(path.join(dataDir, SOURCE_FILE), JSON.stringify(next, null, 2) + "\n");
  return describeAnsSource(dataDir);
}

function readGitMeta(dir) {
  try {
    const run = (...args) =>
      execFileSync("git", args, {
        cwd: dir,
        timeout: 3000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    const head = run("rev-parse", "--short=10", "HEAD");
    const branch = run("rev-parse", "--abbrev-ref", "HEAD");
    const dirty = run("status", "--porcelain").length > 0;
    return { head, branch, dirty };
  } catch {
    return null;
  }
}

export function describeAnsSource(dataDir) {
  const cfg = getAnsSource(dataDir);
  const info = { ...cfg, valid: true, error: "", git: null };
  if (cfg.mode === "local") {
    try {
      info.localPath = validateLocalAnsRepo(cfg.localPath);
      info.git = readGitMeta(info.localPath);
    } catch (err) {
      info.valid = false;
      info.error = err.message;
    }
  }
  return info;
}

export function defaultBindings() {
  return {
    schema: "ans-runtime-binding/v1",
    teamDispatchMode: "",
    roleBindings: {},
    director: { hostRole: "" },
    triage: { hostRole: "" },
    groupChat: {
      defaultRoomId: "",
      autoNotice: true,
      autoRebind: true,
      seatMap: {},
    },
  };
}

function normalizeBindingEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const hostRole = typeof raw.hostRole === "string" ? raw.hostRole.trim() : "";
  if (hostRole && !SLUG_RE.test(hostRole))
    throw Error("无效的 CodexHost 角色 slug：" + hostRole);
  const harness = typeof raw.harness === "string" ? raw.harness.trim() : "";
  if (harness && !HARNESS_RE.test(harness))
    throw Error("无效的 Harness 标识：" + harness);
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  const thinking = typeof raw.thinking === "string" ? raw.thinking.trim() : "";
  const worktree = raw.worktree === true;
  if (!hostRole && !harness && !model && !thinking && !worktree) return null;
  return {
    ...(hostRole ? { hostRole } : {}),
    ...(harness ? { harness } : {}),
    ...(model ? { model } : {}),
    ...(thinking ? { thinking } : {}),
    ...(worktree ? { worktree: true } : {}),
  };
}

export function readBindings(src) {
  const base = defaultBindings();
  if (!src || src.sample) return base;
  const raw = src.read(BINDINGS_REF);
  if (!raw) return base;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return base;
  }
  if (!parsed || typeof parsed !== "object") return base;
  const roleBindings = {};
  if (parsed.roleBindings && typeof parsed.roleBindings === "object") {
    for (const [roleId, entry] of Object.entries(parsed.roleBindings)) {
      if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(roleId)) continue;
      try {
        const clean = normalizeBindingEntry(entry);
        if (clean) roleBindings[roleId] = clean;
      } catch {
        /* Ignore malformed individual binding entries on read. */
      }
    }
  }
  let director = { hostRole: "" };
  try {
    director = normalizeBindingEntry(parsed.director) || { hostRole: "" };
  } catch {
    director = { hostRole: "" };
  }
  let triage = { hostRole: "" };
  try {
    triage = normalizeBindingEntry(parsed.triage) || { hostRole: "" };
  } catch {
    triage = { hostRole: "" };
  }
  const gc =
    parsed.groupChat && typeof parsed.groupChat === "object"
      ? parsed.groupChat
      : {};
  const seatMap = {};
  if (gc.seatMap && typeof gc.seatMap === "object") {
    for (const [roleId, seat] of Object.entries(gc.seatMap)) {
      if (typeof seat === "string" && SEAT_RE.test(seat.trim())) {
        seatMap[roleId] = seat.trim().replace(/^@/, "");
      }
    }
  }
  return {
    schema: "ans-runtime-binding/v1",
    teamDispatchMode: ["triage", "all"].includes(parsed.teamDispatchMode)
      ? parsed.teamDispatchMode
      : "",
    roleBindings,
    director,
    triage,
    groupChat: {
      defaultRoomId:
        typeof gc.defaultRoomId === "string" && UUID_RE.test(gc.defaultRoomId)
          ? gc.defaultRoomId
          : "",
      autoNotice: gc.autoNotice !== false,
      autoRebind: gc.autoRebind !== false,
      seatMap,
    },
  };
}

export function saveBindings(src, input, journal) {
  if (!src || !src.writeable)
    throw Error("当前项目只读，无法保存运行时绑定配置。");
  const current = readBindings(src);
  const next = {
    schema: "ans-runtime-binding/v1",
    teamDispatchMode: current.teamDispatchMode || "",
    roleBindings: { ...current.roleBindings },
    director: { ...current.director },
    triage: { ...current.triage },
    groupChat: {
      ...current.groupChat,
      seatMap: { ...current.groupChat.seatMap },
    },
  };
  if (input.teamDispatchMode !== undefined) {
    const mode = String(input.teamDispatchMode || "").trim();
    if (mode && !["triage", "all"].includes(mode))
      throw Error("无效的团队唤醒模式：" + mode);
    next.teamDispatchMode = mode;
  }
  if (input.roleBindings && typeof input.roleBindings === "object") {
    for (const [roleId, entry] of Object.entries(input.roleBindings)) {
      if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(roleId))
        throw Error("无效的 ANS 逻辑岗位标识：" + roleId);
      const clean = normalizeBindingEntry(entry);
      if (clean) next.roleBindings[roleId] = clean;
      else delete next.roleBindings[roleId];
    }
  }
  if (input.director !== undefined) {
    next.director = normalizeBindingEntry(input.director) || { hostRole: "" };
  }
  if (input.triage !== undefined) {
    next.triage = normalizeBindingEntry(input.triage) || { hostRole: "" };
  }
  if (input.groupChat && typeof input.groupChat === "object") {
    const gc = input.groupChat;
    if (gc.defaultRoomId !== undefined) {
      const id = String(gc.defaultRoomId || "").trim();
      if (id && !UUID_RE.test(id))
        throw Error("群聊编号格式无效：" + id);
      next.groupChat.defaultRoomId = id;
    }
    if (gc.autoNotice !== undefined) next.groupChat.autoNotice = !!gc.autoNotice;
    if (gc.autoRebind !== undefined) next.groupChat.autoRebind = !!gc.autoRebind;
    if (gc.seatMap && typeof gc.seatMap === "object") {
      for (const [roleId, seat] of Object.entries(gc.seatMap)) {
        if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(roleId)) continue;
        const val = String(seat || "").trim().replace(/^@/, "");
        if (!val) delete next.groupChat.seatMap[roleId];
        else if (!SEAT_RE.test(val)) throw Error("群席位标识无效：" + seat);
        else next.groupChat.seatMap[roleId] = val;
      }
    }
  }
  const before = src.read(BINDINGS_REF);
  const after = JSON.stringify(next, null, 2) + "\n";
  if (before !== after) commit(src, [{ path: BINDINGS_REF, before, after }], journal);
  return next;
}

function hasBindingConfig(entry) {
  return !!(entry && (entry.hostRole || entry.harness || entry.model || entry.thinking));
}

export function resolveRoleBinding(src, roleId) {
  const b = readBindings(src);
  if (roleId === "triage") {
    if (hasBindingConfig(b.triage)) return b.triage;
    return b.director || { hostRole: "" };
  }
  if (roleId === "director") {
    return b.director || { hostRole: "" };
  }
  return b.roleBindings[roleId] || {};
}

export function resolveSeatHandle(src, round, roleId) {
  const rSeat = round?.main?.seatMap?.[roleId];
  if (rSeat) return rSeat.startsWith("@") ? rSeat : "@" + rSeat;
  const b = readBindings(src);
  const bSeat = b.groupChat?.seatMap?.[roleId];
  if (bSeat) return bSeat.startsWith("@") ? bSeat : "@" + bSeat;
  const binding = resolveRoleBinding(src, roleId);
  const members = round?.main?.members || [];
  if (binding.hostRole) {
    const bySlug = members.find(
      (m) => m.status !== "removed" && m.roleSnapshot?.slug === binding.hostRole,
    );
    if (bySlug) return bySlug.memberId || "@" + bySlug.handle;
  }
  const preset = DEFAULT_ROLE_PRESETS[roleId];
  if (preset) {
    const match = members.find(
      (m) =>
        m.status !== "removed" &&
        (m.handle === preset.seat ||
          m.roleSnapshot?.slug === preset.slug ||
          m.displayName === preset.label),
    );
    if (match) return match.memberId || "@" + match.handle;
  }
  if (roleId === "triage") return resolveSeatHandle(src, round, "director");
  return "";
}

// Parse heredoc file blocks emitted by AI-Native-Scrum/initdir.sh without executing it.
const initdirCache = new Map();
export function extractInitdirFiles(scriptPath) {
  const stat = fs.statSync(scriptPath);
  const cacheKey = scriptPath + ":" + stat.mtimeMs + ":" + stat.size;
  if (initdirCache.has(cacheKey)) return initdirCache.get(cacheKey);
  const content = fs.readFileSync(scriptPath, "utf8");
  const lines = content.split(/\r?\n/);
  const files = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^cat\s+>\s+"?([^"\s$]+)"?\s+<<'([A-Za-z0-9_]+)'\s*$/.exec(
      lines[i],
    );
    if (!m) continue;
    const rel = m[1].replace(/^\.\//, "");
    const delim = m[2];
    const buf = [];
    i++;
    while (i < lines.length && lines[i] !== delim) {
      buf.push(lines[i]);
      i++;
    }
    if (
      rel &&
      !rel.includes("..") &&
      !rel.startsWith("/") &&
      !Object.hasOwn(files, rel)
    ) {
      files[rel] = buf.join("\n") + "\n";
    }
  }
  if (initdirCache.size >= 8)
    initdirCache.delete(initdirCache.keys().next().value);
  initdirCache.set(cacheKey, files);
  return files;
}

function createSourceReader(repoDir) {
  const embedded = extractInitdirFiles(plainLocal(repoDir, "initdir.sh"));
  const readDirect = (rel) => {
    try {
      const p = plainLocal(repoDir, rel);
      const st = fs.statSync(p, { throwIfNoEntry: false });
      if (!st?.isFile() || st.size > 4_000_000) return null;
      return fs.readFileSync(p, "utf8");
    } catch {
      return null;
    }
  };
  const mapSourcePath = (rel) => {
    if (rel === "schema/collaboration/registry.json")
      return readDirect("collaboration/registry.json");
    if (rel === "schema/collaboration/policy.json")
      return readDirect("collaboration/policy.json");
    if (rel === "schema/roles/database_agent.md")
      return readDirect("collaboration/database_agent.md");
    if (rel === ".codex/agents/database_agent.toml")
      return readDirect("collaboration/database_agent.toml");
    if (rel === ".ai/skills/agent-collaboration/SKILL.md")
      return readDirect("collaboration/skill.md");
    return readDirect(rel);
  };
  return {
    root: repoDir,
    read(rel) {
      return mapSourcePath(rel) ?? embedded[rel] ?? null;
    },
    listSkills() {
      const paths = new Set(
        Object.keys(embedded).filter((k) =>
          /^\.ai\/skills\/[^/]+\/SKILL\.md$/.test(k),
        ),
      );
      if (readDirect("collaboration/skill.md"))
        paths.add(".ai/skills/agent-collaboration/SKILL.md");
      return [...paths].sort();
    },
  };
}

function createProjectReader(src) {
  return {
    root: src.root,
    read(rel) {
      try {
        return src.read(rel);
      } catch {
        return null;
      }
    },
    listSkills() {
      const found = [];
      for (const entry of src.list(".ai/skills")) {
        try {
          if (
            !fs.statSync(src.file(entry), { throwIfNoEntry: false })?.isDirectory()
          )
            continue;
          const ref = entry + "/SKILL.md";
          if (src.exists(ref)) found.push(ref);
        } catch {
          /* Skip non-directory files like .ai/skills/README.md or unreadable entries. */
        }
      }
      return found.sort();
    },
  };
}

function parseFrontmatter(md = "") {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)(?:\r?\n)?/.exec(md);
  if (!m) return { meta: {}, body: md };
  let meta = {};
  try {
    const parsed = load(m[1], { schema: JSON_SCHEMA });
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      meta = parsed;
  } catch {
    meta = {};
  }
  return { meta, body: md.slice(m[0].length) };
}

function parseYamlSafe(raw) {
  if (!raw) return null;
  try {
    return load(raw, { schema: JSON_SCHEMA });
  } catch {
    return null;
  }
}

function isValidAvatar(avatar) {
  return (
    (avatar.startsWith("builtin:") &&
      BUILTIN_AVATARS.includes(avatar.slice("builtin:".length))) ||
    /^custom:[a-zA-Z0-9_-]{1,64}\.(png|jpg|jpeg|webp)$/.test(avatar)
  );
}

export function listHostRoles() {
  const dir = rolesDir();
  if (!fs.existsSync(dir)) return [];
  let entries;
  try {
    entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".md") && !d.name.startsWith("."))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
  const out = [];
  for (const ent of entries) {
    const slug = ent.name.slice(0, -3);
    if (!SLUG_RE.test(slug)) continue;
    const full = path.join(dir, ent.name);
    try {
      const st = fs.statSync(full);
      if (st.size > 1_000_000) continue;
      const raw = fs.readFileSync(full, "utf8");
      const { meta, body } = parseFrontmatter(raw);
      const avatar = String(meta.avatar || "builtin:classic-otter");
      out.push({
        slug,
        name: String(meta.name || slug),
        description: String(meta.description || ""),
        avatar,
        avatarCompatible: isValidAvatar(avatar),
        accentColor: ACCENT_COLORS.includes(meta.accentColor)
          ? meta.accentColor
          : "stone",
        harnessId: String(meta.harnessId || "codex"),
        model: typeof meta.model === "string" ? meta.model : "",
        thinkingOptionId:
          typeof meta.thinkingOptionId === "string" ? meta.thinkingOptionId : "",
        updatedAt: String(meta.updatedAt || st.mtime.toISOString()),
        instructions: body,
        filePath: full,
      });
    } catch {
      /* Skip unreadable individual role file just like CodexHost RoleStore. */
    }
  }
  return out;
}

export function readStoredGroupRooms() {
  return listGroupRoomsSync(codexhostDataDir()).map((room) => ({
    roomId: room.roomId,
    title: room.title,
    defaultCwd: room.defaultCwd,
    lastSeq: room.lastSeq,
    updatedAt: room.updatedAt,
    mode: room.mode,
    leaderMemberId: room.leaderMemberId,
    leaderDisplayName: room.leaderDisplayName,
    leaderMuted: room.leaderMuted,
    relayPaused: room.relayPaused,
    unmentionedPolicy: room.unmentionedPolicy,
    unmentionedMemberId: room.unmentionedMemberId,
    allowAgentMentions: room.allowAgentMentions,
    maxAgentHops: room.maxAgentHops,
    rosterVersion: room.rosterVersion,
    memoryVersion: room.memoryVersion,
    memoryMaxBytes: room.memoryMaxBytes,
    members: room.members,
  }));
}

export function readStoredGroupMessages(roomId, fromSeq = 1, limit = 100) {
  if (!UUID_RE.test(roomId)) throw Error("群聊编号无效：" + roomId);
  const dirs = [groupsStoreDir(), path.join(resolveHostDataDir(), "groups")];
  const file = dirs.map((d) => path.join(d, roomId + ".messages.jsonl")).find((f) => fs.existsSync(f));
  if (!file) return { roomId, messages: [], hasMore: false };
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  const messages = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const raw = JSON.parse(line);
      if (Number(raw.seq || 0) < fromSeq) continue;
      const clean = sanitizeStoredMessage(raw, 4000);
      if (clean) {
        messages.push({
          ...raw,
          senderDisplayName: raw.senderDisplayName || clean.senderName,
          cleanContent: clean.content,
          excerpt: clean.excerpt,
          attachments: clean.attachments,
        });
      }
    } catch {
      /* Tolerate corrupt trailing line per CodexHost group-chat spec. */
    }
  }
  const sliced = messages.slice(0, limit);
  return {
    roomId,
    messages: sliced,
    hasMore: messages.length > sliced.length,
    readOnlyFallback: true,
  };
}

function buildAssets(reader, bindings) {
  const registryRaw = reader.read("schema/collaboration/registry.json");
  let registry = {};
  if (registryRaw) {
    try {
      registry = JSON.parse(registryRaw).roles || {};
    } catch {
      registry = {};
    }
  }
  const agentRolesRaw = reader.read("schema/agent-roles.yaml");
  const agentRolesDoc = parseYamlSafe(agentRolesRaw) || {};
  const yamlRoles = agentRolesDoc.roles || {};
  const controlRoles = new Set(["director", "triage"]);
  const roleIds = [
    ...new Set([
      ...Object.keys(registry),
      ...Object.keys(yamlRoles),
      ...(Object.keys(registry).length ? [] : Object.keys(DEFAULT_ROLE_PRESETS).filter((k) => !controlRoles.has(k))),
    ]),
  ];

  const roles = roleIds.map((id) => {
    const reg = registry[id] || {};
    const contract = yamlRoles[id] || {};
    const preset = DEFAULT_ROLE_PRESETS[id] || {
      label: id,
      slug: "ans-" + id.toLowerCase().replace(/[^a-z0-9-]+/g, "-"),
      avatar: "builtin:classic-otter",
      accentColor: "stone",
      seat: id.replace(/_agent$/, ""),
      summary: "",
    };
    const contractRef = reg.contract_ref || "schema/agent-roles.yaml";
    const profileRef = reg.profile_ref || ".codex/agents/" + id + ".toml";
    const contractMd = contractRef.endsWith(".md") ? reader.read(contractRef) : null;
    const profileContent = reader.read(profileRef) || "";
    const skillRefs = Array.isArray(reg.skill_refs) && reg.skill_refs.length
      ? reg.skill_refs
      : Array.isArray(contract.skills)
        ? contract.skills.map((s) => ".ai/skills/" + s + "/SKILL.md")
        : [];
    const gates = contract.gates || (contract.gate ? [contract.gate] : []);
    return {
      id,
      label: preset.label,
      enabled: reg.enabled !== false,
      priority: Number(reg.priority ?? 10),
      stage: contract.stage || "",
      description: contract.description || preset.summary || "",
      capabilities: Array.isArray(reg.capabilities) ? reg.capabilities : [],
      reads: Array.isArray(contract.reads) ? contract.reads : [],
      writes: Array.isArray(contract.writes) ? contract.writes : [],
      gates,
      handoff: Array.isArray(contract.handoff) ? contract.handoff : [],
      cannot: Array.isArray(contract.cannot) ? contract.cannot : [],
      contractRef,
      profileRef,
      skillRefs,
      contractContent:
        contractMd ||
        (Object.keys(contract).length ? dump({ [id]: contract }) : ""),
      profileContent,
      defaultSlug: preset.slug,
      defaultAvatar: preset.avatar,
      defaultAccentColor: preset.accentColor,
      defaultSeat: preset.seat,
      binding: bindings?.roleBindings?.[id] || null,
    };
  });

  // Include orchestrator / director and triage decision router entries for optional Role import and binding.
  const orch = agentRolesDoc.orchestrator || null;
  const directorPreset = DEFAULT_ROLE_PRESETS.director;
  const orchestrator = {
    id: "director",
    label: directorPreset.label,
    contractId: orch?.id || "goal_executive",
    description: directorPreset.summary,
    responsibilities: Array.isArray(orch?.responsibilities)
      ? orch.responsibilities
      : ["goal_alignment", "task_delegation", "gate_evidence_review", "human_decision_routing"],
    cannot: Array.isArray(orch?.cannot)
      ? orch.cannot
      : ["approve_goal", "approve_architecture_decision", "authorize_deployment", "accept_goal_for_human"],
    defaultSlug: directorPreset.slug,
    defaultAvatar: directorPreset.avatar,
    defaultAccentColor: directorPreset.accentColor,
    defaultSeat: directorPreset.seat,
    binding: hasBindingConfig(bindings?.director) ? bindings.director : null,
  };
  const triagePreset = DEFAULT_ROLE_PRESETS.triage;
  const triageRole = {
    id: "triage",
    label: triagePreset.label,
    contractId: "triage_decision_router",
    description: triagePreset.summary,
    responsibilities: ["signal_classification", "on_demand_role_activation", "strict_json_triage"],
    cannot: Array.isArray(orch?.cannot)
      ? orch.cannot
      : ["approve_goal", "approve_architecture_decision", "authorize_deployment", "accept_goal_for_human"],
    defaultSlug: triagePreset.slug,
    defaultAvatar: triagePreset.avatar,
    defaultAccentColor: triagePreset.accentColor,
    defaultSeat: triagePreset.seat,
    binding: hasBindingConfig(bindings?.triage) ? bindings.triage : null,
  };

  const skills = reader.listSkills().map((skillPath) => {
    const raw = reader.read(skillPath) || "";
    const { meta, body } = parseFrontmatter(raw);
    const folder = skillPath.split("/").slice(-2, -1)[0] || skillPath;
    return {
      id: folder,
      path: skillPath,
      name: String(meta.name || folder),
      description: String(meta.description || ""),
      body: body.trim(),
      lines: raw.split(/\r?\n/).length,
    };
  });

  const promptSpecs = [
    ["AGENTS.md", "项目主协作契约（AGENTS.md）"],
    ["00_AI_WARMUP.md", "冷启动与工作流引导（00_AI_WARMUP.md）"],
    ["WORKING_STYLE.md", "工作风格约定（WORKING_STYLE.md）"],
    ["schema/memory-policy.md", "记忆与知识边界策略"],
    ["schema/repository-guide.md", "仓库结构指南"],
  ];
  const prompts = [];
  for (const [ref, title] of promptSpecs) {
    const content = reader.read(ref);
    if (content) {
      prompts.push({
        id: ref,
        title,
        path: ref,
        kind: "project",
        content,
        lines: content.split(/\r?\n/).length,
      });
    }
  }
  prompts.push({
    id: "workbench:main",
    title: "工作台主会话注入指令",
    path: "backend/prompts.mjs",
    kind: "workbench",
    content:
      "## 基础主会话指令\n" +
      mainPrompt +
      "\n\n## Intake 模式\n" +
      intakeGuidance +
      "\n\n## 决策协作模式\n" +
      decisionGuidance,
    lines: 9,
  });

  const devFlowRaw = reader.read("dev-flow.yaml");
  const devFlow = parseYamlSafe(devFlowRaw);
  const policyRaw = reader.read("schema/collaboration/policy.json");
  let policy = null;
  if (policyRaw) {
    try {
      policy = JSON.parse(policyRaw);
    } catch {
      policy = null;
    }
  }
  const devFlowDoc = reader.read("Goal_Constrained_Dev_Flow_v1.md") || "";

  const sdd = {
    devFlow: devFlow?.spec
      ? {
          name: devFlow.metadata?.name || "dev-flow",
          version: devFlow.metadata?.version || "",
          mainLine: devFlow.spec.traceability?.mainLine || [],
          chain: devFlow.spec.traceability?.chain || [],
          stages: (devFlow.spec.stages || []).map((st) => ({
            id: st.id,
            owner: st.owner,
            dependsOn: st.dependsOn || [],
            outputs: st.outputs || st.outputsWhenApplicable || [],
            gateId: st.gate?.id || "",
            checks: st.gate?.checks || [],
          })),
          finalGate: devFlow.spec.finalGate || null,
          policies: devFlow.spec.policies || {},
          raw: devFlowRaw || "",
        }
      : null,
    policy: policy
      ? {
          schema: policy.schema || "",
          signals: Array.isArray(policy.signals) ? policy.signals : [],
          steps: Array.isArray(policy.steps) ? policy.steps : [],
        }
      : null,
    docSummary: devFlowDoc ? devFlowDoc.slice(0, 6000) : "",
    hasDevFlowDoc: !!devFlowDoc,
  };

  return { roles, orchestrator, triageRole, skills, prompts, sdd };
}

export function inspectHarness(src, dataDir, requestedScope = "auto") {
  const source = describeAnsSource(dataDir);
  const hasProject = !!(src && !src.sample);
  const hasSource = source.mode === "local" && source.valid;
  const availableScopes = [];
  if (hasProject) availableScopes.push("project");
  if (hasSource) availableScopes.push("source");
  let scope = requestedScope;
  if (scope === "auto" || !availableScopes.includes(scope)) {
    scope = availableScopes[0] || "empty";
  }
  const bindings = hasProject ? readBindings(src) : defaultBindings();
  let assets = {
    roles: [],
    orchestrator: null,
    triageRole: null,
    skills: [],
    prompts: [],
    sdd: { devFlow: null, policy: null, docSummary: "", hasDevFlowDoc: false },
  };
  if (scope === "project" && hasProject) {
    assets = buildAssets(createProjectReader(src), bindings);
  } else if (scope === "source" && hasSource) {
    assets = buildAssets(createSourceReader(source.localPath), bindings);
  }
  return {
    scope,
    availableScopes,
    source,
    projectReady: hasProject,
    projectWriteable: !!(src && src.writeable),
    projectRoot: hasProject ? src.root : "",
    ...assets,
    bindings,
    hostRoles: listHostRoles(),
    codexhostDataDir: codexhostDataDir(),
    avatars: BUILTIN_AVATARS,
    accentColors: ACCENT_COLORS,
  };
}

function assembleRoleMarkdown(assets, params) {
  const roleId = String(params.roleId || "").trim();
  const contentMode =
    params.contentMode === "inline" ? "inline" : "reference";
  const isDirector = roleId === "director";
  const isTriage = roleId === "triage";
  const isControl = isDirector || isTriage;
  const role = isDirector
    ? assets.orchestrator
    : isTriage
      ? assets.triageRole
      : assets.roles.find((r) => r.id === roleId);
  if (!role) throw Error("找不到要导入的 ANS 岗位：" + roleId);

  const selectedSkillPaths = Array.isArray(params.skillPaths)
    ? params.skillPaths
    : !isControl
      ? role.skillRefs || []
      : [];
  const selectedSkills = assets.skills.filter((s) =>
    selectedSkillPaths.includes(s.path),
  );
  const includeSdd = params.includeSdd !== false;

  const lines = [];
  lines.push(`# ${params.name || role.label}（ANS ${role.id}）`);
  lines.push("");
  lines.push(role.description || "遵守 AI-Native-Scrum 角色契约与证据边界。");
  lines.push("");
  lines.push("## 协作与治理红线");
  lines.push(
    "- 进入 ANS 项目工作时，先读取 `AGENTS.md`、`" +
      (role.contractRef || "schema/agent-roles.yaml") +
      "` 与当前工作单。",
  );
  if (!isControl && role.reads?.length)
    lines.push("- 允许读取范围：" + role.reads.map((x) => "`" + x + "`").join("、"));
  if (!isControl && role.writes?.length)
    lines.push("- 建议写入范围：" + role.writes.map((x) => "`" + x + "`").join("、"));
  if (!isControl && role.gates?.length)
    lines.push("- 对应门禁：" + role.gates.map((x) => "`" + x + "`").join("、"));
  if (role.cannot?.length)
    lines.push("- 禁止越权行为：" + role.cannot.map((x) => "`" + x + "`").join("、"));
  if (isControl && role.responsibilities?.length)
    lines.push("- 核心职责：" + role.responsibilities.map((x) => "`" + x + "`").join("、"));
  if (isTriage) {
    lines.push("- 分诊阶段严格只读，禁止修改任何项目文件、执行写入命令或代替用户批准。");
    lines.push("- 最终答复必须仅输出符合工作单 Schema 的单个合法 JSON 对象（禁止夹杂多余解释文本）。");
    if (assets.sdd?.policy?.signals?.length) {
      lines.push(
        "- 项目已登记业务信号：" +
          assets.sdd.policy.signals.map((s) => "`" + s + "`").join("、") +
          "；高风险信号（数据库结构、生产、破坏性、敏感权限、接口契约、跨模块、运行时变更）不得漏报。",
      );
    }
  }
  lines.push("- 未经人工明确批准，绝不代人批准 Goal、弱化验收标准或直接部署生产。");
  lines.push("");
  lines.push("## 决策谱系与角色经验复用");
  lines.push("- 开工前先检查 `wiki/decisions/INDEX.md`（已锁定业务边界）及派工提示中注入的 `[ANS 角色历史经验]`；若已接入本地 ANS MCP，可调用 `ans_recall_lessons` 按需查本岗位避坑要点。");
  lines.push("- 仅在满足 `applies_when` 且不违背当前源码与已批准契约时复用历史经验；严禁盲从过时规则。");
  lines.push("- 实际应用了某条 `LRN-XXX` 后，通过 MCP `ans_progress_report` 的 `reusedLessons` 如实上报 `helped` / `hurt` / `no_observed_effect` 归因。");
  lines.push("- 优先按已有决策与稳定契约独立推进，确有缺失的业务口径再提交人工决策问题。");

  if (selectedSkills.length) {
    lines.push("");
    lines.push("## 关联 Skills");
    if (contentMode === "reference") {
      lines.push("按需读取项目内以下 Skill 文件（随项目 ANS 版本自动演进）：");
      for (const sk of selectedSkills) {
        lines.push(
          `- \`${sk.path}\`${sk.description ? " — " + sk.description : ""}`,
        );
      }
    } else {
      for (const sk of selectedSkills) {
        lines.push("");
        lines.push(`### Skill: ${sk.name} (\`${sk.path}\`)`);
        lines.push(sk.body.slice(0, 12000));
      }
    }
  }

  if (includeSdd && assets.sdd?.devFlow) {
    const df = assets.sdd.devFlow;
    lines.push("");
    lines.push("## SDD 交付门禁摘要");
    if (df.mainLine?.length)
      lines.push("- 主追踪链：" + df.mainLine.join(" → "));
    const myStages = df.stages.filter(
      (st) =>
        isControl ||
        (role.stage && st.id === role.stage) ||
        (role.gates && role.gates.includes(st.gateId)),
    );
    for (const st of myStages.length ? myStages : df.stages) {
      lines.push(
        `- 阶段 \`${st.id}\`（门禁 \`${st.gateId || "无"}\`）：${(st.checks || []).join("、")}`,
      );
    }
  }

  if (contentMode === "inline" && !isControl && role.profileContent) {
    lines.push("");
    lines.push("## ANS 原始角色配置参考");
    lines.push("```toml");
    lines.push(role.profileContent.trim());
    lines.push("```");
  }

  const instructions = lines.join("\n").trim() + "\n";
  return { role, instructions };
}

function validateRoleMetadata(params, role, existing) {
  const preserveRuntime = params.preserveRuntime === true && !!existing;
  const slug = String(params.slug || role.defaultSlug || "").trim();
  if (!SLUG_RE.test(slug))
    throw Error("角色 slug 须为小写字母/数字/短横线，最长 64 字符：" + slug);
  const name = String(params.name || role.label || slug).trim();
  if (!name) throw Error("角色名称不能为空。");
  const description = String(
    params.description !== undefined
      ? params.description
      : role.description || "",
  ).trim();
  const fallbackAvatar =
    preserveRuntime && existing?.avatar && isValidAvatar(existing.avatar)
      ? existing.avatar
      : role.defaultAvatar || "builtin:classic-otter";
  const avatar = String(params.avatar || fallbackAvatar).trim();
  if (!isValidAvatar(avatar))
    throw Error("头像标识无效或不兼容当前 CodexHost（须为 16 种内置水獭头像之一）：" + avatar);
  const accentColor = String(
    params.accentColor ||
      (preserveRuntime ? existing.accentColor : role.defaultAccentColor) ||
      "stone",
  ).trim();
  if (!ACCENT_COLORS.includes(accentColor))
    throw Error("主题色无效：" + accentColor);
  const harnessId = String(
    preserveRuntime
      ? existing.harnessId
      : params.harnessId || "codex",
  ).trim();
  if (!HARNESS_RE.test(harnessId))
    throw Error("Harness 标识无效：" + harnessId);
  const model = String(
    preserveRuntime ? existing.model || "" : params.model || "",
  ).trim();
  if (model && /[\u0000-\u001f\u007f]/.test(model))
    throw Error("Model 名称包含非法控制字符。");
  const thinkingOptionId = String(
    preserveRuntime
      ? existing.thinkingOptionId || ""
      : params.thinkingOptionId || "",
  ).trim();
  const metadata = {
    name,
    avatar,
    accentColor,
    description,
    harnessId,
    ...(model ? { model } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    updatedAt: new Date().toISOString(),
  };
  return { slug, metadata };
}

function serializeCodexHostRole(metadata, instructions) {
  const fm = dump(metadata, { lineWidth: -1, noRefs: true });
  return `---\n${fm}---\n\n${instructions}`;
}

function summarizeDiff(beforeText, afterText) {
  const a = (beforeText || "").split(/\r?\n/);
  const b = (afterText || "").split(/\r?\n/);
  const setA = new Set(a),
    setB = new Set(b);
  const added = b.filter((l) => l && !setA.has(l)).slice(0, 40);
  const removed = a.filter((l) => l && !setB.has(l)).slice(0, 40);
  return {
    changed: beforeText !== afterText,
    addedCount: b.filter((l) => l && !setA.has(l)).length,
    removedCount: a.filter((l) => l && !setB.has(l)).length,
    added,
    removed,
  };
}

export function previewImportRole(src, dataDir, params = {}) {
  const overview = inspectHarness(src, dataDir, params.scope || "auto");
  const { role, instructions } = assembleRoleMarkdown(overview, params);
  const targetSlug = String(params.slug || role.defaultSlug || "").trim();
  const existing = overview.hostRoles.find((r) => r.slug === targetSlug) || null;
  const { slug, metadata } = validateRoleMetadata(params, role, existing);
  const customInstructions =
    typeof params.instructions === "string" && params.instructions.trim()
      ? params.instructions.trimEnd() + "\n"
      : instructions;
  const markdown = serializeCodexHostRole(metadata, customInstructions);
  const filePath = path.join(rolesDir(), slug + ".md");
  const existingRaw = existing ? fs.readFileSync(existing.filePath, "utf8") : "";
  return {
    slug,
    filePath,
    exists: !!existing,
    existing: existing
      ? {
          slug: existing.slug,
          name: existing.name,
          harnessId: existing.harnessId,
          model: existing.model,
          thinkingOptionId: existing.thinkingOptionId,
          updatedAt: existing.updatedAt,
        }
      : null,
    metadata,
    instructions: customInstructions,
    markdown,
    diff: existing ? summarizeDiff(existingRaw, markdown) : null,
  };
}

export function importHostRole(src, dataDir, params = {}, journal) {
  const preview = previewImportRole(src, dataDir, params);
  if (preview.exists && params.overwrite !== true)
    throw Error(
      "CodexHost 中已存在同名角色 " +
        preview.slug +
        "，请勾选覆盖更新或更换 slug。",
    );
  const dir = rolesDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = preview.filePath + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, preview.markdown, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    fs.renameSync(tmp, preview.filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  let bindings = null;
  if (params.bindToProject === true && src?.writeable && params.roleId) {
    const roleId = String(params.roleId).trim();
    if (roleId === "director") {
      bindings = saveBindings(
        src,
        { director: { hostRole: preview.slug } },
        journal,
      );
    } else if (roleId === "triage") {
      bindings = saveBindings(
        src,
        { triage: { hostRole: preview.slug } },
        journal,
      );
    } else {
      const cur = readBindings(src).roleBindings[roleId] || {};
      bindings = saveBindings(
        src,
        {
          roleBindings: {
            [roleId]: { ...cur, hostRole: preview.slug },
          },
        },
        journal,
      );
    }
  }
  return {
    slug: preview.slug,
    filePath: preview.filePath,
    overwritten: preview.exists,
    digest: hash(preview.markdown),
    bindings,
    note:
      "已原子写入 CodexHost 角色目录。`codexhost delegate start --role " +
      preview.slug +
      "` 立即生效；CH Web 角色面板刷新页面即可同步显示。",
  };
}
