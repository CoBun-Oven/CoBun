---
description: 执行非破坏性的发布前版本一致性、测试门禁、打包内容与回滚预案审计
argumentHint: <目标版本号或留空审计当前版本>
skills: [release-ship-audit]
---

显式使用 `$release-ship-audit` 审计当前仓库的发版就绪状态：$ARGUMENTS。
保持只读与非破坏性检查（不打 tag、不 push、不 publish），核验版本与许可证一致性、构建与测试门禁、打包文件清单安全性及回滚方案，输出 Go / No-Go 审计报告。
