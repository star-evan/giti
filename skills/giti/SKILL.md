---
name: giti
description: 打开 Giti Git 可视化提交图（1:1 复刻 VS Code Giti 插件），查看分支、远程分支、Tag、Stash、Worktree、提交详情、文件 Diff 与 Insight 贡献日历/时间线。当用户要求打开 Giti、看 Git Graph、查提交历史或打开 Git 可视化界面时使用。
---

# Giti — Git Graph

调用 `open_giti` 工具打开 Giti 可视化提交图（支持左侧全局栏与右侧边栏）。

- 如用户指定了某个仓库路径，传入 `repo` 参数（绝对路径）。
- 否则不传参数调用 `open_giti`，Giti 会自动发现当前/最近的本地 Git 仓库。
