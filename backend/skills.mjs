// Skill Duck-inspired Skill Matrix + honest ANS live usage telemetry (pure Node stdlib, read-only).
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectHarness, DEFAULT_ROLE_PRESETS } from "./harness.mjs";
import { toJsonSafe } from "./group-bridge.mjs";

const MAX_SKILL_MD_BYTES = 512 * 1024;
const MAX_OBSERVABILITY_EVENTS = 2000;

/** Implicit ANS workflow skill mappings used by workbench prompts even when registry skill_refs is minimal. */
export const WORKFLOW_SKILL_BY_JOB_KIND = {
  director: ["goal-intake", "product-director"],
  triage: ["goal-intake", "product-director"],
  synthesis: ["goal-intake", "product-director"],
  pm: ["goal-to-backlog", "story-refine"],
  architect: ["story-to-tasks"],
  build: ["delivery-loop"],
  test: ["tdd-director", "review-director"],
};

export const IMPLICIT_ROLE_SKILLS = {
  director: ["goal-intake", "product-director"],
  product_agent: ["goal-to-backlog", "story-refine", "solution-pack", "product-director", "experience-director"],
  architect_agent: ["story-to-tasks"],
  developer_agent: ["delivery-loop"],
  database_agent: ["delivery-loop"],
  test_agent: ["tdd-director", "review-director"],
  ops_agent: ["delivery-loop"],
};

/** Verified local Harness skill directory table (aligned with CodexHost & Skill Duck, read-only). */
export function buildHarnessSkillTable(env = process.env) {
  const home = env.HOME || os.homedir();
  const h = (...parts) => path.join(home, ...parts);
  const codexHome = env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : h(".codex");
  const grokHome = env.GROK_HOME ? path.resolve(env.GROK_HOME) : h(".grok");
  const agents = h(".agents", "skills");
  const claude = h(".claude", "skills");
  const cursor = h(".cursor", "skills");
  return [
    { id: "agents", name: "通用目录", shared: true, dir: agents, detect: [h(".agents")], reads: [] },
    { id: "codex", name: "Codex", dir: path.join(codexHome, "skills"), detect: [codexHome], reads: ["agents"] },
    { id: "claude-code", name: "Claude Code", dir: claude, detect: [h(".claude")], reads: [] },
    { id: "grok", name: "Grok", dir: path.join(grokHome, "skills"), detect: [grokHome], reads: ["agents", "claude-code", "cursor-cli"] },
    { id: "opencode", name: "OpenCode", dir: h(".config", "opencode", "skills"), detect: [h(".config", "opencode")], reads: ["agents", "claude-code"] },
    { id: "antigravity", name: "Antigravity", dir: h(".gemini", "config", "skills"), detect: [h(".gemini", "antigravity"), h(".gemini", "antigravity-cli")], reads: [] },
    { id: "cursor-cli", name: "Cursor", dir: cursor, detect: [h(".cursor")], reads: ["agents"] },
    { id: "pi", name: "Pi", dir: h(".pi", "agent", "skills"), detect: [h(".pi", "agent")], reads: ["agents"] },
    { id: "workbuddy", name: "WorkBuddy", dir: h(".workbuddy", "skills"), detect: [h(".workbuddy")], reads: [] },
    { id: "copilot", name: "Copilot", dir: h(".copilot", "skills"), detect: [h(".copilot")], reads: ["agents"] },
  ];
}

function parseFrontmatterMini(text) {
  const out = {};
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text);
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv || !["name", "description"].includes(kv[1])) continue;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[kv[1]] = v;
  }
  return out;
}

function fingerprintText(text) {
  return createHash("sha1").update(String(text || ""), "utf8").digest("hex").slice(0, 12);
}

function scanGlobalSkillDir(dir) {
  const entries = new Map();
  if (!dir || !fs.existsSync(dir)) return entries;
  let dirents;
  try {
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return entries;
  }
  for (const ent of dirents.slice(0, 400)) {
    if (ent.name.startsWith(".")) continue;
    const full = path.join(dir, ent.name);
    try {
      const st = fs.statSync(full);
      if (!st.isDirectory()) continue;
      const mdPath = path.join(full, "SKILL.md");
      const mdSt = fs.statSync(mdPath, { throwIfNoEntry: false });
      if (!mdSt?.isFile() || mdSt.size > MAX_SKILL_MD_BYTES) continue;
      const raw = fs.readFileSync(mdPath, "utf8");
      const fm = parseFrontmatterMini(raw);
      entries.set(ent.name, {
        id: ent.name,
        name: fm.name || ent.name,
        description: fm.description || "",
        path: mdPath,
        bytes: mdSt.size,
        lines: raw.split(/\r?\n/).length,
        mtime: mdSt.mtime.toISOString(),
        fingerprint: fingerprintText(raw),
      });
    } catch {
      /* Skip unreadable skill entry or broken symlink. */
    }
  }
  return entries;
}

/**
 * Read real V1.3 observability events from `.ai/observability/events/*.json` (excluding fixtures by default).
 * Strictly honest: missing events mean "unobserved", never "proven unused".
 */
export function readObservedSkillEvents(projectRoot, { includeFixtures = false } = {}) {
  const result = {
    enabled: false,
    eventsDirExists: false,
    totalEvents: 0,
    bySkill: {},
  };
  if (!projectRoot) return result;
  const obsDir = path.join(projectRoot, ".ai", "observability");
  const configFile = path.join(obsDir, "config.json");
  if (fs.existsSync(configFile)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(configFile, "utf8"));
      result.enabled = cfg?.enabled === true;
    } catch {
      /* Ignore unreadable config. */
    }
  }
  const eventsDir = path.join(obsDir, "events");
  if (!fs.existsSync(eventsDir)) return result;
  result.eventsDirExists = true;
  let names;
  try {
    names = fs.readdirSync(eventsDir).filter((n) => n.endsWith(".json")).slice(-MAX_OBSERVABILITY_EVENTS);
  } catch {
    return result;
  }
  for (const name of names) {
    try {
      const ev = JSON.parse(fs.readFileSync(path.join(eventsDir, name), "utf8"));
      if (!ev || typeof ev !== "object") continue;
      if (!includeFixtures && ev.sample_kind === "fixture") continue;
      result.totalEvents += 1;
      if (ev.type !== "skill_invoked" || typeof ev.skill !== "string" || !ev.skill.trim()) continue;
      const skillId = ev.skill.trim();
      const bucket = (result.bySkill[skillId] ??= {
        count: 0,
        lastAt: "",
        roles: [],
        providers: [],
        results: [],
      });
      bucket.count += 1;
      if (typeof ev.at === "string" && ev.at > bucket.lastAt) bucket.lastAt = ev.at;
      if (ev.role && !bucket.roles.includes(ev.role)) bucket.roles.push(ev.role);
      if (ev.provider && !bucket.providers.includes(ev.provider)) bucket.providers.push(ev.provider);
      if (ev.result && !bucket.results.includes(ev.result)) bucket.results.push(ev.result);
    } catch {
      /* Ignore individual malformed event files. */
    }
  }
  return result;
}

/** Extract dispatched / reported skills from the active ANS iteration record (`round`). */
export function collectIterationSkillUsage(round, rolesList = []) {
  const bySkill = new Map();
  const addHit = (skillId, hit) => {
    const clean = String(skillId || "").trim();
    if (!clean) return;
    const arr = bySkill.get(clean) || [];
    arr.push(hit);
    bySkill.set(clean, arr);
  };
  if (!round) return bySkill;

  const roleSkillsById = new Map();
  for (const r of rolesList) {
    const ids = (r.skillRefs || [])
      .map((p) => p.split("/").slice(-2, -1)[0])
      .filter(Boolean);
    roleSkillsById.set(r.id, ids);
  }

  const allJobs = [
    ...(round.jobs || []),
    ...(round.lanes || []).flatMap((l) => l.jobs || []),
  ];
  for (const job of allJobs) {
    if (!job || job.status === "superseded") continue;
    const skills = new Set(WORKFLOW_SKILL_BY_JOB_KIND[job.kind] || []);
    if (job.role) {
      for (const s of roleSkillsById.get(job.role) || []) skills.add(s);
    }
    for (const sk of skills) {
      addHit(sk, {
        source: "dispatch",
        jobKey: job.key,
        kind: job.kind,
        role: job.role || job.kind,
        task: job.task || "",
        title: job.title || job.task || job.kind,
        status: job.status,
        thread: job.thread || "",
      });
    }
  }

  for (const note of round.agentNotes || []) {
    for (const sk of note.skillsUsed || []) {
      addHit(sk, {
        source: "self_report",
        role: note.role || "",
        actor: note.actor || "",
        task: note.taskId || "",
        title: note.note || note.taskId || "过程上报",
        status: note.needsHuman ? "needs_human" : "reported",
        at: note.at || "",
      });
    }
  }
  return bySkill;
}

/**
 * Build the complete Skill Duck-style matrix + ANS role & iteration usage overview.
 * - Rows: ANS project skills (and optionally local global skills when `includeGlobal: true`).
 * - Role columns: Director + all registered ANS roles (with accent colors & host bindings).
 * - Harness columns: installed / bound coding agent harnesses (with own/inherited/version-mismatch cells).
 */
export function buildSkillsOverview({
  src = null,
  dataDir = "",
  round = null,
  scope = "auto",
  includeGlobal = false,
  harnessIcons = {},
  env = process.env,
} = {}) {
  const inspected = inspectHarness(src, dataDir, scope);
  const projectRoot = inspected.projectReady ? inspected.projectRoot : "";
  const observed = readObservedSkillEvents(projectRoot);
  const allRoles = [
    ...(inspected.orchestrator
      ? [
          {
            id: "director",
            label: inspected.orchestrator.label || "迭代导演",
            accentColor: inspected.orchestrator.defaultAccentColor || "amber",
            hostRole: inspected.orchestrator.binding?.hostRole || "",
            harness: inspected.orchestrator.binding?.harness || "codex",
            skillRefs: IMPLICIT_ROLE_SKILLS.director.map((id) => `.ai/skills/${id}/SKILL.md`),
          },
        ]
      : []),
    ...(inspected.roles || []).map((r) => ({
      id: r.id,
      label: r.label || DEFAULT_ROLE_PRESETS[r.id]?.label || r.id,
      accentColor: r.defaultAccentColor || "stone",
      hostRole: r.binding?.hostRole || "",
      harness: r.binding?.harness || "codex",
      skillRefs: r.skillRefs || [],
    })),
  ];

  const dispatchMap = collectIterationSkillUsage(round, allRoles);

  // Scan global harness directories (read-only) to build Skill Duck availability & divergence matrix.
  const rawHarnesses = buildHarnessSkillTable(env);
  const boundHarnessIds = new Set(allRoles.map((r) => r.harness).filter(Boolean));
  const globalBySource = new Map();
  const harnesses = rawHarnesses.map((entry) => {
    const installed =
      entry.detect.some((p) => fs.existsSync(p)) || fs.existsSync(entry.dir) || boundHarnessIds.has(entry.id);
    const scanned = fs.existsSync(entry.dir) ? scanGlobalSkillDir(entry.dir) : new Map();
    globalBySource.set(entry.id, scanned);
    return {
      id: entry.id,
      name: entry.name,
      shared: !!entry.shared,
      dir: entry.dir,
      reads: entry.reads,
      installed,
      boundByAns: boundHarnessIds.has(entry.id),
      ownCount: scanned.size,
      icon: harnessIcons[entry.id] || null,
    };
  });
  const visibleHarnesses = harnesses.filter((h) => !h.shared && h.installed);

  // Collect all skill IDs from project + optional global folders.
  const projectSkillById = new Map();
  for (const sk of inspected.skills || []) {
    const bodyRaw = sk.body || "";
    const fullRaw = (src && !src.sample ? src.read(sk.path) : null) || bodyRaw;
    projectSkillById.set(sk.id, {
      ...sk,
      bytes: Buffer.byteLength(fullRaw, "utf8"),
      fingerprint: fingerprintText(fullRaw),
    });
  }

  const skillIds = new Set(projectSkillById.keys());
  for (const id of Object.keys(observed.bySkill)) skillIds.add(id);
  for (const id of dispatchMap.keys()) skillIds.add(id);
  if (includeGlobal) {
    for (const scanned of globalBySource.values()) {
      for (const id of scanned.keys()) skillIds.add(id);
    }
  }

  const skills = [...skillIds]
    .sort((a, b) => a.localeCompare(b))
    .map((id) => {
      const proj = projectSkillById.get(id) || null;
      // Role matrix cells
      const roleState = {};
      const equippedRoles = [];
      for (const role of allRoles) {
        const explicit = (role.skillRefs || []).some(
          (ref) => ref === `.ai/skills/${id}/SKILL.md` || ref.endsWith(`/${id}/SKILL.md`),
        );
        const implicit = (IMPLICIT_ROLE_SKILLS[role.id] || []).includes(id);
        const roleHits = (dispatchMap.get(id) || []).filter(
          (h) => h.role === role.id || (role.id === "director" && ["director", "triage", "synthesis"].includes(h.kind)),
        );
        const obsRoles = observed.bySkill[id]?.roles || [];
        const obsHit = obsRoles.includes(role.id);
        const kind = obsHit
          ? "observed"
          : roleHits.length > 0
            ? "dispatched"
            : explicit
              ? "explicit"
              : implicit
                ? "implicit"
                : "none";
        if (kind !== "none") equippedRoles.push(role.id);
        roleState[role.id] = {
          kind,
          explicit,
          implicit,
          dispatchedCount: roleHits.length,
          observed: obsHit,
        };
      }

      // Harness matrix cells & version divergence detection (Skill Duck style)
      const harnessState = {};
      const fingerprintMap = new Map();
      const recordVersion = (fp, label, mtime) => {
        if (!fp) return;
        const bucket = fingerprintMap.get(fp) || { fingerprint: fp, sources: [], mtime: "" };
        if (!bucket.sources.includes(label)) bucket.sources.push(label);
        if (mtime && mtime > bucket.mtime) bucket.mtime = mtime;
        fingerprintMap.set(fp, bucket);
      };
      if (proj) recordVersion(proj.fingerprint, "项目 .ai/skills", "");

      let firstGlobal = null;
      for (const h of harnesses) {
        const own = globalBySource.get(h.id)?.get(id) || null;
        if (own) {
          if (!firstGlobal) firstGlobal = own;
          recordVersion(own.fingerprint, h.name, own.mtime);
        }
        if (h.shared) continue;
        let inheritedFrom = null;
        let inheritedEntry = null;
        if (!own) {
          for (const srcId of h.reads || []) {
            const candidate = globalBySource.get(srcId)?.get(id);
            if (candidate) {
              inheritedFrom = srcId;
              inheritedEntry = candidate;
              break;
            }
          }
        }
        const activeEntry = own || inheritedEntry;
        harnessState[h.id] = {
          kind: own ? "own" : inheritedEntry ? "inherited" : "none",
          from: own ? h.id : inheritedFrom,
          fingerprint: activeEntry?.fingerprint || null,
          diverged: !!(proj && activeEntry && activeEntry.fingerprint !== proj.fingerprint),
        };
      }

      const versions = [...fingerprintMap.values()].map((v, idx) => ({
        ...v,
        versionLabel: String.fromCharCode(65 + idx),
      }));
      const diverged = versions.length > 1;
      const dispatches = dispatchMap.get(id) || [];
      const obs = observed.bySkill[id] || null;
      const tier = obs
        ? "observed"
        : dispatches.length > 0
          ? "dispatched"
          : proj || equippedRoles.length > 0
            ? "equipped"
            : "global_only";

      return {
        id,
        name: proj?.name || firstGlobal?.name || id,
        description: proj?.description || firstGlobal?.description || "",
        inProject: !!proj,
        path: proj?.path || firstGlobal?.path || "",
        lines: proj?.lines || firstGlobal?.lines || 0,
        bytes: proj?.bytes || firstGlobal?.bytes || 0,
        body: proj?.body || "",
        tier,
        equippedRoles,
        roleState,
        harnessState,
        dispatches,
        dispatchedCount: dispatches.length,
        observedCount: obs?.count || 0,
        observedLastAt: obs?.lastAt || "",
        observedProviders: obs?.providers || [],
        diverged,
        versions,
      };
    });

  // Compute location chips (Skill Duck "Locations" row)
  const locations = [
    {
      id: "project",
      name: "项目 .ai/skills",
      path: projectRoot ? path.join(projectRoot, ".ai/skills") : ".ai/skills",
      count: projectSkillById.size,
      readers: allRoles.map((r) => r.label),
    },
    ...harnesses
      .filter((h) => h.ownCount > 0)
      .map((h) => ({
        id: h.id,
        name: h.shared ? "通用目录 (~/.agents/skills)" : `${h.name} 目录`,
        path: h.dir,
        count: h.ownCount,
        readers: h.shared
          ? visibleHarnesses.filter((x) => x.reads.includes("agents")).map((x) => x.name)
          : [h.name],
      })),
  ];

  const counts = {
    total: skills.length,
    inProject: skills.filter((s) => s.inProject).length,
    observed: skills.filter((s) => s.observedCount > 0).length,
    dispatched: skills.filter((s) => s.dispatchedCount > 0).length,
    activeInRound: skills.filter((s) => s.observedCount > 0 || s.dispatchedCount > 0).length,
    diverged: skills.filter((s) => s.diverged).length,
  };

  return toJsonSafe({
    scope: inspected.scope,
    projectReady: inspected.projectReady,
    projectRoot,
    iterationNumber: round?.number || 0,
    counts,
    observability: {
      enabled: observed.enabled,
      eventsDirExists: observed.eventsDirExists,
      totalEvents: observed.totalEvents,
      disclaimer:
        "契约装配、本轮派工下发与真实 Hook 观测命中分开展示；未启用 V1.3 Hook 观测不代表未使用，Skill 命中亦不替代工程证据与人工验收。",
    },
    roles: allRoles.map((r) => ({
      ...r,
      skillCount: skills.filter((s) => s.roleState[r.id]?.kind !== "none").length,
      usedCount: skills.filter((s) => ["observed", "dispatched"].includes(s.roleState[r.id]?.kind)).length,
    })),
    harnesses: visibleHarnesses.map((h) => ({
      ...h,
      availableCount: skills.filter((s) => ["own", "inherited"].includes(s.harnessState[h.id]?.kind)).length,
    })),
    locations,
    skills,
  });
}
