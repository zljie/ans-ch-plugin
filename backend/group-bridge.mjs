// CodexHost Group Chat v0.37+ native protocol helpers, live activity bridge, and shared memory sync.
import { constants, readdirSync, readFileSync, existsSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const GROUP_MEMORY_DEFAULT_MAX_BYTES = 4_096;
export const ANS_MEMORY_PROTOCOL_START = "<!-- ans-workbench:start -->";
export const ANS_MEMORY_PROTOCOL_END = "<!-- ans-workbench:end -->";

const GROUP_MEMBER_MENTION_LINK_RE =
  /\[@([^\]\n]+)\]\(group-member:\/\/([A-Za-z0-9._:%-]+)\)/gu;
const ROLE_ACCENT_COLORS = new Set(["stone", "rose", "mist", "sage", "amber", "aqua"]);
const CLI_CREDENTIALS_MAX_BYTES = 4_096;
const BRIDGE_TIMEOUT_MS = 10_000;
const ACTIVITY_CACHE_TTL_MS = 1_200;

/** Recursively strip undefined / non-finite values so Host IPC JSON serialization never throws. */
export function toJsonSafe(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map((item) => toJsonSafe(item));
  if (typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
      if (typeof item === "number" && !Number.isFinite(item)) continue;
      out[key] = toJsonSafe(item);
    }
    return out;
  }
  return String(value);
}

/** Resolve CodexHost root data directory (from env, extensionDataDir, or default ~/.codexhost). */
export function resolveHostDataDir(extensionDataDir = "") {
  const envDir = String(process.env.CODEXHOST_DATA_DIR || "").trim();
  if (envDir) return path.resolve(envDir);
  if (typeof extensionDataDir === "string" && extensionDataDir.trim()) {
    const normalized = path.resolve(extensionDataDir.trim());
    const parentName = path.basename(path.dirname(normalized));
    if (parentName === "host-extension-data") {
      return path.resolve(normalized, "..", "..");
    }
  }
  return path.join(os.homedir(), ".codexhost");
}

/** Normalize a thread reference, stripping optional `codex://threads/` prefix. */
export function normalizeThreadId(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.startsWith("codex://threads/")
    ? trimmed.slice("codex://threads/".length)
    : trimmed;
}

/** Strip leading `@` prefixes from display names/handles so briefs never trigger accidental mentions. */
export function stripLeadingAt(label) {
  if (typeof label !== "string") return "";
  return label.trim().replace(/^@+/u, "").trim();
}

/**
 * Remove accidental `@mention` triggers from free-form notice/brief prose while preserving
 * email-like patterns (e.g. `user@example.com`). Guarantees `@`-free output safe to quote in Group Chat.
 */
export function sanitizeNoticeText(text) {
  if (typeof text !== "string" || !text) return "";
  const unlinked = stripGroupMentionLinks(text);
  // Strip `@` at start-of-string or after whitespace / common CJK & ASCII delimiters, never inside `a@b`.
  return unlinked.replace(/(^|[\s([「（【,:;、，：；"'`])@+(?=[^\s@])/gu, "$1");
}

/** Replace internal `[@displayName](group-member://<target>)` links with readable `@displayName`. */
export function stripGroupMentionLinks(text) {
  if (typeof text !== "string" || !text) return "";
  return text.replace(GROUP_MEMBER_MENTION_LINK_RE, (full, label, rawTarget) => {
    const cleanLabel = String(label ?? "").trim();
    if (!cleanLabel) return full;
    try {
      const decoded = decodeURIComponent(String(rawTarget ?? "")).trim();
      return decoded ? `@${cleanLabel}` : full;
    } catch {
      return full;
    }
  });
}

function sanitizeMentionLabel(label) {
  const cleaned = String(label ?? "")
    .trim()
    .replace(/^@+/u, "")
    .replace(/[[\]()\n\r]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : "member";
}

/** Canonical CodexHost group mention chip `[@displayName](group-member://<memberId>)`. */
export function formatMemberMentionLink(member) {
  if (!member || !member.memberId) return null;
  const label = sanitizeMentionLabel(member.displayName || member.handle);
  const target = encodeURIComponent(member.memberId).replace(/%3A/giu, ":");
  return `[@${label}](group-member://${target})`;
}

/** Plain display label WITHOUT leading `@`. */
export function formatMemberLabel(member) {
  if (!member) return null;
  const name = typeof member.displayName === "string" ? member.displayName.trim() : "";
  if (name) return stripLeadingAt(name);
  const handle = typeof member.handle === "string" ? member.handle.trim() : "";
  return stripLeadingAt(handle) || null;
}

/** Plain-text `@displayName` mention for copy-paste fallback when HTTP/CLI posting is unavailable. */
export function formatMemberMentionText(member) {
  const label = formatMemberLabel(member);
  return label ? `@${label}` : null;
}

function normalizeMember(raw, roomLastSeq, leaderMemberId) {
  if (!raw || typeof raw !== "object") return null;
  const memberId = typeof raw.memberId === "string" ? raw.memberId.trim() : "";
  const handle = typeof raw.handle === "string" ? raw.handle.trim() : "";
  const threadId = typeof raw.threadId === "string" ? raw.threadId.trim() : "";
  if (!memberId && !handle) return null;
  const displayName =
    typeof raw.displayName === "string" && raw.displayName.trim()
      ? raw.displayName.trim()
      : handle || memberId.slice(0, 8);
  const status =
    raw.status === "muted" || raw.status === "removed" ? raw.status : "active";
  const roleSnapshot =
    raw.roleSnapshot && typeof raw.roleSnapshot === "object" ? raw.roleSnapshot : null;
  const roleSlug =
    typeof raw.roleSlug === "string" && raw.roleSlug.trim()
      ? raw.roleSlug.trim()
      : typeof roleSnapshot?.slug === "string" && roleSnapshot.slug.trim()
        ? roleSnapshot.slug.trim()
        : null;
  const roleName =
    typeof roleSnapshot?.name === "string" && roleSnapshot.name.trim()
      ? roleSnapshot.name.trim()
      : typeof raw.roleName === "string" && raw.roleName.trim()
        ? raw.roleName.trim()
        : null;
  const accentColor =
    typeof roleSnapshot?.accentColor === "string" && ROLE_ACCENT_COLORS.has(roleSnapshot.accentColor)
      ? roleSnapshot.accentColor
      : typeof raw.accentColor === "string" && ROLE_ACCENT_COLORS.has(raw.accentColor)
        ? raw.accentColor
        : null;
  const avatar =
    typeof roleSnapshot?.avatar === "string" && roleSnapshot.avatar.trim()
      ? roleSnapshot.avatar.trim()
      : typeof raw.avatar === "string" && raw.avatar.trim()
        ? raw.avatar.trim()
        : null;
  const note = typeof raw.note === "string" && raw.note.trim() ? raw.note.trim() : null;
  const joinedAtSeq =
    Number.isInteger(raw.joinedAtSeq) && raw.joinedAtSeq >= 0 ? raw.joinedAtSeq : 0;
  const lastDeliveredSeq =
    Number.isInteger(raw.lastDeliveredSeq) && raw.lastDeliveredSeq >= 0
      ? raw.lastDeliveredSeq
      : 0;
  const unreadCount =
    status === "removed" ? 0 : Math.max(0, (roomLastSeq || 0) - lastDeliveredSeq);

  return {
    memberId,
    handle,
    displayName,
    threadId,
    harnessId:
      typeof raw.harnessId === "string" && raw.harnessId.trim() ? raw.harnessId.trim() : null,
    status,
    note,
    roleSlug,
    roleName,
    accentColor,
    avatar,
    roleSnapshot,
    isLeader: Boolean(leaderMemberId && memberId === leaderMemberId && status !== "removed"),
    joinedAtSeq,
    lastDeliveredSeq,
    unreadCount,
  };
}

export function normalizeGroupRoom(raw, expectedId = "") {
  if (!raw || typeof raw !== "object") return null;
  const roomId = typeof raw.roomId === "string" ? raw.roomId.trim() : expectedId;
  if (!roomId || (expectedId && roomId !== expectedId)) return null;
  const title =
    typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "未命名群聊";
  const lastSeq = Number.isInteger(raw.lastSeq) && raw.lastSeq >= 0 ? raw.lastSeq : 0;
  const leaderMemberId =
    typeof raw.leaderMemberId === "string" && raw.leaderMemberId.trim()
      ? raw.leaderMemberId.trim()
      : null;
  const members = Array.isArray(raw.members)
    ? raw.members
        .map((item) => normalizeMember(item, lastSeq, leaderMemberId))
        .filter((item) => item !== null)
    : [];
  const activeLeader = leaderMemberId
    ? members.find((m) => m.memberId === leaderMemberId && m.status !== "removed") ?? null
    : null;
  const effectiveLeaderMemberId = activeLeader ? activeLeader.memberId : null;
  const unmentionedPolicy =
    raw.unmentionedPolicy === "last_speaker" || raw.unmentionedPolicy === "all"
      ? raw.unmentionedPolicy
      : "none";
  const unmentionedMemberId =
    unmentionedPolicy === "none" &&
    typeof raw.unmentionedMemberId === "string" &&
    raw.unmentionedMemberId.trim()
      ? raw.unmentionedMemberId.trim()
      : null;
  const rawMaxHops = Number.isInteger(raw.relayHopLimit)
    ? raw.relayHopLimit
    : Number.isInteger(raw.maxAgentHops)
      ? raw.maxAgentHops
      : 10;
  const memoryMaxBytes =
    Number.isInteger(raw.memoryMaxBytes) && raw.memoryMaxBytes >= 1024
      ? raw.memoryMaxBytes
      : GROUP_MEMORY_DEFAULT_MAX_BYTES;

  return {
    roomId,
    title,
    defaultCwd:
      typeof raw.defaultCwd === "string" && raw.defaultCwd.trim() ? raw.defaultCwd.trim() : "",
    pinned: raw.pinned === true,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    updatedAt:
      typeof raw.updatedAt === "string"
        ? raw.updatedAt
        : typeof raw.createdAt === "string"
          ? raw.createdAt
          : "",
    mode: effectiveLeaderMemberId ? "leader" : "peer",
    leaderMemberId: effectiveLeaderMemberId,
    leaderDisplayName: activeLeader ? activeLeader.displayName : null,
    leaderMuted: activeLeader ? activeLeader.status === "muted" : false,
    unmentionedPolicy,
    unmentionedMemberId,
    allowAgentMentions: raw.allowAgentMentions !== false,
    maxAgentHops: Math.max(0, rawMaxHops),
    relayPaused: raw.relayPaused === true,
    lastSeq,
    lastSpeakerMemberId:
      typeof raw.lastSpeakerMemberId === "string" && raw.lastSpeakerMemberId.trim()
        ? raw.lastSpeakerMemberId.trim()
        : null,
    rosterVersion:
      Number.isInteger(raw.rosterVersion) && raw.rosterVersion >= 0 ? raw.rosterVersion : 0,
    memoryVersion:
      Number.isInteger(raw.memoryVersion) && raw.memoryVersion >= 0 ? raw.memoryVersion : 0,
    memoryMaxBytes,
    members: members.filter((m) => m.status !== "removed"),
    allMembers: members,
  };
}

function resolveGroupsDirectories(hostDataDir) {
  return [
    path.join(hostDataDir, "mapping-store", "groups"),
    path.join(hostDataDir, "groups"),
  ];
}

async function findExistingGroupFile(hostDataDir, fileName) {
  for (const dir of resolveGroupsDirectories(hostDataDir)) {
    const full = path.join(dir, fileName);
    try {
      const text = await readFile(full, "utf8");
      return { filePath: full, text };
    } catch {
      /* Try next candidate directory. */
    }
  }
  return null;
}

/** Synchronous discovery of local Group Chat rooms (used by sync projection paths in harness.mjs). */
export function listGroupRoomsSync(hostDataDir = resolveHostDataDir()) {
  const byId = new Map();
  for (const dir of resolveGroupsDirectories(hostDataDir)) {
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
      const id = ent.name.slice(0, -5);
      if (!UUID_RE.test(id) || byId.has(id)) continue;
      try {
        const doc = JSON.parse(readFileSync(path.join(dir, ent.name), "utf8"));
        const room = normalizeGroupRoom(doc, id);
        if (room) byId.set(room.roomId, room);
      } catch {
        /* Ignore unreadable room JSON. */
      }
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) ||
      a.roomId.localeCompare(b.roomId),
  );
}

/** Async discovery of local Group Chat rooms. */
export async function listGroupRooms(hostDataDir = resolveHostDataDir()) {
  const byId = new Map();
  for (const groupsDir of resolveGroupsDirectories(hostDataDir)) {
    let names;
    try {
      names = await readdir(groupsDir);
    } catch {
      continue;
    }
    const roomIds = names
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5))
      .filter((id) => UUID_RE.test(id));
    const rooms = await Promise.all(
      roomIds.map(async (roomId) => {
        if (byId.has(roomId)) return null;
        try {
          const text = await readFile(path.join(groupsDir, `${roomId}.json`), "utf8");
          return normalizeGroupRoom(JSON.parse(text), roomId);
        } catch {
          return null;
        }
      }),
    );
    for (const room of rooms) {
      if (room && !byId.has(room.roomId)) byId.set(room.roomId, room);
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) ||
      a.roomId.localeCompare(b.roomId),
  );
}

export async function getGroupRoom(hostDataDir, roomId) {
  if (typeof roomId !== "string" || !UUID_RE.test(roomId.trim())) return null;
  const target = roomId.trim();
  const found = await findExistingGroupFile(hostDataDir, `${target}.json`);
  if (!found) return null;
  try {
    return normalizeGroupRoom(JSON.parse(found.text), target);
  } catch {
    return null;
  }
}

export function getRoomLeader(room) {
  if (!room || !room.leaderMemberId) return null;
  const list = room.allMembers || room.members || [];
  return list.find((m) => m.memberId === room.leaderMemberId && m.status !== "removed") ?? null;
}

/** Find the Group Chat room & member owning a native Thread / Session ID. */
export async function findGroupRoomByThreadId(hostDataDir, rawThreadId) {
  const target = normalizeThreadId(rawThreadId);
  if (!target) return null;
  const rooms = await listGroupRooms(hostDataDir);
  let fallback = null;
  for (const room of rooms) {
    const list = room.allMembers || room.members || [];
    const member = list.find((m) => m.threadId === target);
    if (!member) continue;
    if (member.status !== "removed") return { room, member };
    if (!fallback) fallback = { room, member };
  }
  return fallback;
}

/** Resolve member reference (`memberId`, `[@Name](group-member://id)`, `@displayName`, `displayName`, `@handle`, `leader`/`领队`). */
export function resolveMemberRef(room, ref) {
  if (!room || typeof ref !== "string") return null;
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const list = room.allMembers || room.members || [];
  const activeMembers = list.filter((m) => m.status !== "removed");

  const linkMatch = /^\[@[^\]\n]+\]\(group-member:\/\/([A-Za-z0-9._:%-]+)\)$/u.exec(trimmed);
  if (linkMatch) {
    try {
      const target = decodeURIComponent(linkMatch[1]).trim();
      const byTarget =
        activeMembers.find((m) => m.memberId === target) ??
        list.find((m) => m.memberId === target) ??
        null;
      if (byTarget) return byTarget;
    } catch {
      /* Fall through. */
    }
  }

  const normalized = trimmed.replace(/^@+/u, "").trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === "leader" || normalized === "领队") {
    const leader = getRoomLeader(room);
    if (leader) return leader;
  }
  return (
    activeMembers.find((m) => m.memberId === trimmed) ??
    activeMembers.find((m) => m.displayName.toLowerCase() === normalized) ??
    activeMembers.find((m) => m.handle.toLowerCase() === normalized) ??
    activeMembers.find((m) => (m.roleSlug || "").toLowerCase() === normalized) ??
    list.find((m) => m.memberId === trimmed) ??
    list.find((m) => m.displayName.toLowerCase() === normalized) ??
    list.find((m) => m.handle.toLowerCase() === normalized) ??
    null
  );
}

function normalizePathForMatch(p) {
  if (typeof p !== "string" || !p.trim()) return "";
  return path.resolve(p.trim()).replace(/[\\/]+$/u, "").toLowerCase();
}

function cwdMatchesRoom(room, normalizedCwd) {
  if (!room.defaultCwd || !normalizedCwd) return false;
  const roomCwd = normalizePathForMatch(room.defaultCwd);
  if (!roomCwd) return false;
  return (
    normalizedCwd === roomCwd ||
    normalizedCwd.startsWith(`${roomCwd}/`) ||
    normalizedCwd.startsWith(`${roomCwd}\\`)
  );
}

function formatAmbiguousRoomsError(hint, matches) {
  const list = matches
    .slice(0, 6)
    .map((r) => `"${r.title}" (${r.roomId})`)
    .join(", ");
  return `Multiple Group Chat rooms match ${hint}: ${list}. Pass an explicit roomId.`;
}

/**
 * 6-level smart room locator supporting CodexHost's slim `<codexhost_group room="<title>" you="<name>">`
 * envelope (which omits `room_id` after first wake) as well as explicit `roomId`, `threadId`,
 * `roomTitle`/`room`, `cwd`, and `actor`/`you`.
 */
export async function resolveGroupRoomRef(hostDataDir, input = {}) {
  const rawRoomId = typeof input.roomId === "string" ? input.roomId.trim() : "";
  const rawTitle =
    typeof input.roomTitle === "string" && input.roomTitle.trim()
      ? input.roomTitle.trim()
      : typeof input.room === "string" && input.room.trim()
        ? input.room.trim()
        : "";
  const rawThreadId = normalizeThreadId(input.threadId);
  const rawActor =
    typeof input.actor === "string" && input.actor.trim()
      ? input.actor.trim()
      : typeof input.you === "string" && input.you.trim()
        ? input.you.trim()
        : "";
  const rawCwd = typeof input.cwd === "string" ? input.cwd.trim() : "";

  const finishWithRoom = (room, matchedBy, memberOverride = null) => ({
    scopeId: room.roomId,
    room,
    callerMember: memberOverride ?? (rawActor ? resolveMemberRef(room, rawActor) : null),
    matchedBy,
  });

  // 1. Explicit UUID roomId
  if (rawRoomId && UUID_RE.test(rawRoomId)) {
    const room = await getGroupRoom(hostDataDir, rawRoomId);
    if (room) return finishWithRoom(room, "roomId");
    return { scopeId: rawRoomId, room: null, callerMember: null, matchedBy: "roomId" };
  }

  // 2. ThreadId lookup -> exact room + callerMember
  if (rawThreadId) {
    const found = await findGroupRoomByThreadId(hostDataDir, rawThreadId);
    if (found) return finishWithRoom(found.room, "threadId", found.member);
    if (!rawRoomId && !rawTitle && !rawCwd) {
      return { scopeId: `session:${rawThreadId}`, room: null, callerMember: null, matchedBy: "session" };
    }
  }

  const rooms = await listGroupRooms(hostDataDir);

  // 3. Title match (also guards against agents passing room title into `roomId`)
  const titleQuery = rawTitle || (rawRoomId && !rawRoomId.includes(":") ? rawRoomId : "");
  if (titleQuery) {
    const lower = titleQuery.toLowerCase();
    let matches = rooms.filter((r) => r.title.toLowerCase() === lower);
    if (matches.length === 0) matches = rooms.filter((r) => r.title.toLowerCase().includes(lower));
    if (matches.length > 1 && rawCwd) {
      const normCwd = normalizePathForMatch(rawCwd);
      const byCwd = matches.filter((r) => cwdMatchesRoom(r, normCwd));
      if (byCwd.length > 0) matches = byCwd;
    }
    if (matches.length > 1 && rawActor) {
      const byMember = matches.filter((r) => resolveMemberRef(r, rawActor) !== null);
      if (byMember.length > 0) matches = byMember;
    }
    if (matches.length === 1) {
      return finishWithRoom(matches[0], rawTitle ? "roomTitle" : "roomIdAsTitle");
    }
    if (matches.length > 1) {
      throw new Error(formatAmbiguousRoomsError(`title "${titleQuery}"`, matches));
    }
    if (rawTitle) {
      const available =
        rooms.length > 0
          ? ` Available rooms: ${rooms
              .slice(0, 8)
              .map((r) => `"${r.title}" (${r.roomId})`)
              .join(", ")}.`
          : " No local Group Chat rooms found.";
      throw new Error(`No Group Chat room found matching title "${rawTitle}".${available}`);
    }
  }

  if (rawRoomId) {
    return { scopeId: rawRoomId, room: null, callerMember: null, matchedBy: "scopeId" };
  }

  // 4. Match by cwd
  if (rawCwd) {
    const normCwd = normalizePathForMatch(rawCwd);
    let matches = rooms.filter((r) => cwdMatchesRoom(r, normCwd));
    if (matches.length > 1 && rawActor) {
      const byMember = matches.filter((r) => resolveMemberRef(r, rawActor) !== null);
      if (byMember.length > 0) matches = byMember;
    }
    if (matches.length === 1) return finishWithRoom(matches[0], "cwd");
    if (matches.length > 1) {
      throw new Error(formatAmbiguousRoomsError(`cwd "${rawCwd}"`, matches));
    }
  }

  // 5. Match by actor / you
  if (rawActor && rooms.length > 0) {
    const matches = rooms.filter((r) => resolveMemberRef(r, rawActor) !== null);
    if (matches.length === 1) return finishWithRoom(matches[0], "actor");
  }

  // 6. Single-room ergonomic fallback
  if (rooms.length === 1) return finishWithRoom(rooms[0], "onlyRoom");

  const hint =
    rooms.length > 0
      ? ` Available rooms: ${rooms
          .slice(0, 6)
          .map((r) => `"${r.title}" (${r.roomId})`)
          .join(", ")}.`
      : "";
  throw new Error(
    `Provide roomId, roomTitle (from <codexhost_group room="...">), threadId, or cwd to identify the group room.${hint}`,
  );
}

export function sanitizeStoredMessage(raw, maxExcerptLength = 280) {
  if (!raw || typeof raw !== "object") return null;
  if (!Number.isInteger(raw.seq) || raw.seq <= 0) return null;
  const senderType =
    raw.senderType === "user" || raw.senderType === "agent" || raw.senderType === "system"
      ? raw.senderType
      : "user";
  const senderName =
    typeof raw.senderDisplayName === "string" && raw.senderDisplayName.trim()
      ? raw.senderDisplayName.trim()
      : typeof raw.senderName === "string" && raw.senderName.trim()
        ? raw.senderName.trim()
        : typeof raw.senderHandle === "string" && raw.senderHandle.trim()
          ? raw.senderHandle.trim()
          : senderType === "system"
            ? "System"
            : "User";
  const cleanContent = stripGroupMentionLinks(typeof raw.content === "string" ? raw.content : "").trim();
  const excerpt =
    cleanContent.length > maxExcerptLength
      ? `${cleanContent.slice(0, Math.max(1, maxExcerptLength - 1)).trimEnd()}…`
      : cleanContent;
  const attachments = Array.isArray(raw.attachments)
    ? raw.attachments
        .filter((a) => a && typeof a === "object" && typeof a.path === "string" && a.path.trim())
        .slice(0, 12)
        .map((a) => ({
          kind: a.kind === "image" ? "image" : "file",
          name:
            typeof a.name === "string" && a.name.trim()
              ? a.name.trim()
              : path.basename(a.path),
          path: a.path.trim(),
        }))
    : [];
  return {
    seq: raw.seq,
    messageId: typeof raw.messageId === "string" ? raw.messageId : null,
    senderType,
    senderMemberId: typeof raw.senderMemberId === "string" ? raw.senderMemberId : null,
    senderHandle: typeof raw.senderHandle === "string" ? raw.senderHandle : "",
    senderName,
    replyToSeq: Number.isInteger(raw.replyToSeq) && raw.replyToSeq > 0 ? raw.replyToSeq : null,
    content: cleanContent,
    excerpt,
    attachments,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    durationMs: Number.isInteger(raw.durationMs) && raw.durationMs >= 0 ? raw.durationMs : null,
  };
}

/** Read-only query over `<mapping-store>/groups/<roomId>.messages.jsonl`. */
export async function readGroupMessages(hostDataDir, roomId, options = {}) {
  if (typeof roomId !== "string" || !UUID_RE.test(roomId.trim())) {
    return { messages: [], totalCount: 0 };
  }
  const found = await findExistingGroupFile(hostDataDir, `${roomId.trim()}.messages.jsonl`);
  if (!found) return { messages: [], totalCount: 0 };

  const seqFilter =
    Array.isArray(options.seqs) && options.seqs.length > 0
      ? new Set(options.seqs.filter((n) => Number.isInteger(n) && n > 0))
      : null;
  const fromSeq = Number.isInteger(options.fromSeq) && options.fromSeq > 0 ? options.fromSeq : null;
  const toSeq = Number.isInteger(options.toSeq) && options.toSeq > 0 ? options.toSeq : null;
  const maxExcerptLength =
    Number.isInteger(options.maxExcerptLength) && options.maxExcerptLength > 20
      ? options.maxExcerptLength
      : 280;
  const limit =
    Number.isInteger(options.limit) && options.limit > 0
      ? Math.min(options.limit, 100)
      : seqFilter
        ? seqFilter.size
        : 12;

  const parsed = [];
  for (const line of found.text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const item = JSON.parse(trimmed);
      if (!Number.isInteger(item?.seq) || item.seq <= 0) continue;
      if (seqFilter && !seqFilter.has(item.seq)) continue;
      if (fromSeq !== null && item.seq < fromSeq) continue;
      if (toSeq !== null && item.seq > toSeq) continue;
      const sanitized = sanitizeStoredMessage(item, maxExcerptLength);
      if (sanitized) parsed.push(sanitized);
    } catch {
      /* Tolerate corrupt trailing JSONL lines. */
    }
  }
  const totalCount = parsed.length;
  const sliced = seqFilter ? parsed : parsed.slice(-limit);
  return { messages: sliced, totalCount };
}

/** Read-only inspection of `<mapping-store>/groups/<roomId>.memory.md`. */
export async function readGroupMemoryInfo(hostDataDir, roomId, room = null) {
  const maxBytes = room?.memoryMaxBytes ?? GROUP_MEMORY_DEFAULT_MAX_BYTES;
  const version = room?.memoryVersion ?? 0;
  if (typeof roomId !== "string" || !UUID_RE.test(roomId.trim())) {
    return { exists: false, version, bytes: 0, maxBytes, hasAnsProtocol: false, content: "" };
  }
  const found = await findExistingGroupFile(hostDataDir, `${roomId.trim()}.memory.md`);
  if (!found) {
    return { exists: false, version, bytes: 0, maxBytes, hasAnsProtocol: false, content: "" };
  }
  const content = found.text;
  const bytes = Buffer.byteLength(content, "utf8");
  const hasAnsProtocol =
    content.includes(ANS_MEMORY_PROTOCOL_START) ||
    content.includes("ans_iteration_context") ||
    content.includes("ANS 迭代协同规范");
  return { exists: bytes > 0, version, bytes, maxBytes, hasAnsProtocol, content };
}

/** Idempotently upsert the ANS collaboration protocol block without touching existing room memory. */
export function mergeAnsProtocolIntoMemory(existingContent, protocolBlock) {
  const block = `${ANS_MEMORY_PROTOCOL_START}\n${protocolBlock.trim()}\n${ANS_MEMORY_PROTOCOL_END}`;
  const current = typeof existingContent === "string" ? existingContent : "";
  const startIdx = current.indexOf(ANS_MEMORY_PROTOCOL_START);
  const endIdx = current.indexOf(ANS_MEMORY_PROTOCOL_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = current.slice(0, startIdx).trimEnd();
    const after = current.slice(endIdx + ANS_MEMORY_PROTOCOL_END.length).trimStart();
    return [before, block, after].filter(Boolean).join("\n\n");
  }
  const trimmed = current.trim();
  return trimmed ? `${trimmed}\n\n${block}` : block;
}

/** Build a compact, `@`-free ANS group collaboration protocol suitable for `<roomId>.memory.md`. */
export function buildAnsGroupProtocol({ room = null, projectRoot = "", iterationNumber = 0, mcpUrl = "" }) {
  const leader = room ? getRoomLeader(room) : null;
  const leaderName = leader ? formatMemberLabel(leader) : "";
  const lines = [
    `## ANS 迭代协同规范${room?.title ? `（${room.title}）` : ""}`,
  ];
  if (projectRoot) {
    lines.push(`- 绑定 ANS 项目：\`${projectRoot}\`${iterationNumber ? `（当前 ITER-${iterationNumber}）` : ""}；一切 Goal/Story/Task/Evidence 以项目正本为准。`);
  }
  if (mcpUrl) {
    lines.push(`- 已启用只读优先本地 MCP（\`ans-sprint\`，\`${mcpUrl}\`）：开工前先调 \`ans_iteration_context\` / \`ans_task_get\` / \`ans_skills_overview\` 查分工、验收条件与角色红线；仅过程备注/阻塞用 \`ans_progress_report\`。`);
  }
  lines.push(
    "- **零误唤醒汇报**：状态汇报或引用看板时**禁止**在队友名字前加 `@`，仅在明确交接下一步行动时才 `@Name`；若无须在群发言，直接输出 `[[NO_REPLY]]`。",
    "- **治理红线**：严禁代人类批准 Goal、弱化已批准 AC、伪造 RED/GREEN 证据或记录 Owner 业务验收；需要拍板时明确提请人工确认。",
  );
  if (leaderName) {
    lines.push(
      `- **领队模式**（领队：${leaderName}）：由领队按需分诊并 \`@\` 调度岗位；其余成员完成后更新进展/证据并仅向领队 ${leaderName} 汇报，勿私自 \`@\` 其他队友。`,
    );
  }
  return lines.join("\n");
}

/**
 * Safely read `$CODEXHOST_DATA_DIR/cli-credentials.json` using CodexHost's exact security checks:
 * regular file, O_NOFOLLOW, current user + 0600 on POSIX, loopback 127.0.0.1 HTTP, live PID.
 */
export async function readHostCliCredentials(hostDataDir) {
  const filePath = path.join(hostDataDir, "cli-credentials.json");
  let handle;
  try {
    handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > CLI_CREDENTIALS_MAX_BYTES) return null;
    if (
      process.platform !== "win32" &&
      typeof process.getuid === "function" &&
      (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)
    ) {
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(await handle.readFile("utf8"));
    } catch {
      return null;
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.schemaVersion !== 1 ||
      typeof parsed.endpoint !== "string" ||
      typeof parsed.token !== "string" ||
      !parsed.token.trim() ||
      !Number.isSafeInteger(parsed.pid) ||
      parsed.pid <= 0
    ) {
      return null;
    }
    let endpoint;
    try {
      endpoint = new URL(parsed.endpoint);
    } catch {
      return null;
    }
    if (
      endpoint.protocol !== "http:" ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.username ||
      endpoint.password ||
      endpoint.pathname !== "/" ||
      endpoint.search ||
      endpoint.hash
    ) {
      return null;
    }
    try {
      process.kill(parsed.pid, 0);
    } catch {
      return null;
    }
    return {
      endpoint: endpoint.origin,
      token: parsed.token,
      pid: parsed.pid,
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
    };
  } finally {
    await handle.close();
  }
}

/**
 * Official Host service & Group Chat HTTP bridge:
 * - Wraps `ctx.activity?.read()` (1.2s TTL + inflight dedup) and `ctx.harnesses?.describe(id)` (cached).
 * - Calls local CodexHost External Client `/v1/group/*` HTTP endpoints when available.
 */
export class HostGroupBridge {
  #hostDataDir;
  #ctx;
  #activityCache = { at: 0, value: null };
  #activityInflight = null;
  #harnessCache = new Map();

  constructor({ hostDataDir = resolveHostDataDir(), ctx = null } = {}) {
    this.#hostDataDir = hostDataDir;
    this.#ctx = ctx;
  }

  get hostDataDir() {
    return this.#hostDataDir;
  }

  async getBridgeStatus() {
    const creds = await readHostCliCredentials(this.#hostDataDir);
    return {
      available: creds !== null,
      endpoint: creds?.endpoint ?? null,
      hasActivityApi: typeof this.#ctx?.activity?.read === "function",
      hasHarnessApi: typeof this.#ctx?.harnesses?.describe === "function",
    };
  }

  async readActivitySnapshot() {
    if (typeof this.#ctx?.activity?.read !== "function") return null;
    const now = Date.now();
    if (this.#activityCache.value && now - this.#activityCache.at < ACTIVITY_CACHE_TTL_MS) {
      return this.#activityCache.value;
    }
    if (this.#activityInflight) return this.#activityInflight;
    this.#activityInflight = Promise.resolve()
      .then(() => this.#ctx.activity.read())
      .then((snapshot) => {
        if (snapshot && typeof snapshot === "object") {
          this.#activityCache = { at: Date.now(), value: snapshot };
          return snapshot;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        this.#activityInflight = null;
      });
    return this.#activityInflight;
  }

  async getThreadRuntimeMap() {
    const snapshot = await this.readActivitySnapshot();
    const map = new Map();
    if (!snapshot) return map;

    const latestPendingByThread = new Map();
    if (Array.isArray(snapshot.notifications)) {
      for (const item of snapshot.notifications) {
        if (!item || typeof item.threadId !== "string") continue;
        if (item.kind === "approval" || item.kind === "question") {
          const prev = latestPendingByThread.get(item.threadId);
          if (!prev || (item.revision ?? 0) >= (prev.revision ?? 0)) {
            latestPendingByThread.set(item.threadId, {
              kind: item.kind,
              revision: item.revision ?? 0,
            });
          }
        }
      }
    }

    if (Array.isArray(snapshot.sessions)) {
      for (const session of snapshot.sessions) {
        if (!session || typeof session.threadId !== "string") continue;
        const pending =
          session.state === "waiting"
            ? latestPendingByThread.get(session.threadId)?.kind ?? "approval"
            : null;
        map.set(session.threadId, {
          state: session.state || "idle",
          pendingKind: pending,
          updatedAt: typeof session.updatedAt === "number" ? session.updatedAt : null,
          harnessName: session.harness?.name ?? null,
          harnessId: session.harness?.id ?? null,
        });
      }
    }
    return map;
  }

  async describeHarness(harnessId) {
    if (!harnessId || typeof harnessId !== "string") return null;
    if (this.#harnessCache.has(harnessId)) return this.#harnessCache.get(harnessId);
    if (typeof this.#ctx?.harnesses?.describe !== "function") return null;
    try {
      const info = await this.#ctx.harnesses.describe(harnessId);
      const result =
        info && typeof info === "object"
          ? {
              id: info.id || harnessId,
              name: typeof info.name === "string" && info.name.trim() ? info.name.trim() : harnessId,
              icon: typeof info.icon === "string" ? info.icon : null,
              iconUrl: typeof info.iconUrl === "string" ? info.iconUrl : null,
              iconSvg: typeof info.iconSvg === "string" ? info.iconSvg : null,
            }
          : null;
      this.#harnessCache.set(harnessId, result);
      return result;
    } catch {
      this.#harnessCache.set(harnessId, null);
      return null;
    }
  }

  async enrichRoom(room, runtimeMapOverride = null) {
    if (!room) return null;
    const runtimeMap = runtimeMapOverride ?? (await this.getThreadRuntimeMap());
    const sourceMembers = Array.isArray(room.members) ? room.members : [];
    const members = await Promise.all(
      sourceMembers.map(async (member) => {
        const runtime = member.threadId ? runtimeMap.get(member.threadId) ?? null : null;
        let harnessName = runtime?.harnessName ?? null;
        if (!harnessName && member.harnessId) {
          const described = await this.describeHarness(member.harnessId);
          harnessName = described?.name ?? null;
        }
        return {
          ...member,
          harnessName,
          runtimeState: runtime?.state ?? "idle",
          pendingKind: runtime?.pendingKind ?? null,
          runtimeUpdatedAt: runtime?.updatedAt ?? null,
        };
      }),
    );
    let runningCount = 0;
    let waitingCount = 0;
    for (const m of members) {
      if (m.status === "removed") continue;
      if (m.runtimeState === "running") runningCount += 1;
      else if (m.runtimeState === "waiting") waitingCount += 1;
    }
    return {
      ...room,
      members,
      liveActivity: { runningCount, waitingCount },
    };
  }

  async #callExternalApi(route, body) {
    const creds = await readHostCliCredentials(this.#hostDataDir);
    if (!creds) {
      throw new Error(
        "本机 CodexHost 外部 API 不可用（未找到 cli-credentials.json 或 Host 监听未开启）。",
      );
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), BRIDGE_TIMEOUT_MS);
    try {
      const res = await fetch(`${creds.endpoint}${route}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${creds.token}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      if (!res.ok) {
        const msg = json?.error?.message || json?.message || `HTTP ${res.status}`;
        throw new Error(msg);
      }
      return json;
    } catch (error) {
      if (error && typeof error === "object" && error.name === "AbortError") {
        throw new Error("CodexHost 群聊 API 请求超时。");
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async postGroupMessage({ roomId, content, targetMemberIds, replyToSeq, notice = false }) {
    if (typeof roomId !== "string" || !UUID_RE.test(roomId.trim())) {
      throw new Error("需要有效的群聊 roomId (UUID) 才能发送消息。");
    }
    const raw = typeof content === "string" ? content.trim() : "";
    const trimmed = notice ? sanitizeNoticeText(raw) : raw;
    if (!trimmed) throw new Error("消息内容不能为空。");
    const payload = {
      roomId: roomId.trim(),
      content: notice && trimmed.length > 1950 ? `${trimmed.slice(0, 1949)}…` : trimmed,
    };
    if (notice) {
      payload.notice = true;
    } else if (Array.isArray(targetMemberIds) && targetMemberIds.length > 0) {
      payload.targetMemberIds = targetMemberIds.filter(
        (id) => typeof id === "string" && UUID_RE.test(id),
      );
    }
    if (Number.isInteger(replyToSeq) && replyToSeq > 0) {
      payload.replyToSeq = replyToSeq;
    }
    return this.#callExternalApi("/v1/group/post", payload);
  }

  async syncMemoryProtocol({ roomId, protocolBlock, maxBytes = GROUP_MEMORY_DEFAULT_MAX_BYTES }) {
    if (typeof roomId !== "string" || !UUID_RE.test(roomId.trim())) {
      throw new Error("需要有效的群聊 roomId (UUID) 才能同步共享群记忆。");
    }
    const id = roomId.trim();
    const current = await this.#callExternalApi("/v1/group/memory/read", { roomId: id });
    const existingText = typeof current?.content === "string" ? current.content : "";
    const expectedVersion = Number.isInteger(current?.memoryVersion) ? current.memoryVersion : 0;
    const merged = mergeAnsProtocolIntoMemory(existingText, protocolBlock);
    const nextBytes = Buffer.byteLength(merged, "utf8");
    const limit =
      Number.isInteger(maxBytes) && maxBytes >= 1024 ? maxBytes : GROUP_MEMORY_DEFAULT_MAX_BYTES;
    if (nextBytes > limit) {
      throw new Error(
        `合并后的群记忆（${nextBytes} 字节）超出当前群上限（${limit} 字节），请先调大群记忆上限或精简现有记忆。`,
      );
    }
    if (merged === existingText) {
      return {
        updated: false,
        memoryVersion: expectedVersion,
        bytes: nextBytes,
        maxBytes: limit,
      };
    }
    const saved = await this.#callExternalApi("/v1/group/memory/update", {
      roomId: id,
      content: merged,
      expectedVersion,
    });
    return {
      updated: true,
      memoryVersion: saved?.memoryVersion ?? expectedVersion + 1,
      bytes: nextBytes,
      maxBytes: limit,
    };
  }
}
