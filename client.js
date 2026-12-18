/**
 * Client half of the Git branch plugin.
 *
 * Two surfaces share one vocabulary:
 *
 * - The composer chip (`conversation.input.left`) is the state instrument:
 *   branch name, dirty dot, ahead/behind and a loading skeleton. Clicking it
 *   opens the branch switcher: summary card, always-visible filter, local and
 *   remote groups, inline new-branch form, keyboard selection, structured
 *   dirty-conflict card with file list and a copyable git command.
 * - The history panel is a native right-sidebar tab. It lists commits with
 *   lanes, ref pills, client-side search, scope switch, paging and an
 *   expandable commit detail (files with line stats). The host owns the tab
 *   strip, width, fullscreen/split/floating controls and close behavior.
 *
 * All git work still goes through the Host half's `/git-branch/api` route —
 * this module never sees a credential and never decides on a directory. The
 * CSS below uses the explicit UE palette as its color source of truth.
 */
window.__ModuleLoader__.load({
  // Must equal the package name: the Host composes client rows from Loader row
  // names, and the browser looks the factory up by that same specifier.
  id: 'dsh-git-branch-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    // ── stable identifiers and limits ──────────────────────────────────────
    const NS = 'gitBranch'
    const API_PREFIX = 'git-branch/api'
    /** Native right-sidebar tab identity; unique across all registered types. */
    const HISTORY_ID = 'dsh-git-branch-plugin:history'
    /** Page kind opened by the chip's history link. */
    const HISTORY_KIND = 'dsh-git-branch:history'
    /** Slow enough to stay invisible; focus/visibility/after switch force a read. */
    const POLL_MS = 15_000
    /** Status can spend one root lookup plus one parallel Git batch. */
    const STATUS_TIMEOUT_MS = 35_000
    /** Graph/detail routes have more sequential Git steps than status. */
    const GRAPH_TIMEOUT_MS = 50_000
    const COMMIT_TIMEOUT_MS = 70_000
    /** Writes may validate, checkout and then read the resulting status. */
    const WRITE_TIMEOUT_MS = 130_000
    const WRITE_METHODS = new Set(['checkout', 'checkoutRemote', 'createBranch', 'createBranchAt'])
    const HISTORY_PAGE_SIZE = 200
    const HISTORY_PAGE_MAX = 2000
    /** Height of one commit row in the history panel; the lane SVG matches it. */
    const GRAPH_ROW_HEIGHT = 40
    /** Horizontal distance between two graph lanes. */
    const GRAPH_LANE_WIDTH = 16
    /** Local branch listing plus worktree status in one answer. */
    const DEFAULT_WORKTREE = { total: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }

    // ── copy ────────────────────────────────────────────────────────────────
    const zh = {
      branch: '分支',
      branchUnknown: '分支未知',
      current: '当前分支',
      detached: '游离 HEAD',
      detachedHint: '当前不在任何分支上。可基于当前提交新建分支，或选择一个本地分支。',
      loadingBranches: '正在读取分支信息',
      loadFailedShort: '分支信息不可用',
      loadFailed: '无法读取分支信息',
      staleWarning: '分支状态可能已过期，请刷新',
      lastSuccess: '最后成功读取 {time}',
      degradedWarning: '部分分支状态读取失败，请刷新',
      requestFailed: '请求失败，请稍后重试',
      writeTimeout: '操作超时，Git 可能仍在执行；请先刷新分支状态，确认结果后再重试',
      retry: '重试',
      refresh: '刷新分支信息',
      repo: '仓库',
      newBranch: '新建分支',
      newBranchBase: '基于 {name} 新建',
      newBranchName: '新分支名',
      newBranchPlaceholder: '输入新分支名，例如 feat/ue-redesign',
      createAndSwitch: '创建并切换',
      creating: '创建中…',
      cancel: '取消',
      searchPlaceholder: '筛选分支，或输入新分支名…',
      searchLabel: '筛选分支',
      localGroup: '本地分支',
      remoteGroup: '远程分支',
      noBranches: '这个仓库还没有分支',
      noMatch: '没有匹配的分支',
      newFromQuery: '＋ 新建分支「{name}」',
      remoteCheckout: '检出',
      switching: '切换中…',
      checkingOut: '检出中…',
      track: '跟踪 {upstream}',
      trackSynced: '跟踪 {upstream} · 已同步',
      noUpstream: '尚未设置上游',
      inSync: '已同步',
      aheadChip: '{n} 待推送',
      behindChip: '{n} 待拉取',
      dirtyChip: '{n} 处未提交更改',
      worktreeTitle: '{total} 处更改：{staged} 已暂存，{unstaged} 未暂存，{untracked} 未跟踪，{conflicted} 冲突',
      keysSelect: '选择',
      keysSwitch: '切换',
      historyTitle: '提交历史',
      historyOpen: '查看提交历史',
      historyOpenFailed: '无法打开提交历史，请重试',
      historyUnavailable: '当前宿主未提供右栏服务',
      historyScopeLabel: '提交范围',
      historyScopeCurrent: '当前分支',
      historyScopeAll: '全部分支',
      historySearch: '搜索提交、作者、哈希',
      commitsTotal: '共 {n} 个提交',
      commitsLoaded: '已加载 {n} 个提交',
      commitsLoadedOf: '已加载 {loaded} / 共 {total} 个提交',
      commitsLoadedAll: '已加载全部 {n} 个提交',
      sortNewest: '按时间倒序',
      loadMore: '加载更多',
      loadingMore: '加载中…',
      historyLoading: '正在读取提交历史…',
      historyEmpty: '还没有提交。第一次提交之后，历史会出现在这里。',
      historyNoMatch: '没有匹配的提交',
      historyNoMatchHint: '仅在已加载的 {n} 个提交中搜索',
      historyFailed: '无法读取提交历史',
      refreshHistory: '刷新提交历史',
      commitLoading: '正在读取提交详情…',
      commitFailed: '无法读取提交详情',
      filesEmpty: '没有文件变更（可能是合并提交）',
      filesTruncated: '仅显示前 {n} 个文件',
      filesSummary: '{n} 个文件 · +{add} −{del}',
      binary: '二进制',
      copyHash: '复制完整哈希',
      copied: '已复制',
      parentLabel: '父提交',
      detailExpand: '展开',
      detailCollapse: '收起',
      justNow: '刚刚',
      minutesAgo: '{n} 分钟前',
      hoursAgo: '{n} 小时前',
      yesterday: '昨天',
      daysAgo: '{n} 天前',
      dirtyConflictTitle: '无法切换到「{target}」',
      dirtyConflictRemoteTitle: '无法检出「{target}」',
      dirtyConflictCreateTitle: '无法创建分支「{target}」',
      overwriteIntro: '以下未提交的更改会被覆盖：',
      moreFiles: '… 还有 {n} 个',
      copyCommand: '复制 git 命令',
      copiedCommand: '已复制 git 命令',
      stashAndSwitch: '暂存并切换',
      createBranchHere: '在此提交新建分支',
      branchAtCommit: '基于提交 {short} 新建分支',
      branchAtPlaceholder: '输入新分支名，例如 feat/from-commit',
      creatingBranch: '创建中…',
      branchCreated: '已创建并切换到 {name}',
      branchAtFailed: '创建分支失败',
      branchAtDirty: '工作区有未提交更改，创建并切换可能被覆盖；请先处理或使用分支切换器中的复制命令。',
      commitGone: '该提交已不可用，请刷新历史。',
      notImplemented: '该功能尚未实现',
      failSwitch: '切换失败',
      failCheckout: '检出失败',
      failCreate: '创建分支失败',
      genericErrorBody: 'git 没有完成这次操作。可展开详情查看原始输出，或复制命令到终端重试。',
      branchGoneTitle: '「{target}」已经不在了',
      branchGoneBody: '它可能刚被其他操作删除。刷新后再试。',
      timeoutTitle: '这次操作超时了',
      timeoutBody: 'git 在预期时间内没有响应。工作区可能很大，或磁盘正忙。',
      timeoutShort: '操作超时，请稍后重试',
      viewRaw: '查看详情（原始 git 输出）',
      invalidBranchName: '分支名不合法：不能以 - 开头，不能含空格或 .. ~ ^ : ? * [ \\ 等字符。',
      existsBranch: '已有同名本地分支，换个名字试试。',
      toastSwitched: '已切换到 {branch}',
      toastCreated: '已基于 {base} 创建并切换到 {name}',
      toastCheckedOut: '已检出 {branch}',
      rawLabel: '原始 git 输出',
    }
    const en = {
      branch: 'Branch',
      branchUnknown: 'Branch unknown',
      current: 'Current branch',
      detached: 'Detached HEAD',
      detachedHint: 'You are not on any branch. Create a branch at this commit or pick a local branch.',
      loadingBranches: 'Reading branch information',
      loadFailedShort: 'Branch info unavailable',
      loadFailed: 'Could not read branch information',
      staleWarning: 'Branch status may be stale. Please refresh.',
      lastSuccess: 'Last successful read {time}',
      degradedWarning: 'Some branch status could not be read. Please refresh.',
      requestFailed: 'The request failed. Please try again.',
      writeTimeout: 'The operation timed out and Git may still be running. Refresh the branch status and confirm the result before retrying.',
      retry: 'Retry',
      refresh: 'Refresh branch information',
      repo: 'Repository',
      newBranch: 'New branch',
      newBranchBase: 'Create from {name}',
      newBranchName: 'New branch name',
      newBranchPlaceholder: 'New branch name, e.g. feat/ue-redesign',
      createAndSwitch: 'Create and switch',
      creating: 'Creating…',
      cancel: 'Cancel',
      searchPlaceholder: 'Filter branches, or type a new branch name…',
      searchLabel: 'Filter branches',
      localGroup: 'Local branches',
      remoteGroup: 'Remote branches',
      noBranches: 'This repository has no branches yet',
      noMatch: 'No matching branch',
      newFromQuery: '＋ New branch “{name}”',
      remoteCheckout: 'Checkout',
      switching: 'Switching…',
      checkingOut: 'Checking out…',
      track: 'Tracking {upstream}',
      trackSynced: 'Tracking {upstream} · up to date',
      noUpstream: 'No upstream',
      inSync: 'Up to date',
      aheadChip: '{n} to push',
      behindChip: '{n} to pull',
      dirtyChip: '{n} uncommitted changes',
      worktreeTitle: '{total} changes: {staged} staged, {unstaged} unstaged, {untracked} untracked, {conflicted} conflicted',
      keysSelect: 'select',
      keysSwitch: 'switch',
      historyTitle: 'Commit history',
      historyOpen: 'View commit history',
      historyOpenFailed: 'Could not open commit history. Please try again.',
      historyUnavailable: 'This host does not provide the right-sidebar service',
      historyScopeLabel: 'Commit scope',
      historyScopeCurrent: 'Current branch',
      historyScopeAll: 'All branches',
      historySearch: 'Search commits, author, hash',
      commitsTotal: '{n} commits',
      commitsLoaded: '{n} commits loaded',
      commitsLoadedOf: '{loaded} loaded of {total} commits',
      commitsLoadedAll: 'All {n} commits loaded',
      sortNewest: 'Newest first',
      loadMore: 'Load more',
      loadingMore: 'Loading…',
      historyLoading: 'Reading commit history…',
      historyEmpty: 'No commits yet. Once the first commit lands, history will show up here.',
      historyNoMatch: 'No matching commits',
      historyNoMatchHint: 'Searching only the {n} loaded commits',
      historyFailed: 'Could not read commit history',
      refreshHistory: 'Refresh commit history',
      commitLoading: 'Reading commit details…',
      commitFailed: 'Could not read commit details',
      filesEmpty: 'No file changes (this may be a merge commit)',
      filesTruncated: 'Showing the first {n} files only',
      filesSummary: '{n} files · +{add} −{del}',
      binary: 'Binary',
      copyHash: 'Copy full hash',
      copied: 'Copied',
      parentLabel: 'Parent',
      detailExpand: 'Expand',
      detailCollapse: 'Collapse',
      justNow: 'just now',
      minutesAgo: '{n} min ago',
      hoursAgo: '{n} h ago',
      yesterday: 'yesterday',
      daysAgo: '{n} days ago',
      dirtyConflictTitle: 'Could not switch to “{target}”',
      dirtyConflictRemoteTitle: 'Could not check out “{target}”',
      dirtyConflictCreateTitle: 'Could not create branch “{target}”',
      overwriteIntro: 'These uncommitted changes would be overwritten:',
      moreFiles: '… and {n} more',
      copyCommand: 'Copy git command',
      copiedCommand: 'Git command copied',
      stashAndSwitch: 'Stash and switch',
      createBranchHere: 'Create branch at this commit',
      branchAtCommit: 'Create branch at {short}',
      branchAtPlaceholder: 'New branch name, e.g. feat/from-commit',
      creatingBranch: 'Creating…',
      branchCreated: 'Created and switched to {name}',
      branchAtFailed: 'Could not create branch',
      branchAtDirty: 'The worktree has uncommitted changes that may be overwritten; handle them first or use the copy-command action in the branch switcher.',
      commitGone: 'This commit is no longer available. Refresh the history.',
      notImplemented: 'This action is not implemented yet',
      failSwitch: 'Switch failed',
      failCheckout: 'Checkout failed',
      failCreate: 'Branch creation failed',
      genericErrorBody: 'git did not finish the operation. Expand the details for the raw output, or copy the command into a terminal and retry.',
      branchGoneTitle: '“{target}” is no longer there',
      branchGoneBody: 'It may just have been removed by another operation. Refresh and try again.',
      timeoutTitle: 'The operation timed out',
      timeoutBody: 'git did not answer in time. The worktree may be large or the disk busy.',
      timeoutShort: 'The operation timed out. Please try again.',
      viewRaw: 'View details (raw git output)',
      invalidBranchName: 'Invalid branch name: it cannot start with -, contain spaces, or use .. ~ ^ : ? * [ \\ and similar characters.',
      existsBranch: 'A local branch with this name already exists. Try another name.',
      toastSwitched: 'Switched to {branch}',
      toastCreated: 'Created from {base} and switched to {name}',
      toastCheckedOut: 'Checked out {branch}',
      rawLabel: 'Raw git output',
    }

    // ── semantic token layer + component styles ─────────────────────────────
    const CSS = `
body {
  /* UE palette is the color source of truth. Host tokens are not substituted
     for designed colors; they remain only in the surrounding DSH shell. */
  --dgb-base: #f6f7fa;
  --dgb-surface: #ffffff;
  --dgb-layer-1: #ffffff;
  --dgb-layer-2: #f1f3f7;
  --dgb-layer-3: #e8ecf3;
  --dgb-line: #e5e8ef;
  --dgb-line-strong: #d5dae4;
  --dgb-text: #1b2230;
  --dgb-muted: #646f84;
  --dgb-faint: #98a2b3;
  --dgb-brand: #4658e8;
  --dgb-brand-ink: #3546c9;
  --dgb-brand-soft: #eef1ff;
  --dgb-brand-on: #ffffff;
  --dgb-warn: #96590a;
  --dgb-warn-dot: #dd8700;
  --dgb-warn-soft: #fff3df;
  --dgb-warn-solid: #99590a;
  --dgb-warn-on: #ffffff;
  --dgb-err: #c0392b;
  --dgb-err-soft: #fdeeee;
  --dgb-ok: #1c8a58;
  --dgb-ok-soft: #e7f6ee;
  --dgb-lane-0: #5b73f5;
  --dgb-lane-1: #e0913a;
  --dgb-lane-2: #1c8a58;
  --dgb-lane-3: #c0392b;
  --dgb-lane-4: #3546c9;
  --dgb-lane-5: #96590a;
  --dgb-lane-6: #646f84;
  --dgb-lane-7: #98a2b3;
  --dgb-shadow: var(--dsw-elevation-prominent, 0 12px 32px -8px rgba(0, 0, 0, .22));
}
body[data-ds-dark-theme] {
  --dgb-base: #12141a;
  --dgb-surface: #1b1e26;
  --dgb-layer-1: #1b1e26;
  --dgb-layer-2: #232732;
  --dgb-layer-3: #2b3040;
  --dgb-line: #2b303c;
  --dgb-line-strong: #3a4050;
  --dgb-text: #e8ebf3;
  --dgb-muted: #9aa3b5;
  --dgb-faint: #6f788b;
  --dgb-brand: #8fa2ff;
  --dgb-brand-ink: #b6c3ff;
  --dgb-brand-soft: rgba(116, 136, 255, .16);
  --dgb-brand-on: #10131c;
  --dgb-warn: #f0b45e;
  --dgb-warn-dot: #f0b45e;
  --dgb-warn-soft: rgba(240, 180, 94, .13);
  --dgb-warn-solid: #f0b45e;
  --dgb-warn-on: #201605;
  --dgb-err: #ff8f8f;
  --dgb-err-soft: rgba(255, 120, 120, .12);
  --dgb-ok: #58c796;
  --dgb-ok-soft: rgba(88, 199, 150, .14);
  --dgb-lane-0: #8ea2ff;
  --dgb-lane-1: #f0b25a;
  --dgb-lane-2: #58c796;
  --dgb-lane-3: #ff8f8f;
  --dgb-lane-4: #b6c3ff;
  --dgb-lane-5: #f0b45e;
  --dgb-lane-6: #9aa3b5;
  --dgb-lane-7: #6f788b;
}

.dgb-chip, .dgb-chip *, .dgb-pop, .dgb-pop *, .dgb-toast, .dgb-toast *, .dgb-history, .dgb-history * { box-sizing: border-box; }
.dgb-ic { display: block; flex: none; }

/* chip */
.dgb-chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; max-width: 180px; padding: 0 8px; border: 0; border-radius: 8px; background: var(--dgb-layer-2); color: var(--dgb-text); font: inherit; font-size: 12px; font-weight: 500; line-height: 1; cursor: pointer; transition: background-color .12s ease, color .12s ease; flex: none; }
.dgb-chip:hover, .dgb-chip[aria-expanded="true"] { background: color-mix(in srgb, var(--dgb-layer-2) 86%, var(--dgb-brand)); color: var(--dgb-text); }
.dgb-chip:focus-visible { outline: 2px solid var(--dgb-brand); outline-offset: 1px; }
.dgb-chip > .dgb-ic { width: 14px; height: 14px; }
.dgb-chip .dgb-chip-branch { color: var(--dgb-muted); }
.dgb-chip:hover .dgb-chip-branch, .dgb-chip[aria-expanded="true"] .dgb-chip-branch { color: var(--dgb-brand); }
.dgb-chip-warn .dgb-chip-branch, .dgb-chip-warn .dgb-chip-label { color: var(--dgb-warn); }
.dgb-chip-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dgb-chip-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--dgb-warn-dot); }
.dgb-chip-delta { display: inline-flex; gap: 3px; margin-left: 1px; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; flex: none; }
.dgb-up { color: var(--dgb-brand); }
.dgb-down { color: var(--dgb-warn); }
.dgb-caret { flex: none; opacity: .7; }
.dgb-chip-skeleton { display: inline-flex; align-items: center; height: 28px; padding: 0 6px; }
.dgb-sk { display: block; background: var(--dgb-layer-2); border-radius: 6px; animation: dgb-pulse 1.4s ease-in-out infinite; }
.dgb-sk-chip { width: 72px; height: 20px; }
@keyframes dgb-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
@keyframes dgb-spin { to { transform: rotate(360deg); } }
.dgb-spinner { display: inline-block; flex: none; width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid color-mix(in srgb, var(--dgb-muted) 35%, transparent); border-top-color: var(--dgb-brand); animation: dgb-spin .8s linear infinite; }

/* floating branch switcher */
.dgb-pop { position: fixed; z-index: 90; display: flex; flex-direction: column; padding: 8px; border-radius: 14px; border: 0; background: var(--dgb-surface); color: var(--dgb-text); box-shadow: var(--dgb-shadow); font-size: 13px; line-height: 1.4; text-align: left; }
.dgb-pop:focus { outline: none; }
.dgb-pop-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 6px 8px 8px; flex: none; }
.dgb-pop-title { display: flex; align-items: center; gap: 7px; min-width: 0; font-size: 13px; font-weight: 600; color: var(--dgb-text); }
.dgb-pop-title > .dgb-ic { width: 15px; height: 15px; color: var(--dgb-muted); }
.dgb-repo-pill { min-width: 0; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 2px 6px; border-radius: 6px; background: var(--dgb-layer-2); color: var(--dgb-muted); font-size: 11px; font-weight: 500; line-height: 1.1; }
.dgb-pop-actions { display: flex; align-items: center; gap: 3px; flex: none; }
.dgb-btn { appearance: none; display: inline-flex; align-items: center; gap: 5px; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; line-height: 1; white-space: nowrap; cursor: pointer; }
.dgb-btn .dgb-ic { width: 13px; height: 13px; }
.dgb-btn-ghost { height: 28px; padding: 0 8px; border-radius: 8px; color: var(--dgb-brand-ink); font-size: 12px; font-weight: 500; }
.dgb-btn-ghost:hover, .dgb-btn-ghost[aria-expanded="true"] { background: var(--dgb-brand-soft); }
.dgb-btn-ghost:disabled { opacity: .45; cursor: default; background: transparent; }
.dgb-icon-btn { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--dgb-muted); cursor: pointer; }
.dgb-icon-btn:hover { background: var(--dgb-layer-2); color: var(--dgb-text); }
.dgb-icon-btn:disabled { opacity: .5; cursor: default; background: transparent; }
.dgb-icon-btn .dgb-ic { width: 15px; height: 15px; }
.dgb-icon-btn.is-spinning .dgb-ic { animation: dgb-spin .9s linear infinite; }
.dgb-chip:focus-visible, .dgb-icon-btn:focus-visible, .dgb-btn:focus-visible, .dgb-mini:focus-visible, .dgb-commit-main:focus-visible, .dgb-seg button:focus-visible, .dgb-disclosure:focus-visible, .dgb-row:focus-visible { outline: 2px solid var(--dgb-brand); outline-offset: 1px; }
.dgb-row:focus { outline: none; }

.dgb-summary { margin: 0 4px 8px; padding: 11px 12px 12px; border-radius: 10px; background: var(--dgb-layer-2); flex: none; }
.dgb-sum-top { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.dgb-sum-name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dgb-text); font-size: 14.5px; font-weight: 600; }
.dgb-sum-name > .dgb-ic { width: 14px; height: 14px; color: var(--dgb-brand); }
.dgb-summary-warn .dgb-sum-name, .dgb-summary-warn .dgb-sum-name > .dgb-ic { color: var(--dgb-warn); }
.dgb-sum-track { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dgb-muted); font-size: 11.5px; }
.dgb-summary-warn .dgb-sum-track { white-space: normal; }
.dgb-sum-hint { margin-top: 7px; color: var(--dgb-muted); font-size: 11.5px; line-height: 1.55; }
.dgb-tonal-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
.dgb-tonal { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 6px; font-size: 11px; font-weight: 500; line-height: 1; white-space: nowrap; }
.dgb-tonal .dgb-ic { width: 12px; height: 12px; }
.dgb-tonal .dgb-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dgb-warn-dot); }
.dgb-tonal-brand { background: var(--dgb-brand-soft); color: var(--dgb-brand-ink); }
.dgb-tonal-warn { background: var(--dgb-warn-soft); color: var(--dgb-warn); }

.dgb-field { display: flex; align-items: center; gap: 8px; height: 34px; margin: 0 4px 8px; padding: 0 10px; border: 1px solid var(--dgb-line-strong); border-radius: 9px; background: var(--dgb-surface); flex: none; }
.dgb-field:focus-within { border-color: var(--dgb-brand); box-shadow: 0 0 0 3px var(--dgb-brand-soft); }
.dgb-field > .dgb-ic { width: 14px; height: 14px; color: var(--dgb-faint); }
.dgb-field input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: 0; background: transparent; color: var(--dgb-text); font: inherit; font-size: 12.5px; }
.dgb-field input::placeholder { color: var(--dgb-faint); }
.dgb-kbd { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; min-width: 18px; height: 18px; padding: 2px 5px; border: 1px solid var(--dgb-line); border-radius: 5px; background: var(--dgb-layer-2); color: var(--dgb-faint); font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 10.5px; font-weight: 500; line-height: 1; }

.dgb-newform { margin: 0 4px 8px; padding: 10px 12px 11px; border-radius: 10px; background: var(--dgb-layer-2); flex: none; }
.dgb-newform-label { display: block; margin-bottom: 7px; color: var(--dgb-muted); font-size: 11.5px; }
.dgb-newform-row { display: flex; align-items: center; gap: 6px; }
.dgb-newform-row .dgb-input { flex: 1; min-width: 0; height: 30px; padding: 0 9px; border: 1px solid var(--dgb-line-strong); border-radius: 8px; outline: none; background: var(--dgb-surface); color: var(--dgb-text); font: inherit; font-size: 12px; }
.dgb-newform-row .dgb-input:focus { border-color: var(--dgb-brand); box-shadow: 0 0 0 3px var(--dgb-brand-soft); }
.dgb-newform-row .dgb-input::placeholder { color: var(--dgb-faint); }
.dgb-btn-brand { flex: none; height: 30px; padding: 0 10px; border-radius: 8px; background: var(--dgb-brand); color: var(--dgb-brand-on); font-size: 12px; font-weight: 500; }
.dgb-btn-brand:disabled { opacity: .55; cursor: default; }
.dgb-btn-plain { height: 28px; padding: 0 8px; border-radius: 8px; color: var(--dgb-muted); font-size: 12px; font-weight: 500; }
.dgb-btn-plain:hover { background: var(--dgb-layer-1); color: var(--dgb-text); }
.dgb-btn-copy { height: 28px; padding: 0 9px; border: 1px solid color-mix(in srgb, var(--dgb-warn-dot) 24%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--dgb-surface) 58%, transparent); color: var(--dgb-text); font-size: 12px; font-weight: 500; }
.dgb-btn-copy:hover { background: var(--dgb-surface); }
.dgb-btn-copy .dgb-ic { width: 12px; height: 12px; color: var(--dgb-muted); }
.dgb-btn-soft { flex: none; height: 28px; padding: 0 10px; border: 1px solid var(--dgb-line-strong); border-radius: 8px; background: var(--dgb-surface); color: var(--dgb-text); font-size: 12px; font-weight: 500; }
.dgb-btn-soft:hover { border-color: var(--dgb-brand); }
.dgb-btn-soft:disabled { opacity: .55; cursor: default; }
.dgb-btn-warn { flex: none; height: 28px; padding: 0 10px; border: 0; border-radius: 8px; background: var(--dgb-warn-solid); color: var(--dgb-warn-on); font-size: 12px; font-weight: 600; }
.dgb-btn-warn:disabled { opacity: .55; cursor: default; }
.dgb-tier { display: inline-flex; align-items: center; justify-content: center; height: 14px; padding: 0 4px; border-radius: 4px; background: color-mix(in srgb, currentColor 14%, transparent); font-size: 9.5px; font-weight: 700; line-height: 1; letter-spacing: .03em; }
.dgb-form-error { margin-top: 7px; color: var(--dgb-err); font-size: 11.5px; line-height: 1.5; overflow-wrap: anywhere; }

.dgb-err { margin: 0 4px 8px; padding: 12px; border: 1px solid color-mix(in srgb, var(--dgb-warn-dot) 26%, transparent); border-radius: 11px; background: var(--dgb-warn-soft); flex: none; }
.dgb-err-title { display: flex; align-items: center; gap: 7px; color: var(--dgb-warn); font-size: 12.5px; font-weight: 600; line-height: 18px; }
.dgb-err-title > .dgb-ic { width: 15px; height: 15px; }
.dgb-err-body { padding: 7px 0 0 22px; }
.dgb-err-desc { margin: 0 0 7px; color: var(--dgb-text); font-size: 11.5px; line-height: 1.55; overflow-wrap: anywhere; }
.dgb-files { display: grid; gap: 3px; margin: 0 0 10px; padding: 0; list-style: none; }
.dgb-file { display: flex; align-items: center; gap: 7px; min-width: 0; color: var(--dgb-text); font-size: 11px; line-height: 17px; }
.dgb-fbadge { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 15px; height: 15px; border-radius: 4px; background: color-mix(in srgb, var(--dgb-warn-dot) 22%, transparent); color: var(--dgb-warn); font-family: ui-monospace, Consolas, monospace; font-size: 9.5px; font-weight: 700; line-height: 1; }
.dgb-fbadge-untracked { background: color-mix(in srgb, var(--dgb-brand) 16%, transparent); color: var(--dgb-brand-ink); }
.dgb-fpath { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 10.5px; }
.dgb-files-more { padding-left: 22px; color: var(--dgb-muted); font-size: 11px; }
.dgb-err-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.dgb-disclosure { display: inline-flex; align-items: center; gap: 4px; margin-top: 9px; padding: 0; border: 0; background: transparent; color: var(--dgb-muted); font: inherit; font-size: 11px; cursor: pointer; }
.dgb-disclosure > .dgb-ic { width: 11px; height: 11px; transition: transform .12s ease; }
.dgb-disclosure > .dgb-ic.is-open { transform: rotate(90deg); }
.dgb-raw { max-height: 140px; overflow: auto; margin: 7px 0 0; padding: 8px 9px; border-radius: 7px; background: color-mix(in srgb, var(--dgb-base) 70%, transparent); color: var(--dgb-muted); font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 10.5px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }

.dgb-list { flex: 1 1 auto; min-height: 0; overflow-x: hidden; overflow-y: auto; padding: 0 4px; scrollbar-width: thin; }
.dgb-group { display: flex; align-items: center; justify-content: space-between; padding: 7px 10px 4px; color: var(--dgb-muted); font-size: 11.5px; }
.dgb-group-count { color: var(--dgb-faint); font-size: 11px; font-variant-numeric: tabular-nums; }
.dgb-row { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 44px; margin: 0; padding: 7px 10px; border: 0; border-radius: 8px; background: transparent; color: var(--dgb-text); font: inherit; text-align: left; cursor: pointer; }
.dgb-row + .dgb-row { margin-top: 1px; }
.dgb-row:hover:not(:disabled), .dgb-row.is-hl { background: var(--dgb-layer-2); }
.dgb-row[aria-selected="true"] { background: var(--dgb-brand-soft); }
.dgb-row[aria-selected="true"]:hover:not(:disabled) { background: var(--dgb-brand-soft); }
.dgb-row:disabled { cursor: default; }
.dgb-row.is-busy { background: var(--dgb-layer-2); }
.dgb-row-mark { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; color: var(--dgb-muted); }
.dgb-row[aria-selected="true"] .dgb-row-mark { color: var(--dgb-brand); }
.dgb-row-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.dgb-row-name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dgb-text); font-size: 12.5px; font-weight: 500; line-height: 16px; }
.dgb-row[aria-selected="true"] .dgb-row-name { color: var(--dgb-brand-ink); font-weight: 600; }
.dgb-row-sub { display: flex; gap: 8px; min-width: 0; color: var(--dgb-muted); font-size: 11.5px; line-height: 15px; }
.dgb-row-subj { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dgb-row-when { flex: none; color: var(--dgb-faint); }
.dgb-row-side { display: inline-flex; align-items: center; gap: 6px; flex: none; color: var(--dgb-muted); font-size: 11px; white-space: nowrap; }
.dgb-sync { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
.dgb-sync-muted { color: var(--dgb-faint); font-weight: 500; }
.dgb-row-go { width: 13px; height: 13px; color: var(--dgb-faint); }
.dgb-btn-checkout { display: inline-flex; align-items: center; justify-content: center; height: 24px; padding: 0 9px; border: 1px solid var(--dgb-line-strong); border-radius: 7px; background: var(--dgb-surface); color: var(--dgb-text); font-size: 11px; font-weight: 500; line-height: 1; white-space: nowrap; }
.dgb-row:hover:not(:disabled) .dgb-btn-checkout, .dgb-row.is-hl .dgb-btn-checkout { border-color: var(--dgb-brand); color: var(--dgb-brand-ink); }
.dgb-row-create .dgb-row-name { padding: 6px 0; color: var(--dgb-brand-ink); font-weight: 500; }
.dgb-empty { padding: 10px; color: var(--dgb-muted); font-size: 12px; }
.dgb-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 8px 4px 0; padding: 9px 4px 3px; border-top: 1px solid var(--dgb-line); flex: none; }
.dgb-link { display: inline-flex; align-items: center; gap: 5px; padding: 0; border: 0; background: transparent; color: var(--dgb-brand-ink); font: inherit; font-size: 12px; font-weight: 500; white-space: nowrap; cursor: pointer; }
.dgb-link:hover { text-decoration: underline; text-underline-offset: 2px; }
.dgb-link.is-disabled { color: var(--dgb-faint); cursor: default; }
.dgb-link.is-disabled:hover { text-decoration: none; }
.dgb-link > .dgb-ic { width: 13px; height: 13px; }
.dgb-keys { display: inline-flex; align-items: center; gap: 4px; color: var(--dgb-faint); font-size: 11px; white-space: nowrap; }
@media (max-width: 420px) { .dgb-keys { display: none; } }

/* success toast */
.dgb-toast { position: fixed; left: 50%; bottom: 108px; z-index: 95; display: inline-flex; align-items: center; gap: 7px; max-width: min(420px, calc(100vw - 32px)); padding: 9px 14px; border-radius: 10px; background: var(--dgb-text); color: var(--dgb-base); box-shadow: var(--dgb-shadow); font-size: 12.5px; font-weight: 500; line-height: 18px; transform: translateX(-50%); animation: dgb-toast-in .16s ease-out; }
.dgb-toast.is-error { background: var(--dgb-err-soft); color: var(--dgb-err); }
.dgb-toast > .dgb-ic { width: 14px; height: 14px; }
@keyframes dgb-toast-in { from { opacity: 0; transform: translate(-50%, 6px); } to { opacity: 1; transform: translate(-50%, 0); } }

/* self-drawn history dock body */
.dgb-history { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; min-width: 0; background: var(--dgb-surface); color: var(--dgb-text); font-size: 13px; line-height: 1.4; text-align: left; }
.dgb-h-tools { display: flex; align-items: center; gap: 8px; flex: none; padding: 0 12px 8px 14px; }
.dgb-seg { display: inline-flex; flex: none; padding: 2px; border-radius: 8px; background: var(--dgb-layer-2); }
.dgb-seg button { appearance: none; height: 26px; padding: 0 10px; border: 0; border-radius: 6px; background: transparent; color: var(--dgb-muted); font: inherit; font-size: 11.5px; font-weight: 500; white-space: nowrap; cursor: pointer; }
.dgb-seg button.on { background: var(--dgb-surface); color: var(--dgb-text); box-shadow: 0 1px 2px rgba(16, 24, 40, .1); }
body[data-ds-dark-theme] .dgb-seg button.on { background: var(--dgb-layer-3); box-shadow: none; }
.dgb-h-search { flex: 1 1 auto; height: 32px; margin: 0; padding: 0 9px; gap: 6px; border-color: var(--dgb-line); border-radius: 8px; }
.dgb-h-search input { font-size: 11.5px; }
.dgb-h-meta { display: flex; justify-content: space-between; gap: 8px; flex: none; padding: 3px 16px 6px; color: var(--dgb-faint); font-size: 11px; white-space: nowrap; }
.dgb-h-body { flex: 1 1 auto; min-height: 0; overflow-x: hidden; overflow-y: auto; padding: 0 8px 8px; scrollbar-width: thin; }
.dgb-commit-main { appearance: none; display: flex; align-items: center; gap: 8px; width: 100%; min-height: 40px; margin: 0; padding: 3px 6px; border: 0; border-radius: 9px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.dgb-commit-main:hover { background: var(--dgb-layer-2); }
.dgb-commit.is-open .dgb-commit-main { background: var(--dgb-layer-2); }
.dgb-lane { display: block; flex: none; width: 48px; height: 40px; overflow: visible; }
.dgb-c-body { flex: 1; min-width: 0; display: flex; flex-direction: column; padding: 3px 0; }
.dgb-c-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dgb-text); font-size: 13px; font-weight: 500; line-height: 19px; letter-spacing: .003em; }
.dgb-c-meta { display: flex; align-items: center; gap: 6px; min-width: 0; height: 18px; margin-top: 4px; overflow: hidden; color: var(--dgb-muted); font-size: 11px; white-space: nowrap; }
.dgb-c-hash { flex: none; color: var(--dgb-faint); font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 10.5px; letter-spacing: .01em; }
.dgb-c-dot { flex: none; width: 2px; height: 2px; border-radius: 50%; background: var(--dgb-faint); }
.dgb-c-author { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dgb-c-time { flex: none; color: var(--dgb-muted); }
.dgb-pill { display: inline-flex; align-items: center; gap: 3px; flex: none; max-width: 118px; height: 18px; padding: 0 6px; border: 0; border-radius: 5px; font-size: 11px; font-weight: 500; line-height: 1; white-space: nowrap; overflow: hidden; }
.dgb-pill > .dgb-ic { width: 11px; height: 11px; }
.dgb-pill-name { overflow: hidden; text-overflow: ellipsis; }
.dgb-pill-head { background: var(--dgb-brand-soft); color: var(--dgb-brand-ink); font-weight: 600; }
.dgb-pill-local { background: var(--dgb-layer-2); color: var(--dgb-muted); border: 1px solid var(--dgb-line); }
.dgb-pill-remote { color: var(--dgb-muted); border: 1px solid var(--dgb-line); }
.dgb-pill-tag { background: var(--dgb-warn-soft); color: var(--dgb-warn); }
.dgb-pill-other { background: var(--dgb-layer-2); color: var(--dgb-muted); }

.dgb-detail { margin: 0 6px 10px 56px; padding: 11px 12px 10px; border-radius: 10px; background: var(--dgb-layer-2); color: var(--dgb-text); font-size: 11.5px; }
.dgb-detail-loading { display: flex; align-items: center; gap: 7px; min-height: 44px; }
.dgb-d-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dgb-d-hash { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dgb-text); font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 10.5px; letter-spacing: .02em; }
.dgb-mini { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--dgb-muted); cursor: pointer; }
.dgb-mini:hover { background: var(--dgb-layer-3); color: var(--dgb-text); }
.dgb-mini > .dgb-ic { width: 12px; height: 12px; }
.dgb-mini-copied { flex: none; color: var(--dgb-ok); font-size: 10.5px; white-space: nowrap; }
.dgb-d-parents { display: inline-flex; align-items: center; gap: 4px; flex: none; margin-left: auto; color: var(--dgb-muted); font-size: 10.5px; white-space: nowrap; }
.dgb-parent { padding: 1px 4px; border-radius: 4px; background: var(--dgb-surface); color: var(--dgb-text); font-family: ui-monospace, Consolas, monospace; font-size: 10.5px; }
.dgb-d-who { margin-top: 5px; color: var(--dgb-muted); font-size: 11px; overflow-wrap: anywhere; }
.dgb-d-msg { margin: 8px 0 0; color: var(--dgb-text); font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; white-space: pre-wrap; }
.dgb-d-body { margin: 6px 0 0; color: var(--dgb-text); font: inherit; font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; white-space: pre-wrap; }
.dgb-d-sep { height: 1px; margin: 9px 0 7px; background: var(--dgb-line); }
.dgb-d-empty { padding: 4px 0; color: var(--dgb-muted); font-size: 11px; }
.dgb-d-files { max-height: 132px; overflow-y: auto; padding-right: 4px; scrollbar-width: thin; overscroll-behavior: contain; }
.dgb-d-files:focus-visible { outline: 2px solid var(--dgb-brand); outline-offset: 2px; border-radius: 4px; }
.dgb-f-row { display: grid; grid-template-columns: 16px minmax(0, 1fr) 62px 74px; align-items: center; gap: 6px; height: 22px; font-size: 11px; }
.dgb-f-status { color: var(--dgb-muted); font-family: ui-monospace, Consolas, monospace; font-size: 10px; font-weight: 700; }
.dgb-f-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dgb-text); font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 10.5px; }
.dgb-f-stat { color: var(--dgb-muted); font-family: ui-monospace, Consolas, monospace; font-size: 10.5px; text-align: right; white-space: nowrap; }
.dgb-f-bar { height: 4px; overflow: hidden; border-radius: 2px; background: color-mix(in srgb, var(--dgb-line-strong) 70%, transparent); }
.dgb-f-bar i { display: block; height: 100%; border-radius: 2px; background: var(--dgb-ok); }
.dgb-d-more { margin-top: 5px; color: var(--dgb-faint); font-size: 10.5px; }
.dgb-d-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 9px; color: var(--dgb-muted); font-size: 10.5px; }
.dgb-d-foot .dgb-btn-soft { height: 26px; padding: 0 9px; border-radius: 7px; font-size: 11.5px; }
.dgb-branch-form { margin-top: 10px; padding: 10px; border: 1px solid var(--dgb-line); border-radius: 8px; background: var(--dgb-surface); }
.dgb-branch-form-label { display: block; margin-bottom: 7px; color: var(--dgb-muted); font-size: 11px; line-height: 1.4; }
.dgb-branch-form-row { display: flex; align-items: center; gap: 6px; }
.dgb-branch-form-row .dgb-input { flex: 1; min-width: 0; height: 30px; padding: 0 9px; border: 1px solid var(--dgb-line-strong); border-radius: 8px; outline: none; background: var(--dgb-surface); color: var(--dgb-text); font: inherit; font-size: 12px; }
.dgb-branch-form-row .dgb-input:focus { border-color: var(--dgb-brand); box-shadow: 0 0 0 3px var(--dgb-brand-soft); }
.dgb-branch-form-row .dgb-input::placeholder { color: var(--dgb-faint); }
.dgb-branch-form-row .dgb-btn-brand { height: 30px; }
.dgb-branch-notice { display: flex; align-items: center; gap: 6px; margin-top: 9px; color: var(--dgb-ok); font-size: 11px; line-height: 1.5; }
.dgb-d-retry { display: flex; align-items: center; gap: 8px; min-height: 44px; color: var(--dgb-err); }

.dgb-h-skeleton { padding: 0 0 8px; }
.dgb-sk-row { display: flex; align-items: center; gap: 10px; height: 40px; padding: 3px 6px; }
.dgb-sk-lane { flex: none; width: 14px; height: 14px; margin-left: 5px; border-radius: 50%; }
.dgb-sk-col { flex: 1; display: flex; flex-direction: column; gap: 6px; }
.dgb-sk-title { width: 72%; height: 11px; border-radius: 4px; }
.dgb-sk-meta { width: 46%; height: 9px; border-radius: 4px; }
.dgb-state { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 32px 18px; color: var(--dgb-muted); font-size: 12px; line-height: 1.6; text-align: center; }
.dgb-state > .dgb-ic { width: 22px; height: 22px; margin-bottom: 2px; color: var(--dgb-faint); }
.dgb-state strong { color: var(--dgb-text); font-size: 12.5px; font-weight: 600; }
.dgb-state p { max-width: 340px; margin: 0; color: var(--dgb-muted); font-size: 11.5px; overflow-wrap: anywhere; }
.dgb-state .dgb-btn { margin-top: 6px; }
.dgb-state-error > .dgb-ic { color: var(--dgb-err); }
.dgb-error-line { display: flex; align-items: center; gap: 6px; margin: 0 6px 6px; padding: 6px 8px; border-radius: 8px; background: color-mix(in srgb, var(--dgb-err) 10%, transparent); color: var(--dgb-err); font-size: 11px; }
.dgb-error-line > .dgb-ic { width: 13px; height: 13px; }
.dgb-h-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex: none; padding: 10px 16px; border-top: 1px solid var(--dgb-line); color: var(--dgb-muted); font-size: 11.5px; }
.dgb-h-foot .dgb-btn-soft { height: 28px; padding: 0 12px; }
.dgb-h-foot .dgb-btn-soft .dgb-spinner { margin-right: 2px; vertical-align: -2px; }

@media (prefers-reduced-motion: reduce) {
  .dgb-sk, .dgb-spinner, .dgb-icon-btn.is-spinning .dgb-ic, .dgb-toast { animation: none !important; }
  .dgb-chip, .dgb-disclosure > .dgb-ic { transition: none !important; }
  .dgb-toast { transform: translateX(-50%); }
}
`

    // ── small helpers ───────────────────────────────────────────────────────
    /** Prefix used only for stable DOM ids within this module. */
    let uidCounter = 0

    /** Fill `{name}` placeholders in one copy template. */
    function tr(template, params) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (
        params !== null && params !== undefined && Object.hasOwn(params, key) ? String(params[key]) : match
      ))
    }

    /** Register a tab type's id or an option id without depending on useId. */
    function useStableId(prefix) {
      const ref = useRef('')
      if (ref.current === '') {
        uidCounter += 1
        ref.current = `${prefix}-${uidCounter}`
      }
      return ref.current
    }

    /**
     * Resolve one Host route against the page's own base. Leading slashes are
     * stripped so a GUI mounted under a reverse-proxy prefix keeps the request
     * under that prefix; the Electron shell forwards the same relative path to
     * the Host for `dsh-app://` pages.
     */
    function resolveUrl(path) {
      const relative = String(path).replace(/^\/+/, '')
      try {
        const base = new URL(document.baseURI)
        base.search = ''
        base.hash = ''
        if (!base.pathname.endsWith('/')) base.pathname += '/'
        return new URL(relative, base.href).toString()
      } catch {
        return `/${relative}`
      }
    }

    /**
     * One JSON call to this package's Host half. Failures carry `code`,
     * `details` and the raw git text so the UI can classify them without
     * sniffing English messages it prints to the user.
     */
    async function callHost(method, payload, t) {
      const write = WRITE_METHODS.has(method)
      const timeoutMs = write
        ? WRITE_TIMEOUT_MS
        : method === 'graph' ? GRAPH_TIMEOUT_MS : method === 'commit' ? COMMIT_TIMEOUT_MS : STATUS_TIMEOUT_MS
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeoutMs)
          : undefined
      let response
      try {
        response = await fetch(resolveUrl(`${API_PREFIX}/${method}`), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
          signal,
        })
      } catch (error) {
        const failure = new Error(
          error !== null && typeof error === 'object' && (error.name === 'TimeoutError' || error.name === 'AbortError')
            ? (write ? t('writeTimeout') : t('timeoutShort'))
            : t('requestFailed'),
        )
        failure.code = error !== null && typeof error === 'object' && (error.name === 'TimeoutError' || error.name === 'AbortError')
          ? 'timeout'
          : 'network'
        throw failure
      }
      let body
      try {
        body = await response.json()
      } catch {
        body = undefined
      }
      if (!response.ok || body === undefined || body.ok !== true) {
        const message = body?.error?.message
        const failure = new Error(typeof message === 'string' && message !== '' ? message : t('requestFailed'))
        failure.code = typeof body?.error?.code === 'string' ? body.error.code : 'request-failed'
        failure.details = body?.error?.details
        failure.status = response.status
        throw failure
      }
      return body.value
    }

    /** Coerce a Host status answer into the shape the view renders. */
    function normalizeStatus(value) {
      if (value === null || typeof value !== 'object') return { isRepo: false }
      return value
    }

    /**
     * Branch rows from a status answer. Strings are accepted too, so a page
     * with the new Client half talking to an older Host half still lists the
     * local branches instead of blanking the menu.
     */
    function normalizeBranches(value, current) {
      if (!Array.isArray(value)) return []
      const rows = []
      for (const item of value) {
        if (typeof item === 'string' && item !== '') {
          rows.push({ name: item, kind: 'local', current: item === current })
        } else if (item !== null && typeof item === 'object' && typeof item.name === 'string' && item.name !== '') {
          const kind = item.kind === 'remote' ? 'remote' : 'local'
          rows.push({
            ...item,
            kind,
            current: kind === 'local' ? (item.current === true || (current !== undefined && item.name === current)) : false,
          })
        }
      }
      return rows
    }

    /** Coerce a Host graph answer into `{ root, rows, total, hasMore, scope }`. */
    function normalizeGraph(value) {
      if (value === null || typeof value !== 'object') return { rows: [], total: undefined, hasMore: false, root: undefined }
      const rows = Array.isArray(value.rows)
        ? value.rows.filter(row => row !== null && typeof row === 'object' && typeof row.hash === 'string')
        : []
      return {
        root: typeof value.root === 'string' ? value.root : undefined,
        rows,
        total: Number.isInteger(value.total) ? value.total : undefined,
        hasMore: value.hasMore === true,
        scope: value.scope === 'head' || value.scope === 'all' ? value.scope : undefined,
      }
    }

    /** Coerce one commit-detail answer. */
    function normalizeCommit(value) {
      if (value === null || typeof value !== 'object' || typeof value.hash !== 'string') return null
      return {
        hash: value.hash,
        short: typeof value.short === 'string' ? value.short : value.hash.slice(0, 7),
        parents: Array.isArray(value.parents) ? value.parents.filter(parent => typeof parent === 'string') : [],
        author: value.author !== null && typeof value.author === 'object'
          ? { name: String(value.author.name ?? ''), email: String(value.author.email ?? ''), time: Number(value.author.time) || 0 }
          : { name: '', email: '', time: 0 },
        committer: value.committer !== null && typeof value.committer === 'object'
          ? { name: String(value.committer.name ?? ''), email: String(value.committer.email ?? ''), time: Number(value.committer.time) || 0 }
          : undefined,
        subject: typeof value.subject === 'string' ? value.subject : '',
        body: typeof value.body === 'string' ? value.body : '',
        files: Array.isArray(value.files)
          ? value.files
              .filter(file => file !== null && typeof file === 'object' && typeof file.path === 'string')
              .map(file => ({
                path: file.path,
                status: typeof file.status === 'string' && file.status !== '' ? file.status[0] : 'M',
                additions: Number.isInteger(file.additions) ? file.additions : null,
                deletions: Number.isInteger(file.deletions) ? file.deletions : null,
              }))
          : [],
        filesTruncated: value.filesTruncated === true,
      }
    }

    /** Local `YYYY-MM-DD HH:mm`, empty for a missing timestamp. */
    function formatDate(seconds) {
      if (!Number.isFinite(seconds) || seconds <= 0) return ''
      const date = new Date(seconds * 1000)
      const pad = value => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /** Friendly relative time for commit rows; dates beyond a week stay absolute. */
    function relativeTime(seconds, t, now = Date.now()) {
      if (!Number.isFinite(seconds) || seconds <= 0) return ''
      const diff = Math.max(0, Math.floor(now / 1000) - seconds)
      if (diff < 45) return t('justNow')
      if (diff < 3600) return tr(t('minutesAgo'), { n: Math.max(1, Math.round(diff / 60)) })
      if (diff < 86400) return tr(t('hoursAgo'), { n: Math.floor(diff / 3600) })
      if (diff < 172800) return t('yesterday')
      if (diff < 7 * 86400) return tr(t('daysAgo'), { n: Math.floor(diff / 86400) })
      const date = new Date(seconds * 1000)
      const pad = value => String(value).padStart(2, '0')
      const currentYear = new Date(now).getFullYear()
      return date.getFullYear() === currentYear
        ? `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
        : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }

    /** Number with thousands separators for counts in headers. */
    function formatCount(value) {
      try {
        return Number(value).toLocaleString('en-US')
      } catch {
        return String(value)
      }
    }

    /** Last path segment, used for the compact repo pill. */
    function basename(path) {
      if (typeof path !== 'string' || path === '') return ''
      const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
      return parts[parts.length - 1] || path
    }

    /** Copy text with the async clipboard, falling back to a temporary textarea. */
    async function copyText(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {
        // fall through to the legacy path
      }
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
        area.remove()
        return ok !== false
      } catch {
        return false
      }
    }

    /** Quote one argv hint shown in the error card for copy/paste in a terminal. */
    function quoteArg(value) {
      return `"${String(value).replace(/(["\\$`])/g, '\\$1')}"`
    }

    /** A copyable hint of the git command matching one failed UI action. */
    function gitCommand(root, args) {
      const prefix = typeof root === 'string' && root !== '' ? `git -C ${quoteArg(root)} ` : 'git '
      return prefix + args.map(quoteArg).join(' ')
    }

    /** Lane colour token by index; the palette itself is theme-adaptive. */
    function laneColor(index) {
      if (!Number.isInteger(index)) return 'var(--dgb-lane-0)'
      return `var(--dgb-lane-${((index % 8) + 8) % 8})`
    }

    /** Tiny pub/sub inside this module so the chip can refresh an open history tab. */
    function createBus() {
      const listeners = new Set()
      return {
        on(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        emit(event) {
          for (const listener of [...listeners]) {
            try {
              listener(event)
            } catch {
              // A listener must never break the action that emitted.
            }
          }
        },
      }
    }

    // ── icons: one 16px grid, one stroke weight ─────────────────────────────
    function Icon({ size = 14, strokeWidth = 1.5, className, children }) {
      return h(
        'svg',
        {
          className: className ? `dgb-ic ${className}` : 'dgb-ic',
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        children,
      )
    }

    function BranchIcon(props) {
      return h(
        Icon,
        { ...props },
        h('circle', { key: 'a', cx: 4.5, cy: 3.5, r: 1.7 }),
        h('circle', { key: 'b', cx: 4.5, cy: 12.5, r: 1.7 }),
        h('circle', { key: 'c', cx: 11.5, cy: 3.5, r: 1.7 }),
        h('path', { key: 'd', d: 'M4.5 5.2v5.6' }),
        h('path', { key: 'e', d: 'M11.5 5.2v1.4a3.5 3.5 0 0 1-3.5 3.5H4.5' }),
      )
    }
    function GlobeIcon(props) {
      return h(
        Icon,
        { strokeWidth: 1.35, ...props },
        h('circle', { key: 'a', cx: 8, cy: 8, r: 5.3 }),
        h('path', { key: 'b', d: 'M2.7 8h10.6' }),
        h('ellipse', { key: 'c', cx: 8, cy: 8, rx: 2.45, ry: 5.3 }),
      )
    }
    function TagIcon(props) {
      return h(
        Icon,
        { ...props },
        h('path', { key: 'a', d: 'M2.6 2.6h4.7l6.1 6.1-4.7 4.7-6.1-6.1z' }),
        h('circle', { key: 'b', cx: 5.3, cy: 5.3, r: 0.65, fill: 'currentColor', stroke: 'none' }),
      )
    }
    function PlusIcon(props) {
      return h(Icon, { ...props }, h('path', { key: 'a', d: 'M8 3.2v9.6M3.2 8h9.6' }))
    }
    function RefreshIcon(props) {
      return h(
        Icon,
        { ...props },
        h('path', { key: 'a', d: 'M12.9 8a4.9 4.9 0 1 1-1.45-3.5' }),
        h('path', { key: 'b', d: 'M12.9 2.7v2.9h-2.9' }),
      )
    }
    function CloseIcon(props) {
      return h(Icon, { ...props, strokeWidth: 1.6 }, h('path', { key: 'a', d: 'M4 4l8 8M12 4l-8 8' }))
    }
    function SearchIcon(props) {
      return h(
        Icon,
        { ...props },
        h('circle', { key: 'a', cx: 7, cy: 7, r: 4.2 }),
        h('path', { key: 'b', d: 'M10.3 10.3l3.2 3.2' }),
      )
    }
    function GraphIcon(props) {
      return h(
        Icon,
        { ...props },
        h('circle', { key: 'a', cx: 4.5, cy: 3.5, r: 1.5 }),
        h('circle', { key: 'b', cx: 4.5, cy: 8.5, r: 1.5 }),
        h('circle', { key: 'c', cx: 11.5, cy: 13, r: 1.5 }),
        h('path', { key: 'd', d: 'M4.5 5v2' }),
        h('path', { key: 'e', d: 'M4.5 10v1a2 2 0 0 0 2 2h3.5' }),
      )
    }
    function WarnIcon(props) {
      return h(
        Icon,
        { ...props },
        h('path', { key: 'a', d: 'M8 2.3l6 10.5H2z' }),
        h('path', { key: 'b', d: 'M8 6.3v3.3' }),
        h('circle', { key: 'c', cx: 8, cy: 11.3, r: 0.55, fill: 'currentColor', stroke: 'none' }),
      )
    }
    function ChevronDownIcon(props) {
      return h(Icon, { ...props }, h('path', { key: 'a', d: 'M4 6l4 4 4-4' }))
    }
    function ChevronRightIcon(props) {
      return h(Icon, { ...props }, h('path', { key: 'a', d: 'M6 4l4 4-4 4' }))
    }
    function CopyIcon(props) {
      return h(
        Icon,
        { strokeWidth: 1.4, ...props },
        h('rect', { key: 'a', x: 5.6, y: 5.6, width: 7.4, height: 7.4, rx: 1.5 }),
        h('path', { key: 'b', d: 'M10.4 5.6V4.1a1.1 1.1 0 0 0-1.1-1.1H3.9a1.1 1.1 0 0 0-1.1 1.1v5.4a1.1 1.1 0 0 0 1.1 1.1h1.2' }),
      )
    }
    function CheckIcon(props) {
      return h(Icon, { strokeWidth: 1.8, ...props }, h('path', { key: 'a', d: 'M3.2 8.4l3.1 3.1 6.5-6.8' }))
    }
    function ArrowUpSmall(props) {
      return h(Icon, { strokeWidth: 1.8, ...props }, h('path', { key: 'a', d: 'M8 13V3.4M3.8 7.6L8 3.4l4.2 4.2' }))
    }
    function ArrowDownSmall(props) {
      return h(Icon, { strokeWidth: 1.8, ...props }, h('path', { key: 'a', d: 'M8 3v9.6M3.8 8.4L8 12.6l4.2-4.2' }))
    }

    /** Re-render on locale changes; the bound translate reads the active locale. */
    function useLocaleRefresh(locale) {
      const [, bump] = useState(0)
      useEffect(() => {
        let disposed = false
        const off = locale.subscribe(() => {
          if (!disposed) bump(version => version + 1)
        })
        return () => {
          disposed = true
          if (typeof off === 'function') off()
        }
      }, [locale])
    }

    /** One commit row's lane geometry, as a single SVG. */
    function GraphLane({ row, laneCount }) {
      const height = GRAPH_ROW_HEIGHT
      const mid = height / 2
      const x = lane => 8 + lane * GRAPH_LANE_WIDTH
      const nodeX = x(row.lane)
      const links = Array.isArray(row.links) ? row.links : []
      const children = []
      for (let index = 0; index < links.length; index += 1) {
        const link = links[index]
        if (link === null || typeof link !== 'object') continue
        const from = Number.isInteger(link.from) ? link.from : null
        const to = Number.isInteger(link.to) ? link.to : null
        if (from === null && to === null) continue
        const fromX = from === null ? nodeX : x(from)
        const toX = to === null ? nodeX : x(to)
        const fromY = from === null ? mid : 0
        const toY = to === null ? mid : height
        const d = fromX === toX
          ? `M${fromX} ${fromY}L${toX} ${toY}`
          : `M${fromX} ${fromY}C${fromX} ${(fromY + toY) / 2} ${toX} ${(fromY + toY) / 2} ${toX} ${toY}`
        children.push(
          h('path', {
            key: `l${index}`,
            d,
            fill: 'none',
            stroke: laneColor(link.color),
            strokeWidth: 1.5,
            strokeLinecap: 'round',
          }),
        )
      }
      if (row.nodeFromTop === true) {
        children.push(
          h('path', {
            key: 'top',
            d: `M${nodeX} 0L${nodeX} ${mid}`,
            fill: 'none',
            stroke: laneColor(row.nodeColor),
            strokeWidth: 1.5,
            strokeLinecap: 'round',
          }),
        )
      }
      if (row.head === true) {
        children.push(
          h('circle', {
            key: 'ring',
            cx: nodeX,
            cy: mid,
            r: 5.4,
            fill: 'none',
            stroke: laneColor(row.nodeColor),
            strokeOpacity: 0.32,
            strokeWidth: 1.4,
          }),
        )
      }
      children.push(
        h('circle', {
          key: 'node',
          cx: nodeX,
          cy: mid,
          r: 3.1,
          fill: 'var(--dgb-surface)',
          stroke: laneColor(row.nodeColor),
          strokeWidth: 1.8,
        }),
      )
      return h(
        'svg',
        {
          className: 'dgb-lane',
          width: 8 + Math.max(laneCount, 1) * GRAPH_LANE_WIDTH,
          height,
          viewBox: `0 0 ${8 + Math.max(laneCount, 1) * GRAPH_LANE_WIDTH} ${height}`,
          'aria-hidden': 'true',
          focusable: 'false',
        },
        children,
      )
    }

    /** One ref pill in the history list. */
    function RefBadge({ badge }) {
      const kind = badge.kind === 'local' || badge.kind === 'remote' || badge.kind === 'tag' ? badge.kind : 'other'
      const isHead = badge.head === true || kind === 'head'
      const className = `dgb-pill ${isHead ? 'dgb-pill-head' : `dgb-pill-${kind}`}`
      const icon = kind === 'remote' ? GlobeIcon({}) : kind === 'tag' ? TagIcon({}) : BranchIcon({})
      return h(
        'span',
        { className, title: badge.name },
        icon,
        h('span', { className: 'dgb-pill-name' }, badge.name),
      )
    }

    /** Copy button with a short inline "copied" confirmation. */
    function CopyButton({ text, ariaLabel, copiedLabel }) {
      const [copied, setCopied] = useState(false)
      const timer = useRef(undefined)
      useEffect(() => () => {
        if (timer.current !== undefined) clearTimeout(timer.current)
      }, [])
      const onCopy = async () => {
        const ok = await copyText(text)
        if (!ok) return
        setCopied(true)
        if (timer.current !== undefined) clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 1500)
      }
      return h(
        React.Fragment,
        null,
        h(
          'button',
          {
            type: 'button',
            className: 'dgb-mini',
            'aria-label': ariaLabel,
            title: ariaLabel,
            onClick: onCopy,
          },
          copied ? CheckIcon({ size: 12 }) : CopyIcon({}),
        ),
        copied ? h('span', { className: 'dgb-mini-copied', role: 'status' }, copiedLabel) : null,
      )
    }

    /**
     * Build the commit-history panel for one locale binding.
     *
     * Props: `{ sessionId }`. The native right-sidebar tab supplies the frame,
     * title and close control; this component owns tools, rows, detail and footer.
     */
    function createHistoryPanel(locale, t, bus) {
      return function HistoryPanel(props) {
        useLocaleRefresh(locale)
        const sessionId = props.sessionId
        const [scope, setScope] = useState('head')
        const [query, setQuery] = useState('')
        const [rows, setRows] = useState([])
        const [root, setRoot] = useState(undefined)
        const [total, setTotal] = useState(undefined)
        const [hasMore, setHasMore] = useState(false)
        const [limit, setLimit] = useState(HISTORY_PAGE_SIZE)
        const [loading, setLoading] = useState(true)
        const [loadingMore, setLoadingMore] = useState(false)
        const [refreshing, setRefreshing] = useState(false)
        const [error, setError] = useState(null)
        const [expandedHash, setExpandedHash] = useState(null)
        const [details, setDetails] = useState({})
        const [branchFormHash, setBranchFormHash] = useState(null)
        const [branchName, setBranchName] = useState('')
        const [branchBusy, setBranchBusy] = useState(false)
        const [branchError, setBranchError] = useState('')
        const [branchNotice, setBranchNotice] = useState('')

        const seqRef = useRef(0)
        const mountedRef = useRef(true)
        const sessionRef = useRef(sessionId)
        const expandedRef = useRef(null)
        const limitRef = useRef(limit)
        const detailsRef = useRef(details)
        const branchInputRef = useRef(null)
        sessionRef.current = sessionId
        expandedRef.current = expandedHash
        limitRef.current = limit
        detailsRef.current = details

        useEffect(() => {
          mountedRef.current = true
          return () => {
            mountedRef.current = false
            seqRef.current += 1
          }
        }, [])

        const fetchGraph = useCallback((nextScope, nextLimit, mode) => {
          if (typeof sessionId !== 'string' || sessionId === '') {
            setLoading(false)
            return
          }
          const seq = seqRef.current + 1
          seqRef.current = seq
          if (mode === 'more') setLoadingMore(true)
          else if (mode === 'refresh') setRefreshing(true)
          else {
            setLoading(true)
            setRows([])
          }
          setError(null)
          callHost('graph', { sessionId, scope: nextScope, limit: nextLimit }, t).then(value => {
            if (!mountedRef.current || seq !== seqRef.current || sessionRef.current !== sessionId) return
            const graph = normalizeGraph(value)
            setRows(graph.rows)
            setRoot(graph.root)
            setTotal(graph.total)
            setHasMore(graph.hasMore)
            setLimit(nextLimit)
            setLoading(false)
            setLoadingMore(false)
            setRefreshing(false)
            if (expandedRef.current !== null && !graph.rows.some(row => row.hash === expandedRef.current)) {
              setExpandedHash(null)
            }
          }).catch(failure => {
            if (!mountedRef.current || seq !== seqRef.current || sessionRef.current !== sessionId) return
            setLoading(false)
            setLoadingMore(false)
            setRefreshing(false)
            setError({
              code: failure && failure.code ? failure.code : 'request-failed',
              message: failure && failure.message ? failure.message : t('requestFailed'),
            })
          })
        }, [sessionId, t])

        // Reload from the first page whenever the session or scope changes.
        useEffect(() => {
          if (typeof sessionId !== 'string' || sessionId === '') {
            setLoading(false)
            return
          }
          setRows([])
          setRoot(undefined)
          setTotal(undefined)
          setHasMore(false)
          setLimit(HISTORY_PAGE_SIZE)
          setExpandedHash(null)
          setDetails({})
          setQuery('')
          setBranchFormHash(null)
          setBranchName('')
          setBranchBusy(false)
          setBranchError('')
          setBranchNotice('')
          fetchGraph(scope, HISTORY_PAGE_SIZE, 'initial')
        }, [sessionId, scope, fetchGraph])

        // A successful switch or branch creation in the chip refreshes an open panel.
        useEffect(() => {
          if (typeof sessionId !== 'string' || sessionId === '') return undefined
          return bus.on(event => {
            if (event && event.type === 'changed' && event.sessionId === sessionId) {
              setDetails({})
              setExpandedHash(null)
              setBranchFormHash(null)
              setBranchName('')
              setBranchError('')
              fetchGraph(scope, limitRef.current, 'refresh')
            }
          })
        }, [bus, sessionId, scope, fetchGraph])

        const refresh = useCallback(() => {
          if (loading || refreshing || loadingMore) return
          setDetails({})
          setExpandedHash(null)
          fetchGraph(scope, limitRef.current, 'refresh')
        }, [fetchGraph, scope, loading, refreshing, loadingMore])

        const loadMore = useCallback(() => {
          if (loading || loadingMore || refreshing || !hasMore) return
          const nextLimit = Math.min(limitRef.current + HISTORY_PAGE_SIZE, HISTORY_PAGE_MAX)
          if (nextLimit <= limitRef.current) return
          fetchGraph(scope, nextLimit, 'more')
        }, [fetchGraph, scope, hasMore, loading, loadingMore, refreshing])

        const loadDetail = useCallback(hash => {
          const requestSession = sessionId
          if (typeof requestSession !== 'string' || requestSession === '') return
          setDetails(previous => ({ ...previous, [hash]: { status: 'loading' } }))
          callHost('commit', { sessionId: requestSession, hash }, t).then(value => {
            if (!mountedRef.current || sessionRef.current !== requestSession) return
            const data = normalizeCommit(value)
            setDetails(previous => ({
              ...previous,
              [hash]: data === null
                ? { status: 'error', error: { code: 'bad-response', message: t('commitFailed') } }
                : { status: 'ready', data },
            }))
          }).catch(failure => {
            if (!mountedRef.current || sessionRef.current !== requestSession) return
            setDetails(previous => ({
              ...previous,
              [hash]: {
                status: 'error',
                error: {
                  code: failure && failure.code ? failure.code : 'request-failed',
                  message: failure && failure.message ? failure.message : t('requestFailed'),
                },
              },
            }))
          })
        }, [sessionId, t])

        const toggleCommit = useCallback(row => {
          if (expandedRef.current === row.hash) {
            setExpandedHash(null)
            setBranchFormHash(null)
            setBranchError('')
            return
          }
          setExpandedHash(row.hash)
          setBranchFormHash(null)
          setBranchError('')
          const existing = detailsRef.current[row.hash]
          if (existing === undefined || existing.status === 'error') loadDetail(row.hash)
        }, [loadDetail])

        useEffect(() => {
          if (branchFormHash === null) return undefined
          const cancelFrame = scheduleFrame(() => {
            if (branchInputRef.current !== null && typeof branchInputRef.current.focus === 'function') branchInputRef.current.focus()
          })
          return cancelFrame
        }, [branchFormHash])

        const openBranchForm = hash => {
          setBranchFormHash(hash)
          setBranchName('')
          setBranchError('')
          setBranchNotice('')
        }

        const cancelBranchForm = () => {
          if (branchBusy) return
          setBranchFormHash(null)
          setBranchName('')
          setBranchError('')
        }

        const submitBranchAt = row => {
          if (branchBusy) return
          const name = branchName.trim()
          if (name === '' || name.startsWith('-') || /[\u0000-\u0020\u007f]/.test(name)) {
            setBranchError(t('invalidBranchName'))
            return
          }
          const requestSession = sessionId
          setBranchBusy(true)
          setBranchError('')
          setBranchNotice('')
          callHost('createBranchAt', { sessionId: requestSession, hash: row.hash, name }, t).then(() => {
            if (!mountedRef.current || sessionRef.current !== requestSession) return
            setBranchBusy(false)
            setBranchFormHash(null)
            setBranchName('')
            setBranchNotice(tr(t('branchCreated'), { name }))
            bus.emit({ type: 'changed', sessionId: requestSession })
          }).catch(failure => {
            if (!mountedRef.current || sessionRef.current !== requestSession) return
            setBranchBusy(false)
            const code = failure && failure.code
            if (code === 'branch-exists') setBranchError(t('existsBranch'))
            else if (code === 'bad-branch') setBranchError(t('invalidBranchName'))
            else if (code === 'unknown-commit') setBranchError(t('commitGone'))
            else if (code === 'dirty-conflict') setBranchError(t('branchAtDirty'))
            else if (code === 'timeout') setBranchError(t('writeTimeout'))
            else if (code === 'git-timeout') setBranchError(t('timeoutBody'))
            else setBranchError(t('branchAtFailed'))
          })
        }

        const needle = query.trim().toLowerCase()
        const filteredRows = useMemo(() => {
          if (needle === '') return rows
          return rows.filter(row => {
            const fields = [row.subject, row.author, row.hash, row.short]
            if (fields.some(field => typeof field === 'string' && field.toLowerCase().includes(needle))) return true
            if (Array.isArray(row.refs)) {
              return row.refs.some(ref => ref !== null && typeof ref === 'object' && typeof ref.name === 'string' && ref.name.toLowerCase().includes(needle))
            }
            return false
          })
        }, [rows, needle])

        const laneCount = useMemo(
          () => rows.reduce((widest, row) => Math.max(widest, Number.isInteger(row.laneCount) ? row.laneCount : 1), 1),
          [rows],
        )

        const refRank = ref => ref.head === true ? 0 : ref.kind === 'tag' ? 1 : ref.kind === 'remote' ? 2 : ref.kind === 'local' ? 3 : 4

        const renderFileRow = file => {
          const binary = file.additions === null || file.deletions === null
          const additions = file.additions ?? 0
          const deletions = file.deletions ?? 0
          const changed = additions + deletions
          const addPct = changed > 0 ? Math.max(0, Math.round((additions / changed) * 100)) : 0
          return h(
            'div',
            { key: file.path, className: 'dgb-f-row' },
            h('span', { className: 'dgb-f-status' }, file.status),
            h('code', { className: 'dgb-f-name', title: file.path }, file.path),
            h('span', { className: 'dgb-f-stat' }, binary ? t('binary') : `+${additions} −${deletions}`),
            binary ? null : h('span', { className: 'dgb-f-bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${addPct}%` } })),
          )
        }

        const renderDetail = (row, entry) => {
          if (entry === undefined || entry.status === 'loading') {
            return h(
              'div',
              { className: 'dgb-detail dgb-detail-loading', role: 'status' },
              h('span', { className: 'dgb-spinner', 'aria-hidden': 'true' }),
              h('span', null, t('commitLoading')),
            )
          }
          if (entry.status === 'error') {
            return h(
              'div',
              { className: 'dgb-detail dgb-d-retry', role: 'alert' },
              WarnIcon({ size: 15 }),
              h('span', null, `${t('commitFailed')}${entry.error && entry.error.message ? ` · ${entry.error.message}` : ''}`),
              h('button', { type: 'button', className: 'dgb-btn dgb-btn-soft', onClick: () => loadDetail(row.hash) }, t('retry')),
            )
          }
          const data = entry.data
          let additions = 0
          let deletions = 0
          let counted = 0
          for (const file of data.files) {
            if (file.additions !== null && file.deletions !== null) {
              additions += file.additions
              deletions += file.deletions
              counted += 1
            }
          }
          const who = `${data.author.name}${data.author.email ? ` <${data.author.email}>` : ''}${formatDate(data.author.time) ? ` · ${formatDate(data.author.time)}` : ''}`
          const filesSummaryText = tr(t('filesSummary'), { n: data.files.length, add: additions, del: deletions })
          const filesBlock = data.files.length === 0
            ? h('div', { className: 'dgb-d-empty' }, t('filesEmpty'))
            : h(
                'div',
                { key: 'files', className: 'dgb-d-files', role: 'region', tabIndex: 0, 'aria-label': filesSummaryText },
                data.files.map(renderFileRow),
              )
          return h(
            'div',
            { className: 'dgb-detail' },
            h(
              'div',
              { className: 'dgb-d-top' },
              h('code', { className: 'dgb-d-hash', title: data.hash }, data.hash),
              h(CopyButton, { text: data.hash, ariaLabel: t('copyHash'), copiedLabel: t('copied') }),
              data.parents.length > 0
                ? h('span', { className: 'dgb-d-parents' }, t('parentLabel'), ...data.parents.map(parent => h('span', { key: parent, className: 'dgb-parent' }, parent.slice(0, 7))))
                : null,
            ),
            h('div', { className: 'dgb-d-who' }, who),
            h('p', { className: 'dgb-d-msg' }, data.subject || row.subject || ''),
            data.body !== '' ? h('pre', { className: 'dgb-d-body' }, data.body) : null,
            h('div', { className: 'dgb-d-sep' }),
            filesBlock,
            data.filesTruncated ? h('div', { className: 'dgb-d-more' }, tr(t('filesTruncated'), { n: data.files.length })) : null,
            h(
              'div',
              { className: 'dgb-d-foot' },
              h('span', null, counted > 0 ? filesSummaryText : ''),
              h(
                'button',
                { type: 'button', className: 'dgb-btn dgb-btn-soft', onClick: () => openBranchForm(row.hash) },
                PlusIcon({ size: 12 }),
                t('createBranchHere'),
              ),
            ),
            branchFormHash === row.hash
              ? h(
                  'div',
                  { className: 'dgb-branch-form' },
                  h('label', { className: 'dgb-branch-form-label', htmlFor: `dgb-branch-at-${row.hash}` }, tr(t('branchAtCommit'), { short: row.short || row.hash.slice(0, 7) })),
                  h(
                    'div',
                    { className: 'dgb-branch-form-row' },
                    h('input', {
                      id: `dgb-branch-at-${row.hash}`,
                      ref: branchInputRef,
                      className: 'dgb-input',
                      type: 'text',
                      value: branchName,
                      placeholder: t('branchAtPlaceholder'),
                      'aria-label': t('newBranchName'),
                      disabled: branchBusy,
                      onChange: event => {
                        setBranchName(event.target.value)
                        setBranchError('')
                      },
                      onKeyDown: event => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          event.stopPropagation()
                          submitBranchAt(row)
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          event.stopPropagation()
                          cancelBranchForm()
                        }
                      },
                    }),
                    h(
                      'button',
                      { type: 'button', className: 'dgb-btn dgb-btn-brand', disabled: branchBusy, onClick: () => submitBranchAt(row) },
                      branchBusy ? t('creatingBranch') : t('createAndSwitch'),
                    ),
                    h('button', { type: 'button', className: 'dgb-btn dgb-btn-plain', disabled: branchBusy, onClick: cancelBranchForm }, t('cancel')),
                  ),
                  branchError !== '' ? h('div', { className: 'dgb-form-error', role: 'alert' }, branchError) : null,
                )
              : null,
            branchNotice !== '' && branchFormHash !== row.hash
              ? h('div', { className: 'dgb-branch-notice', role: 'status' }, CheckIcon({ size: 13 }), h('span', null, branchNotice))
              : null,
          )
        }

        const renderCommit = row => {
          const expanded = expandedHash === row.hash
          const refs = Array.isArray(row.refs)
            ? row.refs.filter(ref => ref !== null && typeof ref === 'object' && typeof ref.name === 'string')
            : []
          const ordered = refs.map(ref => ({ name: ref.name, kind: ref.kind, head: ref.head === true }))
          if (row.head === true && !refs.some(ref => ref.head === true)) {
            ordered.push({ name: 'HEAD', kind: 'head', head: true })
          }
          ordered.sort((left, right) => refRank(left) - refRank(right))
          const visibleRefs = ordered.slice(0, 3)
          const foldedRefs = ordered.slice(3)
          const metaParts = visibleRefs.map((ref, index) => h(RefBadge, { key: `ref:${ref.kind}:${ref.name}:${index}`, badge: ref }))
          if (foldedRefs.length > 0) {
            metaParts.push(h('span', { key: 'refs-more', className: 'dgb-pill dgb-pill-other', title: foldedRefs.map(ref => ref.name).join(', ') }, `+${foldedRefs.length}`))
          }
          metaParts.push(h('span', { key: 'hash', className: 'dgb-c-hash' }, row.short || row.hash.slice(0, 7)))
          if (typeof row.author === 'string' && row.author !== '') {
            metaParts.push(h('span', { key: 'dot-a', className: 'dgb-c-dot' }))
            metaParts.push(h('span', { key: 'author', className: 'dgb-c-author' }, row.author))
          }
          const timeText = relativeTime(row.time, t)
          if (timeText !== '') {
            metaParts.push(h('span', { key: 'dot-t', className: 'dgb-c-dot' }))
            metaParts.push(h('span', { key: 'time', className: 'dgb-c-time', title: formatDate(row.time) }, timeText))
          }
          return h(
            'div',
            { key: row.hash, className: `dgb-commit${expanded ? ' is-open' : ''}` },
            h(
              'button',
              {
                type: 'button',
                className: 'dgb-commit-main',
                'aria-expanded': expanded ? 'true' : 'false',
                title: expanded ? t('detailCollapse') : t('detailExpand'),
                onClick: () => toggleCommit(row),
              },
              h(GraphLane, { row, laneCount }),
              h(
                'span',
                { className: 'dgb-c-body' },
                h('span', { className: 'dgb-c-title', title: row.subject || '' }, row.subject || '—'),
                h('span', { className: 'dgb-c-meta' }, ...metaParts),
              ),
            ),
            expanded ? renderDetail(row, details[row.hash]) : null,
          )
        }

        const tools = h(
          'div',
          { className: 'dgb-h-tools' },
          h(
            'div',
            { className: 'dgb-seg', role: 'group', 'aria-label': t('historyScopeLabel') },
            h('button', { type: 'button', className: scope === 'head' ? 'on' : '', 'aria-pressed': scope === 'head' ? 'true' : 'false', onClick: () => setScope('head') }, t('historyScopeCurrent')),
            h('button', { type: 'button', className: scope === 'all' ? 'on' : '', 'aria-pressed': scope === 'all' ? 'true' : 'false', onClick: () => setScope('all') }, t('historyScopeAll')),
          ),
          h(
            'label',
            { className: 'dgb-field dgb-h-search' },
            SearchIcon({}),
            h('input', {
              type: 'search',
              value: query,
              placeholder: t('historySearch'),
              'aria-label': t('historySearch'),
              onChange: event => setQuery(event.target.value),
            }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: `dgb-icon-btn${loading || refreshing ? ' is-spinning' : ''}`,
              'aria-label': t('refreshHistory'),
              title: t('refreshHistory'),
              disabled: loading || refreshing || loadingMore,
              onClick: refresh,
            },
            RefreshIcon({}),
          ),
        )

        const metaLeft = loading && rows.length === 0
          ? ''
          : total !== undefined
            ? tr(t('commitsTotal'), { n: formatCount(total) })
            : rows.length > 0 ? tr(t('commitsLoaded'), { n: formatCount(rows.length) }) : ''
        const meta = h(
          'div',
          { className: 'dgb-h-meta' },
          h('span', null, metaLeft),
          h('span', null, `${t(scope === 'head' ? 'historyScopeCurrent' : 'historyScopeAll')} · ${t('sortNewest')}`),
        )

        const bodyChildren = []
        if (error !== null && rows.length > 0) {
          bodyChildren.push(
            h('div', { key: 'error-line', className: 'dgb-error-line', role: 'alert' }, WarnIcon({ size: 13 }), h('span', null, `${t('historyFailed')} · ${error.message}`)),
          )
        }
        if (loading && rows.length === 0) {
          const skeletonRows = []
          for (let index = 0; index < 8; index += 1) {
            skeletonRows.push(
              h(
                'div',
                { key: `sk${index}`, className: 'dgb-sk-row' },
                h('span', { className: 'dgb-sk dgb-sk-lane' }),
                h('span', { className: 'dgb-sk-col' }, h('span', { className: 'dgb-sk dgb-sk-title' }), h('span', { className: 'dgb-sk dgb-sk-meta' })),
              ),
            )
          }
          bodyChildren.push(h('div', { key: 'skeleton', className: 'dgb-h-skeleton', 'aria-busy': 'true', 'aria-label': t('historyLoading') }, skeletonRows))
        } else if (error !== null && rows.length === 0) {
          bodyChildren.push(
            h(
              'div',
              { key: 'error', className: 'dgb-state dgb-state-error', role: 'alert' },
              WarnIcon({ size: 22 }),
              h('strong', null, t('historyFailed')),
              h('p', null, error.message),
              h('button', { type: 'button', className: 'dgb-btn dgb-btn-soft', onClick: () => fetchGraph(scope, HISTORY_PAGE_SIZE, 'initial') }, t('retry')),
            ),
          )
        } else if (rows.length === 0) {
          bodyChildren.push(
            h('div', { key: 'empty', className: 'dgb-state' }, GraphIcon({ size: 22 }), h('strong', null, t('historyEmpty'))),
          )
        } else if (filteredRows.length === 0) {
          bodyChildren.push(
            h(
              'div',
              { key: 'no-match', className: 'dgb-state' },
              SearchIcon({ size: 22 }),
              h('strong', null, t('historyNoMatch')),
              h('p', null, tr(t('historyNoMatchHint'), { n: formatCount(rows.length) })),
            ),
          )
        } else {
          for (const row of filteredRows) bodyChildren.push(renderCommit(row))
        }
        const body = h('div', { className: 'dgb-h-body' }, bodyChildren)

        let foot = null
        if (rows.length > 0) {
          const canLoadMore = hasMore && limit < HISTORY_PAGE_MAX
          const countLabel = !hasMore
            ? tr(t('commitsLoadedAll'), { n: formatCount(rows.length) })
            : total !== undefined
              ? tr(t('commitsLoadedOf'), { loaded: formatCount(rows.length), total: formatCount(total) })
              : tr(t('commitsLoaded'), { n: formatCount(rows.length) })
          foot = h(
            'div',
            { className: 'dgb-h-foot' },
            h('span', null, countLabel),
            canLoadMore
              ? h(
                  'button',
                  { type: 'button', className: 'dgb-btn dgb-btn-soft', disabled: loadingMore, onClick: loadMore },
                  loadingMore ? h(React.Fragment, null, h('span', { className: 'dgb-spinner', 'aria-hidden': 'true' }), t('loadingMore')) : t('loadMore'),
                )
              : null,
          )
        }

        return h(
          'section',
          {
            className: 'dgb-history',
            'aria-label': t('historyTitle'),
            'data-dgb-history': 'docked',
          },
          tools,
          meta,
          body,
          foot,
        )
      }
    }

    /** Schedule a callback on the next animation frame, or a timer when no rAF exists. */
    function scheduleFrame(callback) {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        const id = window.requestAnimationFrame(callback)
        return () => window.cancelAnimationFrame(id)
      }
      const id = setTimeout(callback, 0)
      return () => clearTimeout(id)
    }

    /**
     * Build the composer chip and its branch-switcher popover.
     *
     * @param locale - locale service (`subscribe`).
     * @param t - translate function bound to the plugin namespace.
     * @param options - `{ bus, openSidebar }`.
     */
    function createChip(locale, t, options) {
      return function GitBranchChip(props) {
        useLocaleRefresh(locale)
        const sessionId = props.sessionId
        // The composer toolbar is a CSS size container, so a `position: fixed`
        // child would anchor to the toolbar instead of the viewport. Render
        // floating surfaces through the Slot standard Portal when one exists.
        const Portal = typeof props.useDocumentPortal === 'function' ? props.useDocumentPortal() : React.Fragment

        const [status, setStatus] = useState(undefined)
        const [loadError, setLoadError] = useState(null)
        const [lastSuccessAt, setLastSuccessAt] = useState(undefined)
        const [reloadKey, setReloadKey] = useState(0)
        const [refreshing, setRefreshing] = useState(false)
        const [open, setOpen] = useState(false)
        const [query, setQuery] = useState('')
        const [highlight, setHighlight] = useState(0)
        const [anchor, setAnchor] = useState(undefined)
        const [busy, setBusy] = useState('')
        const [failure, setFailure] = useState(null)
        const [creating, setCreating] = useState(false)
        const [newName, setNewName] = useState('')
        const [newError, setNewError] = useState('')
        const [newBusy, setNewBusy] = useState(false)
        const [showRaw, setShowRaw] = useState(false)
        const [commandCopied, setCommandCopied] = useState(false)
        const [toast, setToast] = useState(null)
        const buttonRef = useRef(null)
        const menuRef = useRef(null)
        const inputRef = useRef(null)
        const newInputRef = useRef(null)
        const copyTimerRef = useRef(undefined)
        const requestSeqRef = useRef(0)
        const openRef = useRef(open)
        openRef.current = open
        const baseId = useStableId('dgb')

        const focusChip = useCallback(() => {
          const element = buttonRef.current
          if (element !== null && typeof element.focus === 'function') element.focus()
        }, [])

        const closeMenu = useCallback(returnFocus => {
          setOpen(false)
          setCreating(false)
          setNewError('')
          setFailure(null)
          setShowRaw(false)
          if (returnFocus === true && buttonRef.current !== null && typeof buttonRef.current.focus === 'function') {
            buttonRef.current.focus()
          }
        }, [])

        const refresh = () => setReloadKey(key => key + 1)

        /** Position the popover above the chip when there is room, otherwise below. */
        const placeMenu = useCallback(() => {
          const element = buttonRef.current
          if (element === null) return
          const rect = element.getBoundingClientRect()
          const vw = typeof window.innerWidth === 'number' && window.innerWidth > 0 ? window.innerWidth : 1024
          const vh = typeof window.innerHeight === 'number' && window.innerHeight > 0 ? window.innerHeight : 768
          const width = Math.min(424, Math.max(240, vw - 16))
          const left = Math.max(8, Math.min(rect.left, vw - width - 8))
          const gap = 8
          const roomAbove = rect.top - gap - 8
          const roomBelow = vh - rect.bottom - gap - 8
          const above = roomAbove >= 260 || roomAbove >= roomBelow
          const available = above ? roomAbove : roomBelow
          const maxHeight = Math.max(160, Math.min(560, available))
          if (above) {
            setAnchor({ left, width, maxHeight, bottom: vh - rect.top + gap, placement: 'above' })
          } else {
            setAnchor({ left, width, maxHeight, top: rect.bottom + gap, placement: 'below' })
          }
        }, [])

        // A new session must not show the previous session's branch, menu or
        // toast while its own first read is in flight.
        useEffect(() => {
          setStatus(undefined)
          setLoadError(null)
          setLastSuccessAt(undefined)
          setOpen(false)
          setFailure(null)
          setQuery('')
          setHighlight(0)
          setBusy('')
          setCreating(false)
          setNewName('')
          setNewError('')
          setNewBusy(false)
          setShowRaw(false)
          setCommandCopied(false)
          setToast(null)
        }, [sessionId])

        // Poll the Host while the session is on screen. A transient failure keeps
        // the last good answer (the chip never blanks out on a hiccup).
        useEffect(() => {
          if (typeof sessionId !== 'string' || sessionId === '') return undefined
          let disposed = false
          let inFlight = false
          let timer
          const load = showSpinner => {
            if (inFlight) return
            inFlight = true
            const seq = ++requestSeqRef.current
            if (showSpinner) setRefreshing(true)
            callHost('status', { sessionId }, t).then(value => {
              if (disposed || seq !== requestSeqRef.current) return
              setStatus(normalizeStatus(value))
              setLastSuccessAt(Date.now())
              setLoadError(null)
              setRefreshing(false)
            }).catch(error => {
              if (disposed || seq !== requestSeqRef.current) return
              setLoadError({
                code: error && error.code ? error.code : 'request-failed',
                message: error && error.message ? error.message : t('requestFailed'),
              })
              setRefreshing(false)
            }).finally(() => {
              inFlight = false
            })
          }
          load(true)
          timer = window.setInterval(() => load(false), POLL_MS)
          const onFocus = () => load(false)
          const onVisible = () => {
            if (document.visibilityState !== 'hidden') load(false)
          }
          window.addEventListener('focus', onFocus)
          document.addEventListener('visibilitychange', onVisible)
          return () => {
            disposed = true
            requestSeqRef.current += 1
            window.clearInterval(timer)
            window.removeEventListener('focus', onFocus)
            document.removeEventListener('visibilitychange', onVisible)
          }
        }, [sessionId, reloadKey, t])

        useEffect(() => () => {
          if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
        }, [])

        useEffect(() => {
          setShowRaw(false)
          setCommandCopied(false)
        }, [failure])

        useEffect(() => {
          if (toast === null) return undefined
          const timer = window.setTimeout(() => setToast(null), 2600)
          return () => window.clearTimeout(timer)
        }, [toast])

        // While the popover is open: outside pointer dismisses; Escape closes
        // the inline form first, then the popover (returning focus to the chip);
        // resize/scroll keep the fixed panel glued to the chip; the search field
        // takes focus (or the new-branch input while that form is open).
        useEffect(() => {
          if (!open) return undefined
          const onPointerDown = event => {
            const target = event.target
            if (menuRef.current !== null && target !== null && typeof menuRef.current.contains === 'function' && menuRef.current.contains(target)) return
            if (buttonRef.current !== null && target !== null && typeof buttonRef.current.contains === 'function' && buttonRef.current.contains(target)) return
            closeMenu(false)
          }
          const onKeyDown = event => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            if (creating) {
              setCreating(false)
              setNewError('')
              return
            }
            closeMenu(true)
          }
          const onLayout = () => placeMenu()
          document.addEventListener('pointerdown', onPointerDown, true)
          document.addEventListener('keydown', onKeyDown, true)
          window.addEventListener('resize', onLayout)
          window.addEventListener('scroll', onLayout, true)
          const cancelFrame = scheduleFrame(() => {
            if (creating && newInputRef.current !== null && typeof newInputRef.current.focus === 'function') {
              newInputRef.current.focus()
            } else if (inputRef.current !== null && typeof inputRef.current.focus === 'function') {
              inputRef.current.focus()
            } else if (menuRef.current !== null && typeof menuRef.current.focus === 'function') {
              menuRef.current.focus()
            }
          })
          return () => {
            cancelFrame()
            document.removeEventListener('pointerdown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown, true)
            window.removeEventListener('resize', onLayout)
            window.removeEventListener('scroll', onLayout, true)
          }
        }, [open, creating, placeMenu, closeMenu])

        const isRepo = status !== undefined && status !== null && status.isRepo === true
        const detached = isRepo && status.detached === true
        const degraded = isRepo && Array.isArray(status.degraded) && status.degraded.length > 0
        const stale = status !== undefined && loadError !== null
        const current = isRepo && typeof status.branch === 'string' && status.branch !== '' ? status.branch : undefined
        const branches = useMemo(() => normalizeBranches(isRepo ? status.branches : [], current), [isRepo, status, current])
        const localBranches = useMemo(() => branches.filter(branch => branch.kind === 'local'), [branches])
        const remoteBranches = useMemo(() => branches.filter(branch => branch.kind === 'remote'), [branches])
        const currentBranch = current !== undefined
          ? localBranches.find(branch => branch.name === current) ?? localBranches.find(branch => branch.current === true)
          : undefined
        const rawWorktree = isRepo && status.worktree !== null && typeof status.worktree === 'object' ? status.worktree : {}
        const worktree = { ...DEFAULT_WORKTREE, ...rawWorktree }
        const dirtyTotal = Number.isInteger(worktree.total) && worktree.total > 0 ? worktree.total : 0
        const ahead = Number.isInteger(currentBranch?.ahead) && currentBranch.ahead > 0 ? currentBranch.ahead : 0
        const behind = Number.isInteger(currentBranch?.behind) && currentBranch.behind > 0 ? currentBranch.behind : 0
        const hasUpstream = currentBranch !== undefined && typeof currentBranch.upstream === 'string' && currentBranch.upstream !== ''
        const repoName = isRepo && typeof status.root === 'string' ? basename(status.root) : ''
        const label = detached
          ? typeof status.commit === 'string' && status.commit !== '' ? `HEAD@${status.commit}` : t('detached')
          : current ?? t('branchUnknown')
        const warningTitle = stale
          ? `${t('staleWarning')}${lastSuccessAt ? ` · ${tr(t('lastSuccess'), { time: new Date(lastSuccessAt).toLocaleTimeString() })}` : ''}`
          : degraded ? t('degradedWarning') : ''
        const chipTitle = `${typeof status?.root === 'string' ? `${t('repo')}: ${status.root}` : label}${warningTitle !== '' ? ` · ${warningTitle}` : ''}`
        const worktreeTitle = tr(t('worktreeTitle'), {
          total: dirtyTotal,
          staged: Number.isInteger(worktree.staged) ? worktree.staged : 0,
          unstaged: Number.isInteger(worktree.unstaged) ? worktree.unstaged : 0,
          untracked: Number.isInteger(worktree.untracked) ? worktree.untracked : 0,
          conflicted: Number.isInteger(worktree.conflicted) ? worktree.conflicted : 0,
        })

        const needle = query.trim().toLowerCase()
        const trimmedQuery = query.trim()
        const filteredLocal = needle === '' ? localBranches : localBranches.filter(branch => branch.name.toLowerCase().includes(needle))
        const filteredRemote = needle === '' ? remoteBranches : remoteBranches.filter(branch => branch.name.toLowerCase().includes(needle))
        const optionEntries = []
        for (const branch of filteredLocal) optionEntries.push({ key: `local:${branch.name}`, kind: 'local', branch })
        for (const branch of filteredRemote) optionEntries.push({ key: `remote:${branch.name}`, kind: 'remote', branch })
        const showCreateOption = trimmedQuery !== '' && filteredLocal.length === 0 && filteredRemote.length === 0 && isRepo && !creating
        if (showCreateOption) optionEntries.push({ key: 'create-query', kind: 'create', name: trimmedQuery })
        const activeIndex = optionEntries.length === 0 ? -1 : Math.min(Math.max(highlight, 0), optionEntries.length - 1)
        const optionIndexByKey = new Map(optionEntries.map((entry, index) => [entry.key, index]))
        const optionId = index => `${baseId}-opt-${index}`

        const showToast = (message, tone = 'success') => setToast({ message, tone })

        /** Classify a failed action into the copy and optional file list the error card shows. */
        const buildFailure = (actionKind, target, error, extras) => {
          const code = error && typeof error.code === 'string' ? error.code : 'git-error'
          const raw = error && typeof error.message === 'string' ? error.message : ''
          const details = error && error.details !== null && typeof error.details === 'object' ? error.details : null
          let title
          let description
          let files = []
          if (code === 'dirty-conflict') {
            const titleKey = actionKind === 'remote' ? 'dirtyConflictRemoteTitle' : actionKind === 'create' ? 'dirtyConflictCreateTitle' : 'dirtyConflictTitle'
            title = tr(t(titleKey), { target })
            description = t('overwriteIntro')
            const list = details !== null && Array.isArray(details.files) ? details.files : []
            files = list
              .filter(file => file !== null && typeof file === 'object' && typeof file.path === 'string')
              .map(file => ({ path: file.path, status: typeof file.status === 'string' && file.status !== '' ? file.status[0] : 'M' }))
          } else if (code === 'branch-exists') {
            title = tr(t('dirtyConflictCreateTitle'), { target })
            description = t('existsBranch')
          } else if (code === 'bad-branch') {
            title = tr(t('dirtyConflictCreateTitle'), { target })
            description = t('invalidBranchName')
          } else if (code === 'unknown-branch' || code === 'branch-gone' || code === 'unknown-commit') {
            title = tr(t('branchGoneTitle'), { target })
            description = t('branchGoneBody')
          } else if (code === 'timeout') {
            title = t('timeoutTitle')
            description = t('writeTimeout')
          } else if (code === 'git-timeout') {
            title = t('timeoutTitle')
            description = t('timeoutBody')
          } else {
            title = t(actionKind === 'remote' ? 'failCheckout' : actionKind === 'create' ? 'failCreate' : 'failSwitch')
            description = t('genericErrorBody')
          }
          return {
            code,
            actionKind,
            target,
            title,
            description,
            files,
            raw,
            command: extras && typeof extras.command === 'string' ? extras.command : '',
            details,
          }
        }

        const notifyChanged = () => {
          options.bus.emit({ type: 'changed', sessionId })
        }

        const switchLocal = branch => {
          if (busy !== '' || newBusy) return
          const key = `local:${branch.name}`
          const root = isRepo ? status.root : undefined
          const command = gitCommand(root, ['checkout', branch.name])
          setBusy(key)
          setFailure(null)
          setShowRaw(false)
          callHost('checkout', { sessionId, branch: branch.name }, t).then(value => {
            setStatus(normalizeStatus(value))
            setLastSuccessAt(Date.now())
            setLoadError(null)
            setBusy('')
            setOpen(false)
            setCreating(false)
            setNewError('')
            notifyChanged()
            showToast(tr(t('toastSwitched'), { branch: branch.name }))
            scheduleFrame(focusChip)
          }).catch(error => {
            setBusy('')
            setFailure(buildFailure('switch', branch.name, error, { command, root }))
            if (!openRef.current) {
              placeMenu()
              setOpen(true)
            }
          })
        }

        const checkoutRemote = branch => {
          if (busy !== '' || newBusy) return
          const remoteName = branch.name
          const slash = remoteName.indexOf('/')
          const guessedLocal = slash >= 0 ? remoteName.slice(slash + 1) : remoteName
          const root = isRepo ? status.root : undefined
          const command = gitCommand(root, ['checkout', '-b', guessedLocal, '--track', remoteName])
          setBusy(`remote:${remoteName}`)
          setFailure(null)
          setShowRaw(false)
          callHost('checkoutRemote', { sessionId, branch: remoteName }, t).then(value => {
            const next = normalizeStatus(value)
            setStatus(next)
            setLastSuccessAt(Date.now())
            setLoadError(null)
            setBusy('')
            setOpen(false)
            setCreating(false)
            setNewError('')
            notifyChanged()
            const resulting = typeof next.branch === 'string' && next.branch !== '' ? next.branch : guessedLocal
            showToast(tr(t('toastCheckedOut'), { branch: resulting }))
            scheduleFrame(focusChip)
          }).catch(error => {
            setBusy('')
            setFailure(buildFailure('remote', remoteName, error, { command, root }))
            if (!openRef.current) {
              placeMenu()
              setOpen(true)
            }
          })
        }

        const beginCreate = prefill => {
          if (busy !== '' || newBusy) return
          setCreating(true)
          setNewName(typeof prefill === 'string' ? prefill : '')
          setNewError('')
        }

        const cancelCreate = () => {
          if (newBusy) return
          setCreating(false)
          setNewError('')
        }

        const submitCreate = () => {
          if (newBusy || busy !== '') return
          const name = newName.trim()
          if (name === '' || name.startsWith('-') || /[\u0000-\u0020\u007f]/.test(name)) {
            setNewError(t('invalidBranchName'))
            return
          }
          const root = isRepo ? status.root : undefined
          const base = current ?? (detached && typeof status.commit === 'string' && status.commit !== '' ? status.commit : t('detached'))
          const command = gitCommand(root, ['checkout', '-b', name])
          setNewBusy(true)
          setNewError('')
          setFailure(null)
          callHost('createBranch', { sessionId, name }, t).then(value => {
            setStatus(normalizeStatus(value))
            setLastSuccessAt(Date.now())
            setLoadError(null)
            setNewBusy(false)
            setOpen(false)
            setCreating(false)
            setNewName('')
            setNewError('')
            notifyChanged()
            showToast(tr(t('toastCreated'), { base, name }))
            scheduleFrame(focusChip)
          }).catch(error => {
            setNewBusy(false)
            const code = error && error.code
            if (code === 'branch-exists') {
              setNewError(t('existsBranch'))
              return
            }
            if (code === 'bad-branch') {
              setNewError(t('invalidBranchName'))
              return
            }
            if (code === 'dirty-conflict') {
              setCreating(false)
              setFailure(buildFailure('create', name, error, { command, root }))
              return
            }
            setNewError(error && typeof error.message === 'string' && error.message !== '' ? error.message : t('requestFailed'))
          })
        }

        const runOption = entry => {
          if (busy !== '' || newBusy) return
          if (entry.kind === 'local') {
            const branch = entry.branch
            if (branch.current === true || (current !== undefined && branch.name === current && branch.kind === 'local')) {
              closeMenu(true)
              return
            }
            switchLocal(branch)
          } else if (entry.kind === 'remote') {
            checkoutRemote(entry.branch)
          } else if (entry.kind === 'create') {
            beginCreate(entry.name)
          }
        }

        const onSearchKeyDown = event => {
          if (creating) return
          if (busy !== '' || newBusy) return
          const count = optionEntries.length
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (event.altKey || event.ctrlKey || event.metaKey) return
            event.preventDefault()
            if (count === 0) return
            const from = activeIndex < 0 ? 0 : activeIndex
            const next = event.key === 'ArrowDown' ? (from + 1) % count : (from - 1 + count) % count
            setHighlight(next)
          } else if (event.key === 'Home') {
            if (count === 0) return
            event.preventDefault()
            setHighlight(0)
          } else if (event.key === 'End') {
            if (count === 0) return
            event.preventDefault()
            setHighlight(count - 1)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            if (activeIndex >= 0 && activeIndex < optionEntries.length) runOption(optionEntries[activeIndex])
          }
        }

        const openHistory = () => {
          setOpen(false)
          setCreating(false)
          setNewError('')
          if (typeof options.openSidebar === 'function') {
            try {
              options.openSidebar()
            } catch {
              showToast(t('historyOpenFailed'), 'error')
            }
          }
        }

        const copyFailureCommand = async () => {
          if (failure === null || failure.command === '') return
          const ok = await copyText(failure.command)
          if (!ok) return
          setCommandCopied(true)
          if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
          copyTimerRef.current = window.setTimeout(() => setCommandCopied(false), 1800)
        }

        const toggleMenu = () => {
          if (open) {
            closeMenu(false)
            return
          }
          setFailure(null)
          setShowRaw(false)
          setQuery('')
          setHighlight(0)
          setCreating(false)
          setNewError('')
          setNewName('')
          setCommandCopied(false)
          placeMenu()
          setOpen(true)
        }

        // ── render ──────────────────────────────────────────────────────────
        if (status === undefined && loadError === null) {
          return h('span', { className: 'dgb-chip-skeleton', role: 'status', 'aria-label': t('loadingBranches') }, h('span', { className: 'dgb-sk dgb-sk-chip' }))
        }
        if (status !== undefined && status.isRepo !== true) return null

        const showChipError = status === undefined && loadError !== null
        const popoverOpen = open && anchor !== undefined && (showChipError || isRepo)
        const popStyle = popoverOpen
          ? {
              left: `${anchor.left}px`,
              width: `${anchor.width}px`,
              maxHeight: `${anchor.maxHeight}px`,
              ...(anchor.placement === 'above' ? { bottom: `${anchor.bottom}px` } : { top: `${anchor.top}px` }),
            }
          : undefined

        const renderHeader = () => h(
          'div',
          { className: 'dgb-pop-head' },
          h(
            'div',
            { className: 'dgb-pop-title' },
            BranchIcon({ size: 15 }),
            h('span', null, t('branch')),
            repoName !== '' ? h('span', { className: 'dgb-repo-pill', title: typeof status.root === 'string' ? status.root : repoName }, repoName) : null,
          ),
          h(
            'div',
            { className: 'dgb-pop-actions' },
            isRepo
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dgb-btn dgb-btn-ghost',
                    'aria-expanded': creating ? 'true' : 'false',
                    disabled: busy !== '' || newBusy,
                    onClick: () => {
                      if (busy !== '' || newBusy) return
                      if (creating) cancelCreate()
                      else beginCreate('')
                    },
                  },
                  PlusIcon({}),
                  h('span', null, t('newBranch')),
                )
              : null,
            h(
              'button',
              {
                type: 'button',
                className: `dgb-icon-btn${refreshing ? ' is-spinning' : ''}`,
                'aria-label': t('refresh'),
                title: t('refresh'),
                disabled: refreshing || busy !== '' || newBusy,
                onClick: refresh,
              },
              RefreshIcon({}),
            ),
          ),
        )

        const renderSummary = () => {
          if (detached) {
            const commitText = typeof status.commit === 'string' && status.commit !== '' ? `HEAD@${status.commit}` : t('detached')
            return h(
              'div',
              { className: 'dgb-summary dgb-summary-warn' },
              h(
                'div',
                { className: 'dgb-sum-top' },
                h('span', { className: 'dgb-sum-name' }, WarnIcon({ size: 14 }), h('span', null, commitText)),
                h('span', { className: 'dgb-sum-track' }, t('detached')),
              ),
              h('div', { className: 'dgb-sum-hint' }, t('detachedHint')),
            )
          }
          const sumName = current ?? label
          const trackText = hasUpstream
            ? ahead === 0 && behind === 0
              ? tr(t('trackSynced'), { upstream: currentBranch.upstream })
              : tr(t('track'), { upstream: currentBranch.upstream })
            : t('noUpstream')
          const tonals = []
          if (ahead > 0) tonals.push(h('span', { key: 'ahead', className: 'dgb-tonal dgb-tonal-brand' }, ArrowUpSmall({ size: 12 }), tr(t('aheadChip'), { n: ahead })))
          if (behind > 0) tonals.push(h('span', { key: 'behind', className: 'dgb-tonal dgb-tonal-warn' }, ArrowDownSmall({ size: 12 }), tr(t('behindChip'), { n: behind })))
          if (dirtyTotal > 0) tonals.push(h('span', { key: 'dirty', className: 'dgb-tonal dgb-tonal-warn', title: worktreeTitle }, h('span', { className: 'dgb-dot' }), tr(t('dirtyChip'), { n: dirtyTotal })))
          return h(
            'div',
            { className: 'dgb-summary' },
            h(
              'div',
              { className: 'dgb-sum-top' },
              h('span', { className: 'dgb-sum-name' }, BranchIcon({ size: 14 }), h('span', { className: 'dgb-sum-name-text' }, sumName)),
              h('span', { className: 'dgb-sum-track' }, trackText),
            ),
            tonals.length > 0 ? h('div', { className: 'dgb-tonal-row' }, tonals) : null,
          )
        }

        const renderBranchRow = (branch, kind) => {
          const isLocal = kind === 'local'
          const key = `${kind}:${branch.name}`
          const index = optionIndexByKey.has(key) ? optionIndexByKey.get(key) : -1
          const isCurrent = isLocal && (branch.current === true || (current !== undefined && branch.name === current && !detached))
          const isBusy = busy === key
          const disabled = busy !== '' || newBusy || newBusy
          const commit = branch.lastCommit !== null && branch.lastCommit !== undefined && typeof branch.lastCommit === 'object' ? branch.lastCommit : undefined
          const subject = commit !== undefined && typeof commit.subject === 'string' ? commit.subject : ''
          const when = commit !== undefined ? relativeTime(commit.time, t) : ''
          const commitTitle = commit !== undefined
            ? [commit.subject, commit.short, formatDate(commit.time)].filter(part => typeof part === 'string' && part !== '').join(' · ')
            : branch.name
          let side
          if (isBusy) {
            side = h('span', { className: 'dgb-sync dgb-busy' }, h('span', { className: 'dgb-spinner', 'aria-hidden': 'true' }), h('span', null, t(isLocal ? 'switching' : 'checkingOut')))
          } else if (!isLocal) {
            side = h('span', { className: 'dgb-btn-checkout' }, t('remoteCheckout'))
          } else {
            const branchAhead = Number.isInteger(branch.ahead) && branch.ahead > 0 ? branch.ahead : 0
            const branchBehind = Number.isInteger(branch.behind) && branch.behind > 0 ? branch.behind : 0
            if (typeof branch.upstream === 'string' && branch.upstream !== '') {
              if (branchAhead === 0 && branchBehind === 0) {
                side = h('span', { className: 'dgb-sync dgb-sync-muted' }, t('inSync'))
              } else {
                side = h(
                  'span',
                  { className: 'dgb-sync' },
                  branchAhead > 0 ? h('span', { key: 'a', className: 'dgb-up' }, `↑${branchAhead}`) : null,
                  branchBehind > 0 ? h('span', { key: 'b', className: 'dgb-down' }, `↓${branchBehind}`) : null,
                )
              }
            } else {
              side = h('span', { className: 'dgb-sync dgb-sync-muted' }, t('noUpstream'))
            }
          }
          const sideChildren = [side]
          if (isLocal && !isCurrent && !isBusy) sideChildren.push(ChevronRightIcon({ key: 'go', size: 13, className: 'dgb-row-go' }))
          return h(
            'button',
            {
              key,
              type: 'button',
              role: 'option',
              id: index >= 0 ? optionId(index) : undefined,
              'aria-selected': isCurrent ? 'true' : 'false',
              className: `dgb-row${isCurrent ? ' is-current' : ''}${activeIndex === index && index >= 0 ? ' is-hl' : ''}${isBusy ? ' is-busy' : ''}`,
              disabled,
              tabIndex: -1,
              'data-branch-kind': kind,
              'data-branch-name': branch.name,
              onMouseEnter: () => {
                if (index >= 0) setHighlight(index)
              },
              onClick: () => {
                if (disabled) return
                if (isLocal) {
                  if (isCurrent) closeMenu(true)
                  else switchLocal(branch)
                } else {
                  checkoutRemote(branch)
                }
              },
            },
            h('span', { className: 'dgb-row-mark' }, isCurrent ? CheckIcon({ size: 14 }) : isLocal ? BranchIcon({}) : GlobeIcon({})),
            h(
              'span',
              { className: 'dgb-row-body' },
              h('span', { className: 'dgb-row-name', title: branch.name }, branch.name),
              h(
                'span',
                { className: 'dgb-row-sub' },
                h('span', { className: 'dgb-row-subj', title: commitTitle }, subject),
                when !== '' ? h('span', { className: 'dgb-row-when' }, when) : null,
              ),
            ),
            h('span', { className: 'dgb-row-side' }, ...sideChildren),
          )
        }

        const renderCreateOption = () => {
          if (!showCreateOption) return null
          const index = optionIndexByKey.get('create-query')
          const disabled = busy !== '' || newBusy
          return h(
            'button',
            {
              key: 'create-query',
              type: 'button',
              role: 'option',
              id: optionId(index),
              'aria-selected': 'false',
              className: `dgb-row dgb-row-create${activeIndex === index ? ' is-hl' : ''}`,
              disabled,
              tabIndex: -1,
              onMouseEnter: () => setHighlight(index),
              onClick: () => {
                if (disabled) return
                beginCreate(trimmedQuery)
              },
            },
            h('span', { className: 'dgb-row-mark' }, PlusIcon({ size: 14 })),
            h('span', { className: 'dgb-row-body' }, h('span', { className: 'dgb-row-name' }, tr(t('newFromQuery'), { name: trimmedQuery }))),
          )
        }

        const renderNewForm = () => {
          if (!creating) return null
          const base = detached
            ? current ?? (typeof status.commit === 'string' && status.commit !== '' ? `HEAD@${status.commit}` : t('detached'))
            : current ?? label
          return h(
            'div',
            { className: 'dgb-newform' },
            h('label', { className: 'dgb-newform-label', htmlFor: `${baseId}-newname` }, tr(t('newBranchBase'), { name: base })),
            h(
              'div',
              { className: 'dgb-newform-row' },
              h('input', {
                id: `${baseId}-newname`,
                ref: newInputRef,
                className: 'dgb-input',
                type: 'text',
                value: newName,
                placeholder: t('newBranchPlaceholder'),
                'aria-label': t('newBranchName'),
                disabled: newBusy,
                onChange: event => {
                  setNewName(event.target.value)
                  setNewError('')
                },
                onKeyDown: event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.stopPropagation()
                    submitCreate()
                  } else if (event.key === 'Escape') {
                    event.stopPropagation()
                    event.preventDefault()
                    cancelCreate()
                  }
                },
              }),
              h(
                'button',
                { type: 'button', className: 'dgb-btn dgb-btn-brand', disabled: newBusy || busy !== '', onClick: submitCreate },
                newBusy ? t('creating') : t('createAndSwitch'),
              ),
              h('button', { type: 'button', className: 'dgb-btn dgb-btn-plain', disabled: newBusy, onClick: cancelCreate }, t('cancel')),
            ),
            newError !== '' ? h('div', { className: 'dgb-form-error', role: 'alert' }, newError) : null,
          )
        }

        const renderFailureCard = () => {
          if (failure === null) return null
          const visibleFiles = Array.isArray(failure.files) ? failure.files.slice(0, 4) : []
          const remaining = Array.isArray(failure.files) ? failure.files.length - visibleFiles.length : 0
          const children = [
            h('div', { key: 'title', className: 'dgb-err-title' }, WarnIcon({ size: 15 }), h('span', null, failure.title)),
            h(
              'div',
              { key: 'body', className: 'dgb-err-body' },
              failure.description !== '' ? h('p', { className: 'dgb-err-desc' }, failure.description) : null,
              visibleFiles.length > 0
                ? h(
                    'ul',
                    { className: 'dgb-files' },
                    visibleFiles.map((file, index) => {
                      const untracked = file.status === '?' || file.status === 'C'
                      const badge = file.status === '?' ? 'U' : file.status
                      return h(
                        'li',
                        { key: `file:${index}:${file.path}`, className: 'dgb-file' },
                        h('span', { className: `dgb-fbadge${untracked ? ' dgb-fbadge-untracked' : ''}` }, badge),
                        h('span', { className: 'dgb-fpath', title: file.path }, file.path),
                      )
                    }),
                    remaining > 0 ? h('li', { className: 'dgb-files-more' }, tr(t('moreFiles'), { n: remaining })) : null,
                  )
                : null,
              h(
                'div',
                { className: 'dgb-err-actions' },
                h(
                  'button',
                  { type: 'button', className: 'dgb-btn dgb-btn-warn', disabled: true, title: t('notImplemented') },
                  t('stashAndSwitch'),
                  h('span', { className: 'dgb-tier' }, 'P1'),
                ),
                failure.command !== ''
                  ? h(
                      'button',
                      { type: 'button', className: 'dgb-btn dgb-btn-copy', onClick: copyFailureCommand },
                      CopyIcon({ size: 12 }),
                      commandCopied ? t('copiedCommand') : t('copyCommand'),
                    )
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dgb-btn dgb-btn-plain',
                    onClick: () => {
                      setFailure(null)
                      setShowRaw(false)
                    },
                  },
                  t('cancel'),
                ),
              ),
              failure.raw !== ''
                ? h(
                    React.Fragment,
                    { key: 'raw' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dgb-disclosure',
                        'aria-expanded': showRaw ? 'true' : 'false',
                        onClick: () => setShowRaw(value => !value),
                      },
                      ChevronRightIcon({ size: 11, className: showRaw ? 'is-open' : '' }),
                      t('viewRaw'),
                    ),
                    showRaw ? h('pre', { className: 'dgb-raw' }, failure.raw) : null,
                  )
                : null,
            ),
          ]
          return h('div', { className: 'dgb-err', role: 'alert' }, children)
        }

        const renderList = () => {
          const listChildren = []
          if (branches.length === 0) {
            listChildren.push(h('div', { key: 'empty', className: 'dgb-empty' }, t('noBranches')))
          } else if (filteredLocal.length === 0 && filteredRemote.length === 0 && trimmedQuery !== '') {
            listChildren.push(h('div', { key: 'nomatch', className: 'dgb-empty' }, t('noMatch')))
          }
          if (filteredLocal.length > 0) {
            listChildren.push(h('div', { key: 'group:local', className: 'dgb-group', role: 'presentation' }, h('span', null, t('localGroup')), h('span', { className: 'dgb-group-count' }, String(filteredLocal.length))))
            for (const branch of filteredLocal) listChildren.push(renderBranchRow(branch, 'local'))
          }
          if (filteredRemote.length > 0) {
            listChildren.push(h('div', { key: 'group:remote', className: 'dgb-group', role: 'presentation' }, h('span', null, t('remoteGroup')), h('span', { className: 'dgb-group-count' }, String(filteredRemote.length))))
            for (const branch of filteredRemote) listChildren.push(renderBranchRow(branch, 'remote'))
          }
          const createRow = renderCreateOption()
          if (createRow !== null) listChildren.push(createRow)
          return h(
            'div',
            {
              id: `${baseId}-listbox`,
              className: 'dgb-list',
              role: 'listbox',
              'aria-label': t('branch'),
              'aria-busy': busy !== '' || newBusy ? 'true' : 'false',
            },
            listChildren,
          )
        }

        const renderFooter = () => h(
          'div',
          { className: 'dgb-foot' },
          typeof options.openSidebar === 'function'
            ? h(
                'button',
                { type: 'button', className: 'dgb-link', onClick: openHistory },
                GraphIcon({}),
                h('span', null, t('historyOpen')),
                h('span', { 'aria-hidden': 'true' }, '→'),
              )
            : h(
                'button',
                {
                  type: 'button',
                  className: 'dgb-link is-disabled',
                  title: t('historyUnavailable'),
                  'aria-label': `${t('historyOpen')} · ${t('historyUnavailable')}`,
                  'aria-disabled': 'true',
                  tabIndex: 0,
                  onClick: event => event.preventDefault(),
                },
                GraphIcon({}),
                h('span', null, t('historyOpen')),
              ),
          creating
            ? null
            : h(
                'span',
                { className: 'dgb-keys', 'aria-hidden': 'true' },
                h('kbd', { className: 'dgb-kbd' }, '↑'),
                h('kbd', { className: 'dgb-kbd' }, '↓'),
                h('span', null, t('keysSelect')),
                h('kbd', { className: 'dgb-kbd' }, '↵'),
                h('span', null, t('keysSwitch')),
              ),
        )

        const renderPopoverBody = () => {
          if (showChipError) {
            return [
              h('div', { key: 'err', className: 'dgb-err', role: 'alert' },
                h('div', { className: 'dgb-err-title' }, WarnIcon({ size: 15 }), h('span', null, t('loadFailed'))),
                h('div', { className: 'dgb-err-body' },
                  h('p', { className: 'dgb-err-desc' }, loadError && loadError.message ? loadError.message : t('requestFailed')),
                  h('div', { className: 'dgb-err-actions' },
                    h('button', { type: 'button', className: 'dgb-btn dgb-btn-copy', onClick: refresh }, RefreshIcon({ size: 12 }), t('retry')),
                  ),
                ),
              ),
            ]
          }
          return [
            renderSummary(),
            loadError !== null
              ? h('div', { key: 'stale', className: 'dgb-error-line', role: 'alert' }, WarnIcon({ size: 13 }), h('span', null, t('staleWarning')))
              : null,
            degraded
              ? h('div', { key: 'degraded', className: 'dgb-error-line', role: 'alert' }, WarnIcon({ size: 13 }), h('span', null, t('degradedWarning')))
              : null,
            h(
              'div',
              { key: 'search', className: 'dgb-field' },
              SearchIcon({}),
              h('input', {
                ref: inputRef,
                type: 'text',
                role: 'combobox',
                value: query,
                placeholder: t('searchPlaceholder'),
                'aria-label': t('searchLabel'),
                'aria-autocomplete': 'list',
                'aria-expanded': 'true',
                'aria-controls': `${baseId}-listbox`,
                'aria-activedescendant': activeIndex >= 0 ? optionId(activeIndex) : undefined,
                onChange: event => {
                  setQuery(event.target.value)
                  setHighlight(0)
                  setFailure(null)
                  setShowRaw(false)
                },
                onKeyDown: onSearchKeyDown,
              }),
              h('span', { className: 'dgb-kbd', 'aria-hidden': 'true' }, 'Esc'),
            ),
            renderNewForm(),
            renderFailureCard(),
            renderList(),
            renderFooter(),
          ]
        }

        const chipEl = showChipError
          ? h(
              'button',
              {
                key: 'dgb-chip',
                ref: buttonRef,
                type: 'button',
                className: 'dgb-chip dgb-chip-warn',
                'aria-haspopup': 'dialog',
                'aria-expanded': open ? 'true' : 'false',
                'aria-label': t('loadFailedShort'),
                title: t('loadFailed'),
                onClick: toggleMenu,
              },
              WarnIcon({ size: 14 }),
              h('span', { className: 'dgb-chip-label' }, t('loadFailedShort')),
              ChevronDownIcon({ size: 8, className: 'dgb-caret' }),
            )
          : h(
              'button',
              {
                key: 'dgb-chip',
                ref: buttonRef,
                type: 'button',
                className: `dgb-chip${detached || stale || degraded ? ' dgb-chip-warn' : ''}`,
                'aria-haspopup': 'dialog',
                'aria-expanded': open ? 'true' : 'false',
                'aria-label': `${t('branch')}: ${label}${warningTitle !== '' ? ` · ${warningTitle}` : ''}`,
                title: chipTitle,
                onClick: toggleMenu,
              },
              detached || stale || degraded ? WarnIcon({ size: 14 }) : BranchIcon({ size: 14, className: 'dgb-chip-branch' }),
              h('span', { className: 'dgb-chip-label' }, label),
              !detached && dirtyTotal > 0
                ? h('span', { className: 'dgb-chip-dot', title: worktreeTitle, 'aria-hidden': 'true' })
                : null,
              !detached && (ahead > 0 || behind > 0)
                ? h(
                    'span',
                    { className: 'dgb-chip-delta' },
                    ahead > 0 ? h('span', { key: 'ahead', className: 'dgb-up' }, `↑${ahead}`) : null,
                    behind > 0 ? h('span', { key: 'behind', className: 'dgb-down' }, `↓${behind}`) : null,
                  )
                : null,
              ChevronDownIcon({ size: 8, className: 'dgb-caret' }),
            )

        const popoverNode = popoverOpen
          ? h(
              'div',
              {
                key: 'dgb-menu',
                ref: menuRef,
                className: 'dgb-pop',
                role: 'dialog',
                'aria-label': t('branch'),
                tabIndex: -1,
                style: popStyle,
              },
              renderHeader(),
              ...renderPopoverBody(),
            )
          : null

        const toastNode = toast !== null
          ? h(
              'div',
              { key: 'dgb-toast', className: `dgb-toast${toast.tone === 'error' ? ' is-error' : ''}`, role: 'status', 'aria-live': 'polite' },
              toast.tone === 'error' ? WarnIcon({ size: 14 }) : CheckIcon({ size: 14 }),
              h('span', null, toast.message),
            )
          : null

        return h(
          React.Fragment,
          null,
          chipEl,
          toastNode !== null ? h(Portal, { key: 'dgb-toast-portal' }, toastNode) : null,
          popoverNode !== null ? h(Portal, { key: 'dgb-overlays' }, popoverNode) : null,
        )
      }
    }

    /** Inject the token-based stylesheet once; hot reload replaces the previous copy. */
    function installStyles() {
      if (typeof document === 'undefined' || document.head === null || document.head === undefined) return undefined
      const element = document.createElement('style')
      element.id = 'dsh-git-branch-styles'
      element.textContent = CSS
      const existing = document.getElementById('dsh-git-branch-styles')
      if (existing !== null && existing.parentNode !== null) existing.parentNode.replaceChild(element, existing)
      else document.head.appendChild(element)
      return element
    }

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        const locale = ctx.locale
        ctx.effect(() => locale.register(NS, 'zh', zh), 'dsh-git-branch: zh dictionary')
        ctx.effect(() => locale.register(NS, 'en', en), 'dsh-git-branch: en dictionary')
        const t = locale.bind(NS)

        ctx.effect(() => {
          const element = installStyles()
          return () => {
            if (element !== undefined && element.parentNode !== null) element.parentNode.removeChild(element)
          }
        }, 'dsh-git-branch: styles')

        const bus = createBus()
        const HistoryPanel = createHistoryPanel(locale, t, bus)

        /** Optional native right-sidebar services; the manifest injects the package. */
        const service = name => {
          const readers = [
            () => ctx[name],
            () => ctx.reflect?.get?.(name, false),
            () => (typeof ctx.get === 'function' ? ctx.get(name) : undefined),
          ]
          for (const read of readers) {
            try {
              const value = read()
              if (value !== undefined && value !== null) return value
            } catch {
              // A host may expose the service through only one of these faces.
            }
          }
          return undefined
        }
        const sidebarRight = service('sidebarRight')
        const sidebarRightTabs = service('sidebarRightTabs')
        const hasSidebar = Boolean(
          sidebarRight !== undefined && sidebarRight !== null &&
          sidebarRightTabs !== undefined && sidebarRightTabs !== null &&
          typeof sidebarRight.openTab === 'function' &&
          typeof sidebarRightTabs.register === 'function',
        )
        const openSidebar = hasSidebar ? () => sidebarRight.openTab(HISTORY_KIND) : undefined
        const Chip = createChip(locale, t, { bus, openSidebar })

        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'git-branch',
              order: 100,
            },
            Chip,
          ),
        )

        if (hasSidebar) {
          ctx.effect(
            () => sidebarRightTabs.register({
              id: HISTORY_ID,
              kind: HISTORY_KIND,
              priority: 'extension',
              keepMounted: true,
              title: () => t('historyTitle'),
              guide: [{
                id: 'git-branch-history',
                order: 70,
                title: () => t('historyTitle'),
                description: () => t('historyOpen'),
                icon: GraphIcon,
              }],
            }),
            'dsh-git-branch: native history tab type',
          )

          const HistoryTab = props => h(HistoryPanel, { sessionId: props.sessionId })
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register({ name: 'sidebar.right.pane.tab', key: HISTORY_ID }, HistoryTab),
          )

          const HistoryTabTitle = () => {
            useLocaleRefresh(locale)
            return h(React.Fragment, null, GraphIcon({ size: 15 }), h('span', null, t('historyTitle')))
          }
          ctx.slots.inject('sidebar.right.pane.tab.title', () =>
            ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: HISTORY_ID }, HistoryTabTitle),
          )
        }
      },
    }
  },
})
