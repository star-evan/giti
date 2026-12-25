import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const vendorDir = join(__dirname, 'vendor');

// 1. Inline Codicon font as base64 data URI into codicon.css
const codiconCssRaw = readFileSync(join(vendorDir, 'codicon.css'), 'utf8');
const codiconTtfBase64 = readFileSync(join(vendorDir, 'codicon.ttf')).toString('base64');
const codiconCss = codiconCssRaw.replace(
  /url\(["']?\.\/codicon\.ttf[^)]*\)/g,
  `url("data:font/ttf;base64,${codiconTtfBase64}")`,
);

// 2. Read original Giti CSS + Antigravity VS Code theme bridge CSS
const styleCss = readFileSync(join(vendorDir, 'style.css'), 'utf8');
const historyCss = readFileSync(join(vendorDir, 'history.css'), 'utf8');
const themeCss = readFileSync(join(__dirname, 'vscode-theme.css'), 'utf8');

// 3. Bundle UI JS with Bun
const buildResult = await Bun.build({
  entrypoints: [join(__dirname, 'main.js')],
  bundle: true,
  minify: true,
  target: 'browser',
  format: 'esm',
});

if (!buildResult.success) {
  for (const log of buildResult.logs) console.error(log);
  process.exit(1);
}

const js = await buildResult.outputs[0].text();

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Giti — Git Graph</title>
<style>
${codiconCss}
${styleCss}
${historyCss}
${themeCss}
</style>
</head>
<body class="vscode-dark">
<div id="app">
  <header id="toolbar">
    <button class="icon" id="toggleSidebar" title="Toggle sidebar"><i class="codicon codicon-layout-sidebar-left"></i></button>
    <select id="repo" title="Repository"></select>
    <button class="icon small" id="addRepo" title="Open another local Git repository…"><i class="codicon codicon-add"></i></button>
    <select id="scope" title="Branches shown in the graph"></select>
    <span class="chip hidden" id="fileFilter"></span>
    <button class="tb toggle" id="remotes" title="Show remote branches in the graph"><i class="codicon codicon-cloud"></i>Remotes</button>
    <div class="search">
      <i class="codicon codicon-search"></i>
      <input id="search" type="text" placeholder="Search message, author, hash, ref" spellcheck="false">
      <span id="searchCount"></span>
      <button class="icon small" id="searchPrev" title="Previous match (Shift+Enter)"><i class="codicon codicon-arrow-up"></i></button>
      <button class="icon small" id="searchNext" title="Next match (Enter)"><i class="codicon codicon-arrow-down"></i></button>
    </div>
    <div class="spacer"></div>
    <button class="tb" id="openInsight" title="Contribution calendar and commit timeline"><i class="codicon codicon-graph-scatter"></i>Insight</button>
    <button class="tb" data-run="giti.fetch" title="Fetch all remotes"><i class="codicon codicon-repo-fetch"></i>Fetch</button>
    <button class="tb" data-run="giti.pull" title="Pull the current branch"><i class="codicon codicon-repo-pull"></i>Pull</button>
    <button class="tb" data-run="giti.push" title="Push the current branch"><i class="codicon codicon-repo-push"></i>Push</button>
    <button class="tb" data-run="giti.stash" title="Stash uncommitted changes"><i class="codicon codicon-archive"></i>Stash</button>
    <button class="icon" id="refresh" title="Refresh"><i class="codicon codicon-refresh"></i></button>
  </header>
  <div id="progress"></div>
  <div id="main">
    <aside id="sidebar"></aside>
    <div class="sash v" id="sidebarSash"></div>
    <section id="content">
      <div id="graphPane">
        <div id="header" class="row">
          <div class="c-graph">Graph<div class="rz right" data-col="graph"></div></div>
          <div class="c-desc">Description</div>
          <div class="c-date"><div class="rz left" data-col="dateW"></div>Date</div>
          <div class="c-author"><div class="rz left" data-col="authorW"></div>Author</div>
          <div class="c-hash"><div class="rz left" data-col="hashW"></div>Commit</div>
        </div>
        <div id="scroller" tabindex="0">
          <div id="spacer"></div>
          <div id="rows"></div>
          <svg id="graph" xmlns="http://www.w3.org/2000/svg"></svg>
          <div id="empty" class="empty hidden"></div>
        </div>
      </div>
      <div class="sash h" id="detailsSash"></div>
      <div id="details"></div>
    </section>
  </div>
  <div id="insightOverlay" class="hidden">
    <header id="insightToolbar">
      <button class="tb" id="closeInsight" title="Back to Git Graph"><i class="codicon codicon-arrow-left"></i>Graph</button>
      <span class="title">Insight</span>
      <div class="view-switch" role="group" aria-label="Insight view">
        <button class="tb" id="calendarView" aria-pressed="true">Calendar</button>
        <button class="tb" id="timelineView" aria-pressed="false">Timeline</button>
      </div>
      <button class="tb" id="chooseTarget" title="Filter by file or folder path"><i class="codicon codicon-folder-opened"></i><span id="targetLabel">Filter File / Folder…</span></button>
      <button class="icon small hidden" id="clearTarget" title="Show the whole repository"><i class="codicon codicon-close"></i></button>
      <div class="spacer"></div>
      <span id="summary" class="dim"></span>
      <button class="tb toggle" id="allBranches" title="Include commits from all branches"><i class="codicon codicon-git-branch"></i>All Branches</button>
      <span id="timeRange" class="dim"></span>
      <button class="tb" id="fit" title="Fit loaded history">Fit</button>
    </header>
    <div id="insightProgress"></div>
    <div id="calendar"></div>
    <div id="chart">
      <div id="lanes"></div>
      <div id="axis" title="Scroll to zoom · Drag or scroll horizontally to pan · Double-click to fit"></div>
      <div id="insightEmpty" class="empty hidden"></div>
    </div>
    <div id="tip" class="hidden"></div>
  </div>
  <div id="diffOverlay" class="hidden">
    <header id="diffBar">
      <button class="tb" id="closeDiff" title="Close (Esc)"><i class="codicon codicon-arrow-left"></i>Back</button>
      <span id="diffTitle"></span>
      <span id="diffPath"></span>
      <div class="spacer"></div>
      <div class="view-switch" id="diffModeSwitch" role="group">
        <button class="tb" id="diffSplitBtn" aria-pressed="true">Split</button>
        <button class="tb" id="diffUnifiedBtn" aria-pressed="false">Unified</button>
      </div>
      <button class="tb hidden" id="diffOpenNative" title="Open file in Antigravity"><i class="codicon codicon-go-to-file"></i>Open File</button>
    </header>
    <div id="diffSplitHead" class="diff-split-head hidden">
      <div id="diffLeftHead"></div>
      <div id="diffRightHead"></div>
    </div>
    <div id="diffBody"></div>
  </div>
  <div id="ctxMenu" class="hidden"></div>
  <div id="modalBackdrop" class="hidden"></div>
  <div id="toast"></div>
</div>
<script type="module">
${js}
</script>
</body>
</html>
`;

const outPath = join(__dirname, '..', 'server', 'app.html');
writeFileSync(outPath, html, 'utf8');
console.log(`Built ${outPath} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
