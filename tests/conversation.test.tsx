import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'conversation',
  component: 'Pane',
  requestId: 'conversation-pane',
  props: {},
} as const

const TOOL = 'mcp__conversation__tasks'

// a repo whose main checkout is /r/main and whose worktree is /r/wt
const GIT_DIRS = new Set(['/r/main/.git'])
const GIT_FILES = new Set(['/r/wt/.git'])

function fake_repos(on: any) {
  on('fs.exists', (_: unknown, e: { path: string }) => ({
    value: GIT_DIRS.has(e.path) || GIT_FILES.has(e.path),
  }))
  on('fs.stat', (_: unknown, e: { path: string }) => ({
    value: { kind: GIT_DIRS.has(e.path) ? 'dir' : 'file', size: 0, mtimeMs: 0, isLink: false },
  }))
}

function quiet(on: any, session = 'test') {
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: session }))
}

async function run($: any, ops: unknown[]): Promise<string> {
  const ran = await $.tool.call({ tool: TOOL, ops })
  return String(ran.text ?? ran.result ?? ran.deny)
}

test('careful refuses an edit in a main checkout and allows a worktree', async ($, on) => {
  fake_repos(on)
  on('tool.call', () => ({ result: 'ok', text: 'ok', isError: false }) as never)

  const main = await $.tool.call({ tool: 'Write', file_path: '/r/main/src/a.ts', content: 'x' })
  expect(main.deny).toMatch(/careful mode refuses/)

  const wt = await $.tool.call({ tool: 'Write', file_path: '/r/wt/src/a.ts', content: 'x' })
  expect(wt.deny).toBeUndefined()

  const memory = await $.tool.call({ tool: 'Write', file_path: '/home/u/.claude/memory/x.md', content: 'x' })
  expect(memory.deny).toBeUndefined()
})

test('the mode picker in the pane switches to prototype, which allows main and refuses a push', async ($, on) => {
  fake_repos(on)
  quiet(on)
  on('tool.call', () => ({ result: 'ok', text: 'ok', isError: false }) as never)
  const rows = mock.session(on)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.select({ key: 'mode', value: 'prototype' })
  await ui.unmount()

  const main = await $.tool.call({ tool: 'Write', file_path: '/r/main/src/a.ts', content: 'x' })
  expect(main.deny).toBeUndefined()

  const push = await $.tool.call({ tool: 'Bash', command: 'git -C /r/main push origin main' })
  expect(push.deny).toMatch(/commits locally only/)

  expect(JSON.stringify(rows.appended())).toMatch(/Work mode: prototype/)
})

test('the phase picker defaults to act on every surface and tells the model the pick', async ($, on) => {
  quiet(on)
  const rows = mock.session(on)

  for (const surface of ['vscode', 'terminal', 'desktop', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ key: 'phase' }))?.props.value).toBe('act')
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.select({ key: 'phase', value: 'finalize' })
  await ui.unmount()

  expect(JSON.stringify(rows.appended())).toMatch(/Work phase: finalize/)
})

test('ids follow creation order per top-level branch and nest without limit', async ($, on) => {
  quiet(on)

  const first = await run($, [
    { op: 'add', title: 'First request' },
    { op: 'add', title: 'Second request' },
    { op: 'add', parent: 'a', title: 'Step one' },
    { op: 'add', parent: 'b', title: 'Other step' },
    { op: 'add', parent: 'a1', title: 'Deeper' },
    { op: 'add', parent: 'a2', title: 'Deeper still' },
  ])
  expect(first).toMatch(/added a\nadded b\nadded a1\nadded b1\nadded a2\nadded a3/)
  expect(first).toMatch(/\n      a3 \[open\] Deeper still/)

  const missing = await run($, [{ op: 'add', parent: 'zz', title: 'Lost' }])
  expect(missing).toMatch(/skipped "Lost": no item zz/)
})

test('a parent shows its busiest child and the summary counts it once', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Pane', status: 'active' },
    { op: 'add', parent: 'a', title: 'Cleanup', status: 'active' },
    { op: 'add', parent: 'a', title: 'Later' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /active$/ }))?.text).toBe('● 1 active')
  await ui.unmount()
})

test('a decision is answered from the pane, by option or in free text', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)

  await run($, [
    { op: 'add', title: 'Pane' },
    { op: 'add', parent: 'a', title: 'Ship it?', options: ['Yes', 'No'] },
    { op: 'add', parent: 'a', title: 'Name it?', kind: 'decision' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'pick-list-a1-0' })
  await ui.input({ key: 'input-list-a2', text: 'call it hub' })
  await ui.unmount()

  expect(sent).toEqual(['a1 (Ship it?): Yes', 'a2 (Name it?): call it hub'])
  expect(await run($, [])).toMatch(/a1 \[decision, done\] Ship it\? \(Yes\)/)
})

test("a decision's explanation shows in full, a paragraph per block", async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Pane' },
    { op: 'add', parent: 'a', title: 'Ship it?', options: ['Yes', 'No'], explanation: 'CI is green.\n\nShipping now skips the soak.' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.findAll({ type: 'Text', text: 'CI is green.' })).toHaveLength(1)
  expect(await ui.findAll({ type: 'Text', text: 'Shipping now skips the soak.' })).toHaveLength(1)
  await ui.press({ key: 'details-a1' })
  expect(await ui.findAll({ type: 'Text', text: 'Shipping now skips the soak.' })).toHaveLength(2)
  await ui.unmount()
})

test("a task's run button marks it active and asks Claude to start on it", async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  await run($, [{ op: 'add', title: 'Pane' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'run-a' })
  await ui.unmount()

  expect(sent).toEqual(['a (Pane): start working on this task now.'])
  expect(await run($, [])).toMatch(/a \[active\] Pane/)
})

test('an id inserts its reference into the prompt and a row expands', async ($, on) => {
  quiet(on)
  const filled: string[] = []
  on('prompt.fill', (_: unknown, e: { text: string }) => (filled.push(e.text), { isFilled: true, text: e.text, cursor: 0 }) as never)

  await run($, [{ op: 'add', title: 'Pane', description: 'The always-open pane' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'ref-a' })
  expect(await ui.find({ type: 'Text', text: 'The always-open pane' })).toBeUndefined()
  await ui.press({ key: 'details-a' })
  expect(await ui.find({ type: 'Text', text: 'The always-open pane' })).toBeDefined()
  await ui.unmount()

  expect(filled).toEqual(['a (Pane) '])
})

test('an expanded decision draws in the tree and the decision list together', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Pane' },
    { op: 'add', parent: 'a', title: 'Ship it?', options: ['Yes', 'No'] },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'details-a1' })
  expect(await ui.find({ key: 'pick-tree-a1-0' })).toBeDefined()
  expect(await ui.find({ key: 'pick-list-a1-0' })).toBeDefined()
  await ui.unmount()
})

test('the pane is saved to the store and restored into an empty pane', async ($, on) => {
  quiet(on, 's1')
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  const saved = {
    tasks: {
      items: [{ id: 'a', parent: null, kind: 'task', title: 'Kept', description: '', status: 'open', note: '', options: [] }],
      roots: 1,
      counters: {},
    },
    expanded: [],
    showDone: true,
    mode: 'prototype',
    phase: 'plan',
  }
  mock.store(on, { 'session:s1': saved, saved: ['s1'] })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  const rows = mock.session(on)

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  expect(await run($, [])).toMatch(/a \[open\] Kept/)
  expect(JSON.stringify(rows.appended())).toMatch(/Work mode: prototype/)
  expect(JSON.stringify(rows.appended())).toMatch(/Work phase: plan/)
  expect(JSON.stringify(rows.appended())).toMatch(/Conversation pane, restored after a restart \(phase plan, mode prototype\)/)
  expect(JSON.stringify(rows.appended())).toMatch(/a \[open\] Kept/)

  await run($, [{ op: 'add', title: 'New' }])
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'ref-b' })).toBeDefined()
  await ui.unmount()
})

test('a usage reading before session.start keeps the saved pane and adds its decision', async ($, on) => {
  quiet(on, 's3')
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  const saved = {
    tasks: {
      items: [{ id: 'a', parent: null, kind: 'task', title: 'Kept', description: '', status: 'open', note: '', options: [] }],
      roots: 1,
      counters: {},
    },
    expanded: [],
    showDone: true,
    mode: 'careful',
    phase: 'act',
  }
  const kv: Record<string, unknown> = { 'session:s3': saved, saved: ['s3'] }
  shared_store(on, kv)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.measure', () => ({ changed: ['rateLimits'] }) as never)
  mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  mock.session(on)
  const windows = [{ kind: 'seven_day', percentUsed: 92, resetsAt: '2026-12-05T00:00:00Z' }]
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: windows } }))

  await $.session.measure({ context: {}, rateLimits: windows, changed: ['rateLimits'] } as never)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  const pane = await run($, [])
  expect(pane).toMatch(/a \[open\] Kept/)
  expect(pane).toMatch(/b \[decision, waiting\] Weekly usage at 92%/)
  expect(JSON.stringify(kv['session:s3'])).toMatch(/Kept/)
})

test('every change is saved under the session id', async ($, on) => {
  quiet(on, 's2')
  const store: Record<string, unknown> = {}
  on('store.set', (_: unknown, e: { key: string; value: unknown }) => ((store[e.key] = e.value), { value: undefined }))
  on('store.get', (_: unknown, e: { key: string }) => ({ value: store[e.key] }))
  on('store.delete', (_: unknown, e: { key: string }) => (delete store[e.key], { value: undefined }))

  await run($, [{ op: 'add', title: 'Remember me' }])

  expect(JSON.stringify(store['session:s2'])).toMatch(/Remember me/)
  expect(store['saved']).toEqual(['s2'])
})

test('worktrees, commits and PRs are tracked under the active item and closed when they land', async ($, on) => {
  quiet(on)
  const outputs: Record<string, string> = {
    'git worktree add -b worktree-fix .claude/worktrees/fix main': "Preparing worktree (new branch 'worktree-fix')",
    'cd /r/.claude/worktrees/fix && git commit -m "fix: the thing"': '[worktree-fix 1a2b3c4] fix: the thing\n 1 file changed',
    'cd /r/.claude/worktrees/fix && gh pr create --title "Fix the thing" --body x': 'https://github.com/o/r/pull/42',
    'gh pr merge 42 --squash': '',
    'git worktree remove .claude/worktrees/fix': '',
  }
  on('tool.call', (_: unknown, e: { tool: string; command?: string }) =>
    e.tool === 'Bash'
      ? ({ result: { stdout: outputs[e.command ?? ''] ?? '', stderr: '' }, text: '', isError: false }) as never
      : ({ result: 'ok', text: 'ok', isError: false }) as never,
  )

  await run($, [
    { op: 'add', title: 'Fix the thing', status: 'active' },
    { op: 'add', parent: 'a', title: 'Patch it', status: 'active' },
  ])

  for (const command of Object.keys(outputs)) {
    await $.tool.call({ tool: 'Bash', command })
    if (command.startsWith('cd') && command.includes('pr create')) {
      expect(await run($, [])).toMatch(/a4 \[waiting\] PR #42 Fix the thing \(CI and merge\)/)
    }
  }

  const tree = await run($, [])
  expect(tree).toMatch(/    a2 \[done\] Worktree fix \(landed\)/)
  expect(tree).toMatch(/      a3 \[done\] Commit fix: the thing \(1a2b3c4\)/)
  expect(tree).toMatch(/      a4 \[done\] PR #42 Fix the thing \(merged\)/)
})

test('a commit outside a worktree is done at once and a failed call tracks nothing', async ($, on) => {
  quiet(on)
  on('tool.call', (_: unknown, e: { command?: string }) =>
    e.command?.includes('fail') === true
      ? ({ result: { stdout: '', stderr: 'fatal' }, text: 'fatal', isError: true }) as never
      : ({ result: { stdout: '[main 9f9f9f9] chore: x', stderr: '' }, text: '', isError: false }) as never,
  )

  await run($, [{ op: 'add', title: 'Tidy', status: 'active' }])
  await $.tool.call({ tool: 'Bash', command: 'git commit -qm "chore: x"' })
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "fail"' })

  const tree = await run($, [])
  expect(tree).toMatch(/  a1 \[done\] Commit .*\(9f9f9f9\)/)
  expect(tree).not.toMatch(/a2/)
})

test('notes are added, rewritten and removed by the tool and listed after the outline', async ($, on) => {
  quiet(on)

  const added = await run($, [
    { op: 'add', title: 'Task' },
    { op: 'note', text: 'The store is per plugin' },
    { op: 'note', text: 'Keep /work-mode', kind: 'decision' },
  ])
  expect(added).toMatch(/added n1\nadded n2/)
  expect(added).toMatch(/Notes:\nn1 \[note\] The store is per plugin\nn2 \[decision\] Keep \/work-mode/)

  const changed = await run($, [
    { op: 'update', id: 'n1', note: 'The store is per plugin name' },
    { op: 'remove', id: 'n2' },
    { op: 'remove', id: 'a' },
  ])
  expect(changed).toMatch(/n1 \[note\] The store is per plugin name/)
  expect(changed).not.toMatch(/n2 \[/)
  expect(changed).toMatch(/skipped: no note a/)
})

test('the person adds and removes notes from the pane and Claude is told', async ($, on) => {
  quiet(on)
  const rows = mock.session(on)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.select({ key: 'note-kind', value: 'decision' })
  await ui.input({ key: 'note-input', text: 'Ship on Friday' })
  expect(await ui.find({ key: 'ref-n1' })).toBeDefined()
  await ui.press({ key: 'unnote-n1' })
  expect(await ui.find({ key: 'ref-n1' })).toBeUndefined()
  await ui.unmount()

  const told = JSON.stringify(rows.appended())
  expect(told).toMatch(/added decision n1 in the conversation pane: Ship on Friday/)
  expect(told).toMatch(/removed note n1/)
})

test('the Finalize button switches to the finalize phase and asks Claude to finalize', async ($, on) => {
  quiet(on)
  const rows = mock.session(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'finalize' })
  expect((await ui.find({ key: 'phase' }))?.props.value).toBe('finalize')
  await ui.unmount()

  expect(JSON.stringify(rows.appended())).toMatch(/Work phase: finalize/)
  expect(sent).toEqual(['Finalize this conversation now.'])
})

test('the Sync tasks button asks Claude to update the task tree', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'sync-tasks' })
  await ui.unmount()

  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatch(/^Update the task tree in the conversation pane/)
})

test('one chained command commits with a quoted ; and removes its worktree, closing both', async ($, on) => {
  quiet(on)
  const chain =
    'cd /r/.claude/worktrees/notes && git commit -q -m "feat: notes; and a button" && cd /r && git merge --ff-only -q worktree-notes && git worktree remove .claude/worktrees/notes'
  on('tool.call', (_: unknown, e: { tool: string; command?: string }) =>
    e.tool === 'Bash'
      ? ({ result: { stdout: '', stderr: '' }, text: '', isError: false }) as never
      : ({ result: 'ok', text: 'ok', isError: false }) as never,
  )

  await run($, [{ op: 'add', title: 'Notes', status: 'active' }])
  await $.tool.call({ tool: 'Bash', command: 'git worktree add -b worktree-notes .claude/worktrees/notes main' })
  await $.tool.call({ tool: 'Bash', command: chain })

  const tree = await run($, [])
  expect(tree).toMatch(/  a1 \[done\] Worktree notes \(landed\)/)
  expect(tree).toMatch(/    a2 \[done\] Commit feat: notes; and a button/)
})

test('a command that only mentions git, in a heredoc or as an argument, tracks nothing', async ($, on) => {
  quiet(on)
  on('tool.call', () => ({ result: { stdout: '[main 1111111] x', stderr: '' }, text: '', isError: false }) as never)

  await run($, [{ op: 'add', title: 'Docs', status: 'active' }])
  const heredoc = ['cat >> notes.md <<\'EOF\' && echo done', 'run git commit -m "x" here', 'EOF'].join('\n')
  await $.tool.call({ tool: 'Bash', command: heredoc })
  await $.tool.call({ tool: 'Bash', command: 'grep -n "git commit" register.tsx' })
  await $.tool.call({ tool: 'Bash', command: 'GIT_AUTHOR_NAME=x /usr/bin/git commit -m "real one"' })

  const tree = await run($, [])
  expect(tree).toMatch(/  a1 \[done\] Commit real one \(1111111\)/)
  expect(tree).not.toMatch(/a2/)
})

test('a subtree folds under its row, which stays, and Collapse all folds every top-level item', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'a', title: 'Child' },
    { op: 'add', parent: 'a1', title: 'Grandchild' },
    { op: 'add', title: 'Other' },
    { op: 'add', parent: 'b', title: 'Other child' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'fold-a1' })
  expect(await ui.find({ key: 'ref-a1' })).toBeDefined()
  expect(await ui.find({ key: 'ref-a2' })).toBeUndefined()
  expect(await ui.find({ key: 'fold-a2' })).toBeUndefined()

  await ui.press({ key: 'fold-all' })
  expect(await ui.find({ key: 'ref-a' })).toBeDefined()
  expect(await ui.find({ key: 'ref-b' })).toBeDefined()
  expect(await ui.find({ key: 'ref-a1' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-b1' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '  +2' })).toBeDefined()

  await ui.press({ key: 'fold-all' })
  expect(await ui.find({ key: 'ref-b1' })).toBeDefined()
  await ui.unmount()
})

test('the tree controls wrap onto more lines in a narrow pane', async ($, on) => {
  quiet(on)
  for (const surface of ['terminal', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const controls = await ui.find({ key: 'tree-controls' })
    expect(controls?.props.flexWrap).toBe('wrap')
    expect(controls?.props.columnGap).toBe(2)
    expect(await ui.find({ key: 'toggle-done' })).toBeDefined()
    await ui.unmount()
  }
})

test('Expand open folds finished branches and opens the ones with work left', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Shipped', status: 'done' },
    { op: 'add', parent: 'a', title: 'Old step', status: 'done' },
    { op: 'add', title: 'Live' },
    { op: 'add', parent: 'b', title: 'Done step', status: 'done' },
    { op: 'add', parent: 'b1', title: 'Done detail', status: 'done' },
    { op: 'add', parent: 'b', title: 'Open step' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'fold-all' })
  await ui.press({ key: 'expand-open' })
  expect(await ui.find({ key: 'ref-a1' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-b1' })).toBeDefined()
  expect(await ui.find({ key: 'ref-b2' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-b3' })).toBeDefined()
  await ui.unmount()
})

test('open PRs are polled: CI and review in the note, a merge closes the item and Claude hears', async ($, on) => {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  const clock = mock.clock(on)
  const rows = mock.session(on)
  mock.store(on)
  let view = { state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED', statusCheckRollup: [{ status: 'IN_PROGRESS', conclusion: null }] }
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(view), stderr: '' } }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  await run($, [
    { op: 'add', title: 'Ship' },
    { op: 'add', parent: 'a', title: 'PR #7 Ship it', status: 'waiting', note: 'CI and merge' },
  ])
  // a1 has no ref, so it is never polled; a2 carries the ref the tracker gives a PR
  await run($, [{ op: 'add', parent: 'a', title: 'PR #8 Real', status: 'waiting', note: 'CI and merge', ref: 'pr:o/r#8' } as never])

  await clock.advance(60_000)
  expect(await run($, [])).toMatch(/a2 \[waiting\] PR #8 Real \(CI running, review required\)/)

  view = { state: 'OPEN', reviewDecision: 'APPROVED', statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] }
  await clock.advance(60_000)
  expect(await run($, [])).toMatch(/a2 \[open\] PR #8 Real \(CI failing, approved\)/)

  view = { state: 'MERGED', reviewDecision: 'APPROVED', statusCheckRollup: [] }
  await clock.advance(60_000)
  expect(await run($, [])).toMatch(/a2 \[done\] PR #8 Real \(merged\)/)
  expect(await run($, [])).toMatch(/a1 \[waiting\] PR #7 Ship it \(CI and merge\)/)
  expect(JSON.stringify(rows.appended())).toMatch(/a2 \(PR #8 Real\) is now done: merged/)
})

test('comments on a task show under it when expanded, the person first and Claude replying', async ($, on) => {
  quiet(on)
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
  await run($, [{ op: 'add', title: 'Pane', description: 'The pane' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'details-a' })
  await ui.input({ key: 'input-tree-a', text: 'Make it blue' })
  await run($, [{ op: 'update', id: 'a', comment: 'Blue it is' }])

  expect((await ui.find({ key: 'comment-a-0' }))?.text).toBe('You: Make it blue')
  expect((await ui.find({ key: 'comment-a-1' }))?.text).toBe('Claude: Blue it is')
  await ui.unmount()

  expect(await run($, [])).toMatch(/a \[open\] Pane \{2 comments\}/)
})

test('after a failed chain, steps with evidence are tracked and the rest are not', async ($, on) => {
  quiet(on)
  on('session.cwd', () => ({ value: '/r' }))
  on('tool.call', () => ({ result: { stdout: '', stderr: 'grep: no match' }, text: 'grep: no match', isError: true }) as never)
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: e.path === '/r/.claude/worktrees/x/.git' }))
  on('process.run', (_: unknown, e: { argv: string[] }) => ({
    value: {
      exitCode: 0,
      stdout: e.argv[0] === 'sh' ? '/home/u' : e.argv.includes('/r/.claude/worktrees/x') ? 'abc1234\tfeat: real\n0000000\told' : '',
      stderr: '',
    },
  }))

  await run($, [{ op: 'add', title: 'Work', status: 'active' }])
  await $.tool.call({
    tool: 'Bash',
    command:
      'git worktree add -q -b worktree-x .claude/worktrees/x main && cd .claude/worktrees/x && git commit -qm "feat: real" && git commit -qm "feat: never ran" && grep nothing file',
  })

  const tree = await run($, [])
  expect(tree).toMatch(/  a1 \[open\] Worktree x \(worktree-x\)/)
  expect(tree).toMatch(/    a2 \[open\] Commit feat: real \(abc1234\)/)
  expect(tree).not.toMatch(/never ran/)
})

test('open titles are blue, ones waiting on a decision yellow, closed ones uncoloured', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Open' },
    { op: 'add', title: 'Asks' },
    { op: 'add', parent: 'b', title: 'Which?', options: ['x', 'y'] },
    { op: 'add', title: 'Shut', status: 'done' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: 'Open' }))?.props.color).toBe('suggestion')
  expect((await ui.find({ type: 'Text', text: 'Asks' }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: 'Which?' }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: 'Shut' }))?.props.color).toBeUndefined()
  await ui.unmount()
})

test('the new-task field adds a top-level task, prompts Claude, and the title opens details', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  await run($, [{ op: 'add', title: 'First', description: 'Has a body' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.input({ key: 'new-task', text: 'Write the docs' })
  expect(await ui.find({ key: 'ref-b' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: 'Write the docs' }))?.props.color).toBe('suggestion')
  await ui.press({ key: 'details-a' })
  expect(await ui.find({ type: 'Text', text: 'Has a body' })).toBeDefined()
  await ui.unmount()

  expect(sent).toEqual(['b (Write the docs): new task added in the conversation pane.'])
})

test('a row without children keeps an empty chevron slot', async ($, on) => {
  quiet(on)
  await run($, [{ op: 'add', title: 'Leaf' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'fold-a' })).toBeUndefined()
  expect(await ui.find({ key: 'slot-a' })).toBeDefined()
  await ui.unmount()
})

test('auto-close marks a parent done when its children close and folds the finished branch', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'a', title: 'Mid' },
    { op: 'add', parent: 'a1', title: 'Leaf one' },
    { op: 'add', parent: 'a1', title: 'Leaf two' },
  ])

  await run($, [{ op: 'update', id: 'a2', status: 'done' }])
  expect(await run($, [])).toMatch(/a \[open\] Root/)

  const tree = await run($, [{ op: 'update', id: 'a3', status: 'dropped' }])
  expect(tree).toMatch(/a \[done\] Root\n  a1 \[done\] Mid/)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'ref-a1' })).toBeUndefined()
  await ui.press({ key: 'fold-a' })
  expect(await ui.find({ key: 'ref-a1' })).toBeDefined()
  await ui.unmount()
})

test('with auto-close off, parents stay open and nothing folds', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'a', title: 'Leaf' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'auto-close' })
  expect((await ui.find({ key: 'auto-close' }))?.props.label).toBe('Auto-close: off')
  await run($, [{ op: 'update', id: 'a1', status: 'done' }])
  expect(await ui.find({ key: 'ref-a1' })).toBeDefined()
  await ui.unmount()

  expect(await run($, [])).toMatch(/a \[open\] Root/)
})

test('usage bars show each window and crossing the threshold asks once, with halt resuming at reset', async ($, on) => {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  mock.store(on)
  const clock = mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  const rows = mock.session(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {},
      rateLimits: [
        { kind: 'seven_day', percentUsed: 41, resetsAt: '2026-12-05T00:00:00Z' },
        { kind: 'five_hour', percentUsed: 85.5, resetsAt: '2026-12-01T12:00:00Z' },
        { kind: 'seven_day_fable', percentUsed: 12 },
      ],
    },
  }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'usage-five_hour' }))?.text).toMatch(/Session.*85\.5%.*resets in 2h 0m/)
  expect((await ui.find({ key: 'usage-seven_day' }))?.text).toMatch(/Weekly.*41%/)
  expect((await ui.find({ key: 'usage-seven_day_fable' }))?.text).toMatch(/Weekly Fable.*12%/)

  expect(await run($, [])).toMatch(/a \[decision, waiting\] Session usage at 85\.5%/)
  expect(JSON.stringify(rows.appended())).toMatch(/past the 80% threshold/)

  await ui.press({ key: 'pick-list-a-1' })
  await ui.unmount()
  expect(sent[0]).toMatch(/^a \(Session usage at 85\.5%: how should Claude go on\?\): Halt and resume at reset\. .*resumes this conversation at 2026-12-01T12:00:00Z/)

  await clock.advance(2 * 60 * 60 * 1000)
  expect(sent[1]).toMatch(/usage limit has reset/)
})

test('auto-compact compacts after a turn in which a task at the chosen depth closed', async ($, on) => {
  quiet(on)
  mock.store(on)
  const clock = mock.clock(on)
  on('turn.complete', () => ({ text: 'ok' }) as never)
  const compacted: unknown[] = []
  on('session.compact', (_: unknown, e: unknown) => (compacted.push(e), { skip: 'test' }) as never)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'a', title: 'Step' },
    { op: 'add', title: 'Other' },
  ])

  // on by default, at top level
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'auto-compact' }))?.props.label).toBe('Auto-compact: on')
  expect((await ui.find({ key: 'compact-depth' }))?.props.value).toBe('1')
  await ui.unmount()

  // closing a1 closes its parent a by auto-close: a top-level task closed
  await run($, [{ op: 'update', id: 'a1', status: 'dropped' }])
  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(compacted).toHaveLength(1)

  await run($, [{ op: 'update', id: 'b', status: 'done' }])
  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(compacted).toHaveLength(2)

  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(compacted).toHaveLength(2)
})

test('the notes and usage headings fold their sections', async ($, on) => {
  quiet(on)
  await run($, [{ op: 'note', text: 'A finding' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'note-input' })).toBeDefined()
  await ui.press({ key: 'section-notes' })
  expect(await ui.find({ key: 'note-input' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-n1' })).toBeUndefined()
  await ui.press({ key: 'section-notes' })
  expect(await ui.find({ key: 'ref-n1' })).toBeDefined()
  await ui.unmount()
})

test('a limit that resets without a halt asks the person whether to go on, once', async ($, on) => {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  mock.store(on)
  mock.session(on)
  const clock = mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  on('session.usage', () => ({
    value: { startedAt: 0, context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: 92, resetsAt: '2026-12-01T11:00:00Z' }] },
  }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  await run($, [{ op: 'update', id: 'a', status: 'done', note: 'Stop and wait for instructions' }])
  expect(await run($, [])).not.toMatch(/has reset/)

  await clock.advance(60 * 60 * 1000)
  const tree = await run($, [])
  expect(tree).toMatch(/b \[decision, waiting\] Session limit has reset: go on\?/)
  expect(tree.match(/has reset/g)).toHaveLength(1)
})

// a store whose entries a test reads and writes, as another session would
function shared_store(on: any, kv: Record<string, unknown>) {
  on('store.get', (_: unknown, e: { key: string }) => ({ value: kv[e.key] }))
  on('store.set', (_: unknown, e: { key: string; value: unknown }) => ((kv[e.key] = e.value), { value: undefined }))
  on('store.delete', (_: unknown, e: { key: string }) => (delete kv[e.key], { value: undefined }))
  on('store.keys', () => ({ value: Object.keys(kv) }))
}

function weekly_at_85(on: any) {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: {}, rateLimits: [{ kind: 'seven_day', percentUsed: 85, resetsAt: '2026-12-05T00:00:00Z' }] },
  }))
}

const WEEKLY = 'usage:seven_day@2026-12-05T00:00:00Z'

test('a usage answer given in an earlier session is adopted instead of asked again', async ($, on) => {
  weekly_at_85(on)
  shared_store(on, { 'usage-answers': { [WEEKLY]: 'Reduce token usage' } })
  const rows = mock.session(on)
  mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  expect(await run($, [])).toMatch(/a \[decision, done\] Weekly usage at 85%.*Reduce token usage \(answered earlier\)/)
  expect(JSON.stringify(rows.appended())).toMatch(/answered in another session: Reduce token usage\. Work leaner/)
})

test('an open usage decision is settled when another session answers it', async ($, on) => {
  weekly_at_85(on)
  const kv: Record<string, unknown> = {}
  shared_store(on, kv)
  mock.session(on)
  const clock = mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  expect(await run($, [])).toMatch(/a \[decision, waiting\] Weekly usage at 85%/)

  kv['usage-answers'] = { [WEEKLY]: 'Stop and wait for instructions' }
  await clock.advance(30_000)
  expect(await run($, [])).toMatch(/a \[decision, done\].*Stop and wait for instructions \(answered earlier\)/)
})

test('answering a usage decision in the pane stores it for other sessions', async ($, on) => {
  weekly_at_85(on)
  const kv: Record<string, unknown> = {}
  shared_store(on, kv)
  mock.session(on)
  mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'pick-list-a-0' })
  await ui.unmount()
  expect(kv['usage-answers']).toEqual({ [WEEKLY]: 'Reduce token usage' })
})

test('Delete asks first, then runs /delete', async ($, on) => {
  quiet(on)
  const ran: string[] = []
  on('command.run', (_: unknown, e: { command: string }) => (ran.push(e.command), { text: 'deleted' }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'delete' })
  expect(ran).toEqual([])
  await ui.press({ key: 'delete-no' })
  expect(await ui.find({ key: 'delete-yes' })).toBeUndefined()
  await ui.press({ key: 'delete' })
  await ui.press({ key: 'delete-yes' })
  await ui.unmount()

  expect(ran).toEqual(['delete'])
})
