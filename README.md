# dsh-git-branch

> npm package: **`dsh-git-branch-plugin`** (`npm i dsh-git-branch-plugin` /
> `dsh plugin add dsh-git-branch-plugin`). The GitHub repository is
> [MYiYang/dsh-git-branch](https://github.com/MYiYang/dsh-git-branch); the
> in-plugin id `dsh-git-branch`, the route prefix `/git-branch/api` and the
> loader row id `git-branch` are unaffected by the npm name.

A DSH Web plugin that puts the current Git context into the session composer,
lets you switch / create / check out branches there, and opens a native
right-sidebar commit history with per-commit details and an explicit
create-branch-at-commit action.

## What it gives you

### The composer chip

Visible only for Git projects; hidden when the session's working directory is
not inside a repository. It sits in the compact control row of the message
composer (`conversation.input.left`), left of the model selector.

- Shows the current branch name; on a detached HEAD it shows `HEAD@<short commit>`.
- A warning-coloured dot when the worktree has uncommitted changes
  (`git status --porcelain=v2`), with the staged / unstaged / untracked /
  conflicted counts in its tooltip.
- `↑ahead ↓behind` when the current local branch has an upstream and differs from it.
- A small loading skeleton while the first status is in flight (no layout pop-in).
- The last good answer stays visible if a poll fails; an unreachable Host from
  the start shows a "branch info unavailable" chip that opens a retry card.

### The branch switcher (popover)

Click the chip. The popover is 420px wide (clamped to the viewport), prefers
the space above the chip and flips below when needed.

- **Summary card**: current branch, its upstream, and worded tonal chips —
  `↑ 2 待推送`, `↓ 1 待拉取`, `● 3 处未提交更改` (or "up to date" / "no upstream").
  A detached HEAD shows a warning card with the hint to create a branch here.
- **Always-visible filter** (combobox): type to filter local and remote names.
  `↑` / `↓` / `Home` / `End` move the highlight, `Enter` runs the highlighted
  option, `Esc` closes (first cancelling an inline form), outside pointer
  dismisses, and focus returns to the chip. The filter stays open for every
  repository, not only repositories with more than eight branches.
- **Local branches**: two-line rows — name, then last commit subject and
  relative time; trailing sync state (`已同步` / `↑2 ↓1` / `无上游`). Clicking
  or pressing Enter on a non-current row runs `git checkout <branch>`; the
  current row just closes the popover. While switching, the target row shows a
  spinner + "切换中…", the list is `aria-busy`, and other rows stay readable
  (disabled without a blanket opacity wash).
- **Remote branches**: globe rows with a trailing `检出` affordance. Selecting
  one asks the Host to check it out: if a local branch with the derived name
  already exists it is simply switched to; otherwise a local tracking branch
  is created (`git checkout -b <local> --track <remote>/<name>`). HEAD is
  never detached. Both names come from the repository's own `refs/remotes`
  listing.
- **New branch**: the header button (or the "新建分支「query」" row shown for an
  unmatched filter) opens an inline form under the filter: name input,
  "创建并切换", "取消". Names starting with `-`, containing whitespace/control
  characters are refused immediately; the Host also runs
  `git check-ref-format --branch <name>` and refuses duplicates with
  `branch-exists`. The branch is created at the current HEAD and checked out;
  the toast says which base it was created from.
- **Dirty-conflict card**: when `git checkout` refuses because local changes or
  untracked files would be overwritten, the card says which branch could not
  be switched to, lists up to four affected paths with `M`/`U` badges (and
  "+N more"), offers **复制 git 命令**, lets you dismiss with 取消, and folds the
  raw git output behind "查看详情（原始 git 输出）". The popover stays open and
  the rows remain usable after dismissing.
- **Success toast** (inverted pill, polite live region): switched, checked out,
  or created. Failures are inline cards, never toasts.
- Footer link **查看提交历史 →** opens the history panel.

### Commit history

Opened from the popover footer. The panel is a **native DSH right-sidebar
tab**, registered through `sidebarRightTabs` and the keyed
`sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` seats. The chip calls
`sidebarRight.openTab('dsh-git-branch:history')`; the host owns the tab strip,
width, fullscreen/split/floating controls and close behavior. The plugin does
not draw a second header or a separate close button inside the tab body.

- **Rows**: lane SVG from `graph.js`, commit title on its own line, then a
  meta line with ref pills (max three + `+N`, folding the rest into the title),
  short hash, author and relative time. The HEAD row gets a ring on its node.
  Ref pills are tonal: current local branch (brand), tags (warn), remotes
  (outlined globe), other locals (neutral).
- **Scopes**: `当前分支` (`git log HEAD`) and `全部分支` (`git log --all`);
  switching resets to the first page.
- **Search**: client-side over the loaded rows — subject, author, full/short
  hash and ref names. A no-match state reminds you it searched only the loaded
  commits.
- **Paging**: first page asks for 200 commits; "加载更多" grows the requested
  `limit` by 200 up to 2000 (growing rather than skipping keeps lane layout
  coherent over the whole loaded range). The footer shows loaded/total when the
  Host can count (`rev-list --count`) or loaded/all when everything is in.
- **Commit detail** (click a row, or Enter/Space on the row button): fetched
  lazily via `POST /git-branch/api/commit` and cached in the panel. Shows the
  full hash with a copy button, parent short hashes, author name/email/date,
  subject, body (when present), then each changed file with its status,
  `+additions −deletions` and a small insertion bar. Files are compared with
  the first parent for merge commits (root commits list their introduced
  files); the Host caps the list at 500 files and sets `filesTruncated`.
  Refreshing or a branch switch collapses the open detail and clears the
  detail cache. Expanding again after a successful refresh refetches.
- **States**: eight shimmer skeleton rows while loading; empty-repository copy;
  error state with Retry; a refresh failure keeps the rows and shows a banner;
  load-more failure keeps the loaded rows and re-enables the button.
- **Live refresh**: switching or creating a branch in the chip publishes a
  module-local event; any open history tab for the same session refetches
  automatically.
- **Create branch here**: the commit-detail action opens an inline form, creates
  a local branch at that exact commit and switches to it. The Host validates the
  hash and branch name; duplicate names, missing commits and dirty conflicts are
  reported inline. The P1 **暂存并切换** action remains a disabled placeholder.

The client CSS uses the explicit light/dark palette from
`docs/ue-mockup.html` as its color source of truth. Host `--dsw-alias-*` tokens
are not substituted for designed colors; they remain only in the surrounding
DSH shell. The plugin's `--dgb-*` semantic layer maps one-to-one to the UE
palette, including separate `brand-ink`, `brand-soft`, `warn-dot`,
`warn-solid`, `warn-on`, `err-soft`, `ok-soft`, and lane colors. Font sizes are
13 / 12.5 / 11.5 / 11 px; icons are one 16-unit grid at 1.5 stroke.

## Layout

| File | Role |
|---|---|
| `index.js` | Host half: mounts the trust-fenced `POST /git-branch/api/{status,checkout,checkoutRemote,createBranch,graph,commit}` route and resolves the session's working directory. |
| `git.js` | Git layer: argv-only git invocations; worktree summary (`status --porcelain=v2`), local/remote listing, checkout, remote tracking checkout, branch creation, graph pages and counts, commit detail, detached-HEAD / non-repository / timeout classification, and `dirty-conflict` details parsed from checkout refusals. |
| `graph.js` | Pure commit-log parser and `git log --graph`-style lane layout used by history rows — no repository or DOM access, fully unit-tested. |
| `client.js` | Web client half: composer chip, branch switcher, native right-sidebar commit-history tab, toasts, keyboard/focus management, polling and locale wiring. |
| `cordis.patch.yml` | Bundle patch inserting the Host row (`git-branch`). |
| `locale/*.json` | Plugin Manager title/description. |
| `icon.svg` | Plugin icon. |
| `test/git.test.js` | Git-layer tests over throwaway repositories (real remotes, dirty worktrees, paging, commit stats). |
| `test/graph.test.js` | Parser/layout unit tests plus a real merge-history smoke test. |
| `test/route.test.js` | Route tests through the real `apply` and handler (owner-only, POST-only, structured errors, new methods). |
| `docs/` | UE redesign spec and visual mockup kept with the source; local screenshots and generated audits are ignored and never published. |

## How the halves talk

The browser cannot run git, so the Client half calls one Host route. Every
request is `POST` with a small JSON body; every answer is
`{ ok: true, value }` or `{ ok: false, error: { code, message, details? } }`.
The route is registered through `ctx.webServer` with `auth: 'required'` and
the handler requires the admitted Peer to be the owner. The directory never
comes from the request — it is the requested Session's live working directory
(`workingDirectory.get(session)`, falling back to the session header's `cwd`).

- `status { sessionId }` → `{ isRepo, root?, branch?, detached?, commit?, branches, worktree }`.
  Each branch row is `{ name, kind: 'local'|'remote', current?, upstream?, ahead?, behind?, lastCommit? }`;
  remote rows carry only `name` and `lastCommit`. `worktree` is
  `{ total, staged, unstaged, untracked, conflicted }` (a path with both staged
  and unstaged edits counts once in `total`, and in both counts). A non-repo
  answers `{ isRepo: false }`; an unusable git answers `{ isRepo: false, unavailable: true }`.
- `checkout { sessionId, branch }` → performs `git checkout <branch>` for a
  local branch name from the repository's own `refs/heads` listing, then the
  same status shape. A refusal caused by local changes answers HTTP 500 with
  `error.code = 'dirty-conflict'`, `message` (raw git text) and
  `details.files = [{ path, status }]` where status is `M`/`A`/`D`/… or `?` for
  an untracked file. Other codes: `unknown-branch`, `bad-branch`,
  `git-timeout`, `git-error`.
- `checkoutRemote { sessionId, branch }` → `branch` is a short remote-tracking
  name (`origin/feature/x`) from `refs/remotes`. If local `feature/x` exists it
  switches to it; else runs `git checkout -b feature/x --track origin/feature/x`
  and answers status. Same error codes as `checkout` plus `branch-exists`.
- `createBranch { sessionId, name }` → validates the name (`git check-ref-format --branch`),
  refuses an existing local branch (`branch-exists`), runs `git checkout -b <name>`
  at HEAD and answers status.
- `createBranchAt { sessionId, hash, name }` → validates the commit (4–64 hex,
  `bad-request` / `unknown-commit`) and branch name, refuses duplicates, runs
  `git checkout -b <name> <full-hash>` and answers status. Used by the
  commit-detail **在此提交新建分支** action.
- `graph { sessionId, scope?: 'head'|'all', skip?, limit? }` → `{ root, rows, total?, hasMore, scope, skip }`.
  Default scope is `all` (keeps older clients working); the panel always sends
  `head` or `all` explicitly. Default limit 200, max 2000; `skip` defaults 0.
  Each row is a commit plus lane geometry: `{ hash, short, parents, author,
  time, subject, refs, head, lane, nodeColor, nodeFromTop, links, laneCount }`.
  `total` is omitted when `rev-list --count` cannot answer (e.g. unborn HEAD).
- `commit { sessionId, hash }` → read-only detail for a commit in the
  repository: `{ hash, short, parents, author:{name,email,time}, committer,
  subject, body, files:[{path,status,additions,deletions}], filesTruncated }`.
  `hash` must be 4–64 hex characters and resolve to a commit (`bad-request` /
  `unknown-commit`); binary files have `additions/deletions = null`. Files are
  relative to the first parent (root commits list introduced files) and are
  capped at 500 with `filesTruncated: true`.

All git invocations use `argv` only (no shell), run with `LC_ALL=C` (so the
Host can parse refusal stderr reliably), `GIT_TERMINAL_PROMPT=0` and
`GIT_OPTIONAL_LOCKS=0` for reads. Read-only worktree status and branch listing
use no optional locks, so polling the chip never touches the index lock.
Checkouts use a 30 s ceiling and classify a killed/timed-out child as
`git-timeout`; other git failures keep the raw stderr as the message and on the
wire as `error.message`.

### Client registration of the history tab

The manifest injects `@deepseek-ai/dsh-client-ui-sidebar-right`. At apply time
the plugin registers the page type and its two keyed seats:

```js
ctx.slots.register({
  id: 'dsh-git-branch-plugin:history',
  kind: 'dsh-git-branch:history',
  priority: 'extension',
  keepMounted: true,
  title: () => '提交历史',
})
```

The body is registered under `sidebar.right.pane.tab` with the definition id as
its key; the title seat uses the same key for the graph glyph and localized
label. The chip's **查看提交历史** action calls
`sidebarRight.openTab('dsh-git-branch:history')`, which opens or reveals the
tab in the current Session. There is no `shell.overlay` registration and no
self-drawn dock.

## Install

```bash
# from npm
dsh plugin --profile web add dsh-git-branch-plugin

# or a local checkout (development)
dsh plugin --profile web add ./dsh-git-branch
```

The package is a DSH **bundle** (it ships its own `cordis.patch.yml`), so adding
it installs the dependency and activates the Host row. Make sure the package is
also listed in the profile's `dsh.profile.bundles` (`~/.dsh/profiles/web/package.json`);
without that entry the bundle is installed but never layered.

After installing or editing this package, reload the DSH Host so the Host half
loads the updated routes, then refresh the Harness page so the browser loads the
current `client.js` (an open page can keep the client module it already loaded).
For a client-only edit a page refresh is enough.

## Test

From this directory:

```text
npm test
# equivalent to:
node --test test/git.test.js test/graph.test.js test/route.test.js test/client.test.js
```

The suite builds throwaway repositories under the OS temp directory and removes
them afterwards; fixtures create real bare remotes to exercise tracking refs,
`origin/HEAD`, ahead/behind counts, remote checkout and remote branch
creation. Git tests cover porcelain-v2 parsing, worktree counts, dirty-conflict
classification, remote tracking checkout, branch-name validation, graph scoping
and paging, and commit detail stats. Route tests exercise every method through
the real `apply` and handler, including owner-only and POST-only enforcement and
structured errors.

The browser half is plain DOM (no JSX/build step). During development it is
also exercised by a real React 18 + jsdom smoke harness (not part of this
package because it depends on host-provided browser globals); the checks cover
the chip skeleton/states, popover filtering and keyboard selection, remote
checkout, inline branch creation, the dirty-conflict card with raw disclosure
and clipboard copy, commit-history paging/scope/search/detail/refresh,
cross-surface refresh after a switch, native tab registration/open behavior and
the absence of a duplicate header/close control (120 checks). A separate
real-Chromium pass verifies computed CSS values and captures light/dark
screenshots (13 checks). The strict color audit additionally verifies that all
24 light and 24 dark UE tokens match exactly, plus 22 component samples per
theme. The generated audit data and screenshots stay local and are not tracked.

## Notes and limits

- **P0 scope of the 0.3.x redesign.** This release covers branch switching,
  remote checkout as a local tracking branch, creating a branch at HEAD, the
  worktree summary, the dirty-conflict card, graph paging/scoping and commit
  details, plus creating and switching to a branch at an older commit.
  Synchronizing (fetch / pull / push), stash-and-switch, deleting or renaming
  branches, worktree switching and tags browsing remain outside this release
  (the P1/P2 roadmap in `docs/ue-redesign.md`).
- `checkout` and `checkoutRemote` only ever switch local branches; remote
  branches are never checked out directly, so a detached HEAD is never produced
  by the plugin. Local branches are validated against `refs/heads`;
  `checkoutRemote` validates against `refs/remotes` and derives the local name
  from the remote's actual name. `createBranch` validates via
  `git check-ref-format --branch`.
- Apart from the explicit create-branch-at-commit action, the history panel is
  read-only. The commit-detail file list is capped at 500
  entries per commit and the loaded window is capped at 2000 commits; "加载更多"
  stops there (the footer then shows the loaded count without a button).
- The repository is always the Session's own working directory; no request can
  point git at another path or pass a revision taken from the client (the
  commit endpoint only accepts a hex hash that git resolves to a commit in that
  repository).
- Uses `git checkout` rather than `git switch` so it also works on the Git
  2.18 era shipped with older Windows hosts. It resolves git once via the
  `subprocess` service's execution world then a PATH scan, and probes every
  candidate with `git --version`, skipping non-executable shims (a Windows
    `git.bat` from depot_tools was the real-world failure). When no git can
    start, the chip shows a retryable unavailable state instead of hiding the
    failure.
- The working directory is re-resolved on every request, so a session that
  moved into a linked worktree shows that worktree's branch.
- Raw git stderr is shown only inside the error card's disclosure (and as the
  Host error `message` on the wire); the browser's user-facing copy is written
  by the client dictionary in Chinese or English.

## License

[MIT](LICENSE)
