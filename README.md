# ANS 迭代工作台

CodexHost Desktop 和 Web 共用的独立页面。每个本地 Codex Project 独立编号，每个迭代有自己的主会话，可容纳零到多个 Goal。

[主会话决策与交接验收场景](https://github.com/zljie/ans-ch-plugin/blob/main/docs/acceptance.md)

## 工作台布局

打开项目后默认进入「迭代看板」。项目选择、迭代历史、刷新和主会话位于顶部；新诉求从同一区域提交，开轮与收尾等操作在「更多」中。优先处理栏只在有事项时出现，点击可进入具体岗位、待决问题或任务。各模块共享同一本轮记录。

| 模块 | 用途 |
|---|---|
| 迭代看板 | 查看五个阶段、本轮/积压、阻塞和任务侧栏。长列可单独滚动。 |
| 决策与规划 | 查看导演澄清、Goal 三方案、Intake 和来源。 |
| 执行与交接 | 核对构建、跟踪岗位、处理失败和答复、查依赖与用量。 |
| Review / Retro | 核对逐项证据、签收或退回、结转和记录下一轮改进。 |

## 安装与项目接入

在 Desktop「设置 → 插件」或 Web「插件 → 插件中心」导入发行 ZIP，启用 ANS 迭代工作台。在 Desktop 点「打开页面」，Web 用插件工作区顶部的「ANS 迭代」切页栏。左上角选择本地 Codex Project；空列表时先在 Codex 添加项目及本地代码目录。多根项目只确认一个管理目录。首次初始化使用固定版本的官方 ANS 脚本和 Warmup，保留已有项目文件，配置追加至 AGENTS.md。

## 一轮怎样推进

1. **开启新迭代**立即在项目内建立本轮，无需日期或预选 Goal。未完成 Goal、Task、阻塞和未定 Intake 按原 ID 结转。结转 Task 默认保留待澄清；在拆分核对阶段明确纳入才进入构建。历史迭代可以回看。
2. **进入主会话**首次建立本轮 Host Thread，以后回到同一会话。在面板发言，或用链接进入 Codex 原生会话。用户输入同步成带有 Thread、Turn、消息引用的 Intake；Agent 最终回复保留为上下文。可选择本轮使用、暂缓或取消。
3. **提出诉求，让团队给方案**。在面板提交，或在主会话点「提交诉求并交团队分析」；已有 Goal 草案点一次「请团队提供三个方案」就开始分析。同一张卡先显示岗位进度，随后自动展示三个可选方案；再次查看会复用现有结果。在 Codex 原生会话里说过的内容可从「本轮 Intake」直接点「交团队分析」，保留原始消息编号。「仅补充主会话」只记录诉求。提交后自动启动本项目启用的产品、架构、开发、DBA、测试和运维岗位。面板展示每个岗位的进度、意见和原始会话，失败可按岗位重试。导演收齐意见后给出三个方案，标明范围、取舍、验收实例和推荐原因。可选「采用此方案」、基于某项补充，或用「写我的方案」提出独立方向让团队复核。每次完整提交或修订会使用真实模型。点击「确认选择并交团队拆解」后，系统保存本次方案、版本和负责人，新目标写入 ANS Goal 正本；已批准的结转 Goal 沿用原编号和合同，本轮选择记录在迭代中。产品经理和架构师接续准备 Story 与 Task。
4. **核对本轮承诺 → 确认派工**列出纳入和暂缓的 Task、分工、交付、依赖与证据。预览后若范围改变，旧确认会被拒绝，需刷新核对。确认的快照保存在迭代记录中。此时写入 Story / Task 正本，再派发岗位 Thread。在同一工作目录按前置依赖执行，面板显示 Thread、运行结果和证据文件。可退回调整拆分，失败任务可重试。测试角色在构建期准备测试资产。
5. **测试**单独启动独立回归。按 Goal 展示操作、预期、观测、缺口和证据；指南写入 wiki/reviews。失败可退回原 Task 修复，再点「测试」。Agent 报告 PASS 仍会检查文件、当前 ANS GREEN、用例覆盖与阻塞。
6. **人工 Review**逐 Goal 选择确认验收、退回修复或结转。业务签收继续使用 ANS 原始流程：在 Goal 的 Acceptance Record 留下有权 Owner 对适用 Story AC 的决定、时间和依据。面板在当前证据、回归和这些记录都满足时允许确认验收。结束后可以单独归档本轮主会话，保留面板内的对话快照与指南；也可以直接开启下一轮继续未完成事项。

看板顶部的站会待办分为「等我决定」「等人接手」「等证据」。任务待办会标出负责方、缺件或前置任务，点击可回到原卡。在 Review / Retro 写下一条流程改进、负责人、触发环节和检验方式。下轮抵达交接、回归或 Review 时出现跟进提示，落实结果可绑定项目内证据；不自动变更 Goal 的业务验收。

## 聊完后怎样继续

打开或返回本轮面板时会自动补读主会话；处于澄清阶段且面板可见时也会增量检查。同步失败可直接重试。关联使用本地消息的轮次、导演转达记录、前一句问题、用户原话和 Goal 的来源，不消耗模型调用。候选卡列出原话、影响目标、拟补入的验收条件；后续其他话题的问答另行展示。

点击「确认并更新草案」才记录决定，写入原话引用和验收条件的前后变化。多个可能答复、后续改口、目标不明确或涉及已有批准条件时，使用「调整并核对」；也可以暂缓。提交前再次核对会话，旧候选不会覆盖新答复。候选确认与批准 Goal、启动构建各自独立。

面板和主会话使用同一状态投影。面板内聊天可直接返回当前动作。新主会话自带只读查询说明；旧主会话下一次从面板发言会随原话接入说明，也可点「连接实时状态后进入 Codex」，显式给原 Thread 发送一次状态查询说明，然后从原生会话链接继续。同步、刷新和确认候选均不会新建 Agent 任务。

## 数据和运行

- wiki/iterations/ITER-N.json 保存轮次、主会话绑定、阶段、来源引用、规划快照和派工进度。intake/active/ITER-N-conversation.json 保存会话中可由 Host 返回的用户消息和最终回复。旧任务与已批准 Goal 不因结转重新编号。v1.1 的 Goal 迭代仍可查看。
- raw/goals、wiki/workitems、wiki/handoffs、wiki/runs、raw/evidence 继续作为 ANS 正本。看板复用 work-graph/v1。示例回放是只读隔离数据。
- 需要可信本地 ANS 项目、python3、codex、已登录且能执行工作的 CodexHost/Codex Harness。首次初始化另需 bash、curl 和官方 GitHub 文件。低权限或仅离线快照的项目保持只读。读写和真实模型调用继承所选 Host 的运行环境。
- 派工通过 CodexHost 官方 CLI，按请求编号和来源引用恢复同一派工；接受派工、交付文件、回归通过和业务验收分别记录。后台只推进用户已启动的阶段。手动开轮和浏览历史不会启动构建或回归。
- 归档前同步本轮会话，再调用本机 Codex app-server 的 thread/archive。包中没有远程写入凭据。

同一项目和迭代刷新失败时，已打开的看板会保留上一次成功读取的内容、显示时间并暂停提交。点「重试读取看板」可恢复操作。较慢的派工和图计算在后台继续，页面按原收据查询进度。插件重新启用后，调度器会按迭代记录中的 Thread 编号接着读取已启动的岗位结果。

调度时，每次只推进一个项目的一步，再把机会交还给已经等待的用户操作。项目内继续沿用原有的依赖顺序与写入保护。查看本轮 Agent 运行记录，可以区分等待前置任务、等待首次派工、Host 已接单和等待人工答复。「提交至首次派工」从 Host 收到对应操作开始计时；「就绪至首次派工」只累计已满足派工条件的等待。历史运行只展示原记录能够证明的时间。

## 验证与发布

运行 `node tests/dispatch.mjs /path/to/ANS-project` 可在隔离项目中验证跨项目选案、产品经理首次派工、依赖等待与重复提交。

运行 `node tests/watchdog.mjs /path/to/installed/host-runtime.mjs /path/to/ANS-project` 可在隔离目录用安装版 Host 的超时机制复测慢派工、慢图计算、并发刷新及恢复期间的重复请求。测试会创建自己的临时项目和模拟会话。
运行 node tests/team.mjs /path/to/ANS-project，用隔离项目和 Host 替身验证团队会商、三方案与修订、重复提交、选择记录和自动拆解。

在源码目录运行 node tests/replies.mjs /path/to/ANS-project 验证问答配对、候选与确认幂等、冲突和主会话状态。运行 node tests/agile.mjs /path/to/ANS-project 验证独立目标、承诺校验、站会待办和跨轮 Retro。运行 node tests/rounds.mjs /path/to/ANS-project，以可控的 Host 会话替身和真实 ANS 工具验证多 Goal、三种分工、回归失败和修复复测、Owner 签收、结转与归档。node tests/projects.mjs 及 node tests/verify.mjs /path/to/ANS-project 验证项目接入和旧版证据判定。支持 Node 22 / 24。

运行 python3 tools/pack.py，确认 ZIP 根有 manifest.json。发布时为源码创建对应版本的正式 GitHub Release 并上传 ZIP 附件，使用者可从插件中心导入。

[CodexHost 官方插件规范](https://raw.githubusercontent.com/BytePioneer-AI/codex-host/main/.agents/skills/codexhost-add-desktop-extension/SKILL.md)

## 主会话决策、验收与用量

从 v1.7 开始，新迭代可以在「进入主会话」和面板处理同一个待办。比较方案、提出修改和确认采用是不同的动作。旧迭代保留原有的 Intake 模式，可在工作台启用决策。原生会话里的普通文字或问题卡回复可以作为候选；当 Host 仅能证明线程与问题编号时，需要在插件主会话或面板核实一次。决定记录、岗位的派工收据和 Owner 的业务签收分别展示。

任务侧栏支持在本轮前置和后继之间切换。已批准构建的任务在最后一个前置交付后可以获得一次及时派工机会。Review 按标准给出证据、缺项与签收，必要证据缺失时不能完成 Goal。按 Goal 统计已启动的不同会话、重试操作和方案分析次数；读取历史用量时按项目和 Thread 匹配 Codex 本机的累计计数，只显示可核验的数值与覆盖范围。可选的重复分析提醒接受 0 到 50，0 表示关闭。

## 群体协同、2.5D 实时工坊、Skill 矩阵与本地 MCP（v1.11）

- **CodexHost 群聊协议深度对齐**：自动识别群聊领队模式（`leaderMemberId`）、接力暂停（`relayPaused`）、成员静音态与 `ctx.activity.read()` 实时运行/审批等待脉冲；所有系统战报与简报严格去 `@` 防误唤醒风暴，定点跟进使用 `[@displayName](group-member://<memberId>)` 与 `targetMemberIds`；支持通过本机外部 API 乐观锁幂等同步 ANS 群规到共享群记忆（`<!-- ans-workbench:start/end -->`）。
- **群聊右侧工作区栏（`web`）**：在 CodexHost 原生群聊右侧常驻「ANS 迭代」面板，按会话自动跟随当前群（同群切成员不打断编辑态），动态 Tab 角标展示待拍板/等审批数，原地查看协同态势、Skill 矩阵与 MCP 接入。
- **2.5D 群体协同实时工坊**：在顶部「2.5D 协同」及「执行与交接」模块中以 2.5D 等距工位图展示导演、产品、架构、开发、DBA、测试、运维七大岗位的实时状态（运行中/等审批/阻塞/异常/已交付/分诊跳过）、动态交接管线、Worktree 标识、活跃 Skill 气泡与一键跳转原生 Thread。
- **Skill 矩阵与使用观测**：在「驾驭资产 → Skills」及「执行与交接」中以矩阵形式展示 ANS 岗位与本机 Harness 的 Skill 装配状态、项目与本机副本的版本一致性，并严格分开统计**岗位装配、本轮派工下发与 V1.3 Hook 真实观测命中**（排除夹具，未开启观测不冒充零次）。
- **只读优先本地 ANS MCP 服务**：默认监听 `127.0.0.1:39742`（支持 Streamable HTTP `/mcp`、Legacy SSE `/sse` 与自动生成零依赖 `mcp-stdio-bridge.mjs`，带回环 `Host`/`Origin` 与可选 Bearer Token 保护），暴露 `ans_rooms_list`、`ans_iteration_context`、`ans_task_list`、`ans_task_get`、`ans_board_brief`、`ans_skills_overview` 与严格受限的非权威进度备注工具 `ans_progress_report`（绝不代人批准 Goal、修改 AC、伪造 GREEN 或签收验收）。

运行 `node tests/collab-upgrade.mjs /path/to/ANS-project` 可独立验证群聊桥接、共享记忆同步、本地 MCP 鉴权与治理边界、Skill 矩阵观测与 2.5D 实时工坊渲染。

## 三策略引导决策台、决策演化与分档模型驾驭（v1.12–v1.13.3）

- **三策略引导决策台与人工聚焦收纳**：点选待决策事项时自动生成**保守 / 均衡 / 积极**三方案并按问答步骤引导确认，全量保留决策立场、依据与问答留痕；活跃任务列表默认突出需要人拍板或排障的事项，纯 Agent 自主推进任务折叠收纳至独立视图，保持工作台专注。
- **决策血缘（ADR）、角色经验沉淀与跨项目组织进化**：决策拍板自动写入 `wiki/decisions/ADR-*.md`（含 `stance`、`outcome_status`、`Guided Q&A Confirmation` 与 `Outcome Retrofill`），各岗位在复盘与运行中按 `role` / `signals` / `decision_refs` 沉淀经验至 `wiki/learning/LRN-*.md`；派工时按角色限量召回匹配经验（`role_scoped_recall_max_items <= 3`），并在任务终态 JSON 自动归因 `reusedLessons`；在「演化」页签支持跨项目脱敏扫描（默认需至少 2 个项目复现且 `upstream_auto_apply: false`，所有上游升级须人工审批）。
- **经济型模型驾驭加固（Round 3）**：自动注入当前项目已确认 ADR 规则、单一入口与测试运行器契约锚点、构建授权口径与初始 `Status History` 规范行；支持对 `architect_agent` 与独立回归输出进行一次确定性自愈修复；兼容 ANS `.ai/tools/transition_task.py` 确定性状态流转与 `.ai/tools/evidence.py --phase verify` 后置/跨模块验证证据。
- **独立轻量分诊岗位绑定（`triage` vs `director`）**：在「驾驭资产 → 角色绑定」中将轻量分诊（`triage`）与主管综合/汇总（`director`）拆分绑定；本地 Ollama 等经济小模型可专职承担分诊（自动识别并匹配如 `ans-local-triage` 角色），高风险三方案汇总仍由云端主管角色执行；清空 `triage` 绑定时自动零报错回退至 `director`。运行 `node tests/harness-group.mjs /path/to/ANS-project` 可验证分诊/主管拆绑与回退。

## ANS V2：垂直可玩切片、防稀释锚点与前端视觉门禁（v2.0.0）

- **垂直可玩切片强约束（消灭微任务爆炸与红绿死锁）**：在 `pmPrompt` / `architectPrompt` 与 `techTasks()` 中收敛单 Goal 为 `3–6` 个端到端垂直可玩切片（硬性拦截超过上限的碎片化拆分与「开发前连续 3+ 个 `test_agent` 水平红测墙」），配合 1-shot 自愈重试自动收敛为「`T1` 可运行基座与真实视觉入口 → `T2` 强模型高内聚可执行黑盒验收套件 → `T3..T5` 经济模型垂直切片接线至全绿」，大幅降低多会话冷启动税并根除跨任务循环依赖。
- **用户原始诉求防稀释锚点**：在 `pm` / `architect` / `build` / `test` 全链路自动注入 `[ANS V2 用户原始诉求与体验防稀释锚点]`，防止复杂视觉与交互意图经多层转译后被降级为空壳或纯后台函数。
- **前端视觉与真实浏览器门禁**：当需求含前端页面/Canvas/游戏/UI（`ui_flow`）时，自动注入 `[ANS V2 前端视觉与真实浏览器门禁]` 与本机 `playwright-core` 路径提示，要求在 `1280×800` 与 `1440×900` 真实无头浏览器核验渲染画面、交互接线、持久化与零 `console.error`/`pageerror`，严禁仅凭后端单元测试通过放行空壳 UI。

## 开发与整轮验证

本仓库为独立 CodexHost 插件，不在源码目录内初始化业务项目。构建不需要 npm 运行依赖。使用 Node 22 或 24、python3、可读的 ANS 工具集和本机 Chrome 进行回归。

```sh
# 指向自己的隔离 ANS 工程；测试只复制其中需要的工具。
export ANS_TEST_PROJECT=/path/to/ans-fixture
# 指向可用的 playwright-core；若已经能由 Node 解析，则可省略。
export PLAYWRIGHT_CORE_PATH=/path/to/playwright-core
# 包含安装版 CodexHost 的真实 IPC 与超时回归。
export CODEXHOST_RUNTIME_MODULE=/path/to/host-runtime.mjs
node tools/check.mjs "$ANS_TEST_PROJECT"
python3 tools/pack.py
```

单独执行 `node tests/native-main.mjs --live "$ANS_TEST_PROJECT"` 会在临时目录真实启动一个 Codex 主会话并使用模型。普通回归使用受控 Host，不会对业务项目做选案、构建或验收。在 Desktop「设置 → 插件」或 Web 的插件工作区导入 outputs 下生成的 ZIP；Web 用顶部「ANS 迭代」打开页面。

历史开发和复现工具见 [work/README.md](https://github.com/zljie/ans-ch-plugin/blob/main/work/README.md)。第三方 YAML 解析器的许可证在 [backend/lib/LICENSE](backend/lib/LICENSE)。
