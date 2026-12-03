import fs from "node:fs";
import path from "node:path";
import { execFileSync, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
const runFile = promisify(execFile);
import { randomUUID } from "node:crypto";
import { hash, block, disk } from "./project.mjs";
import { getAnsSource, validateLocalAnsRepo, DEFAULT_ANS_REVISION } from "./harness.mjs";

const revision = DEFAULT_ANS_REVISION;
const sources = {
  "initdir.sh":
    "341afdc65edf3deb8e8a8cdffd1ea172e3ee77c25bfc67e1b1a7bac9ea82f44f",
  "00_AI_WARMUP.md":
    "5e3fb68fafa228b4b6aef3e99a9aebacb94855df25008a6fbbfd204703279fba",
};
const file = (root, name) => path.join(root, name);
function plain(root, ref) {
  let p = root;
  for (const part of ref.split("/")) {
    p = file(p, part);
    const s = fs.lstatSync(p, { throwIfNoEntry: false });
    if (
      s &&
      (s.isSymbolicLink() ||
        (!s.isDirectory() && (!s.isFile() || s.nlink !== 1)))
    )
      throw Error("目标含链接或特殊文件，请核对 " + ref);
  }
  return p;
}
function rules(root) {
  const p = plain(root, "AGENTS.md");
  if (!fs.existsSync(p)) return "";
  if (fs.statSync(p).size > 2_000_000)
    throw Error("AGENTS.md 过大，请检查项目目录");
  return fs.readFileSync(p, "utf8");
}
export function binding(root) {
  return block(rules(root), "ans-project");
}
export function inspect(project, root) {
  if (!project?.roots.includes(root))
    throw Error("请选择该 Codex Project 的一个本地根目录。");
  const config = binding(root);
  if (config.id && config.id !== project.id)
    throw Error("此目录已归属另一个 Codex Project，请选择独立的管理目录。");
  for (const sibling of project.roots.filter((r) => r !== root)) {
    if (binding(sibling).id === project.id)
      throw Error("此项目已绑定管理目录：" + sibling);
  }
  const exists = (ref) => fs.existsSync(plain(root, ref));
  const framework =
    exists(".ai/tools/work_graph.py") &&
    exists("raw/goals") &&
    exists("wiki/workitems");
  const entries = fs.readdirSync(root, { withFileTypes: true });
  let mono =
    exists("pnpm-workspace.yaml") ||
    exists("lerna.json") ||
    exists("nx.json") ||
    exists("go.work");
  if (exists("package.json")) {
    try {
      mono =
        mono ||
        !!JSON.parse(fs.readFileSync(file(root, "package.json"), "utf8"))
          .workspaces;
    } catch {
      /* User can confirm the repository layout. */
    }
  }
  const code =
    framework ||
    entries.some((e) =>
      /^(?:src|app|apps|packages|pom\.xml|build\.gradle|Cargo\.toml|package\.json|pyproject\.toml|go\.mod|requirements\.txt|CMakeLists\.txt)$|\.(?:py|m?js|ts|java|go|rs|cs|cpp)$/i.test(
        e.name,
      ),
    );
  const docs =
    !code &&
    entries.some(
      (e) =>
        !["README.md", "AGENTS.md", "CLAUDE.md"].includes(e.name) &&
        (/\.(md|pdf|docx|pptx)$/i.test(e.name) || e.name === "docs"),
    );
  return {
    id: project.id,
    name: project.name,
    root,
    framework,
    ready: !!config.id && framework,
    projectType: config.type || (code ? "Code" : docs ? "Docs" : ""),
    repository: config.repository || (mono ? "Monorepo" : "Single Repo"),
  };
}

async function downloadKit(data) {
  const source = getAnsSource(data);
  if (source.mode === "local") {
    return validateLocalAnsRepo(source.localPath);
  }
  if (source.mode === "remote") {
    const cache = file(
      data,
      "ans-remote-" + hash(source.repo + "@" + source.ref).slice(0, 16),
    );
    fs.mkdirSync(cache, { recursive: true });
    for (const name of Object.keys(sources)) {
      const target = file(cache, name);
      const { stdout: bytes } = await runFile(
        "curl",
        [
          "--fail",
          "--silent",
          "--show-error",
          "--location",
          "--proto",
          "=https",
          "--max-time",
          "18",
          "https://raw.githubusercontent.com/" +
            source.repo +
            "/" +
            source.ref +
            "/" +
            name,
        ],
        { maxBuffer: 4_000_000, encoding: "buffer" },
      );
      if (!bytes.length) throw Error("远程初始化文件为空：" + name);
      const tmp = target + "." + randomUUID();
      fs.writeFileSync(tmp, bytes, { flag: "wx" });
      fs.renameSync(tmp, target);
    }
    return cache;
  }
  const cache = file(data, "ans-" + revision);
  fs.mkdirSync(cache, { recursive: true });
  for (const [name, digest] of Object.entries(sources)) {
    const target = file(cache, name);
    if (fs.existsSync(target) && hash(fs.readFileSync(target)) === digest)
      continue;
    const { stdout: bytes } = await runFile(
      "curl",
      [
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--max-time",
        "18",
        "https://raw.githubusercontent.com/zljie/AI-Native-Scrum/" +
          revision +
          "/" +
          name,
      ],
      { maxBuffer: 2000000, encoding: "buffer" },
    );
    if (hash(bytes) !== digest) throw Error("官方初始化文件校验失败：" + name);
    const tmp = target + "." + randomUUID();
    fs.writeFileSync(tmp, bytes, { flag: "wx" });
    fs.renameSync(tmp, target);
  }
  return cache;
}

function warmup(root) {
  const run = (name, ...args) =>
    execFileSync(
      "python3",
      ["-B", plain(root, ".ai/tools/" + name + ".py"), ...args],
      {
        cwd: root,
        timeout: 30000,
        encoding: "utf8",
        maxBuffer: 8_000_000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  const report = JSON.parse(run("check_framework", "--json"));
  if (report.summary.errors || report.summary.warnings) {
    const issues = report.findings.filter((f) =>
      ["ERROR", "WARN"].includes(f.severity),
    );
    throw Error(
      (report.summary.errors ? "NOT_READY" : "READY_WITH_WARNINGS") +
        " · " +
        issues
          .slice(0, 6)
          .map((f) => f.code + " " + f.location + " · " + f.message)
          .join("；"),
    );
  }
  {
    run("check_requirements");
    run("check_workflow");
    run("check_acceptance");
    run("evidence", "verify");
    run("harness_observe", "status");
    run("harness_observe", "report");
    run("agent_collaboration", "--help");
  }
  const graph = disk(root).graph();
  if (
    graph?.schema !== "work-graph/v1" ||
    graph.human_acceptance_inferred !== false
  )
    throw Error("NOT_READY · Work Graph 读取失败");
}

export async function enterProject(ctx, project, args) {
  const info = inspect(project, args.root);
  if (info.ready) return info;
  if (
    args.confirm !== true ||
    args.projectType !== "Code" ||
    !["Monorepo", "Single Repo"].includes(args.repository)
  )
    throw Error("请先确认软件工程项目、仓库类型和 ANS 工作流。");
  const root = info.root;
  const pending = file(ctx.dataDir, "init-" + hash(root) + ".pending");
  fs.mkdirSync(ctx.dataDir, { recursive: true });
  const fresh = !info.framework || fs.existsSync(pending);
  if (fresh) {
    const kit = await downloadKit(ctx.dataDir);
    const paths = JSON.parse(
      fs.readFileSync(file(ctx.extensionDir, "assets/ans-paths.json"), "utf8"),
    );
    for (const rel of paths) plain(root, rel);
    // The upstream script preserves nonempty files. Never run a project-supplied installer.
    if (
      fs.existsSync(pending) &&
      fs.readFileSync(pending, "utf8") !== project.id
    )
      throw Error("此目录有另一个 Project 未完成的初始化。");
    fs.writeFileSync(pending, project.id);
    for (const name of Object.keys(sources)) {
      const dest = file(root, name);
      if (!fs.existsSync(dest))
        fs.copyFileSync(file(kit, name), dest, fs.constants.COPYFILE_EXCL);
      else if (!fs.statSync(dest).size)
        fs.writeFileSync(dest, fs.readFileSync(file(kit, name)));
    }
    await new Promise((resolve, reject) => {
      const child = spawn("bash", [file(kit, "initdir.sh")], {
        cwd: root,
        timeout: 60000,
        stdio: ["ignore", "ignore", "pipe"],
      });
      let detail = "";
      child.stderr.on(
        "data",
        (chunk) => (detail = (detail + chunk).slice(-500)),
      );
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0 ? resolve() : reject(Error("ANS 初始化未完成：" + detail)),
      );
    });
    const agents = rules(root);
    const routes = paths.filter(
      (r) => /^\.ai\/skills\/[^/]+\/SKILL\.md$/.test(r) && !agents.includes(r),
    );
    if (routes.length)
      fs.appendFileSync(
        plain(root, "AGENTS.md"),
        "\n\n## ANS 技能入口\n\n" +
          routes.map((r) => "- " + r).join("\n") +
          "\n",
      );
    for (const rel of paths)
      if (!fs.existsSync(plain(root, rel)))
        throw Error("NOT_READY · 初始化缺少 " + rel);
  }
  if (fresh) warmup(root);
  else if (disk(root).graph()?.schema !== "work-graph/v1")
    throw Error("已有项目的 Work Graph 不兼容。");
  const marker = {
    id: project.id,
    name: project.name,
    type: "Code",
    repository: args.repository,
    workflow: "AI-Native-Scrum",
  };
  const addition =
    "\n\n## ANS 项目配置\n\n```json ans-project\n" +
    JSON.stringify(marker, null, 2) +
    "\n```\n";
  if (!binding(root).id) fs.appendFileSync(plain(root, "AGENTS.md"), addition);
  fs.rmSync(pending, { force: true });
  return { ...info, ready: true };
}
