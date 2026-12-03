export const equipment = {
  title: "设备新增与编辑审计",
  outcome:
    "设备管理员在新增或修改设备后，可以还原是谁、何时、对哪些字段做了什么修改。",
  scope: "设备新增、设备编辑和对应的审计记录",
  constraints: "保留既有历史；失败的操作不得出现成功审计记录。",
  success:
    "对一台设备先新增再改名，可核对操作人、时间和修改前后的值，失败操作不产生成功记录。",
  owner: "",
  approval: "",
  start: "",
  end: "",
  deliveries: [
    {
      title: "记录设备新增与编辑审计",
      dev: "研发 Agent",
      tester: "测试 Agent",
      priority: "P1",
      area: "设备服务与审计记录",
      work: "记录新增快照及编辑差异，关联设备、操作人和时间。",
      ac: "新增和编辑均可追溯，编辑记录能还原前值和后值；失败操作不写成功审计。",
      positive: "新增设备 A 并改名为 B，核对操作人、时间、原值 A 和新值 B。",
      negative: "尝试使用空名称修改设备；校验失败，成功审计记录数不变。",
      method: "运行设备审计用例，检查原始日志；独立测试人复核前值与后值。",
      handoff: "提交待测版本、PR 摘要、CI 报告和审计样例，交给测试 Agent。",
      evidence: [
        "raw/attachments/pr.md",
        "raw/attachments/ci.md",
        "raw/attachments/edit-audit.json",
      ],
      depends: [],
      surface: "后端记录能力沿用既有设备界面，本交付项没有页面变更。",
      blocker: "",
    },
  ],
};
