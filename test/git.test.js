/**
 * Tests for the git layer of dsh-git-branch. Run with:
 *
 *   node --test test/
 *
 * The tests build throwaway repositories under the OS temp directory (unique
 * per run) and remove them afterwards; nothing here touches a real project.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  checkoutBranch,
  checkoutRemoteBranch,
  createBranch,
  createBranchAt,
  parseBranchRows,
  parseOverwriteFiles,
  parsePorcelainV2,
  readCommitDetail,
  readGraph,
  readStatus,
  requireDirectory,
  resolveGitBinary,
} from '../git.js'

/** Run one git command in `cwd`, returning trimmed stdout. */
function git(cwd, ...args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=dsh-git-branch', '-c', 'user.email=test@example.invalid', '-C', cwd, ...args],
    { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
  ).trim()
}

/** Create a repository with two commits on `main` and a second local branch. */
function makeRepository() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-git-branch-'))
  // `git init -b <name>` needs Git 2.28; create the branch explicitly instead
  // so the suite also runs on the 2.18-era Git that ships on this host.
  git(root, 'init', '-q')
  git(root, 'checkout', '-q', '-b', 'main')
  writeFileSync(join(root, 'README.md'), 'one\n')
  git(root, 'add', 'README.md')
  git(root, 'commit', '-q', '-m', 'one')
  git(root, 'branch', 'feature/two')
  writeFileSync(join(root, 'README.md'), 'two\n')
  git(root, 'commit', '-q', '-am', 'two')
  return root
}

/**
 * A repository with a real remote: `main` is one commit ahead and one behind
 * `origin/main`, `feature/two` is a local branch without an upstream, and the
 * remote has both `origin/main` and `origin/feature/two` plus the symbolic
 * `origin/HEAD` alias.
 */
function makeRepositoryWithRemote() {
  const base = mkdtempSync(join(tmpdir(), 'dsh-git-branch-remote-'))
  const root = join(base, 'repo')
  const bare = join(base, 'remote.git')
  const other = join(base, 'other')
  git(base, 'init', '-q', root)
  git(root, 'checkout', '-q', '-b', 'main')
  writeFileSync(join(root, 'README.md'), 'one\n')
  git(root, 'add', 'README.md')
  git(root, 'commit', '-q', '-m', 'one')
  git(root, 'init', '-q', '--bare', bare)
  git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'remote', 'add', 'origin', bare)
  git(root, 'push', '-q', '-u', 'origin', 'main')
  git(root, 'branch', 'feature/two')
  git(root, 'push', '-q', 'origin', 'feature/two')
  // Local ahead by one commit.
  writeFileSync(join(root, 'README.md'), 'two\n')
  git(root, 'commit', '-q', '-am', 'two')
  // Remote ahead by one commit, pushed from a second clone.
  git(base, 'clone', '-q', '-b', 'main', bare, other)
  writeFileSync(join(other, 'remote.txt'), 'remote\n')
  git(other, 'add', 'remote.txt')
  git(other, 'commit', '-q', '-m', 'remote three')
  git(other, 'push', '-q', 'origin', 'main')
  git(root, 'fetch', '-q', 'origin')
  git(root, 'remote', 'set-head', 'origin', '-a')
  return { base, root, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

test('readStatus reports the branch, repository root and local branches', async () => {
  const root = makeRepository()
  try {
    const status = await readStatus(root, { binary: 'git' })
    assert.equal(status.isRepo, true)
    assert.equal(status.branch, 'main')
    assert.equal(status.detached, false)
    assert.equal(typeof status.commit, 'string')
    assert.deepEqual(status.branches.map(branch => `${branch.kind}:${branch.name}`), ['local:feature/two', 'local:main'])
    const current = status.branches.find(branch => branch.name === 'main')
    assert.equal(current.current, true)
    assert.equal(current.lastCommit.subject, 'two')
    assert.equal(typeof current.lastCommit.short, 'string')
    assert.equal(status.branches.find(branch => branch.name === 'feature/two').current, false)
    // The root git reports is the repository, not the directory we passed.
    assert.equal(status.root.replaceAll('\\', '/').toLowerCase(), root.replaceAll('\\', '/').toLowerCase())
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readStatus lists remote branches and leaves local-only columns absent', async () => {
  const { root, cleanup } = makeRepositoryWithRemote()
  try {
    const status = await readStatus(root, { binary: 'git' })
    const local = status.branches.filter(branch => branch.kind === 'local')
    const remote = status.branches.filter(branch => branch.kind === 'remote')
    // Local rows still lead, remote rows follow.
    assert.deepEqual(status.branches.slice(0, local.length).map(branch => branch.kind), local.map(branch => branch.kind))
    assert.deepEqual(local.map(branch => branch.name), ['feature/two', 'main'])
    assert.deepEqual(remote.map(branch => branch.name), ['origin/feature/two', 'origin/main'])

    const main = local.find(branch => branch.name === 'main')
    assert.equal(main.upstream, 'origin/main')
    assert.equal(main.ahead, 1)
    assert.equal(main.behind, 1)
    assert.equal(main.lastCommit.subject, 'two')

    const feature = local.find(branch => branch.name === 'feature/two')
    assert.equal('upstream' in feature, false)
    assert.equal('ahead' in feature, false)
    assert.equal('behind' in feature, false)

    for (const branch of remote) {
      // The remote-tracking ref has a last commit, but no upstream/ahead/behind.
      assert.equal('upstream' in branch, false)
      assert.equal('ahead' in branch, false)
      assert.equal('behind' in branch, false)
      assert.equal('current' in branch, false)
      assert.equal(typeof branch.lastCommit.short, 'string')
      assert.equal(typeof branch.lastCommit.subject, 'string')
    }
    assert.equal(remote.find(branch => branch.name === 'origin/main').lastCommit.subject, 'remote three')
    // The symbolic origin/HEAD alias is not a branch of its own.
    assert.equal(remote.some(branch => branch.name === 'origin/HEAD'), false)
  } finally {
    cleanup()
  }
})

test('parseBranchRows ignores symbolic refs and malformed records', () => {
  const rows = parseBranchRows([
    ['refs/heads/main', 'main', '', 'origin/main', '[ahead 2, behind 3]', 'abc1234', '100', 'subject', '*'].join('\0'),
    ['refs/remotes/origin/HEAD', 'origin/HEAD', 'refs/remotes/origin/main', '', '', 'abc1234', '100', 'subject', ' '].join('\0'),
    ['refs/remotes/origin/main', 'origin/main', '', '', '', 'abc1234', '100', 'subject', ' '].join('\0'),
    'short',
    '',
  ].join('\n'))
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0], {
    name: 'main',
    kind: 'local',
    current: true,
    upstream: 'origin/main',
    ahead: 2,
    behind: 3,
    lastCommit: { short: 'abc1234', time: 100, subject: 'subject' },
  })
  assert.deepEqual(rows[1], {
    name: 'origin/main',
    kind: 'remote',
    lastCommit: { short: 'abc1234', time: 100, subject: 'subject' },
  })
})

test('readStatus treats a directory outside any repository as not a repo', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-git-branch-plain-'))
  try {
    const status = await readStatus(root, { binary: 'git' })
    assert.deepEqual(status, { isRepo: false })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readStatus preserves git-unavailable so the client can show a retryable error', async () => {
  const root = makeRepository()
  try {
    await assert.rejects(
      readStatus(root, { binary: 'dsh-git-branch-missing-git' }),
      error => error.code === 'git-unavailable',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkoutBranch switches between local branches and reports the new status', async () => {
  const root = makeRepository()
  try {
    const switched = await checkoutBranch(root, 'feature/two', { binary: 'git' })
    assert.equal(switched.branch, 'feature/two')
    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'feature/two')
    const back = await checkoutBranch(root, 'main', { binary: 'git' })
    assert.equal(back.branch, 'main')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkoutBranch rejects a branch the repository does not have', async () => {
  const root = makeRepository()
  try {
    await assert.rejects(
      checkoutBranch(root, '--orphan', { binary: 'git' }),
      error => error.code === 'unknown-branch',
    )
    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'main')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkoutBranch refuses a remote-tracking branch instead of detaching HEAD', async () => {
  const { root, cleanup } = makeRepositoryWithRemote()
  try {
    await assert.rejects(
      checkoutBranch(root, 'origin/main', { binary: 'git' }),
      error => error.code === 'unknown-branch',
    )
    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'main')
  } finally {
    cleanup()
  }
})

test('readStatus reports a detached HEAD with its short commit', async () => {
  const root = makeRepository()
  try {
    const head = git(root, 'rev-parse', '--short', 'HEAD')
    git(root, 'checkout', '-q', '--detach')
    const status = await readStatus(root, { binary: 'git' })
    assert.equal(status.isRepo, true)
    assert.equal(status.detached, true)
    assert.equal(status.commit, head)
    assert.equal(status.branch, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('requireDirectory rejects a directory that does not exist', () => {
  assert.throws(
    () => requireDirectory(join(tmpdir(), 'dsh-git-branch-does-not-exist')),
    error => error.code === 'bad-directory',
  )
})

test('resolveGitBinary returns a git this process can actually execute', async () => {
  // The result must not be an unrunnable PATH shim such as a Windows git.bat:
  // this probe is exactly what keeps every repository from looking absent.
  const binary = await resolveGitBinary(undefined)
  const version = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim()
  assert.match(version, /^git version /)
})

test('parsePorcelainV2 counts staged, unstaged, untracked and conflicted paths once each', () => {
  const sample = [
    '# branch.oid abc123',
    '1 M. N... 100644 100644 100644 aaa bbb staged.txt',
    '1 .M N... 100644 100644 100644 aaa bbb unstaged.txt',
    '1 MM N... 100644 100644 100644 aaa bbb both.txt',
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.txt',
    '? new file.txt',
    '',
  ].join('\0')
  const { summary, changes } = parsePorcelainV2(sample)
  assert.deepEqual(summary, { total: 5, staged: 2, unstaged: 2, untracked: 1, conflicted: 1 })
  assert.equal(changes.length, 5)
  assert.equal(changes.find(change => change.path === 'new file.txt').untracked, true)
  assert.equal(changes.find(change => change.path === 'both.txt').staged, true)
  assert.equal(changes.find(change => change.path === 'both.txt').unstaged, true)
  assert.equal(changes.find(change => change.path === 'conflict.txt').status, 'U')
})

test('readStatus reports the worktree summary alongside branches', async () => {
  const root = makeRepository()
  try {
    writeFileSync(join(root, 'README.md'), 'changed\n')
    writeFileSync(join(root, 'staged.txt'), 'new\n')
    git(root, 'add', 'staged.txt')
    writeFileSync(join(root, 'untracked.txt'), 'free\n')
    const status = await readStatus(root, { binary: 'git' })
    assert.deepEqual(status.worktree, { total: 3, staged: 1, unstaged: 1, untracked: 1, conflicted: 0 })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('parseOverwriteFiles reads tracked and untracked refusal lists separately', () => {
  const stderr = [
    'error: Your local changes to the following files would be overwritten by checkout:',
    '\tclient.js',
    '\tdocs/ue-redesign.md',
    'Please commit your changes or stash them before you switch branches.',
    'error: The following untracked working tree files would be overwritten by checkout:',
    '\tscratch.txt',
    'Please move or remove them before you switch branches.',
    'Aborting',
  ].join('\n')
  assert.deepEqual(parseOverwriteFiles(stderr), [
    { path: 'client.js', untracked: false },
    { path: 'docs/ue-redesign.md', untracked: false },
    { path: 'scratch.txt', untracked: true },
  ])
  assert.deepEqual(parseOverwriteFiles('error: path specification failed'), [])
})

test('a checkout refused by local changes becomes a structured dirty-conflict error', async () => {
  const root = makeRepository()
  try {
    writeFileSync(join(root, 'README.md'), 'local work not committed\n')
    await assert.rejects(
      checkoutBranch(root, 'feature/two', { binary: 'git' }),
      error => {
        assert.equal(error.code, 'dirty-conflict')
        assert.equal(Array.isArray(error.details.files), true)
        assert.deepEqual(error.details.files.map(file => file.path), ['README.md'])
        assert.equal(error.details.files[0].status, 'M')
        assert.match(error.stderr, /would be overwritten/i)
        return true
      },
    )
    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'main')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('createBranch validates names, refuses duplicates, creates and switches', async () => {
  const root = makeRepository()
  try {
    const status = await createBranch(root, 'feat/ue-redesign', { binary: 'git' })
    assert.equal(status.branch, 'feat/ue-redesign')
    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'feat/ue-redesign')
    // The new branch sits on the commit main was on.
    assert.equal(git(root, 'rev-parse', 'HEAD'), git(root, 'rev-parse', 'main'))
    await assert.rejects(createBranch(root, 'main', { binary: 'git' }), error => error.code === 'branch-exists')
    for (const invalid of ['--orphan', 'bad name', 'a..b', 'trailing/', '', 'HEAD', 'a~b']) {
      await assert.rejects(createBranch(root, invalid, { binary: 'git' }), error => error.code === 'bad-branch')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('createBranchAt creates at the requested commit and switches without moving the source branch', async () => {
  const root = makeRepository()
  try {
    const first = git(root, 'rev-list', '--max-parents=0', 'HEAD')
    const mainBefore = git(root, 'rev-parse', 'main')
    const status = await createBranchAt(root, 'feat/from-first', first, { binary: 'git' })
    assert.equal(status.branch, 'feat/from-first')
    assert.equal(git(root, 'rev-parse', 'HEAD'), first)
    assert.equal(git(root, 'rev-parse', 'feat/from-first'), first)
    assert.equal(git(root, 'rev-parse', 'main'), mainBefore)
    await assert.rejects(createBranchAt(root, 'main', first, { binary: 'git' }), error => error.code === 'branch-exists')
    await assert.rejects(createBranchAt(root, '--force', first, { binary: 'git' }), error => error.code === 'bad-branch')
    await assert.rejects(createBranchAt(root, 'feat/bad-hash', 'not-a-hash', { binary: 'git' }), error => error.code === 'bad-request')
    await assert.rejects(createBranchAt(root, 'feat/missing', '0'.repeat(40), { binary: 'git' }), error => error.code === 'unknown-commit')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkoutRemoteBranch creates a tracking branch, reuses an existing local one and refuses unknown remotes', async () => {
  const { root, cleanup } = makeRepositoryWithRemote()
  try {
    // A remote-only branch: create it on the remote, then drop the local copy.
    git(root, 'checkout', '-q', '-b', 'topic', 'main')
    git(root, 'push', '-q', '-u', 'origin', 'topic')
    git(root, 'checkout', '-q', 'main')
    git(root, 'branch', '-D', 'topic')
    git(root, 'fetch', '-q', 'origin')

    const created = await checkoutRemoteBranch(root, 'origin/topic', { binary: 'git' })
    assert.equal(created.branch, 'topic')
    assert.equal(created.branches.find(branch => branch.name === 'topic').upstream, 'origin/topic')
    assert.equal(git(root, 'rev-parse', '--abbrev-ref', 'topic@{upstream}'), 'origin/topic')

    // Existing local branch: switch to it rather than trying to recreate it.
    git(root, 'checkout', '-q', 'main')
    const switched = await checkoutRemoteBranch(root, 'origin/topic', { binary: 'git' })
    assert.equal(switched.branch, 'topic')
    assert.equal(git(root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n').filter(name => name === 'topic').length, 1)

    await assert.rejects(checkoutRemoteBranch(root, 'origin/missing', { binary: 'git' }), error => error.code === 'unknown-branch')
  } finally {
    cleanup()
  }
})

test('readGraph pages by limit and honours head versus all scopes', async () => {
  const root = makeRepository()
  try {
    git(root, 'checkout', '-q', '-b', 'feature/extra')
    writeFileSync(join(root, 'extra.txt'), 'extra\n')
    git(root, 'add', 'extra.txt')
    git(root, 'commit', '-q', '-m', 'extra')
    git(root, 'checkout', '-q', 'main')

    const head = await readGraph(root, { binary: 'git', scope: 'head', limit: 2 })
    assert.equal(head.total, 2)
    assert.equal(head.rows.length, 2)
    assert.equal(head.hasMore, false)
    assert.equal(head.scope, 'head')
    const all = await readGraph(root, { binary: 'git', scope: 'all', limit: 2 })
    assert.equal(all.total, 3)
    assert.equal(all.rows.length, 2)
    assert.equal(all.hasMore, true)
    assert.equal(all.scope, 'all')
    const grown = await readGraph(root, { binary: 'git', scope: 'all', limit: 5 })
    assert.equal(grown.rows.length, 3)
    assert.equal(grown.hasMore, false)
    assert.equal((await readGraph(root, { binary: 'git', scope: 'head', skip: 1, limit: 5 })).rows.length, 1)
    assert.deepEqual((await readGraph(root, { binary: 'git', scope: 'all', limit: 1 })).rows[0].subject, 'extra')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readCommitDetail returns metadata, body and per-file line stats', async () => {
  const root = makeRepository()
  try {
    writeFileSync(join(root, 'README.md'), 'one\ntwo\nthree\n')
    writeFileSync(join(root, 'new file.txt'), 'hello\n')
    git(root, 'add', 'README.md', 'new file.txt')
    git(root, 'commit', '-q', '-m', 'detail subject', '-m', 'detail body line')
    const full = git(root, 'rev-parse', 'HEAD')
    const detail = await readCommitDetail(root, full, { binary: 'git' })
    assert.equal(detail.hash, full)
    assert.equal(detail.subject, 'detail subject')
    assert.equal(detail.body, 'detail body line')
    assert.equal(detail.author.name, 'dsh-git-branch')
    assert.equal(detail.author.email, 'test@example.invalid')
    assert.equal(detail.parents.length, 1)
    const readme = detail.files.find(file => file.path === 'README.md')
    const added = detail.files.find(file => file.path === 'new file.txt')
    assert.equal(readme.status, 'M')
    assert.equal(readme.additions, 2)
    assert.equal(readme.deletions, 0)
    assert.equal(added.status, 'A')
    assert.equal(added.additions, 1)
    // An abbreviated hash resolves to the same commit.
    assert.equal((await readCommitDetail(root, full.slice(0, 7), { binary: 'git' })).hash, full)
    // The root commit has no parent and its files are all additions.
    const first = git(root, 'rev-list', '--max-parents=0', 'HEAD')
    const rootDetail = await readCommitDetail(root, first, { binary: 'git' })
    assert.equal(rootDetail.parents.length, 0)
    assert.ok(rootDetail.files.length >= 1)
    assert.equal(rootDetail.files.every(file => file.status === 'A'), true)
    await assert.rejects(readCommitDetail(root, 'not-a-hash', { binary: 'git' }), error => error.code === 'bad-request')
    await assert.rejects(readCommitDetail(root, '0'.repeat(40), { binary: 'git' }), error => error.code === 'unknown-commit')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
