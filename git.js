/**
 * Git operations behind the branch surfaces: read one directory's repository
 * state (worktree summary, local and remote branches, commit history and one
 * commit's detail) and perform the small, validated writes the UI offers
 * (switch a local branch, check out a remote branch as a local tracking
 * branch, create a branch at HEAD).
 *
 * The Host half owns these operations; the Client half never runs git itself.
 * Every invocation is argv-only (no shell). Every ref name is either checked
 * against the repository's own listing or validated with
 * `git check-ref-format`, and `GIT_TERMINAL_PROMPT=0` guarantees a credential
 * prompt can never block the Host. Read-only calls carry `GIT_OPTIONAL_LOCKS=0`,
 * so polling the chip does not touch the index lock. `LC_ALL=C` keeps git's
 * diagnostics machine-parseable; the user-facing copy is written by the Client.
 */
import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { layoutCommits, parseCommitLog } from './graph.js'

/** Hard ceiling for one git invocation. */
export const GIT_TIMEOUT_MS = 15_000
/** Hard ceiling for one switching invocation (`checkout`). */
const CHECKOUT_TIMEOUT_MS = 30_000
const GIT_MAX_BUFFER = 4 * 1024 * 1024

/** Environment every git child inherits: never prompt, never take optional locks. */
const GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_ASKPASS: '',
  SSH_ASKPASS: '',
  LC_ALL: 'C',
  LANG: 'C',
}

/** One expected failure, classified for the route layer. */
export class GitError extends Error {
  /**
   * @param message - operator-facing reason.
   * @param code - stable wire code (`bad-request`, `bad-directory`,
   * `bad-branch`, `unknown-branch`, `branch-exists`, `dirty-conflict`,
   * `git-timeout`, `git-unavailable`, `git-error`).
   * @param stderr - the child's stderr, kept for diagnosis.
   * @param details - structured facts for the UI (for a dirty conflict:
   * `{ files: [{ path, status }] }`).
   */
  constructor(message, code = 'git-error', stderr = '', details = undefined) {
    super(message)
    this.name = 'GitError'
    this.code = code
    this.stderr = stderr
    this.details = details
  }
}

/** Git's "dubious ownership" refusal names the repository it refused. */
const DUBIOUS_OWNERSHIP = /dubious ownership[^']*'([^']+)'/i

/**
 * The repository path from git's dubious-ownership refusal, or undefined when
 * this failure is something else. Git versions before 2.35 never print it.
 */
function dubiousOwnershipPath(stderr) {
  const match = DUBIOUS_OWNERSHIP.exec(stderr)
  return match === null ? undefined : match[1]
}

/**
 * Validate a directory before spawning anything against it. Every path the
 * plugin touches comes from a live Session header / working-directory record,
 * so a non-directory is a programming or lifecycle error, not user input.
 */
export function requireDirectory(cwd) {
  if (typeof cwd !== 'string' || cwd === '' || !isAbsolute(cwd)) {
    throw new GitError(`invalid working directory: ${String(cwd)}`, 'bad-directory')
  }
  let info
  try {
    info = statSync(cwd)
  } catch {
    throw new GitError(`working directory does not exist: ${cwd}`, 'bad-directory')
  }
  if (!info.isDirectory()) throw new GitError(`working directory is not a directory: ${cwd}`, 'bad-directory')
  return cwd
}

/** One git child; resolves stdout, rejects with a classified {@link GitError}. */
function runGit(binary, cwd, args, timeoutMs = GIT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      ['-C', cwd, '--no-pager', ...args],
      { cwd, timeout: timeoutMs, maxBuffer: GIT_MAX_BUFFER, windowsHide: true, env: GIT_ENV },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout)
          return
        }
        const detail = typeof stderr === 'string' && stderr.trim() !== '' ? stderr.trim() : error.message
        const code = error.code === 'ENOENT'
          ? 'git-unavailable'
          : error.killed === true || error.signal === 'SIGTERM' || error.code === 'ETIMEDOUT'
            ? 'git-timeout'
            : 'git-error'
        reject(new GitError(detail, code, typeof stderr === 'string' ? stderr : ''))
      },
    )
  })
}

let cachedBinary

/**
 * Resolve the git executable once. The subprocess service knows the Host's
 * execution world (its scrubbed PATH), which is more reliable than guessing
 * from `process.env`. Every candidate is PROBED with `git --version` before it
 * is used: a PATH can contain non-executable shims (a Windows `git.bat` from
 * depot_tools was the real-world failure) that `execFile` cannot spawn, and a
 * git that cannot start would otherwise make every repository look like "not a
 * repository".
 */
export async function resolveGitBinary(subprocess) {
  if (cachedBinary !== undefined) return cachedBinary
  const candidates = []
  const add = candidate => {
    if (typeof candidate === 'string' && candidate !== '' && !candidates.includes(candidate)) candidates.push(candidate)
  }
  if (subprocess !== undefined && typeof subprocess.resolveExecutable === 'function') {
    for (const command of process.platform === 'win32' ? ['git.exe', 'git'] : ['git']) {
      try {
        add(await subprocess.resolveExecutable(command))
      } catch {
        // Try the next spelling.
      }
    }
  }
  for (const candidate of localGitCandidates()) add(candidate)
  for (const candidate of candidates) {
    if (await probesAsGit(candidate)) {
      cachedBinary = candidate
      return candidate
    }
  }
  // Nothing started: keep the first guess so callers fail fast with the
  // provider's own error instead of spawning the same probe on every request.
  cachedBinary = candidates[0] ?? 'git'
  return cachedBinary
}

/** Local candidates that need no subprocess service: PATH scan, then install dirs. */
function localGitCandidates() {
  const candidates = []
  if (process.platform === 'win32') {
    const path = process.env.PATH ?? process.env.Path ?? ''
    for (const directory of path.split(';')) {
      if (directory === '') continue
      for (const name of ['git.exe']) {
        const candidate = join(directory, name)
        try {
          accessSync(candidate, fsConstants.X_OK)
          candidates.push(candidate)
        } catch {
          // Not here.
        }
      }
    }
    const roots = [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA === undefined ? undefined : join(process.env.LOCALAPPDATA, 'Programs'),
    ]
    for (const root of roots) {
      if (root === undefined || root === '') continue
      const candidate = join(root, 'Git', 'cmd', 'git.exe')
      try {
        accessSync(candidate, fsConstants.X_OK)
        candidates.push(candidate)
      } catch {
        // Try the next candidate.
      }
    }
    return candidates
  }
  candidates.push('git')
  return candidates
}

/** Whether `candidate` is a git that this process can actually execute. */
function probesAsGit(candidate) {
  return new Promise(resolve => {
    execFile(candidate, ['--version'], { timeout: 5_000, windowsHide: true, env: GIT_ENV }, (error, stdout) => {
      resolve(error === null && typeof stdout === 'string' && stdout.startsWith('git version'))
    })
  })
}


/**
 * Resolve the repository root for `cwd`.
 *
 * Git refuses repositories owned by another user; when that refusal names the
 * repository, retry ONCE with that exact path trusted for this invocation only
 * (the better-sidebar treatment). The trust is never widened to a wildcard.
 */
async function repositoryRoot(binary, cwd) {
  try {
    const root = (await runGit(binary, cwd, ['rev-parse', '--show-toplevel'])).trim()
    if (root !== '') return { root, safe: [] }
    throw new GitError('git returned an empty repository root', 'git-error')
  } catch (error) {
    const refused = error instanceof GitError ? dubiousOwnershipPath(error.stderr) : undefined
    if (refused === undefined) throw error
    const safe = ['-c', `safe.directory=${refused}`]
    const root = (await runGit(binary, cwd, [...safe, 'rev-parse', '--show-toplevel'])).trim()
    if (root === '') throw new GitError('git returned an empty repository root', 'git-error')
    return { root, safe }
  }
}

/** Work out the git binary once per call, honouring an explicit override. */
async function binaryFor(options) {
  if (typeof options.binary === 'string' && options.binary !== '') return options.binary
  return resolveGitBinary(options.subprocess)
}

/** Fields of one `for-each-ref` record, NUL-separated; see {@link parseBranchRows}. */
const BRANCH_FORMAT = [
  '%(refname)',
  '%(refname:short)',
  '%(symref)',
  '%(upstream:short)',
  '%(upstream:track)',
  '%(objectname:short)',
  '%(committerdate:unix)',
  '%(contents:subject)',
  '%(HEAD)',
].join('%00')

/** Run the branch listing and parse it. */
async function readBranchRows(binary, cwd, safe) {
  const stdout = await runGit(binary, cwd, [
    ...safe,
    'for-each-ref',
    `--format=${BRANCH_FORMAT}`,
    'refs/heads',
    'refs/remotes',
  ])
  return parseBranchRows(stdout)
}

/**
 * Branch rows from one `for-each-ref` stdout: local branches first, then remote
 * ones, each alphabetical.
 *
 * Local rows carry everything the table shows. Remote rows only carry what a
 * remote-tracking ref really has (its name and last commit): upstream tracking
 * and ahead/behind counts are local-only concepts, so those fields are absent
 * and the Client leaves their cells empty.
 *
 * @param stdout - stdout of the `for-each-ref` invocation above.
 * @returns {Array<object>} branch rows; never undefined fields on remote rows.
 */
export function parseBranchRows(stdout) {
  const local = []
  const remote = []
  for (const line of stdout.split('\n')) {
    if (line === '') continue
    const fields = line.split('\0')
    if (fields.length < 9) continue
    const [refname, name, symref, upstream, track, commit, time, subject, head] = fields
    // `refs/remotes/origin/HEAD` is a symbolic alias for a real branch.
    if (symref !== '' || name === '') continue
    const lastCommit = commit === ''
      ? undefined
      : { short: commit, time: Number.parseInt(time, 10) || 0, subject }
    if (refname.startsWith('refs/heads/')) {
      const tracked = upstream !== ''
      local.push({
        name,
        kind: 'local',
        current: head.trim() === '*',
        ...(tracked ? { upstream, ...parseTrack(track) } : {}),
        ...(lastCommit === undefined ? {} : { lastCommit }),
      })
    } else if (refname.startsWith('refs/remotes/')) {
      remote.push({
        name,
        kind: 'remote',
        ...(lastCommit === undefined ? {} : { lastCommit }),
      })
    }
  }
  const byName = (left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
  return [...local.sort(byName), ...remote.sort(byName)]
}

/** Ahead/behind counts out of `%(upstream:track)` (`[ahead 2, behind 1]`). */
function parseTrack(track) {
  const ahead = /ahead (\d+)/.exec(track)
  const behind = /behind (\d+)/.exec(track)
  return {
    ahead: ahead === null ? 0 : Number(ahead[1]),
    behind: behind === null ? 0 : Number(behind[1]),
  }
}

/** Zero counts for a clean worktree (also the fallback when status is unreadable). */
const EMPTY_WORKTREE = Object.freeze({ total: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0 })

/**
 * Parse `git status --porcelain=v2 -z --no-renames --untracked-files=normal`.
 *
 * Returns every changed path once (with its two status characters) and the
 * counts the chip summarises: total unique paths, staged, unstaged, untracked
 * and conflicted. A path with both staged and unstaged changes is one entry in
 * `total` and in both the staged and unstaged counts.
 *
 * @param stdout - NUL-separated porcelain v2 output.
 * @returns {{ summary: { total: number, staged: number, unstaged: number, untracked: number, conflicted: number }, changes: Array<object> }}
 */
export function parsePorcelainV2(stdout) {
  const changes = []
  for (const token of String(stdout ?? '').split('\0')) {
    if (token === '' || token[0] === '#') continue
    if (token.startsWith('1 ')) {
      const parts = token.split(' ')
      const xy = parts[1] ?? '..'
      const path = parts.slice(8).join(' ')
      if (path === '') continue
      const x = xy[0] ?? '.'
      const y = xy[1] ?? '.'
      const conflicted = x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')
      changes.push({
        path,
        status: conflicted ? 'U' : x !== '.' ? x : y,
        x,
        y,
        staged: x !== '.',
        unstaged: y !== '.',
        conflicted,
        untracked: false,
      })
    } else if (token.startsWith('u ')) {
      const parts = token.split(' ')
      const path = parts.slice(10).join(' ')
      if (path === '') continue
      const xy = parts[1] ?? 'UU'
      changes.push({
        path,
        status: 'U',
        x: xy[0] ?? 'U',
        y: xy[1] ?? 'U',
        staged: true,
        unstaged: true,
        conflicted: true,
        untracked: false,
      })
    } else if (token.startsWith('? ')) {
      const path = token.slice(2)
      if (path === '') continue
      changes.push({
        path,
        status: '?',
        x: '?',
        y: '?',
        staged: false,
        unstaged: false,
        conflicted: false,
        untracked: true,
      })
    }
  }
  let staged = 0
  let unstaged = 0
  let untracked = 0
  let conflicted = 0
  for (const change of changes) {
    if (change.conflicted) {
      conflicted += 1
    } else if (change.untracked) {
      untracked += 1
    } else {
      if (change.staged) staged += 1
      if (change.unstaged) unstaged += 1
    }
  }
  return {
    summary: { total: changes.length, staged, unstaged, untracked, conflicted },
    changes,
  }
}

/** Read the worktree summary and change list for one repository. */
async function readWorktreeChanges(binary, cwd, safe) {
  const stdout = await runGit(binary, cwd, [
    ...safe,
    'status',
    '--porcelain=v2',
    '-z',
    '--no-renames',
    '--untracked-files=normal',
  ])
  return parsePorcelainV2(stdout)
}

/**
 * File paths out of a git "would be overwritten by checkout" refusal.
 *
 * git prints one heading and then one indented path per line, separately for
 * tracked local changes and untracked files. Returns `[{ path, untracked }]`;
 * empty when the failure is something else.
 *
 * @param stderr - raw git output.
 */
export function parseOverwriteFiles(stderr) {
  const texts = String(stderr ?? '').replace(/\r\n/g, '\n').split('\n')
  const found = []
  let bucket = null
  for (const line of texts) {
    if (/would be overwritten by/i.test(line) && /(following files|untracked working tree files)/i.test(line)) {
      bucket = /untracked working tree files/i.test(line) ? 'untracked' : 'modified'
      continue
    }
    if (bucket === null) continue
    const trimmed = line.trim()
    if (trimmed === '' || !/^\s/.test(line)) {
      bucket = null
      continue
    }
    if (/^(Please|Aborting|error:|fatal:)/i.test(trimmed)) {
      bucket = null
      continue
    }
    const path = trimmed.replace(/^"|"$/g, '')
    if (path !== '') found.push({ path, untracked: bucket === 'untracked' })
  }
  const seen = new Set()
  return found.filter(item => {
    const key = `${item.untracked ? 'u' : 'm'}:${item.path}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Turn a checkout refusal caused by local changes into the structured
 * `dirty-conflict` error the popover renders as a file list. Other failures
 * (timeout, missing binary, unrelated git errors) pass through unchanged.
 */
async function describeCheckoutFailure(error, binary, cwd, safe) {
  if (!(error instanceof GitError) || error.code === 'git-timeout') return error
  const raw = error.stderr || error.message || ''
  const overwritten = parseOverwriteFiles(raw)
  if (overwritten.length === 0) return error
  let changes = []
  try {
    changes = (await readWorktreeChanges(binary, cwd, safe)).changes
  } catch {
    changes = []
  }
  const byPath = new Map(changes.map(change => [change.path, change]))
  const files = overwritten.map(item => {
    const known = byPath.get(item.path)
    return {
      path: item.path,
      status: item.untracked ? '?' : known !== undefined ? (known.untracked ? '?' : known.status) : 'M',
    }
  })
  return new GitError('local changes would be overwritten by checkout', 'dirty-conflict', raw, { files })
}

/** One snapshot of a directory's git state; the shape the chip renders. */
export async function readStatus(cwd, options = {}) {
  requireDirectory(cwd)
  const binary = await binaryFor(options)
  let repository
  try {
    repository = await repositoryRoot(binary, cwd)
  } catch (error) {
    if (error instanceof GitError && error.code === 'git-unavailable') throw error
    // Not a repository (or not readable as one): the chip stays hidden.
    return { isRepo: false }
  }
  const safe = repository.safe

  // These four reads are independent once the repository root is known. Run
  // them together so a large repository does not burn four sequential timeout
  // budgets before the Client gives up.
  const [branchRead, commitRead, branchesRead, worktreeRead] = await Promise.allSettled([
    runGit(binary, cwd, [...safe, 'symbolic-ref', '--short', '-q', 'HEAD']),
    runGit(binary, cwd, [...safe, 'rev-parse', '--short', 'HEAD']),
    readBranchRows(binary, cwd, safe),
    readWorktreeChanges(binary, cwd, safe),
  ])

  let branch
  let detached = false
  const degraded = []
  if (branchRead.status === 'fulfilled') {
    const name = branchRead.value.trim()
    if (name === '') detached = true
    else branch = name
  } else if (isDetachedHeadRead(branchRead.reason)) {
    detached = true
  } else {
    detached = undefined
    degraded.push('branch')
  }

  const commit = commitRead.status === 'fulfilled'
    ? commitRead.value.trim() || undefined
    : undefined
  if (commitRead.status === 'rejected' && !isUnbornHeadRead(commitRead.reason)) degraded.push('commit')
  const branches = branchesRead.status === 'fulfilled' ? branchesRead.value : []
  if (branchesRead.status === 'rejected') degraded.push('branches')
  const worktree = worktreeRead.status === 'fulfilled'
    ? worktreeRead.value.summary
    : { ...EMPTY_WORKTREE }
  if (worktreeRead.status === 'rejected') degraded.push('worktree')

  return {
    isRepo: true,
    root: repository.root,
    branch,
    detached,
    commit,
    branches,
    worktree,
    ...(degraded.length > 0 ? { degraded } : {}),
  }
}

/** `git symbolic-ref -q` exits 1 without stderr for a healthy detached HEAD. */
function isDetachedHeadRead(error) {
  return error instanceof GitError && error.code === 'git-error' && error.stderr.trim() === ''
}

/** An unborn branch has no HEAD commit yet; that is empty, not a failed read. */
function isUnbornHeadRead(error) {
  return error instanceof GitError && /does not have any commits yet|bad revision|unknown revision|ambiguous argument 'HEAD'/i.test(error.message)
}

/** How many commits the history panel asks for on its first page. */
export const GRAPH_COMMIT_LIMIT = 200

/** Upper bound for one history request, so a page never walks unbounded history. */
export const GRAPH_MAX_LIMIT = 2000

/** One `git log` record for the graph: hash, short hash, parents, author, time, subject, refs. */
const GRAPH_FORMAT = ['%H', '%h', '%P', '%an', '%at', '%s', '%D'].join('%x1f')

/** How many commits `rev-list --count` sees for one scope, or undefined when it cannot tell. */
async function countReachableCommits(binary, cwd, safe, scope) {
  try {
    const out = await runGit(binary, cwd, [
      ...safe,
      'rev-list',
      '--count',
      ...(scope === 'all' ? ['--all'] : ['HEAD']),
    ])
    const parsed = Number.parseInt(out.trim(), 10)
    return Number.isFinite(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * The commit history of `cwd`'s repository: the history reachable from every
 * ref (`scope: 'all'`, the default) or from HEAD (`scope: 'head'`),
 * topologically ordered, with `git`-style lanes already laid out by graph.js.
 *
 * `skip` and `limit` page through the list; the UI grows `limit` instead of
 * skipping so every response lays out lanes over the complete loaded range.
 * `total` is the number of commits in the chosen scope (when git can count
 * it), and `hasMore` says whether another page exists.
 *
 * A repository with no commits (unborn branch) answers an empty graph instead
 * of an error, so opening the panel on a fresh `git init` just shows "no
 * commits yet".
 */
export async function readGraph(cwd, options = {}) {
  requireDirectory(cwd)
  const binary = await binaryFor(options)
  const repository = await repositoryRoot(binary, cwd)
  const scope = options.scope === 'head' ? 'head' : 'all'
  const skip = Number.isInteger(options.skip) && options.skip > 0 ? options.skip : 0
  const requested = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : GRAPH_COMMIT_LIMIT
  const limit = Math.min(requested, GRAPH_MAX_LIMIT)
  let stdout
  try {
    stdout = await runGit(binary, cwd, [
      ...repository.safe,
      'log',
      ...(scope === 'all' ? ['--all'] : ['HEAD']),
      '--topo-order',
      '--decorate=full',
      '--no-color',
      `--max-count=${limit}`,
      `--skip=${skip}`,
      `--format=${GRAPH_FORMAT}`,
    ])
  } catch (error) {
    // `git log` refuses an empty repository; an empty graph is the right
    // answer there, every other failure is a real one.
    if (error instanceof GitError && /does not have any commits yet|bad revision|unknown revision|ambiguous argument 'HEAD'/i.test(error.message)) {
      return { root: repository.root, rows: [], total: 0, hasMore: false, scope, skip }
    }
    throw error
  }
  const total = await countReachableCommits(binary, cwd, repository.safe, scope)
  const rows = layoutCommits(parseCommitLog(stdout))
  const hasMore = total !== undefined ? skip + rows.length < total : rows.length >= limit
  return { root: repository.root, rows, total, hasMore, scope, skip }
}

/** One commit's metadata (full hash, parents, author, committer, subject, body). */
const COMMIT_FORMAT = ['%H', '%h', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%s', '%b'].join('%x1f')

/** Directory/file changes per commit are capped so one huge commit cannot stall the panel. */
export const COMMIT_FILE_LIMIT = 500

/**
 * Parse `git diff --name-status -z --no-renames` or its `diff-tree` twin.
 * Output alternates status and path NUL tokens. Returns `[{ path, status }]`
 * where `status` is the first letter of the status code.
 */
export function parseNameStatusZ(stdout) {
  const tokens = String(stdout ?? '').split('\0').filter(token => token !== '')
  const files = []
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const status = tokens[index][0] ?? 'M'
    files.push({ path: tokens[index + 1], status })
  }
  return files
}

/**
 * Parse `git diff --numstat -z --no-renames` or its `diff-tree` twin. Each
 * record is `added<TAB>deleted<TAB>path`; binary files carry `-` for both
 * counts and are returned with `additions: null, deletions: null`.
 */
export function parseNumstatZ(stdout) {
  const entries = []
  for (const token of String(stdout ?? '').split('\0')) {
    if (token === '') continue
    const parts = token.split('\t')
    if (parts.length < 3) continue
    const additions = /^\d+$/.test(parts[0]) ? Number.parseInt(parts[0], 10) : null
    const deletions = /^\d+$/.test(parts[1]) ? Number.parseInt(parts[1], 10) : null
    entries.push({ path: parts.slice(2).join('\t'), additions, deletions })
  }
  return entries
}

/**
 * One commit's detail for the expandable row in the history panel: metadata,
 * full message and the files it changed relative to its first parent (for a
 * root commit, the files it introduced). Read-only; the hash must be hex and
 * resolve to a commit this repository contains.
 *
 * @param cwd - repository working directory.
 * @param hash - full or abbreviated commit hash (4–64 hex characters).
 * @param options - optional pre-resolved `binary`.
 */
export async function readCommitDetail(cwd, hash, options = {}) {
  requireDirectory(cwd)
  if (typeof hash !== 'string' || !/^[0-9a-f]{4,64}$/i.test(hash)) {
    throw new GitError('invalid commit hash', 'bad-request')
  }
  const binary = await binaryFor(options)
  const repository = await repositoryRoot(binary, cwd)
  const safe = repository.safe
  let full
  try {
    full = (await runGit(binary, cwd, [...safe, 'rev-parse', '--verify', `${hash}^{commit}`])).trim()
  } catch {
    throw new GitError(`unknown commit: ${hash}`, 'unknown-commit')
  }
  const raw = await runGit(binary, cwd, [...safe, 'show', '-s', `--format=${COMMIT_FORMAT}`, full])
  const fields = raw.split('\x1f')
  if (fields.length < 11) throw new GitError('git returned an incomplete commit record', 'git-error')
  const [fullHash, short, parentsRaw, authorName, authorEmail, authorTime, committerName, committerEmail, committerTime, subject, ...bodyParts] = fields
  const body = bodyParts.join('\x1f').replace(/\s+$/, '')
  const parents = parentsRaw.split(' ').filter(parent => /^[0-9a-f]{4,64}$/i.test(parent))
  const base = parents.length > 0 ? parents[0] : undefined
  const nameArgs = base !== undefined
    ? ['diff', '--name-status', '--no-renames', '-z', base, fullHash]
    : ['diff-tree', '--root', '--no-commit-id', '-r', '--name-status', '--no-renames', '-z', fullHash]
  const numArgs = base !== undefined
    ? ['diff', '--numstat', '--no-renames', '-z', base, fullHash]
    : ['diff-tree', '--root', '--no-commit-id', '-r', '--numstat', '--no-renames', '-z', fullHash]
  const [nameOut, numOut] = await Promise.all([
    runGit(binary, cwd, [...safe, ...nameArgs]),
    runGit(binary, cwd, [...safe, ...numArgs]),
  ])
  const stats = new Map(parseNumstatZ(numOut).map(entry => [entry.path, entry]))
  const allFiles = parseNameStatusZ(nameOut).map(file => {
    const stat = stats.get(file.path)
    return {
      path: file.path,
      status: file.status,
      additions: stat?.additions ?? null,
      deletions: stat?.deletions ?? null,
    }
  })
  return {
    hash: fullHash,
    short,
    parents,
    author: { name: authorName, email: authorEmail, time: Number.parseInt(authorTime, 10) || 0 },
    committer: { name: committerName, email: committerEmail, time: Number.parseInt(committerTime, 10) || 0 },
    subject,
    body,
    files: allFiles.slice(0, COMMIT_FILE_LIMIT),
    filesTruncated: allFiles.length > COMMIT_FILE_LIMIT,
  }
}

/**
 * Switch `cwd`'s repository to an existing local branch and answer the new
 * status. `git checkout` (not `git switch`) keeps Git 2.18-era hosts working;
 * the branch argument is only ever a name this repository reported itself, so
 * it can never be read as an option or a path.
 */
export async function checkoutBranch(cwd, branch, options = {}) {
  requireDirectory(cwd)
  if (typeof branch !== 'string' || branch === '' || /[\u0000-\u001f]/.test(branch)) {
    throw new GitError('invalid branch name', 'bad-branch')
  }
  const binary = await binaryFor(options)
  const repository = await repositoryRoot(binary, cwd)
  const safe = repository.safe
  const listed = (await readBranchRows(binary, cwd, safe))
    .filter(row => row.kind === 'local')
    .map(row => row.name)
  if (!listed.includes(branch)) throw new GitError(`no local branch named "${branch}"`, 'unknown-branch')
  try {
    await runGit(binary, cwd, [...safe, 'checkout', branch], CHECKOUT_TIMEOUT_MS)
  } catch (error) {
    throw await describeCheckoutFailure(error, binary, cwd, safe)
  }
  return readStatus(cwd, { binary })
}

/** Reject branch names that are empty, overlong, control-bearing or look like options. */
function validateBranchName(name) {
  if (typeof name !== 'string' || name === '' || name.length > 255) {
    throw new GitError('invalid branch name', 'bad-branch')
  }
  if (name.startsWith('-') || /[\u0000-\u0020\u007f]/.test(name)) {
    throw new GitError('invalid branch name', 'bad-branch')
  }
}

/**
 * Create a local branch at the current HEAD and switch to it.
 *
 * The name is checked by `git check-ref-format --branch` as well as by our own
 * option/control-character guard, and an existing local branch of the same
 * name is refused with `branch-exists` rather than silently overwritten.
 */
export async function createBranch(cwd, name, options = {}) {
  requireDirectory(cwd)
  validateBranchName(name)
  const binary = await binaryFor(options)
  const repository = await repositoryRoot(binary, cwd)
  const safe = repository.safe
  try {
    await runGit(binary, cwd, [...safe, 'check-ref-format', '--branch', name])
  } catch {
    throw new GitError(`invalid branch name "${name}"`, 'bad-branch')
  }
  const rows = await readBranchRows(binary, cwd, safe)
  if (rows.some(row => row.kind === 'local' && row.name === name)) {
    throw new GitError(`a local branch named "${name}" already exists`, 'branch-exists')
  }
  try {
    await runGit(binary, cwd, [...safe, 'checkout', '-b', name], CHECKOUT_TIMEOUT_MS)
  } catch (error) {
    if (error instanceof GitError && /already exists/i.test(error.stderr || error.message)) {
      throw new GitError(`a local branch named "${name}" already exists`, 'branch-exists', error.stderr)
    }
    throw await describeCheckoutFailure(error, binary, cwd, safe)
  }
  return readStatus(cwd, { binary })
}

/**
 * Create a local branch at a specific commit and switch to it.
 *
 * The commit hash must be 4–64 hex characters and resolve to a commit in this
 * repository. The branch name is validated with `git check-ref-format --branch`
 * and duplicates are refused. This is the write behind the history detail's
 * “在此提交新建分支” action; the client never supplies an arbitrary revision.
 */
export async function createBranchAt(cwd, name, hash, options = {}) {
  requireDirectory(cwd)
  validateBranchName(name)
  if (typeof hash !== 'string' || !/^[0-9a-f]{4,64}$/i.test(hash)) {
    throw new GitError('invalid commit hash', 'bad-request')
  }
  const binary = await binaryFor(options)
  const repository = await repositoryRoot(binary, cwd)
  const safe = repository.safe
  let fullHash
  try {
    fullHash = (await runGit(binary, cwd, [...safe, 'rev-parse', '--verify', `${hash}^{commit}`])).trim()
  } catch {
    throw new GitError(`unknown commit: ${hash}`, 'unknown-commit')
  }
  try {
    await runGit(binary, cwd, [...safe, 'check-ref-format', '--branch', name])
  } catch {
    throw new GitError(`invalid branch name "${name}"`, 'bad-branch')
  }
  const rows = await readBranchRows(binary, cwd, safe)
  if (rows.some(row => row.kind === 'local' && row.name === name)) {
    throw new GitError(`a local branch named "${name}" already exists`, 'branch-exists')
  }
  try {
    await runGit(binary, cwd, [...safe, 'checkout', '-b', name, fullHash], CHECKOUT_TIMEOUT_MS)
  } catch (error) {
    if (error instanceof GitError && /already exists/i.test(error.stderr || error.message)) {
      throw new GitError(`a local branch named "${name}" already exists`, 'branch-exists', error.stderr)
    }
    throw await describeCheckoutFailure(error, binary, cwd, safe)
  }
  return readStatus(cwd, { binary })
}

/**
 * Check out a remote-tracking branch. When a local branch with the derived
 * name already exists it is simply switched to (never re-created); otherwise
 * a local tracking branch is created with `git checkout -b <local> --track
 * <remote>` and checked out. Both names are verified against the repository's
 * own `refs/remotes` listing — a request can never name an arbitrary ref.
 */
export async function checkoutRemoteBranch(cwd, remoteBranch, options = {}) {
  requireDirectory(cwd)
  if (typeof remoteBranch !== 'string' || remoteBranch === '' || remoteBranch.startsWith('-') || /[\u0000-\u001f]/.test(remoteBranch)) {
    throw new GitError('invalid remote branch name', 'bad-branch')
  }
  const binary = await binaryFor(options)
  const repository = await repositoryRoot(binary, cwd)
  const safe = repository.safe
  const rows = await readBranchRows(binary, cwd, safe)
  const remote = rows.find(row => row.kind === 'remote' && row.name === remoteBranch)
  if (remote === undefined) throw new GitError(`no remote branch named "${remoteBranch}"`, 'unknown-branch')
  let remotes = []
  try {
    remotes = (await runGit(binary, cwd, [...safe, 'remote']))
      .split('\n')
      .map(name => name.trim())
      .filter(name => name !== '')
      .sort((left, right) => right.length - left.length)
  } catch {
    remotes = []
  }
  const owner = remotes.find(name => remoteBranch.startsWith(`${name}/`))
  const local = owner !== undefined
    ? remoteBranch.slice(owner.length + 1)
    : remoteBranch.slice(remoteBranch.indexOf('/') + 1)
  if (local === '') throw new GitError(`no remote branch named "${remoteBranch}"`, 'unknown-branch')
  if (rows.some(row => row.kind === 'local' && row.name === local)) {
    return checkoutBranch(cwd, local, { binary })
  }
  try {
    await runGit(binary, cwd, [...safe, 'checkout', '-b', local, '--track', remoteBranch], CHECKOUT_TIMEOUT_MS)
  } catch (error) {
    if (error instanceof GitError && /already exists/i.test(error.stderr || error.message)) {
      throw new GitError(`a local branch named "${local}" already exists`, 'branch-exists', error.stderr)
    }
    throw await describeCheckoutFailure(error, binary, cwd, safe)
  }
  return readStatus(cwd, { binary })
}
