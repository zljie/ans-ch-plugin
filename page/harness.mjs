import { el, btn, dialog, errorLine } from "../shared/ui.mjs";
import { renderSkillMatrix } from "./skill-matrix.mjs";
import { renderEvolutionPanel } from "./evolution-panel.mjs";

const HARNESS_OPTIONS = [
  "codex",
  "omp",
  "claude-code",
  "opencode",
  "antigravity",
  "qwen-code",
  "gemini",
  "kiro-cli",
];
const THINKING_OPTIONS = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"];

export async function openHarnessStudio(
  shell,
  invoke,
  { expectedRoot = "", onChanged = () => {}, initialTab = "roles" } = {},
) {
  const { d, content } = dialog(shell, "驾驭资产 · ANS & CodexHost", true);
  d.classList.add("harness-studio-dialog");
  let tab = initialTab;
  let scope = "auto";
  let data = null;
  let skillsData = null;
  let includeGlobalSkills = false;
  let mcpData = null;
  let evolutionData = null;
  let mcpSnippetTab = "codex";
  let groupInfo = { cliSupported: false, rooms: [], cliNotice: "" };
  let selectedSkillPath = "";
  let selectedPromptId = "";
  let selectedSignals = new Set(["business_rule"]);
  const pendingBindings = new Map();
  let lastBoundProject = "";
  const feedback = el("p", { role: "status", class: "round-feedback" });
  const stage = el("div", { class: "harness-stage" });

  async function load(nextScope = scope) {
    scope = nextScope;
    feedback.replaceChildren(el("span", { class: "muted" }, "正在读取 ANS 驾驭资产、Skill 矩阵与 CodexHost 角色…"));
    try {
      const [inspected, groups, skills, mcp, evo] = await Promise.all([
        invoke("harnessInspect", { scope }),
        invoke("groupList", {}).catch(() => ({
          cliSupported: false,
          rooms: [],
          cliNotice: "",
        })),
        invoke("skillsOverview", { scope, includeGlobal: includeGlobalSkills }).catch(() => null),
        invoke("mcpStatus", {}).catch(() => null),
        invoke("evolutionOverview", expectedRoot ? { projectDir: expectedRoot } : {}).catch(() => null),
      ]);
      if (!d.open) return;
      if (inspected.projectRoot !== lastBoundProject) {
        pendingBindings.clear();
        lastBoundProject = inspected.projectRoot || "";
      }
      data = inspected;
      scope = inspected.scope;
      groupInfo = groups || { cliSupported: false, rooms: [] };
      skillsData = skills;
      mcpData = mcp;
      evolutionData = evo;
      if (!data.skills.some((s) => s.path === selectedSkillPath))
        selectedSkillPath = data.skills[0]?.path || "";
      if (!data.prompts.some((p) => p.id === selectedPromptId))
        selectedPromptId = data.prompts[0]?.id || "";
      feedback.replaceChildren();
      render();
    } catch (e) {
      if (d.open)
        feedback.replaceChildren(
          errorLine(e),
          btn("重试读取", () => load(scope)),
        );
    }
  }

  function openImportDialog(role) {
    const isDirector = role.id === "director";
    const isTriage = role.id === "triage";
    const isControl = isDirector || isTriage;
    const { d: imp, content: body } = dialog(
      shell,
      "导入到 CodexHost Role · " + role.label,
    );
    const slugInput = el("input", {
      value: role.binding?.hostRole || role.defaultSlug || "",
      required: true,
      maxlength: 64,
    });
    const nameInput = el("input", {
      value: "ANS " + role.label,
      required: true,
      maxlength: 80,
    });
    const descInput = el("input", {
      value: role.description || "",
      maxlength: 300,
    });
    const modeSelect = el(
      "select",
      { "aria-label": "正文组装模式" },
      el("option", { value: "reference", selected: true }, "薄引用模式（推荐：保持与 ANS 项目独立演进）"),
      el("option", { value: "inline" }, "内联快照模式（打包 Skill 正文，可脱离 ANS 项目复用）"),
    );
    const avatarSelect = el(
      "select",
      { "aria-label": "水獭头像" },
      (data.avatars || []).map((id) =>
        el(
          "option",
          {
            value: "builtin:" + id,
            selected: "builtin:" + id === role.defaultAvatar,
          },
          "builtin:" + id,
        ),
      ),
    );
    const colorSelect = el(
      "select",
      { "aria-label": "主题色" },
      (data.accentColors || []).map((c) =>
        el("option", { value: c, selected: c === role.defaultAccentColor }, c),
      ),
    );
    const knownHarnesses = [
      ...new Set([
        ...HARNESS_OPTIONS,
        ...(data.hostRoles || []).map((hr) => hr.harnessId).filter(Boolean),
      ]),
    ];
    const defaultHarness = isTriage ? "omp" : "codex";
    const harnessSelect = el(
      "select",
      { "aria-label": "执行 Harness" },
      knownHarnesses.map((h) =>
        el("option", { value: h, selected: h === defaultHarness }, h),
      ),
    );
    const modelInput = el("input", {
      placeholder: isTriage
        ? "例如 ollama/qwen3.5:9b（本地决策模型）或留空使用默认"
        : "留空使用 Harness 默认模型（例如 gpt-6.2-sol）",
      maxlength: 120,
    });
    const thinkingSelect = el(
      "select",
      { "aria-label": "推理档位" },
      THINKING_OPTIONS.map((t) =>
        el("option", { value: t }, t || "默认（不指定）"),
      ),
    );
    const includeSdd = el("input", { type: "checkbox", checked: true });
    const overwriteBox = el("input", { type: "checkbox" });
    const preserveRuntime = el("input", { type: "checkbox", checked: true });
    const bindProject = el("input", {
      type: "checkbox",
      checked: !!data.projectWriteable,
      disabled: !data.projectWriteable,
    });

    const defaultSkills = new Set(isControl ? [] : role.skillRefs || []);
    const skillChecks = (data.skills || []).map((sk) => {
      const cb = el("input", {
        type: "checkbox",
        checked: defaultSkills.has(sk.path),
      });
      return { path: sk.path, cb, label: sk.name + " (" + sk.path + ")" };
    });

    const previewArea = el("div", { class: "harness-preview" });
    const impNote = el("p", { role: "status" });
    let lastPreview = null;

    const collectParams = () => ({
      scope,
      roleId: role.id,
      slug: slugInput.value.trim(),
      name: nameInput.value.trim(),
      description: descInput.value.trim(),
      contentMode: modeSelect.value,
      avatar: avatarSelect.value,
      accentColor: colorSelect.value,
      harnessId: harnessSelect.value,
      model: modelInput.value.trim(),
      thinkingOptionId: thinkingSelect.value,
      includeSdd: includeSdd.checked,
      skillPaths: skillChecks.filter((x) => x.cb.checked).map((x) => x.path),
      overwrite: overwriteBox.checked,
      preserveRuntime: preserveRuntime.checked,
      bindToProject: bindProject.checked,
    });

    const confirmBtn = btn(
      "确认写入 CodexHost Role",
      async () => {
        confirmBtn.disabled = true;
        impNote.replaceChildren(el("span", { class: "muted" }, "正在写入角色文件…"));
        try {
          const res = await invoke("harnessImportRole", collectParams());
          impNote.replaceChildren(
            el("p", { class: "ok-line" }, "导入成功：" + res.filePath),
            el("p", { class: "muted" }, res.note),
          );
          overwriteBox.checked = true;
          await load(scope);
          await refreshPreview(true);
          await onChanged();
        } catch (e) {
          impNote.replaceChildren(errorLine(e));
        } finally {
          confirmBtn.disabled = false;
        }
      },
      "primary",
    );

    async function refreshPreview(keepNote = false) {
      if (!keepNote) impNote.replaceChildren();
      previewArea.replaceChildren(el("p", { class: "muted" }, "正在生成预览…"));
      try {
        lastPreview = await invoke("harnessPreviewRole", collectParams());
        const nodes = [
          el("p", { class: "muted" }, "目标文件：", el("code", {}, lastPreview.filePath)),
        ];
        if (lastPreview.exists) {
          const existingFull = (data.hostRoles || []).find(
            (hr) => hr.slug === lastPreview.slug,
          );
          const badAvatar = existingFull && existingFull.avatarCompatible === false;
          if (badAvatar) overwriteBox.checked = true;
          nodes.push(
            el(
              "div",
              { class: "round-box" },
              el(
                "strong",
                {},
                badAvatar
                  ? "检测到已有角色使用了不兼容的旧头像（" +
                    existingFull.avatar +
                    "），覆盖写入将自动修复为 " +
                    lastPreview.metadata.avatar +
                    "（原引擎：" +
                    lastPreview.existing.harnessId +
                    (lastPreview.existing.model ? " / " + lastPreview.existing.model : "") +
                    "）"
                  : "检测到同名 CodexHost Role（" +
                    lastPreview.existing.harnessId +
                    (lastPreview.existing.model ? " / " + lastPreview.existing.model : "") +
                    "）",
              ),
              lastPreview.diff &&
                el(
                  "p",
                  { class: "muted" },
                  lastPreview.diff.changed
                    ? "变化：+" +
                        lastPreview.diff.addedCount +
                        " 行 / -" +
                        lastPreview.diff.removedCount +
                        " 行"
                    : "内容与现有角色一致。",
                ),
              el("label", { class: "pick" }, overwriteBox, "确认覆盖已有角色文件"),
              el(
                "label",
                { class: "pick" },
                preserveRuntime,
                "覆盖时保留该角色原有的 Harness / Model / Thinking 配置",
              ),
            ),
          );
        }
        nodes.push(
          el(
            "details",
            { class: "file", open: true },
            el("summary", {}, "生成的角色文件预览（" + lastPreview.slug + ".md）"),
            el("pre", {}, lastPreview.markdown),
          ),
        );
        previewArea.replaceChildren(...nodes);
      } catch (e) {
        previewArea.replaceChildren(errorLine(e));
      }
    }

    const previewBtn = btn("刷新预览", refreshPreview);
    for (const ctrl of [
      slugInput,
      nameInput,
      descInput,
      modelInput,
      modeSelect,
      avatarSelect,
      colorSelect,
      harnessSelect,
      thinkingSelect,
      includeSdd,
      preserveRuntime,
      ...skillChecks.map((x) => x.cb),
    ]) {
      ctrl.addEventListener("change", () => void refreshPreview());
    }

    body.append(
      el(
        "div",
        { class: "pair" },
        el("label", {}, "Role Slug（文件名）", slugInput),
        el("label", {}, "显示名称", nameInput),
      ),
      el("label", { class: "project-field" }, "简介", descInput),
      el("label", { class: "project-field" }, "指令组装模式", modeSelect),
      el(
        "div",
        { class: "pair" },
        el("label", {}, "头像", avatarSelect),
        el("label", {}, "主题色", colorSelect),
      ),
      el(
        "div",
        { class: "pair" },
        el("label", {}, "执行 Harness", harnessSelect),
        el("label", {}, "推理档位", thinkingSelect),
      ),
      el("label", { class: "project-field" }, "Model（可选）", modelInput),
      el("label", { class: "pick" }, includeSdd, "附带本岗位相关的 SDD 门禁摘要"),
      data.projectWriteable &&
        el("label", { class: "pick" }, bindProject, "导入后自动绑定到当前项目的 " + role.id),
      skillChecks.length > 0 &&
        el(
          "details",
          { class: "round-box" },
          el(
            "summary",
            {},
            "勾选附带的 ANS Skills（默认已选中本岗位关联项 · " +
              skillChecks.filter((x) => x.cb.checked).length +
              "/" +
              skillChecks.length +
              "）",
          ),
          el(
            "div",
            { class: "harness-check-grid" },
            skillChecks.map((x) =>
              el("label", { class: "pick" }, x.cb, el("span", {}, x.label)),
            ),
          ),
        ),
      el("div", { class: "round-actions" }, previewBtn, confirmBtn),
      impNote,
      previewArea,
    );
    void refreshPreview();
    return imp;
  }

  function renderSourceTab() {
    const src = data.source;
    const modeSelect = el(
      "select",
      { "aria-label": "ANS 仓库源类型" },
      el("option", { value: "builtin", selected: src.mode === "builtin" }, "内置稳定版（固定 SHA-256）"),
      el("option", { value: "local", selected: src.mode === "local" }, "本地 AI-Native-Scrum 仓库（推荐开发使用）"),
      el("option", { value: "remote", selected: src.mode === "remote" }, "远程 GitHub 仓库分支/Tag"),
    );
    const localInput = el("input", {
      value: src.localPath || "",
      placeholder: "/Users/.../code/AI-Native-Scrum",
    });
    const repoInput = el("input", {
      value: src.repo || "zljie/AI-Native-Scrum",
      placeholder: "owner/repo",
    });
    const refInput = el("input", {
      value: src.ref || "main",
      placeholder: "main / v1.5.0 / commit SHA",
    });
    const localField = el("label", { class: "project-field" }, "本地 AI-Native-Scrum 绝对路径", localInput);
    const remoteFields = el(
      "div",
      { class: "pair" },
      el("label", {}, "GitHub 仓库", repoInput),
      el("label", {}, "分支 / Tag / Commit", refInput),
    );
    function syncVisibility() {
      localField.hidden = modeSelect.value !== "local";
      remoteFields.hidden = modeSelect.value !== "remote";
    }
    modeSelect.onchange = syncVisibility;
    syncVisibility();

    const saveSourceBtn = btn(
      "保存并加载 ANS 仓库源",
      async () => {
        saveSourceBtn.disabled = true;
        feedback.replaceChildren();
        try {
          await invoke("harnessSaveSource", {
            mode: modeSelect.value,
            localPath: localInput.value.trim(),
            repo: repoInput.value.trim(),
            ref: refInput.value.trim(),
          });
          await load(modeSelect.value === "local" ? "source" : "auto");
          await onChanged();
          feedback.replaceChildren(el("span", { class: "ok-line" }, "ANS 仓库源已更新。"));
        } catch (e) {
          feedback.replaceChildren(errorLine(e));
        } finally {
          saveSourceBtn.disabled = false;
        }
      },
      "primary",
    );

    const sourceCard = el(
      "section",
      { class: "round-box" },
      el("h3", {}, "AI-Native-Scrum 仓库源（独立演进 L1）"),
      el(
        "p",
        { class: "muted" },
        "接入新项目或可视化驾驭资产时将从此源加载 initdir.sh、角色、Skill 与 SDD 规范，无需修改插件代码。",
      ),
      src.mode === "local" &&
        src.valid &&
        el(
          "p",
          { class: "chips" },
          el("span", { class: "pill" }, "本地源已连接"),
          src.git &&
            el(
              "span",
              { class: "pill" },
              src.git.branch + " @ " + src.git.head + (src.git.dirty ? " (dirty)" : ""),
            ),
        ),
      !src.valid && src.error && errorLine(src.error),
      el("label", { class: "project-field" }, "加载方式", modeSelect),
      localField,
      remoteFields,
      el("div", { class: "round-actions" }, saveSourceBtn),
    );

    const gc = data.bindings?.groupChat || {};
    const dispatchModeSelect = el(
      "select",
      { "aria-label": "默认团队唤醒策略", disabled: !data.projectWriteable },
      el(
        "option",
        { value: "triage", selected: (data.bindings?.teamDispatchMode || "triage") === "triage" },
        "主管按需唤醒（推荐：只叫必要岗位，总结/文档类直出方案）",
      ),
      el(
        "option",
        { value: "all", selected: data.bindings?.teamDispatchMode === "all" },
        "全员参与（每次唤醒全部已启用岗位）",
      ),
    );
    const roomSelect = el(
      "select",
      { "aria-label": "默认迭代群聊", disabled: !data.projectWriteable },
      el("option", { value: "" }, "不默认绑定（新迭代使用经典主会话）"),
      (groupInfo.rooms || []).map((room) =>
        el(
          "option",
          { value: room.roomId, selected: room.roomId === gc.defaultRoomId },
          room.title +
            " · " +
            room.members.length +
            " 成员（" +
            room.roomId.slice(0, 8) +
            "）",
        ),
      ),
    );
    const autoNotice = el("input", {
      type: "checkbox",
      checked: gc.autoNotice !== false,
      disabled: !data.projectWriteable,
    });
    const autoRebind = el("input", {
      type: "checkbox",
      checked: gc.autoRebind !== false,
      disabled: !data.projectWriteable,
    });
    const saveGroupBtn = btn(
      "保存项目群聊默认设置",
      async () => {
        saveGroupBtn.disabled = true;
        feedback.replaceChildren();
        try {
          await invoke("harnessSaveBindings", {
            expectedRoot: data.projectRoot || expectedRoot,
            teamDispatchMode: dispatchModeSelect.value,
            groupChat: {
              defaultRoomId: roomSelect.value,
              autoNotice: autoNotice.checked,
              autoRebind: autoRebind.checked,
            },
          });
          await load(scope);
          await onChanged();
          feedback.replaceChildren(el("span", { class: "ok-line" }, "项目群聊默认配置已写入 .ai/runtime-bindings.json。"));
        } catch (e) {
          feedback.replaceChildren(errorLine(e));
        } finally {
          saveGroupBtn.disabled = false;
        }
      },
      "primary",
    );
    saveGroupBtn.disabled = !data.projectWriteable;

    const syncMemBtn =
      gc.defaultRoomId && mcpData?.bridge?.available
        ? btn("一键同步 ANS 群规到共享记忆", async () => {
            syncMemBtn.disabled = true;
            try {
              const res = await invoke("groupSyncMemory", {
                roomId: gc.defaultRoomId,
                projectDir: data.projectRoot || expectedRoot,
              });
              feedback.replaceChildren(
                el(
                  "span",
                  { class: "ok-line" },
                  res?.updated
                    ? `已幂等同步 ANS 群规到共享记忆（v${res.memoryVersion}，${res.bytes}/${res.maxBytes} B）。`
                    : "群共享记忆中的 ANS 群规已是最新。",
                ),
              );
            } catch (e) {
              feedback.replaceChildren(errorLine(e));
            } finally {
              syncMemBtn.disabled = false;
            }
          })
        : null;

    const groupCard = el(
      "section",
      { class: "round-box" },
      el("h3", {}, "迭代群聊联动配置（连接 L3 CodexHost Group Chat）"),
      el(
        "p",
        { class: "chips" },
        el(
          "span",
          { class: "pill" },
          groupInfo.cliSupported ? "CLI 群聊已就绪" : "本地只读发现模式",
        ),
        mcpData?.bridge?.available && el("span", { class: "pill ok-line" }, "外部 HTTP 桥已在线"),
        el("span", { class: "pill" }, "已发现 " + (groupInfo.rooms?.length || 0) + " 个群聊"),
        el("span", { class: "pill" }, "CodexHost Role：" + (data.hostRoles?.length || 0) + " 个"),
      ),
      groupInfo.cliNotice && el("p", { class: "muted" }, groupInfo.cliNotice),
      el("label", { class: "project-field" }, "团队默认唤醒策略", dispatchModeSelect),
      el("label", { class: "project-field" }, "新迭代默认绑定的群聊", roomSelect),
      el("label", { class: "pick" }, autoNotice, "阶段里程碑自动发静默系统战报（去 @ · group post --notice，0 Token）"),
      el("label", { class: "pick" }, autoRebind, "岗位派工后自动无损换绑群席位（group member rebind）"),
      !data.projectWriteable &&
        el("p", { class: "muted" }, "连接可写 ANS 项目后可保存项目级默认绑定。"),
      el("div", { class: "round-actions" }, saveGroupBtn, syncMemBtn),
    );

    const mcp = mcpData?.mcp || { running: false, port: 39742, url: null, error: null };
    const mcpPort = mcp.port || mcpData?.settings?.mcpPort || 39742;
    const mcpUrl = mcp.url || `http://127.0.0.1:${mcpPort}/mcp`;
    const snippets = {
      codex: `[mcp_servers.ans-sprint]\nurl = "${mcpUrl}"`,
      claude: `claude mcp add --transport http ans-sprint "${mcpUrl}"`,
      json: JSON.stringify({ mcpServers: { "ans-sprint": { url: mcpUrl } } }, null, 2),
      stdio: JSON.stringify(
        {
          mcpServers: {
            "ans-sprint": {
              command: "node",
              args: [mcpData?.stdioBridgePath || "~/.codexhost/host-extension-data/ans-sprint/mcp-stdio-bridge.mjs"],
            },
          },
        },
        null,
        2,
      ),
    };
    const portInput = el("input", { type: "number", min: 1024, max: 65535, value: String(mcpPort), style: "width:96px" });
    const mcpCard = el(
      "section",
      { class: "round-box" },
      el("h3", {}, "本地只读优先 ANS MCP 服务（Streamable HTTP + SSE + Stdio）"),
      el(
        "p",
        { class: "chips" },
        el("span", { class: mcp.running ? "pill ok-line" : "pill" }, mcp.running ? `在线 · 127.0.0.1:${mcp.port}` : mcp.error ? `异常 · ${mcp.error}` : "未启动"),
        el("span", { class: "pill" }, `${(mcpData?.tools || []).length || 7} 个只读优先工具`),
      ),
      el(
        "div",
        { class: "round-actions" },
        el("label", { class: "chips" }, "端口", portInput),
        btn("应用并重启 MCP", async () => {
          const nextPort = Number.parseInt(portInput.value, 10);
          if (!Number.isInteger(nextPort) || nextPort < 1024 || nextPort > 65535) return;
          try {
            const res = await invoke("mcpApplySettings", { mcpEnabled: true, mcpPort: nextPort });
            mcpData = { ...(mcpData || {}), ...res };
            feedback.replaceChildren(el("span", { class: "ok-line" }, `MCP 已在端口 ${nextPort} 重启。`));
            render();
          } catch (e) {
            feedback.replaceChildren(errorLine(e));
          }
        }),
        btn("复制接入配置", async () => {
          await navigator.clipboard?.writeText(snippets[mcpSnippetTab]).catch(() => {});
          feedback.replaceChildren(el("span", { class: "ok-line" }, "已复制 MCP 配置。"));
        }),
      ),
      el(
        "div",
        { class: "chips" },
        [
          ["codex", "Codex TOML"],
          ["claude", "Claude CLI"],
          ["json", "MCP JSON"],
          ["stdio", "Stdio 桥接"],
        ].map(([id, label]) =>
          btn(label, () => { mcpSnippetTab = id; render(); }, mcpSnippetTab === id ? "selected" : ""),
        ),
      ),
      el("pre", { class: "harness-doc" }, snippets[mcpSnippetTab]),
    );

    return el("div", { class: "harness-stack" }, sourceCard, groupCard, mcpCard);
  }

  function renderRolesTab() {
    const allRoles = [
      ...(data.orchestrator ? [data.orchestrator] : []),
      ...(data.triageRole ? [data.triageRole] : []),
      ...(data.roles || []),
    ];
    if (!allRoles.length) {
      return el(
        "section",
        { class: "round-box" },
        el("p", { class: "muted" }, "暂无可展示的 ANS 角色。请先接入一个 ANS 项目，或在「仓库源与群聊」中加载本地 AI-Native-Scrum 仓库。"),
      );
    }
    const hostRoles = data.hostRoles || [];
    const editors = [];
    const cards = allRoles.map((role) => {
      const isDirector = role.id === "director";
      const isTriage = role.id === "triage";
      const isControl = isDirector || isTriage;
      const draft = pendingBindings.get(role.id);
      const currentHostRole =
        draft !== undefined ? draft.hostRole : role.binding?.hostRole || "";
      const currentSeat =
        draft !== undefined
          ? draft.seat
          : data.bindings?.groupChat?.seatMap?.[role.id] || "";
      const currentWorktree =
        draft !== undefined ? draft.worktree : role.binding?.worktree === true;
      const roleSelect = el(
        "select",
        { "aria-label": role.label + " 绑定的 CodexHost Role", disabled: !data.projectWriteable },
        el(
          "option",
          { value: "" },
          isTriage ? "跟随迭代导演（未单独绑定时自动回退）" : "默认（--harness codex）",
        ),
        hostRoles.map((hr) =>
          el(
            "option",
            {
              value: hr.slug,
              selected: currentHostRole === hr.slug,
            },
            hr.name +
              " (" +
              hr.slug +
              " · " +
              hr.harnessId +
              (hr.model ? "/" + hr.model : "") +
              ")",
          ),
        ),
      );
      roleSelect.value = currentHostRole;
      const seatInput = el("input", {
        value: currentSeat,
        placeholder: role.defaultSeat || role.id,
        disabled: !data.projectWriteable,
      });
      const wtCheck = el("input", {
        type: "checkbox",
        checked: currentWorktree,
        disabled: !data.projectWriteable || isControl,
      });
      const recordDraft = () => {
        pendingBindings.set(role.id, {
          hostRole: roleSelect.value,
          seat: seatInput.value.trim(),
          worktree: wtCheck.checked,
        });
      };
      roleSelect.onchange = recordDraft;
      seatInput.oninput = recordDraft;
      wtCheck.onchange = recordDraft;
      editors.push({ role, isDirector, isTriage, isControl, roleSelect, seatInput, wtCheck });
      const saveBtn = btn("保存绑定", async () => {
        saveBtn.disabled = true;
        feedback.replaceChildren();
        try {
          const payload = {
            expectedRoot: data.projectRoot || expectedRoot,
            ...(isDirector
              ? { director: { hostRole: roleSelect.value } }
              : isTriage
                ? { triage: { hostRole: roleSelect.value } }
                : {
                    roleBindings: {
                      [role.id]: {
                        hostRole: roleSelect.value,
                        worktree: wtCheck.checked,
                      },
                    },
                  }),
            groupChat: {
              seatMap: { [role.id]: seatInput.value.trim() },
            },
          };
          await invoke("harnessSaveBindings", payload);
          pendingBindings.delete(role.id);
          await load(scope);
          await onChanged();
          feedback.replaceChildren(
            el("span", { class: "ok-line" }, "已更新 " + role.label + " 的运行时绑定。"),
          );
        } catch (e) {
          feedback.replaceChildren(errorLine(e));
        } finally {
          saveBtn.disabled = false;
        }
      });
      saveBtn.disabled = !data.projectWriteable;

      const matchedHost = hostRoles.find(
        (hr) => hr.slug === (role.binding?.hostRole || role.defaultSlug),
      );
      return el(
        "article",
        { class: "round-box harness-role-card", "data-ans-role": role.id },
        el(
          "div",
          { class: "round-heading" },
          el("strong", {}, role.label),
          el("code", {}, role.id),
          role.stage && el("span", { class: "pill" }, role.stage),
          !isControl &&
            el("span", { class: "pill" }, role.enabled ? "已启用" : "未启用"),
          role.binding?.hostRole &&
            el("span", { class: "pill" }, "Role: " + role.binding.hostRole),
          isTriage &&
            !role.binding?.hostRole &&
            el("span", { class: "pill" }, "回退迭代导演"),
          matchedHost &&
            matchedHost.avatarCompatible === false &&
            el("span", { class: "pill error" }, "头像不兼容 0.33.0 · 需重新导入覆盖"),
          role.binding?.worktree && el("span", { class: "pill" }, "Worktree"),
        ),
        role.description && el("p", {}, role.description),
        (role.capabilities?.length > 0 || role.gates?.length > 0) &&
          el(
            "div",
            { class: "chips" },
            ...(role.capabilities || []).map((c) => el("span", { class: "pill" }, c)),
            ...(role.gates || []).map((g) => el("span", { class: "pill" }, "Gate: " + g)),
          ),
        role.cannot?.length > 0 &&
          el("p", { class: "muted" }, "红线禁止：" + role.cannot.join("、")),
        role.skillRefs?.length > 0 &&
          el("p", { class: "muted" }, "关联 Skills：" + role.skillRefs.join("、")),
        data.projectWriteable &&
          el(
            "div",
            { class: "harness-bind-row" },
            el("label", {}, "CodexHost Role", roleSelect),
            el("label", {}, "群聊席位 (@handle)", seatInput),
            !isControl && el("label", { class: "pick" }, wtCheck, "构建使用 Worktree"),
            saveBtn,
          ),
        el(
          "div",
          { class: "round-actions" },
          btn("导入到 CodexHost Role", () => openImportDialog(role), "primary"),
        ),
        (role.contractContent || role.profileContent) &&
          el(
            "details",
            { class: "file" },
            el("summary", {}, "查看原始契约与 Profile 配置"),
            role.contractContent &&
              el("div", {}, el("h4", {}, role.contractRef || "schema/agent-roles.yaml"), el("pre", {}, role.contractContent)),
            role.profileContent &&
              el("div", {}, el("h4", {}, role.profileRef), el("pre", {}, role.profileContent)),
          ),
      );
    });
    const saveAllBtn = btn(
      "一键保存全部绑定",
      async () => {
        saveAllBtn.disabled = true;
        feedback.replaceChildren();
        try {
          const roleBindings = {};
          const seatMap = {};
          let director;
          let triage;
          for (const ed of editors) {
            seatMap[ed.role.id] = ed.seatInput.value.trim();
            if (ed.isDirector) {
              director = { hostRole: ed.roleSelect.value };
            } else if (ed.isTriage) {
              triage = { hostRole: ed.roleSelect.value };
            } else {
              roleBindings[ed.role.id] = {
                hostRole: ed.roleSelect.value,
                worktree: ed.wtCheck.checked,
              };
            }
          }
          await invoke("harnessSaveBindings", {
            expectedRoot: data.projectRoot || expectedRoot,
            roleBindings,
            ...(director !== undefined ? { director } : {}),
            ...(triage !== undefined ? { triage } : {}),
            groupChat: { seatMap },
          });
          pendingBindings.clear();
          await load(scope);
          await onChanged();
          feedback.replaceChildren(
            el("span", { class: "ok-line" }, "已批量保存全部角色绑定到 .ai/runtime-bindings.json。"),
          );
        } catch (e) {
          feedback.replaceChildren(errorLine(e));
        } finally {
          saveAllBtn.disabled = false;
        }
      },
      "primary",
    );
    const autoMatchBtn = btn("自动匹配已导入 ANS 角色", () => {
      let matchedCount = 0;
      for (const ed of editors) {
        const hit = hostRoles.find(
          (hr) => hr.slug === ed.role.defaultSlug && hr.avatarCompatible !== false,
        );
        if (hit) {
          ed.roleSelect.value = hit.slug;
          pendingBindings.set(ed.role.id, {
            hostRole: hit.slug,
            seat: ed.seatInput.value.trim(),
            worktree: ed.wtCheck.checked,
          });
          matchedCount++;
        }
      }
      feedback.replaceChildren(
        el(
          "span",
          { class: matchedCount ? "ok-line" : "muted" },
          matchedCount
            ? "已为 " + matchedCount + " 个岗位匹配对应的 CodexHost Role，请点「一键保存全部绑定」生效。"
            : "尚未发现可自动匹配的兼容 ans-* 角色，请先在下方导入。",
        ),
      );
    });
    const bulkBar = data.projectWriteable
      ? el("div", { class: "round-actions" }, saveAllBtn, autoMatchBtn)
      : null;
    return el("div", { class: "harness-stack" }, bulkBar, cards);
  }

  function renderSkillsTab() {
    if (skillsData) {
      return renderSkillMatrix({
        shell,
        data: skillsData,
        initialIncludeGlobal: includeGlobalSkills,
        onReload: async ({ includeGlobal }) => {
          includeGlobalSkills = !!includeGlobal;
          skillsData = await invoke("skillsOverview", {
            scope,
            includeGlobal: includeGlobalSkills,
          }).catch(() => skillsData);
          render();
        },
      });
    }
    if (!data.skills?.length) {
      return el("section", { class: "round-box" }, el("p", { class: "muted" }, "当前范围没有找到 .ai/skills/*/SKILL.md。"));
    }
    const active =
      data.skills.find((s) => s.path === selectedSkillPath) || data.skills[0];
    return el(
      "div",
      { class: "harness-split" },
      el(
        "div",
        { class: "harness-list" },
        data.skills.map((sk) =>
          btn(
            sk.name + " · " + sk.lines + " 行",
            () => {
              selectedSkillPath = sk.path;
              render();
            },
            sk.path === active.path ? "row selected" : "row",
          ),
        ),
      ),
      el(
        "section",
        { class: "round-box harness-detail" },
        el("h3", {}, active.name),
        el("code", {}, active.path),
        active.description && el("p", {}, active.description),
        el("pre", { class: "harness-doc" }, active.body),
      ),
    );
  }

  function renderPromptsTab() {
    if (!data.prompts?.length) {
      return el("section", { class: "round-box" }, el("p", { class: "muted" }, "暂无可预览的系统提示词或规则文档。"));
    }
    const active =
      data.prompts.find((p) => p.id === selectedPromptId) || data.prompts[0];
    return el(
      "div",
      { class: "harness-split" },
      el(
        "div",
        { class: "harness-list" },
        data.prompts.map((pr) =>
          btn(
            pr.title,
            () => {
              selectedPromptId = pr.id;
              render();
            },
            pr.id === active.id ? "row selected" : "row",
          ),
        ),
      ),
      el(
        "section",
        { class: "round-box harness-detail" },
        el("h3", {}, active.title),
        el("code", {}, active.path),
        el("pre", { class: "harness-doc" }, active.content),
      ),
    );
  }

  function renderSddTab() {
    const { devFlow, policy, docSummary } = data.sdd || {};
    const blocks = [];
    if (devFlow) {
      blocks.push(
        el(
          "section",
          { class: "round-box" },
          el("h3", {}, "SDD 阶段流水线与门禁（" + devFlow.name + (devFlow.version ? " v" + devFlow.version : "") + "）"),
          devFlow.mainLine?.length > 0 &&
            el("p", {}, el("b", {}, "主追踪链："), devFlow.mainLine.join(" → ")),
          devFlow.chain?.length > 0 &&
            el("p", { class: "muted" }, "完整证据链：" + devFlow.chain.join(" → ")),
          el(
            "div",
            { class: "harness-stage-grid" },
            devFlow.stages.map((st) =>
              el(
                "article",
                { class: "harness-stage-card" },
                el(
                  "div",
                  { class: "round-heading" },
                  el("strong", {}, st.id),
                  el("span", { class: "pill" }, st.owner),
                  st.gateId && el("span", { class: "pill" }, st.gateId),
                ),
                st.dependsOn?.length > 0 &&
                  el("p", { class: "muted" }, "前置：" + st.dependsOn.join("、")),
                st.checks?.length > 0 &&
                  el(
                    "ul",
                    {},
                    st.checks.map((c) => el("li", {}, c)),
                  ),
              ),
            ),
          ),
          devFlow.finalGate &&
            el(
              "p",
              {},
              el("b", {}, "最终门禁 " + devFlow.finalGate.id + "："),
              (devFlow.finalGate.require || []).join(" + ") +
                (devFlow.finalGate.humanApprovalRequired ? "（必须人工签收）" : ""),
            ),
          Object.keys(devFlow.policies || {}).length > 0 &&
            el(
              "details",
              { class: "file" },
              el("summary", {}, "SDD 治理红线（policies）"),
              el(
                "ul",
                {},
                Object.entries(devFlow.policies).map(([k, v]) =>
                  el("li", {}, el("code", {}, k), " = ", String(v)),
                ),
              ),
            ),
        ),
      );
    }
    if (policy) {
      const activeSteps = policy.steps.filter((st) =>
        (st.signals || []).some((sig) => selectedSignals.has(sig)),
      );
      blocks.push(
        el(
          "section",
          { class: "round-box" },
          el("h3", {}, "信号驱动激活策略（" + (policy.schema || "activation-policy") + "）"),
          el("p", { class: "muted" }, "勾选业务变更信号，预览按契约需要激活的协作步骤与前置依赖："),
          el(
            "div",
            { class: "chips" },
            policy.signals.map((sig) => {
              const on = selectedSignals.has(sig);
              return btn(
                sig,
                () => {
                  if (on) selectedSignals.delete(sig);
                  else selectedSignals.add(sig);
                  render();
                },
                on ? "selected" : "",
              );
            }),
          ),
          el(
            "ul",
            {},
            activeSteps.length
              ? activeSteps.map((st) =>
                  el(
                    "li",
                    {},
                    el("strong", {}, st.id),
                    " · 能力 ",
                    el("code", {}, st.capability),
                    " · 阶段 ",
                    st.phase,
                    st.depends_on?.length
                      ? "（依赖：" + st.depends_on.join("、") + "）"
                      : "（入口步骤）",
                  ),
                )
              : [el("li", { class: "muted" }, "请选择至少一个业务信号查看激活链路。")],
          ),
        ),
      );
    }
    if (docSummary) {
      blocks.push(
        el(
          "details",
          { class: "round-box file" },
          el("summary", {}, "Goal_Constrained_Dev_Flow_v1.md 摘要"),
          el("pre", { class: "harness-doc" }, docSummary),
        ),
      );
    }
    if (!blocks.length) {
      blocks.push(
        el(
          "section",
          { class: "round-box" },
          el("p", { class: "muted" }, "当前范围缺少 dev-flow.yaml 或 policy.json；请在「仓库源与群聊」中加载本地 AI-Native-Scrum 仓库以查看完整 SDD 规范。"),
        ),
      );
    }
    return el("div", { class: "harness-stack" }, blocks);
  }

  function render() {
    if (!data) return;
    const scopeBar = el(
      "div",
      { class: "round-heading" },
      el("span", { class: "muted" }, "资产视角："),
      data.availableScopes.includes("project") &&
        btn(
          "当前项目",
          () => load("project"),
          scope === "project" ? "selected" : "",
        ),
      data.availableScopes.includes("source") &&
        btn(
          "ANS 源仓库",
          () => load("source"),
          scope === "source" ? "selected" : "",
        ),
      btn("刷新", () => load(scope), "textbtn"),
    );
    const tabs = [
      [
        "roles",
        "角色与绑定 (" +
          ((data.roles?.length || 0) +
            (data.orchestrator ? 1 : 0) +
            (data.triageRole ? 1 : 0)) +
          ")",
      ],
      ["skills", "Skills (" + (data.skills?.length || 0) + ")"],
      ["evolution", "组织进化 (" + (evolutionData?.lessons?.length || 0) + ")"],
      ["prompts", "系统提示词 (" + (data.prompts?.length || 0) + ")"],
      ["sdd", "SDD 规范"],
      ["source", "仓库源与群聊"],
    ];
    const nav = el(
      "div",
      { class: "tabs harness-tabs", role: "tablist" },
      tabs.map(([id, label]) =>
        btn(
          label,
          () => {
            tab = id;
            render();
          },
          tab === id ? "on" : "",
        ),
      ),
    );
    const body =
      tab === "source"
        ? renderSourceTab()
        : tab === "roles"
          ? renderRolesTab()
          : tab === "skills"
            ? renderSkillsTab()
            : tab === "evolution"
              ? renderEvolutionPanel({
                  shell,
                  invoke,
                  projectDir: data.projectRoot || expectedRoot,
                  data: evolutionData,
                  onReload: () => load(scope),
                })
              : tab === "prompts"
                ? renderPromptsTab()
                : renderSddTab();
    stage.replaceChildren(scopeBar, nav, body);
  }

  content.append(feedback, stage);
  await load("auto");
  return d;
}
