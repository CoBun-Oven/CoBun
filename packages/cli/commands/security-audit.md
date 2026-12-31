---
description: 对当前改动或指定模块执行权限边界、并发竞态与架构安全审计
argumentHint: <模块路径、PR 范围或留空审查当前改动>
skills: [security-architecture-review]
---

使用 `$security-architecture-review` 审计以下范围：$ARGUMENTS（若留空则审查当前工作区未提交改动与近期关键提交）。
重点排查输入校验、路径越界、命令/DOM 注入、凭据脱敏、异步取消竞态、资源泄漏与架构分层，仅输出按严重度分级的可定位报告与修复建议，未经确认不直接改写无关代码。
