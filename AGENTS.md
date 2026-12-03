# ANS Sprint 工作台

这是一个独立的 CodexHost 扩展代码项目，采用单仓库管理。仓库根目录包含 v2 manifest，前端与后端入口由该文件声明。业务工作流、任务和验收写入用户选择的本地 ANS 工程。本插件源码仓库不安装 AI-Native-Scrum 工作流。

开发使用 Node 22 或 24、python3。默认验证 PC。可用 `node tools/check.mjs /path/to/trusted/ANS-project` 运行隔离回归。发布前检查 ZIP 中的相对导入。业务项目记录、本机凭据、会话原文和现场日志不得提交到源码仓库。
