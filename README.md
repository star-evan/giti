<div align="center">
  <img src="assets/logo.svg" width="84" height="84" alt="Giti Logo" />
  <h1>Giti — Git Graph for Antigravity</h1>
  <p>A 1:1 port of the <strong>Giti</strong> VS Code extension to <strong>Google Antigravity</strong> — clear SVG commit graph, branches, remotes, tags, stashes, worktrees, Split/Unified diff viewer, native file view, and Insight calendar & timeline.</p>
  <p>1:1 复刻 VS Code Giti 扩展的 Google Antigravity 插件：清晰可读的 SVG 提交图、分支/远程/Tag/Stash/Worktree 侧边树、提交详情与 Split/Unified Diff 查看器、原生文件预览及 Insight 贡献日历与时间线。</p>
  <p>
    <a href="https://star-evan.github.io/giti/"><strong>🌐 Live Website / 独立站</strong></a>
    &nbsp;·&nbsp;
    <a href="#-install--安装"><strong>📦 Install / 安装</strong></a>
    &nbsp;·&nbsp;
    <a href="#-features--功能亮点"><strong>✨ Features / 功能</strong></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/readme-hero.png" alt="Giti — Git Graph Hero" width="100%" />
</p>

---

## ✨ Features / 功能亮点

- **Sidebar & Aux Pane Entrypoints / 左侧全局栏与右侧边栏双入口** — Mounts `Giti` directly in Antigravity's left navigation sidebar (`global`) and conversation side pane `+` menu (`aux_pane`).
- **1:1 VS Code Visual Fidelity / 1:1 还原 VS Code 界面** — Reuses Giti's exact stylesheet, Codicons icon font (inlined for CSP-safe offline rendering), virtual-scrolled SVG bezier commit graph, resizable columns, and adaptive Light/Dark host theming.
- **Full Git Tree & Operations / 完整 Git 树与右键操作** — Manage **Worktrees**, **Branches**, **Remotes**, **Tags**, and **Stashes** with collapsible sections, draggable sashes, and VS Code-style context menus (Checkout, Create Branch/Tag/Worktree, Merge, Rebase, Cherry-pick, Revert, Reset, Fetch/Pull/Push, Stash Apply/Pop/Drop).
- **Split & Unified Diff + Native `fileView` / 双栏与单栏 Diff + 原生文件查看** — Click any changed file in a commit or uncommitted working tree to inspect Git-accurate hunks in Split or Unified mode, and open workspace files or historical revisions directly in Antigravity's native side-pane file viewer (`com.google.antigravity/toggle-aux-pane`).
- **Insight Calendar & Timeline / 贡献日历与作者时间线** — Switch into Insight view right from the toolbar to inspect GitHub-style daily contribution heatmaps and zoomable/pannable author commit bubble timelines.
- **Zero-Dependency Runtime / 零依赖纯 Node.js 后端** — Pure Node.js stdio MCP server + single-file self-contained `app.html`, auto-discovering local Git repositories sorted by recency.

---

## 📦 Install / 安装

### Option 1: Antigravity CLI (`agy`)

```bash
agy plugin install https://github.com/star-evan/giti
```

### Option 2: Clone into Global Plugins Directory / 手动克隆到全局插件目录

```bash
git clone https://github.com/star-evan/giti.git ~/.gemini/config/plugins/giti
```

Then open **Giti** from Antigravity's left sidebar or side pane `+` menu (or ask the agent `"打开 Giti"`).

---

## 🛠️ Build UI from Source / 本地重新构建 UI

`server/app.html` is pre-built and committed so installation requires zero build steps. If you modify `ui/`:

```bash
cd ui
bun install
bun run build.mjs
```

---

## 📁 Structure / 目录结构

```text
giti/
├── plugin.json             # Antigravity plugin manifest
├── mcp_config.json         # Stdio MCP server configuration
├── assets/logo.svg         # Plugin vector mark
├── server/
│   ├── index.mjs           # Zero-dep MCP server, repo discovery, diff & git commands
│   ├── git.mjs             # Git CLI runner & parsers
│   ├── graph.mjs           # Lane layout & bezier edge computation
│   ├── model.mjs           # Graph snapshot & Insight loader
│   └── app.html            # Pre-built single-file MCP App UI
├── ui/
│   ├── main.js             # MCP Apps SDK bridge & 1:1 Giti graph UI
│   ├── diffView.js         # Split / Unified diff & read-only file viewer
│   ├── insightView.js      # Contribution calendar & author bubble timeline
│   ├── dialogs.js          # Context menu, confirm, input & quick-pick modals
│   ├── vscode-theme.css    # VS Code ↔ Antigravity theme variable bridge
│   ├── vendor/             # Giti CSS & Codicons font assets
│   └── build.mjs           # Single-file HTML bundler (Bun)
├── skills/giti/SKILL.md    # Agent skill for opening Giti from chat
└── docs/                   # Standalone landing page (GitHub Pages)
```

---

## 📄 License

[MIT](./LICENSE) © [star-evan](https://github.com/star-evan)
