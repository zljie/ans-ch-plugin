// Shared decision contract for the isolated review and subsequent workbench integration.
const briefs = [
  ["product_agent", "产品", "用户旅程、范围和可验收的结果"],
  ["architect_agent", "架构", "系统边界、接口和依赖"],
  ["developer_agent", "开发", "实现方式、投入与约束"],
  ["database_agent", "DBA", "数据读写、版本和迁移影响"],
  ["test_agent", "测试", "差异用例、回归范围与证据"],
  ["ops_agent", "运维", "运行影响、观测及恢复"],
];
export const members = briefs.map(([id, name, responsibility]) => ({id, name, responsibility}));
const required = (s) => typeof s === "string" && s.trim().length > 0;
export function validateChoices(result, reports) {
  if (!Array.isArray(reports) || reports.length!==members.length || members.some(m=>!reports.some(r=>r.role===m.id && required(r.thread) && required(r.finding)))) throw Error("尚有岗位未交付分析意见。");
  if (result?.options?.length !== 3) throw Error("需要三种可选方案。");
  const {options,recommended,reason}=result;
  if(new Set(options.map(o=>o.id)).size!==3 || new Set(options.map(o=>o.title)).size!==3 || new Set(options.map(o=>o.outcome)).size!==3)throw Error("三个方案的编号、名称和交付结果必须可区分。");
  for(const o of options) {
    if(![o.id,o.title,o.outcome,o.tradeoff,o.verify].every(required))throw Error("每个方案都需给出交付结果、代价和验收方法。");
    if(!Array.isArray(o.roles)||!o.roles.length||o.roles.some(id=>!reports.some(r=>r.role===id)))throw Error("方案中的岗位意见必须可回查。");
  }
  if(!options.some(o=>o.id===recommended)||!required(reason))throw Error("请给出推荐方案与理由。");
  return result;
}
export function makeDecision(state,input) {
  if (state.phase!=="choice" || input.revision!==state.revision) throw Error("方案已变化，请核对最新版本。");
  const option = state.options.find(o=>o.id===input.id);
  if(!option && input.id!=="custom")throw Error("请选择本轮的有效方案。");
  const note=String(input.text||"").trim();
  if(!option&&!note)throw Error("请输入自己的要求。");
  return {revision:state.revision,base:option?.id||null,kind:note?"revise":"adopt",text:note,scope:option?.outcome||null};
}
