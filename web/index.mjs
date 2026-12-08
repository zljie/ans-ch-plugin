// CodexHost Web Right-Sidebar integration for ANS Sprint Workbench.
import { mountAnsSidebarView } from "../shared/sidebar-view.mjs";

const STRIP_ICON_SVG =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">' +
      '<polygon points="12,3 21,7.5 12,12 3,7.5" fill="#387451" fill-opacity="0.18" stroke="#387451" stroke-width="1.6"/>' +
      '<polygon points="3,11.5 12,16 21,11.5" stroke="#387451" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<polygon points="3,15.5 12,20 21,15.5" stroke="#10b981" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
      "</svg>",
  );

function cleanJson(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(cleanJson);
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = cleanJson(v);
    }
    return out;
  }
  return value;
}

export function activate(api) {
  const invoke = (method, params) =>
    api.backend.invoke(method, params === undefined ? undefined : cleanJson(params));

  const openThread =
    api.navigate && typeof api.navigate.openThread === "function"
      ? (threadId) => api.navigate.openThread(threadId)
      : null;

  let syncingSettings = false;
  let lastMcpSignature = "";
  const pickMcpSettings = (values) => {
    const src = values && typeof values === "object" ? values : {};
    return {
      mcpEnabled: src.mcpEnabled,
      mcpPort: src.mcpPort,
      mcpToken: src.mcpToken,
      pollIntervalSec: src.pollIntervalSec,
    };
  };
  if (api.storage && typeof api.storage.onChange === "function") {
    const stopStorage = api.storage.onChange((values) => {
      if (syncingSettings || api.signal?.aborted) return;
      const mcpPatch = pickMcpSettings(values);
      const sig = JSON.stringify(mcpPatch);
      if (sig === lastMcpSignature) return;
      lastMcpSignature = sig;
      syncingSettings = true;
      void invoke("mcpApplySettings", { ...mcpPatch, fromStorageChange: true })
        .catch(() => undefined)
        .finally(() => {
          syncingSettings = false;
        });
    });
    api.track?.(stopStorage);
  }

  if (api.rightSidebar && typeof api.rightSidebar.registerTab === "function") {
    const disposeTab = api.rightSidebar.registerTab({
      id: "ans-sprint",
      title: { en: "ANS Sprint", "zh-CN": "ANS 迭代" },
      description: {
        en: "In-place ANS iteration status, live agent pulse, skills & local MCP",
        "zh-CN": "群聊原地查看 ANS 迭代待办、成员运行态、Skill 矩阵与本地 MCP",
      },
      icon: STRIP_ICON_SVG,
      keepMounted: true,
      showInGuide: true,
      pinInStrip: true,
      render(container, context) {
        const host = container.ownerDocument.createElement("div");
        host.className = "asb-rightbar-root";
        container.replaceChildren(host);

        const view = mountAnsSidebarView({
          root: host,
          invoke,
          signal: context.signal,
          initialSessionId: context.sessionId,
          onNavigateThread: openThread,
          onTitleChange: (title) => {
            if (typeof context.setTitle === "function") context.setTitle(title);
          },
        });

        const stopSession =
          typeof context.onSessionChange === "function"
            ? context.onSessionChange((nextSession) => {
                if (nextSession?.id) void view.setSession(nextSession.id);
              })
            : () => {};

        return () => {
          stopSession();
          view.dispose();
          if (typeof context.setTitle === "function") context.setTitle(null);
        };
      },
    });
    api.track?.(disposeTab);
  }
}
