import { el, btn, dialog, errorLine, showChanges } from "../shared/ui.mjs";
import { equipment } from "../shared/example.mjs";

const titleFields = {
  title: "目标名称",
  outcome: "谁会从这次交付中受益，能做成什么？",
  scope: "本轮交付范围",
  constraints: "必须保护的边界",
  success: "迭代结束时，怎样观察到成功？",
  owner: "有权验收的 Goal Owner",
};
const deliveryFields = {
  title: "交付项标题",
  area: "涉及的业务模块",
  work: "研发要完成什么",
  ac: "可观察的验收条件",
  positive: "正向用例与预期结果",
  negative: "反向用例与预期结果",
  method: "验证操作与所需环境",
  dev: "研发接手人",
  tester: "独立测试接手人",
  handoff: "研发交给测试的内容",
  evidence: "必需证据文件（项目相对路径，每行一个）",
  depends: "依赖的 Story / Task 编号（每行一个）",
  surface: "界面设计或原型适用性",
  blocker: "仍待决定的问题（选填）",
};
const arrayFields = new Set(["depends", "evidence"]);
const localDay = () =>
  new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
function draftFromGoal(d, g) {
  const title = d.title || g?.title || "";
  const outcome = d.outcome || g?.outcome || "";
  const success = d.success || g?.success || "";
  return {
    ...emptyDelivery(),
    title,
    area: d.scope || "",
    work: outcome,
    ac: success,
    positive: success ? "按本轮正常操作验证：" + success : "",
    method: success ? "按正反用例逐项验证，留存测试日志并复核：" + success : "",
    handoff: "交付待测版本、变更说明和运行方法，由测试接手。",
  };
}
function emptyDelivery() {
  const d = Object.fromEntries(
    Object.keys(deliveryFields).map((k) => [k, arrayFields.has(k) ? [] : ""]),
  );
  return { ...d, priority: "P2" };
}
export function kickoff(
  shell,
  model,
  selected,
  invoke,
  onSave,
  resume,
  onConnect,
  nextNumber = null,
) {
  const { d, content } = dialog(
    shell,
    nextNumber ? "迭代 " + nextNumber + " 启动会" : "迭代启动会",
  );
  let step = 0,
    draft = {
      goalId: selected?.id || "",
      start: selected?.start || localDay(),
      end: selected?.end || "",
      include: [],
      iteration: selected?.iteration || "",
      deliveries: selected ? [] : [emptyDelivery()],
    };
  if (resume) draft = structuredClone(resume);
  const field = (target, key, label, type = "text", required = true) => {
    const value = target[key] ?? "";
    const multi = arrayFields.has(key);
    const input = multi
      ? el("textarea", { rows: 2 })
      : el("input", { type, maxlength: 600 });
    input.required = required;
    input.value = multi ? value.join("\n") : value;
    input.oninput = () =>
      (target[key] = multi
        ? input.value
            .split(/\n/)
            .map((s) => s.trim())
            .filter(Boolean)
        : input.value);
    return el("label", {}, el("span", {}, label), input);
  };
  function render() {
    const form = el("form", { class: "kickoff" });
    content.replaceChildren(
      el(
        "nav",
        { class: "steps", "aria-label": "启动会进度" },
        ["定义目标", "准备交付", "核对正本"].map((t, i) =>
          el("span", { class: i === step ? "active" : "" }, t),
        ),
      ),
      form,
    );
    if (step === 0) {
      const select = el(
        "select",
        {},
        (!selected || nextNumber) && el("option", { value: "" }, "起草新目标"),
        model.goals
          .filter((g) =>
            nextNumber ? !g.number : !selected || g.id === selected.id,
          )
          .map((g) => el("option", { value: g.id }, g.id + " · " + g.title)),
      );
      select.value = draft.goalId || "";
      select.onchange = () => {
        const goal = model.goals.find((g) => g.id === select.value);
        draft = {
          goalId: select.value,
          start: goal?.start || localDay(),
          end: goal?.end || "",
          include: [],
          iteration: goal?.iteration || "",
          deliveries: goal ? [] : [emptyDelivery()],
        };
        render();
      };
      form.append(el("label", {}, "本轮目标", select));
      if (!draft.goalId) {
        form.append(
          btn(
            "使用设备审计草稿",
            () => {
              const dates = { start: draft.start, end: draft.end };
              draft = { ...structuredClone(equipment), ...dates, goalId: "" };
              render();
            },
            "textbtn",
          ),
        );
        for (const [k, v] of Object.entries(titleFields))
          form.append(field(draft, k, v));
        form.append(
          field(
            draft,
            "approval",
            "已取得的 Goal Owner 批准原话或出处（尚未批准可留空）",
            "text",
            false,
          ),
        );
        form.append(
          field(draft, "approvedAt", "上述批准的实际日期", "date", false),
        );
      } else {
        const g = model.goals.find((x) => x.id === draft.goalId);
        const criterion = el(
          "select",
          {},
          (g.criteria || []).map((id) => el("option", { value: id }, id)),
        );
        draft.criterion = draft.criterion || g.criteria?.[0] || "";
        criterion.value = draft.criterion;
        criterion.onchange = () => (draft.criterion = criterion.value);
        form.append(el("label", {}, "关联成功标准", criterion));
        form.append(
          el(
            "div",
            { class: "callout" },
            el("strong", {}, g.title),
            el("p", {}, g.outcome || g.ref),
            el(
              "small",
              {},
              g.approved ? "已有目标批准记录" : "目标尚待 Owner 批准",
            ),
          ),
        );
      }
      form.append(
        el(
          "div",
          { class: "pair" },
          field(draft, "start", "迭代开始", "date"),
          field(draft, "end", "迭代结束", "date"),
        ),
      );
    } else {
      const existing = model.cards.filter(
        (c) => c.goal === draft.goalId && draft.goalId,
      );
      if (draft.goalId) {
        for (const card of existing.filter((c) => !c.iteration)) {
          const pick = el("input", {
            type: "checkbox",
            checked: draft.include?.includes(card.id),
          });
          pick.onchange = () => {
            draft.include = pick.checked
              ? [...(draft.include || []), card.id]
              : (draft.include || []).filter((id) => id !== card.id);
          };
          form.append(
            el(
              "label",
              { class: "pick" },
              pick,
              "纳入本轮 · " + card.id + " " + card.title,
            ),
          );
        }
      }
      if (existing.length)
        form.append(
          el(
            "div",
            { class: "callout" },
            el("strong", {}, "沿用已有资产"),
            existing.map((c) => el("p", {}, c.id + " · " + c.title)),
          ),
        );
      for (const [i, item] of draft.deliveries.entries()) {
        const box = el("fieldset", {}, el("legend", {}, "交付项 " + (i + 1)));
        const linked = model.stories.filter(
          (s) =>
            s.goals.includes(draft.goalId + "#" + draft.criterion) &&
            s.acs.some((a) =>
              a.goals.includes(draft.goalId + "#" + draft.criterion),
            ),
        );
        if (linked.length) {
          const source = el(
            "select",
            {},
            el("option", { value: "" }, "创建新 Story"),
            linked.map((s) =>
              el("option", { value: s.id }, s.id + " · " + s.title),
            ),
          );
          source.value = item.storyId || "";
          source.onchange = () => {
            item.storyId = source.value;
            delete item.acId;
            render();
          };
          box.append(el("label", {}, "Story 正本", source));
          if (item.storyId) {
            const story = linked.find((s) => s.id === item.storyId),
              acs =
                story?.acs.filter((a) =>
                  a.goals.includes(draft.goalId + "#" + draft.criterion),
                ) || [];
            item.acId = item.acId || acs[0]?.id;
            const pick = el(
              "select",
              {},
              acs.map((a) =>
                el("option", { value: a.id }, a.id + " · " + a.text),
              ),
            );
            pick.value = item.acId;
            pick.onchange = () => {
              item.acId = pick.value;
              render();
            };
            const ac = acs.find((a) => a.id === item.acId);
            if (ac) {
              item.ac = ac.text;
              item.positive = ac.cases.join("、");
              item.negative = "沿用 Story 正本";
              item.surface = "沿用 Story 正本";
              item.area = "沿用 Story 正本";
            }
            box.append(el("label", {}, "沿用验收条件与用例", pick));
          }
        }
        for (const [k, v] of Object.entries(deliveryFields).filter(
          ([k]) =>
            !item.storyId ||
            !["ac", "positive", "negative", "area", "surface"].includes(k),
        ))
          box.append(
            field(
              item,
              k,
              v,
              "text",
              !["blocker", "depends", "evidence"].includes(k),
            ),
          );
        const proto = el("input", {
          type: "checkbox",
          checked: !!item.prototype,
        });
        proto.onchange = () => (item.prototype = proto.checked);
        if (!item.storyId)
          box.append(
            el(
              "label",
              { class: "pick" },
              proto,
              "此项涉及界面，将上述界面设计关联到验收条件",
            ),
          );
        const prior = el(
          "select",
          {},
          ["P0", "P1", "P2", "P3"].map((x) => el("option", { value: x }, x)),
        );
        prior.value = item.priority;
        prior.onchange = () => (item.priority = prior.value);
        box.append(
          el("label", {}, "优先级", prior),
          btn(
            "移除此草稿",
            () => {
              draft.deliveries.splice(i, 1);
              render();
            },
            "textbtn",
          ),
        );
        form.append(box);
      }
      form.append(
        btn("＋ 起草交付项", () => {
          draft.deliveries.push(
            draftFromGoal(
              draft,
              model.goals.find((g) => g.id === draft.goalId),
            ),
          );
          render();
        }),
      );
    }
    const next = el(
      "button",
      { type: "submit", class: "primary" },
      step === 0
        ? "下一步 · 准备交付"
        : model.writeable
          ? "预览将写入的文件"
          : "选择写入项目",
    );
    form.append(
      el(
        "footer",
        {},
        step === 1 &&
          btn("返回目标", () => {
            step = 0;
            render();
          }),
        next,
      ),
    );
    form.onsubmit = async (event) => {
      event.preventDefault();
      form.querySelector("[role=alert]")?.remove();
      if (step === 0) {
        if (draft.start > draft.end || (draft.approval && !draft.approvedAt)) {
          form.append(
            errorLine("请核对迭代日期，并为目标批准记录填写实际日期。"),
          );
          return;
        }
        if (
          !draft.goalId &&
          draft.deliveries.length === 1 &&
          !draft.deliveries[0].title
        )
          draft.deliveries[0] = draftFromGoal(draft);
        step = 1;
        render();
        return;
      }
      if (!model.writeable) {
        d.close();
        onConnect(draft);
        return;
      }
      next.disabled = true;
      try {
        const plan = await invoke("preview", {
          ...draft,
          ...(nextNumber ? { nextNumber } : {}),
        });
        if (!d.open) return;
        showChanges(
          content,
          plan,
          async (token) => {
            await invoke("commit", { token });
            d.close();
            await onSave(plan.goal);
          },
          () => {
            step = 1;
            render();
          },
        );
      } catch (e) {
        form.append(errorLine(e));
        next.disabled = false;
      }
    };
  }
  render();
}
