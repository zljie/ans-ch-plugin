import { el, btn, dialog, errorLine } from "../shared/ui.mjs";
import { openHarnessStudio } from "./harness.mjs";
export async function chooseProject(shell, api, invoke, onEnter, onSample) {
  const { d, content } = dialog(shell, "选择 Codex 项目");
  let turn = 0;
  if (onSample)
    d.append(
      el(
        "footer",
        {},
        btn(
          "查看隔离样例",
          async () => {
            try {
              d.close();
              await onSample();
            } catch (e) {
              if (d.open) content.append(errorLine(e));
            }
          },
          "textbtn",
        ),
      ),
    );
  async function load() {
    content.replaceChildren(
      el("p", { role: "status" }, "正在读取本地 Codex 项目…"),
    );
    try {
      const projects = await invoke("projects");
      if (!d.open) return;
      if (!projects.length) {
        content.replaceChildren(
          el("h3", {}, "先创建一个软件项目"),
          el(
            "p",
            {},
            "到 Codex 的项目区新建 Project，添加本地代码目录，然后回到这里刷新。",
          ),
          btn("刷新项目列表", load),
        );
        return;
      }
      const input = el(
        "select",
        { "aria-label": "Codex 项目", required: true },
        el(
          "option",
          { value: "", selected: true, disabled: true },
          "请选择项目",
        ),
        projects.map((p) =>
          el(
            "option",
            { value: p.id, disabled: !p.roots.length },
            p.name + (!p.roots.length ? "（无可用本地目录）" : ""),
          ),
        ),
      );
      const details = el("div", { "aria-live": "polite" });
      content.replaceChildren(
        el("label", { class: "project-field" }, "本地 Codex Project", input),
        details,
      );
      if (projects.every((p) => !p.roots.length))
        details.append(
          el("p", {}, "请在 Codex 为软件项目添加一个本地代码目录。"),
          btn("刷新项目列表", load),
        );
      input.onchange = async () => {
        const n = ++turn,
          p = projects.find((x) => x.id === input.value);
        details.replaceChildren();
        try {
          const { bound, roots } = await invoke("inspectProject", { id: p.id });
          if (n !== turn || !d.open) return;
          const choice = el(
            "select",
            { "aria-label": "ANS 管理目录" },
            el(
              "option",
              { value: "", disabled: true, selected: true },
              "选择一个管理目录",
            ),
            roots.map((r) => el("option", { value: r }, r)),
          );
          const infoBox = el("div", {});
          if (roots.length > 1 && !bound)
            details.append(
              el(
                "label",
                { class: "project-field" },
                "此项目有多个根目录，本次选择将用于后续迭代。",
                choice,
              ),
            );
          details.append(infoBox);
          let inspection = 0;
          const show = async (root) => {
            const step = ++inspection;
            infoBox.replaceChildren();
            try {
              const info = await invoke("inspectProject", { id: p.id, root });
              if (n !== turn || step !== inspection || !d.open) return;
              const repo = el(
                "select",
                { "aria-label": "仓库类型" },
                ["Single Repo", "Monorepo"].map((t) =>
                  el("option", { value: t }, t),
                ),
              );
              repo.value = info.repository;
              const type = el(
                "select",
                { "aria-label": "项目类型", required: true },
                el("option", { value: "", disabled: true }, "请选择"),
                el("option", { value: "Code" }, "代码项目"),
                el("option", { value: "Docs" }, "文档项目"),
              );
              type.value = info.projectType;
              const form = el(
                "form",
                {},
                el(
                  "p",
                  { class: "muted" },
                  "Codex 项目编号 · ",
                  el("code", {}, p.id),
                ),
                el("p", {}, el("code", {}, root)),
              );
              if (info.ready)
                form.append(
                  el(
                    "p",
                    { class: "muted" },
                    "ANS 已就绪，进入后继续本项目的迭代。",
                  ),
                );
              if (!info.ready) {
                form.append(
                  el(
                    "div",
                    { class: "pair" },
                    el("label", {}, "项目类型", type),
                    el("label", {}, "仓库类型", repo),
                  ),
                  el(
                    "p",
                    { class: "muted" },
                    info.framework
                      ? "沿用这个目录中的 ANS 工作流。确认后将项目配置追加到 AGENTS.md。"
                      : "启用 AI-Native-Scrum。确认后将按当前 ANS 仓库源运行初始化脚本、校验工作流，并补齐 AGENTS.md 的项目配置与技能入口。",
                  ),
                );
                if (!info.framework)
                  form.append(
                    btn(
                      "配置 ANS 仓库源（本地 / 远程）",
                      () =>
                        openHarnessStudio(shell, invoke, {
                          initialTab: "source",
                        }),
                      "textbtn",
                    ),
                  );
              }
              const message = el("p", { role: "status" }),
                ok = el(
                  "button",
                  { type: "submit", class: "primary" },
                  info.ready
                    ? "进入项目"
                    : info.framework
                      ? "接入已有 ANS 项目"
                      : "启用 ANS 并初始化",
                );
              function update() {
                ok.disabled = !info.ready && type.value !== "Code";
                message.textContent =
                  type.value === "Docs"
                    ? "此工作台用于软件工程迭代。请选择代码项目，或在 Codex 新建一个。"
                    : "";
              }
              type.onchange = update;
              update();
              form.append(message, ok);
              infoBox.append(form);
              form.onsubmit = async (e) => {
                e.preventDefault();
                ok.disabled = true;
                type.disabled =
                  repo.disabled =
                  choice.disabled =
                  input.disabled =
                    true;
                message.textContent = info.ready
                  ? "正在打开看板…"
                  : "正在检查项目与 ANS 工作流…";
                try {
                  let result = await invoke("enterProject", {
                    id: p.id,
                    root,
                    confirm: true,
                    projectType: type.value,
                    repository: repo.value,
                  });
                  if (result.token) {
                    const token = result.token;
                    do {
                      await new Promise((resolve) => setTimeout(resolve, 400));
                      if (!d.open || api.signal.aborted) return;
                      result = await invoke("projectStatus", { token });
                    } while (!result.ready);
                  }
                  if (!d.open || api.signal.aborted) return;
                  await api.storage.set({ projectDir: root });
                  d.close();
                  await onEnter(p.id, root);
                } catch (err) {
                  if (d.open) {
                    message.replaceChildren(errorLine(err));
                    ok.disabled =
                      type.disabled =
                      repo.disabled =
                      choice.disabled =
                      input.disabled =
                        false;
                  }
                }
              };
            } catch (err) {
              if (step === inspection) infoBox.append(errorLine(err));
            }
          };
          choice.onchange = () => show(choice.value);
          if (bound || roots.length === 1) await show(bound || roots[0]);
        } catch (err) {
          if (n === turn) details.append(errorLine(err));
        }
      };
    } catch (e) {
      if (d.open)
        content.replaceChildren(errorLine(e), btn("重试读取项目", load));
    }
  }
  await load();
}
