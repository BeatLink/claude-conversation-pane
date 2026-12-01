import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Item, ItemKind, ItemStatus, Mode, NoteKind, Phase, Tasks, UsageWindow } from '../types'

// ---------------------------------------------------------------- mode rules

const MODES: readonly Mode[] = ['careful', 'prototype']

const MODE_LABELS: Record<Mode, string> = {
  careful: 'Careful',
  prototype: 'Prototype',
}

const MODE_RULES: Record<Mode, string> = {
  careful: [
    '# Work mode: careful',
    'The person picked careful mode for this session. Every workflow rule applies as written:',
    'create a branch and its own git worktree before the first edit, land through a PR with passing CI,',
    'add tests for every change and commit the raised coverage floor. Edits to a main checkout are refused.',
  ].join('\n'),
  prototype: [
    '# Work mode: prototype',
    'The person picked prototype mode for this session. It lifts these rules, and only these:',
    '- Branch per feature: edit the main checkout directly, no worktree or branch.',
    '- PR + CI: commit straight to main, locally. Never push; `git push` is refused in this mode.',
    '- Coverage floor and tests: no new tests and no coverage-floor raise are required.',
    'Every other rule still applies, including the hard rules in CLAUDE.md, the commit message format',
    'and staying in scope. To land prototype work, the person switches back to careful mode.',
  ].join('\n'),
}

// ---------------------------------------------------------------- phase rules

const PHASES: readonly Phase[] = ['plan', 'act', 'review', 'finalize']

const PHASE_LABELS: Record<Phase, string> = {
  plan: 'Plan',
  act: 'Act',
  review: 'Review',
  finalize: 'Finalize',
}

const PHASE_RULES: Record<Phase, string> = {
  plan: [
    '# Work phase: plan',
    'The person picked the plan phase: understand, research and propose; do not build.',
    '- Look around before narrowing in: read the repo, its docs and the standards, and research prior art',
    '  and existing libraries online (WebSearch, WebFetch). One research subagent at a time on sonnet, or',
    '  Explore on haiku for wide searches, is fine without asking.',
    '- After each answer add a short **Ideas** section: improvements, risks, simplifications, missing pieces',
    '  and next steps, ranked by value, one line each on why and roughly what it takes, and which to do first.',
    '  This lifts the no-unprompted-offers part of the reply-format rule; the rest of it still applies.',
    '- Ideas may cover anything in this repo and what the person named, not only the question asked;',
    '  other worktrees, other sessions and unrelated parts of the machine stay out of scope.',
    '- Suggest, do not act: no edits, commits, PRs or deploys beyond what the person asks for, and every idea',
    '  is a proposal until picked. Ground each idea in something checked and mark guesses as guesses.',
    '- Findings and proposals go in the reply before any doc that holds them is landed.',
  ].join('\n'),
  act: [
    '# Work phase: act',
    'The person picked the act phase: do the work asked for, with every workflow rule as written.',
    'Stay in scope, no unprompted offers of follow-up work, land finished work, and keep the conversation',
    'pane current as each task finishes; no summary of the work when handing back.',
  ].join('\n'),
  review: [
    '# Work phase: review',
    'The person picked the review phase: check the work of this conversation before it is closed out.',
    '- Review every change this conversation made (worktree diffs, commits, open PRs) for bugs, broken',
    '  rules, the project standards, missing tests and docs; /code-review on the diff is the tool for code.',
    '- Verify in the real thing: run the tests for what changed, drive the app under Xvfb and screenshot',
    '  UI changes beside a sibling app, and check claims against docs or code before stating them.',
    '- Report findings in the reply first, numbered and ranked by severity, each with its evidence;',
    '  fix only the ones the person picks, keeping the original numbers in follow-ups.',
    '- No new features or scope growth; ideas that are not defects go in a short list for later.',
  ].join('\n'),
  finalize: [
    '# Work phase: finalize',
    'The person picked the finalize phase: bring the conversation to a close in as few steps as possible.',
    '- Start at once with the sweep: read the pane (a `tasks` call with no ops), whose open items and',
    '  decisions are the starting list; add every action not yet taken and decision not yet made in this',
    '  conversation that it misses, plus `git status` (uncommitted changes always count), unpushed commits,',
    '  open PRs and leftover worktrees or branches of yours. Only this conversation, this repo and your own',
    "  worktree count, never another worktree's changes or anything the person did not name.",
    '- Batch the decisions: AskUserQuestion with up to four questions per call, as many calls as it takes',
    '  and never dropping or merging items to fit, asked once up front rather than one by one. Every item',
    '  gets real choices phrased as the action ("commit them", "leave them in the tree"), including one to',
    '  skip it; a pick is the go-ahead, so carry out every pick without asking again.',
    '- Batch the actions: one commit per finished piece, land them together (merge PRs together so a',
    '  host switches once), remove worktrees and branches, and leave nothing uncommitted.',
    '- No new ideas, refactors, cleanups or scope growth; fix only what blocks landing, and note anything',
    '  else as a deliberately left-open item instead of starting it.',
    '- Keep replies to results and the one thing the person must act on.',
    '- Close every item in the pane as its action lands, mark skipped ones dropped with the reason in their',
    '  note, and record each decision as a note; every item left open says in its note why.',
    '- Once nothing is left, ask nothing further and do not offer to delete the conversation; print exactly',
    '  this banner in a fenced code block, and no summary, since the pane holds it:',
    '  ╔══════════════════════════════════════╗',
    '  ║          ALL WORK COMPLETED          ║',
    '  ║     You may delete this session      ║',
    '  ╚══════════════════════════════════════╝',
  ].join('\n'),
}

// ---------------------------------------------------------------- guards

// Claude's own memory and scratch folders are edited in place in every mode
const EXEMPT = /^\/home\/[^/]+\/\.claude\/(memory|projects\/[^/]+\/memory|tmp|dev-mods|plans)\//

// any git invocation reaching a push word in the same command segment
const GIT_PUSH = /\bgit\b[^;&|\n]*\spush\b/

const mode = atom({ plugin: 'conversation', key: 'mode' } as const, 'careful' as Mode)
const phase = atom({ plugin: 'conversation', key: 'phase' } as const, 'act' as Phase)
const tasks = atom({ plugin: 'conversation', key: 'tasks' } as const, { items: [], roots: 0, counters: {} } as Tasks)
const expanded = atom({ plugin: 'conversation', key: 'expanded' } as const, [] as string[])
const folded = atom({ plugin: 'conversation', key: 'folded' } as const, [] as string[])
// Halon's light-scheme surfaces (X-Themes/halon/tokens.json): a recessed
// frame with raised cards. The pane cannot tell the editor's scheme, so a dark
// theme gets these too
// VS Code does not shrink a button, so a row's title is cut here; the
// expanded row shows it whole
const TITLE_MAX = 64

function short(title: string): string {
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title
}

const HALON = { frame: '#f1f5f9', card: '#ffffff', border: '#e2e8f0' } as const

// the Delete button waiting for its confirmation
const askDelete = atom({ plugin: 'conversation', key: 'askDelete' } as const, false)

const showDone = atom({ plugin: 'conversation', key: 'showDone' } as const, true)
// the pane sections folded to their heading (notes, usage)
const shutSections = atom({ plugin: 'conversation', key: 'shutSections' } as const, [] as string[])
const autoClose = atom({ plugin: 'conversation', key: 'autoClose' } as const, true)
// compact when a task closes at this depth (1 = top level, 0 = any)
const autoCompact = atom({ plugin: 'conversation', key: 'autoCompact' } as const, true)
const compactDepth = atom({ plugin: 'conversation', key: 'compactDepth' } as const, 1)
const compactDue = atom({ plugin: 'conversation', key: 'compactDue' } as const, false)
const usage = atom({ plugin: 'conversation', key: 'usage' } as const, [] as UsageWindow[])
const threshold = atom({ plugin: 'conversation', key: 'threshold' } as const, 80)
const asked = atom({ plugin: 'conversation', key: 'asked' } as const, [] as string[])
const resumeAt = atom({ plugin: 'conversation', key: 'resumeAt' } as const, 0)
const noteKind = atom({ plugin: 'conversation', key: 'noteKind' } as const, 'note' as NoteKind)

const PANE = 'conversation-pane'

// ---------------------------------------------------------------- saving

// Each conversation's pane lives in the plugin's store under its session id,
// so a resume restores it; the store holds the most recent KEEP of them
const KEEP = 200
const INDEX = 'saved'

type Saved = {
  tasks: Tasks
  expanded: string[]
  folded?: string[]
  showDone: boolean
  autoClose?: boolean
  shutSections?: string[]
  autoCompact?: boolean
  compactDepth?: number
  threshold?: number
  asked?: string[]
  resumeAt?: number
  mode: Mode
  phase: Phase
}

async function save($: EngineInterface): Promise<void> {
  const id = await $.session.id()
  const saved: Saved = {
    tasks: await read($, tasks),
    expanded: await read($, expanded),
    folded: await read($, folded),
    showDone: await read($, showDone),
    autoClose: await read($, autoClose),
    shutSections: await read($, shutSections),
    autoCompact: await read($, autoCompact),
    compactDepth: await read($, compactDepth),
    threshold: await read($, threshold),
    asked: await read($, asked),
    resumeAt: await read($, resumeAt),
    mode: await read($, mode),
    phase: await read($, phase),
  }
  const index = ((await $.store.get(INDEX)) ?? []) as string[]
  const kept = [...index.filter(k => k !== id), id]

  for (const old of kept.slice(0, Math.max(0, kept.length - KEEP))) {
    await $.store.delete(`session:${old}`)
  }

  await $.store.set(`session:${id}`, saved)
  await $.store.set(INDEX, kept.slice(-KEEP))
}

// One restore attempt per session, awaited by whatever may write the tree
// first: a usage reading can arrive before session.start, and a tree it
// filled would skip the restore and be saved over the stored one
const restoring = new Map<string, Promise<boolean>>()

async function restore_once($: EngineInterface): Promise<boolean> {
  const id = await $.session.id()
  const pending = restoring.get(id) ?? restore($)
  restoring.set(id, pending)
  return pending
}

// Fills an empty pane from the store; answers whether anything came back
async function restore($: EngineInterface): Promise<boolean> {
  if ((await read($, tasks)).items.length > 0) {
    return false
  }

  const saved = (await $.store.get(`session:${await $.session.id()}`)) as Saved | undefined

  if (saved === undefined) {
    return false
  }

  await update($, tasks, () => saved.tasks)
  await update($, expanded, () => saved.expanded)
  await update($, folded, () => saved.folded ?? [])
  await update($, showDone, () => saved.showDone)
  await update($, autoClose, () => saved.autoClose ?? true)
  await update($, shutSections, () => saved.shutSections ?? [])
  await update($, autoCompact, () => saved.autoCompact ?? true)
  await update($, compactDepth, () => saved.compactDepth ?? 1)
  await update($, threshold, () => saved.threshold ?? 80)
  await update($, asked, () => saved.asked ?? [])
  await update($, resumeAt, () => saved.resumeAt ?? 0)
  await update($, mode, () => saved.mode)
  await update($, phase, () => saved.phase)

  // the model starts the resumed conversation knowing the pane, without asking
  await tell(
    $,
    [
      `# Conversation pane, restored after a restart (phase ${saved.phase}, mode ${saved.mode})`,
      'This is the state the person sees; keep updating it with the tasks tool.',
      '',
      ...pane_text(saved.tasks),
    ].join('\n'),
  )

  // the rules of a non-default pick reach the model again after a restart
  if (saved.mode !== 'careful') {
    await tell($, MODE_RULES[saved.mode])
  }

  if (saved.phase !== 'act') {
    await tell($, PHASE_RULES[saved.phase])
  }

  return true
}
const TOOL = 'tasks'

// ---------------------------------------------------------------- tasks

const ICON: Record<ItemStatus, string> = { active: '●', open: '○', waiting: '◐', done: '✓', dropped: '✕' }
const DECISION_ICON = '?'
const COLOR: Record<ItemStatus, string> = {
  active: 'claude',
  open: 'text',
  waiting: 'warning',
  done: 'success',
  dropped: 'inactive',
}

const STATUSES: readonly ItemStatus[] = ['active', 'open', 'waiting', 'done', 'dropped']

type Node = Item & { children: Node[] }

type AddOp = {
  op: 'add'
  parent?: string
  kind?: ItemKind
  title: string
  description?: string
  status?: ItemStatus
  note?: string
  options?: string[]
  explanation?: string
  ref?: string
}

type UpdateOp = {
  op: 'update'
  id: string
  title?: string
  description?: string
  status?: ItemStatus
  note?: string
  options?: string[]
  explanation?: string
  comment?: string
  by?: 'person' | 'claude'
  parent?: string
}

type NoteOp = { op: 'note'; text: string; kind?: NoteKind }
type RemoveOp = { op: 'remove'; id: string }

type Op = AddOp | UpdateOp | NoteOp | RemoveOp

// a, b, ... z, aa, ab, ... for the nth top-level item
function root_letters(n: number): string {
  let s = ''
  let k = n

  do {
    s = String.fromCharCode(97 + (k % 26)) + s
    k = Math.floor(k / 26) - 1
  } while (k >= 0)

  return s
}

function root_of(items: Item[], id: string): string {
  let at = items.find(i => i.id === id)

  while (at !== undefined && at.parent !== null) {
    const parent = at.parent
    at = items.find(i => i.id === parent)
  }

  return at?.id ?? id
}

function is_closed(status: ItemStatus): boolean {
  return status === 'done' || status === 'dropped'
}

// Applies ops in order; answers the new state and a line per op
function apply(state: Tasks, ops: Op[]): { state: Tasks; lines: string[] } {
  let { items, roots, counters } = state
  let notes = state.notes ?? []
  let noteCount = state.noteCount ?? 0
  const lines: string[] = []

  for (const op of ops) {
    if (op.op === 'note') {
      noteCount += 1
      notes = [...notes, { id: `n${noteCount}`, kind: op.kind ?? 'note', text: op.text }]
      lines.push(`added n${noteCount}`)
    } else if (op.op === 'remove') {
      if (!notes.some(n => n.id === op.id)) {
        lines.push(`skipped: no note ${op.id}; tasks are dropped, not removed`)
        continue
      }

      notes = notes.filter(n => n.id !== op.id)
      lines.push(`removed ${op.id}`)
    } else if (op.op === 'update' && notes.some(n => n.id === op.id)) {
      const text = op.note ?? op.title ?? op.description
      notes = notes.map(n => (n.id !== op.id ? n : { ...n, text: text ?? n.text }))
      lines.push(`updated ${op.id}`)
    } else if (op.op === 'add') {
      if (op.parent !== undefined && !items.some(i => i.id === op.parent)) {
        lines.push(`skipped "${op.title}": no item ${op.parent}`)
        continue
      }

      let id: string

      if (op.parent === undefined) {
        id = root_letters(roots)
        roots += 1
      } else {
        const root = root_of(items, op.parent)
        const n = (counters[root] ?? 0) + 1
        counters = { ...counters, [root]: n }
        id = `${root}${n}`
      }

      const kind = op.kind ?? (op.options !== undefined ? 'decision' : 'task')
      items = [
        ...items,
        {
          id,
          parent: op.parent ?? null,
          kind,
          title: op.title,
          description: op.description ?? '',
          status: op.status ?? (kind === 'decision' ? 'waiting' : 'open'),
          note: op.note ?? '',
          options: op.options ?? [],
          ...(op.explanation === undefined || op.explanation === '' ? {} : { explanation: op.explanation }),
          ...(op.ref === undefined ? {} : { ref: op.ref }),
        },
      ]
      lines.push(`added ${id}`)
    } else {
      if (!items.some(i => i.id === op.id)) {
        lines.push(`skipped: no item ${op.id}`)
        continue
      }

      items = items.map(i =>
        i.id !== op.id
          ? i
          : {
              ...i,
              title: op.title ?? i.title,
              description: op.description ?? i.description,
              status: op.status ?? i.status,
              note: op.note ?? i.note,
              options: op.options ?? i.options,
              ...(op.explanation === undefined ? {} : { explanation: op.explanation }),
              ...(op.comment === undefined
                ? {}
                : { comments: [...(i.comments ?? []), { by: op.by ?? 'claude', text: op.comment }] }),
              parent: op.parent ?? i.parent,
            },
      )
      lines.push(`updated ${op.id}`)
    }
  }

  return { state: { items, roots, counters, notes, noteCount }, lines }
}

// A parent that is not closed shows its busiest child's status, so a branch
// reads active while anything under it is
const RANK: Record<ItemStatus, number> = { active: 4, waiting: 3, open: 2, done: 1, dropped: 0 }

function tree_of(items: Item[]): Node[] {
  const of = (parent: string | null): Node[] =>
    items
      .filter(i => i.parent === parent)
      .map(i => {
        const children = of(i.id)
        const busiest = children
          .map(c => c.status)
          .filter(st => !is_closed(st))
          .sort((a, b) => RANK[b] - RANK[a])[0]
        const status = is_closed(i.status) || busiest === undefined ? i.status : busiest

        return { ...i, status, children }
      })

  return of(null)
}

// ---------------------------------------------------------------- auto-close

// Marks done every task whose children are all closed, deepest first, so a
// chain of parents closes in one pass
function settle(state: Tasks): Tasks {
  let items = state.items

  for (let changed = true; changed; ) {
    changed = false
    items = items.map(i => {
      const kids = items.filter(c => c.parent === i.id)
      const isResolved = i.kind === 'task' && !is_closed(i.status) && kids.length > 0 && kids.every(c => is_closed(c.status))

      if (!isResolved) {
        return i
      }

      changed = true
      return { ...i, status: 'done' as ItemStatus }
    })
  }

  return { ...state, items }
}

// the branches (items with children) that hold nothing open
function finished_branches(items: Item[]): Set<string> {
  const closed = (id: string): boolean => {
    const item = items.find(i => i.id === id)
    return item !== undefined && is_closed(item.status) && items.filter(c => c.parent === id).every(c => closed(c.id))
  }

  return new Set(items.filter(i => items.some(c => c.parent === i.id) && closed(i.id)).map(i => i.id))
}

// Writes the tree; with auto-close on, resolved parents close and a branch
// that has just finished folds, while one the person unfolded stays open
// ---------------------------------------------------------------- auto-compact

// 1 for a top-level item, 2 for its child, and so on
function depth_of(items: Item[], item: Item): number {
  let depth = 1
  for (let at: string | null | undefined = item.parent; at != null; at = items.find(i => i.id === at)?.parent) depth++
  return depth
}

// the tasks closed by a change at the depth auto-compact watches
function closed_at(before: Item[], after: Item[], depth: number): Item[] {
  const was = new Set(before.filter(i => is_closed(i.status)).map(i => i.id))
  return after.filter(
    i => i.kind === 'task' && is_closed(i.status) && !was.has(i.id) && (depth === 0 || depth_of(after, i) === depth),
  )
}

const COMPACT_DEPTHS = [
  { value: '0', label: 'every task' },
  { value: '1', label: 'top level' },
  { value: '2', label: 'level 2' },
  { value: '3', label: 'level 3' },
]

// Compacts between turns once a watched task has closed, keeping the pane
async function compact_if_due($: EngineInterface): Promise<void> {
  if (!(await read($, autoCompact)) || !(await read($, compactDue))) return

  await update($, compactDue, () => false)
  try {
    await $.session.compact({
      instructions: 'A task just finished. The conversation pane holds the task tree and notes; keep only what the open work needs.',
    })
  } catch {
    // a turn started first; try again after it
    await update($, compactDue, () => true)
  }
}

async function write_tasks($: EngineInterface, change: (state: Tasks) => Tasks): Promise<void> {
  const isAuto = await read($, autoClose)
  const start = (await read($, tasks)).items
  const before = finished_branches(start)

  await update($, tasks, s => (isAuto ? settle(change(s)) : change(s)))

  if ((await read($, autoCompact)) && closed_at(start, (await read($, tasks)).items, await read($, compactDepth)).length > 0) {
    await update($, compactDue, () => true)
  }

  if (isAuto) {
    const after = finished_branches((await read($, tasks)).items)
    const fresh = [...after].filter(id => !before.has(id))

    if (fresh.length > 0) {
      await update($, folded, list => [...new Set([...list, ...fresh])])
    }
  }
}

// a branch with nothing left open
function is_finished(n: Node): boolean {
  return is_closed(n.status) && n.children.every(is_finished)
}

// counts leaves only: a parent's status is its children's, counted once there
function count(nodes: Node[], status: ItemStatus): number {
  return nodes.reduce(
    (n, t) => n + (t.children.length === 0 ? (t.status === status ? 1 : 0) : count(t.children, status)),
    0,
  )
}

// The pane as the model reads it: the outline, then the notes
function pane_text(state: Tasks): string[] {
  const notes = (state.notes ?? []).map(n => `${n.id} [${n.kind}] ${n.text}`)

  return [...outline(tree_of(state.items)), ...(notes.length > 0 ? ['', 'Notes:', ...notes] : [])]
}

// how many comments an item has, as the outline shows it
function thread(n: Item): string {
  const k = (n.comments ?? []).length
  return k === 0 ? '' : ` {${k} comment${k === 1 ? '' : 's'}}`
}

function outline(nodes: Node[], depth = 0): string[] {
  return nodes.flatMap(n => [
    `${'  '.repeat(depth)}${n.id} [${n.kind === 'decision' ? 'decision, ' : ''}${n.status}] ${n.title}${n.note === '' ? '' : ` (${n.note})`}${thread(n)}`,
    ...outline(n.children, depth + 1),
  ])
}

// ---------------------------------------------------------------- tracking

// What a successful Bash call did to worktrees, commits and pull requests,
// as tree ops: each lands under the deepest active item Claude keeps

function words(command: string): string[] {
  return (command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(w => w.replace(/^["']|["']$/g, ''))
}

function base_name(path: string): string {
  return path.replace(/\/+$/, '').replace(/^.*\//, '')
}

// the deepest active item Claude keeps, the latest when several
function focus_of(items: Item[]): string | undefined {
  const depth = (i: Item): number => (i.parent === null ? 0 : 1 + depth(items.find(p => p.id === i.parent) ?? { ...i, parent: null }))
  const active = items.filter(i => i.status === 'active' && i.ref === undefined)

  return active.sort((a, b) => depth(b) - depth(a) || items.indexOf(b) - items.indexOf(a))[0]?.id
}

function by_ref(items: Item[], ref: string): Item | undefined {
  return [...items].reverse().find(i => i.ref === ref)
}

// the open worktree item a command runs in, named by its path in the command
function worktree_in(items: Item[], command: string): Item | undefined {
  return [...items]
    .reverse()
    .find(i => i.ref?.startsWith('worktree:') === true && !is_closed(i.status) && command.includes(`/${i.ref.slice(9)}`))
}

// one command of a chain; separators inside quotes stay in the command
const SEGMENT = /(?:"[^"]*"|'[^']*'|[^;&|\n"'])+/g

// The home directory ~ stands for, asked once
let home_dir: string | undefined

async function home_of($: EngineInterface): Promise<string> {
  if (home_dir === undefined) {
    try {
      home_dir = (await $.process.run(['sh', '-c', 'printf %s "$HOME"'])).stdout
    } catch {
      home_dir = ''
    }
  }

  return home_dir
}

// Drops each heredoc's body, keeping the rest of the line that opens it
function without_heredocs(command: string): string {
  return command.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, ' $3')
}

// One command of a chain: its words, the directory it ran in, and where
// git or gh stands in it (-1 when the command runs neither)
type Step = { w: string[]; cwd: string; git: number; gh: number }

function resolve(cwd: string, home: string, path: string): string {
  const full = path === '~' || path.startsWith('~/') ? home + path.slice(1) : path.startsWith('/') ? path : `${cwd}/${path}`
  const parts: string[] = []

  for (const part of full.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }

  return `/${parts.join('/')}`
}

// Splits a command into its steps, following cd so each knows its directory
function steps_of(command: string, cwd: string, home: string): Step[] {
  let at = cwd

  return (without_heredocs(command).match(SEGMENT) ?? []).map(segment => {
    const w = words(segment)

    // only a segment that runs git or gh counts, not one that mentions them
    const first = w.findIndex(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))
    const runs = (tool: string) => first >= 0 && (w[first] === tool || w[first]?.endsWith(`/${tool}`) === true)
    const step = { w, cwd: at, git: runs('git') ? first : -1, gh: runs('gh') ? first : -1 }

    if (w[first] === 'cd') {
      at = resolve(at, home, w[first + 1] ?? home)
    }

    return step
  })
}

function worktree_path(step: Step, home: string, verb: 'add' | 'remove'): string {
  const rest = step.w.slice(step.w.indexOf(verb) + 1)
  const plain: string[] = []

  for (let i = 0; i < rest.length; i++) {
    const word = rest[i] ?? ''
    if (word === '-b' || word === '-B') i++
    else if (!word.startsWith('-')) plain.push(word)
  }

  return plain[0] === undefined ? '' : resolve(step.cwd, home, plain[0])
}

// the message of -m, or of a flag cluster ending in m such as -qm or -am
function commit_message(step: Step): string {
  const m = step.w.findIndex(word => /^-[a-zA-Z]*m$/.test(word))
  return m >= 0 ? (step.w[m + 1] ?? '') : ''
}

// What each step left behind, looked up after the call: whether a worktree's
// .git exists, and a commit's hash from git log where it ran
type Fact = { exists?: boolean; hash?: string }

async function facts_of($: EngineInterface, steps: Step[], home: string): Promise<Fact[]> {
  return Promise.all(
    steps.map(async (step): Promise<Fact> => {
      try {
        if (step.git >= 0 && step.w.includes('worktree') && (step.w.includes('add') || step.w.includes('remove'))) {
          const path = worktree_path(step, home, step.w.includes('add') ? 'add' : 'remove')
          return path === '' ? {} : { exists: await $.fs.exists(`${path}/.git`) }
        }

        const message = commit_message(step)
        if (step.git >= 0 && step.w.includes('commit') && message !== '') {
          const log = await $.process.run(['git', '-C', step.cwd, 'log', '-20', '--format=%h%x09%s'])
          const line = log.stdout.split('\n').find(l => l.slice(l.indexOf('\t') + 1) === message.split('\n')[0])
          return line === undefined ? {} : { hash: line.slice(0, line.indexOf('\t')) }
        }
      } catch {
        // a lookup that cannot run leaves the step on the output alone
      }

      return {}
    }),
  )
}

// Applies each command of a chain in turn, so a later one (a worktree removed
// after its commit) sees what the earlier ones added. After a failed call a
// step counts only with evidence it ran: its worktree there or gone, its
// commit in git log, its PR's URL in the output
function track(start: Tasks, steps: Step[], output: string, facts: Fact[], hasFailed: boolean): Tasks {
  let state = start
  const focus = focus_of(start.items)
  const under = (parent: string | undefined) => (parent === undefined ? {} : { parent })
  const command = steps.map(s => s.w.join(' ')).join(' ')

  for (const [index, step] of steps.entries()) {
    const items = state.items
    const ops: Op[] = []
    const { w, git, gh } = step
    const fact = facts[index] ?? {}

    if (git >= 0 && w.includes('worktree') && w.includes('add')) {
      const rest = w.slice(w.indexOf('add') + 1)
      let branch = ''
      const plain: string[] = []

      for (let i = 0; i < rest.length; i++) {
        const word = rest[i] ?? ''
        if (word === '-b' || word === '-B') branch = rest[++i] ?? ''
        else if (!word.startsWith('-')) plain.push(word)
      }

      const name = base_name(plain[0] ?? '')
      if (name !== '' && by_ref(items, `worktree:${name}`) === undefined && (!hasFailed || fact.exists === true)) {
        ops.push({ op: 'add', ...under(focus), title: `Worktree ${name}`, status: 'active', note: branch, ref: `worktree:${name}` })
      }
    } else if (git >= 0 && w.includes('worktree') && w.includes('remove')) {
      const path = w.slice(w.indexOf('remove') + 1).find(x => !x.startsWith('-')) ?? ''
      const item = by_ref(items, `worktree:${base_name(path)}`)

      if (item !== undefined && (!hasFailed || fact.exists === false)) {
        ops.push({ op: 'update', id: item.id, status: 'done', note: 'landed' })
        for (const c of items.filter(i => i.parent === item.id && !is_closed(i.status))) {
          ops.push({ op: 'update', id: c.id, status: 'done' })
        }
      }
    } else if (git >= 0 && w.includes('commit')) {
      const message = commit_message(step)
      const head = output.match(/^\[([^\]\s]+)[^\]]*?\s([0-9a-f]{7,})\]\s*(.*)$/m)
      const hash = fact.hash ?? head?.[2] ?? ''
      const title = message !== '' ? message : (head?.[3] ?? 'Commit')
      const tree = worktree_in(items, command)

      if (hasFailed && fact.hash === undefined) {
        state = apply(state, ops).state
        continue
      }

      ops.push({
        op: 'add',
        ...under(tree?.id ?? focus),
        title: `Commit ${title}`,
        status: tree === undefined ? 'done' : 'open',
        note: hash,
      })
    } else if (gh >= 0 && w[gh + 1] === 'pr' && w[gh + 2] === 'create') {
      const url = output.match(/https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/)
      const t = w.indexOf('--title')

      if (url !== null) {
        ops.push({
          op: 'add',
          ...under(worktree_in(items, command)?.id ?? focus),
          title: `PR #${url[2]}${t >= 0 ? ` ${w[t + 1] ?? ''}` : ''}`,
          status: 'waiting',
          note: 'CI and merge',
          ref: `pr:${url[1]}#${url[2]}`,
        })
      }
    } else if (gh >= 0 && w[gh + 1] === 'pr' && w[gh + 2] === 'merge' && !hasFailed) {
      const n = (w[gh + 3] ?? '').match(/(\d+)$/)?.[1]
      const item = n === undefined ? undefined : [...items].reverse().find(i => i.ref?.endsWith(`#${n}`) === true)

      if (item !== undefined) {
        ops.push({ op: 'update', id: item.id, status: 'done', note: 'merged' })
      }
    }

    state = apply(state, ops).state
  }

  return state
}

// ---------------------------------------------------------------- PR status

// Open PR items are checked with gh every POLL_MS: CI and review go in the
// note, a merge or close closes the item, and Claude hears of each change
const POLL_MS = 60_000

const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])

type Check = { conclusion?: string | null; status?: string | null; state?: string | null }
type PrView = { state: string; reviewDecision?: string | null; statusCheckRollup?: Check[] | null }

function pr_status(pr: PrView): { status: ItemStatus; note: string } {
  if (pr.state === 'MERGED') {
    return { status: 'done', note: 'merged' }
  }

  if (pr.state === 'CLOSED') {
    return { status: 'dropped', note: 'closed' }
  }

  const results = (pr.statusCheckRollup ?? []).map(c => (c.conclusion ?? c.state ?? c.status ?? '').toUpperCase())
  const ci =
    results.length === 0
      ? 'no checks'
      : results.some(r => FAILED.has(r))
        ? 'CI failing'
        : results.every(r => PASSED.has(r))
          ? 'CI passed'
          : 'CI running'
  const review =
    pr.reviewDecision === 'APPROVED'
      ? 'approved'
      : pr.reviewDecision === 'CHANGES_REQUESTED'
        ? 'changes requested'
        : pr.reviewDecision === 'REVIEW_REQUIRED'
          ? 'review required'
          : ''
  const needsWork = ci === 'CI failing' || review === 'changes requested'

  return { status: needsWork ? 'open' : 'waiting', note: [ci, review].filter(x => x !== '').join(', ') }
}

async function poll_prs($: EngineInterface): Promise<void> {
  const items = (await read($, tasks)).items.filter(i => i.ref?.startsWith('pr:') === true && !is_closed(i.status))

  for (const item of items) {
    const [, repo, n] = item.ref?.match(/^pr:(.+)#(\d+)$/) ?? []

    if (repo === undefined || n === undefined) {
      continue
    }

    let found: PrView

    try {
      const ran = await $.process.run(['gh', 'pr', 'view', n, '--repo', repo, '--json', 'state,reviewDecision,statusCheckRollup'])
      if (ran.exitCode !== 0) continue
      found = JSON.parse(ran.stdout) as PrView
    } catch {
      continue
    }

    const next = pr_status(found)

    if (next.status !== item.status || next.note !== item.note) {
      await write_tasks($, s => apply(s, [{ op: 'update', id: item.id, ...next }]).state)
      await tell($, `${item.id} (${item.title}) is now ${next.status}: ${next.note}.`)
    }
  }
}

// ---------------------------------------------------------------- person's actions

async function mark($: EngineInterface, id: string, status: ItemStatus): Promise<void> {
  const state = await read($, tasks)
  const item = state.items.find(i => i.id === id)

  await write_tasks($, s => apply(s, [{ op: 'update', id, status }]).state)
  await tell($, `The person marked ${id} (${item?.title ?? ''}) ${status} in the conversation pane.`)
}

// Marks a task active and asks Claude, as a prompt, to start on it now
// (queued behind a running turn)
async function run_task($: EngineInterface, item: Item): Promise<void> {
  await write_tasks($, s => apply(s, [{ op: 'update', id: item.id, status: 'active' }]).state)
  await $.prompt.submit({ text: `${item.id} (${item.title}): start working on this task now.` })
}

// ---------------------------------------------------------------- usage

const USAGE_OPTIONS = ['Reduce token usage', 'Halt and resume at reset', 'Stop and wait for instructions']

function usage_label(kind: string): string {
  if (kind === 'five_hour') return 'Session'
  if (kind === 'seven_day') return 'Weekly'
  if (kind === 'spend_limit') return 'Spend limit'

  const model = kind.match(/^seven_day_(\w+)$/)?.[1]
  if (model !== undefined) return `Weekly ${model[0]?.toUpperCase() ?? ''}${model.slice(1)}`

  return kind.replace(/_/g, ' ')
}

// session first, then weekly, then the per-model and other windows
function usage_order(kind: string): number {
  return kind === 'five_hour' ? 0 : kind === 'seven_day' ? 1 : 2
}

function until(resetsAt: string | undefined, now: number): string {
  const at = resetsAt === undefined ? NaN : Date.parse(resetsAt)

  if (Number.isNaN(at)) return ''

  const minutes = Math.max(0, Math.round((at - now) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)

  return days > 0 ? `resets in ${days}d ${hours}h` : hours > 0 ? `resets in ${hours}h ${minutes % 60}m` : `resets in ${minutes}m`
}

// Keeps the latest reading and, past the threshold, asks once per window and
// reset what to do
async function take_usage($: EngineInterface, windows: readonly UsageWindow[]): Promise<void> {
  const list = windows
    .map(w => ({ kind: w.kind, percentUsed: w.percentUsed, ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }) }))
    .sort((a, b) => usage_order(a.kind) - usage_order(b.kind))
  await update($, usage, () => list)

  const limit = await read($, threshold)
  const done = await read($, asked)
  const now = await $.clock.now()

  for (const w of list) {
    const key = `${w.kind}@${w.resetsAt ?? ''}`

    if (w.percentUsed >= limit) {
      watch_reset($, key, w, now)
    }

    if (w.percentUsed < limit || done.includes(key)) {
      continue
    }

    await update($, asked, a => [...a, key])

    const ref = `usage:${key}`
    const given = await stored_answer($, ref)
    let id = ''
    await write_tasks($, s => {
      const applied = apply(s, [
        {
          op: 'add',
          kind: 'decision',
          title: `${usage_label(w.kind)} usage at ${w.percentUsed}%: how should Claude go on?`,
          description: `The ${usage_label(w.kind).toLowerCase()} limit passed the ${limit}% threshold${w.resetsAt === undefined ? '' : `; it resets at ${w.resetsAt}`}. Reduce keeps working leaner, Halt stops now and resumes at the reset, Stop waits for new instructions.`,
          options: USAGE_OPTIONS,
          ref,
        },
      ])
      id = applied.lines[0]?.replace('added ', '') ?? ''
      return applied.state
    })

    if (given !== undefined) {
      await adopt($, id, given)
      continue
    }

    follow($, id, ref)
    await tell($, `Usage: the ${usage_label(w.kind).toLowerCase()} limit is at ${w.percentUsed}%, past the ${limit}% threshold. Decision ${id} asks the person how to go on; keep token use low until it is answered.`)
  }
}

// the windows past the threshold whose reset is being watched
const watching = new Set<string>()

const RESET_OPTIONS = ['Resume where it stopped', 'Wait for my instructions']

// At the reset of a window that passed the threshold, asks the person in the
// pane whether to go on, unless they chose a halt that resumes by itself
function watch_reset($: EngineInterface, key: string, w: UsageWindow, now: number): void {
  const at = w.resetsAt === undefined ? NaN : Date.parse(w.resetsAt)

  if (Number.isNaN(at) || at <= now || watching.has(key)) {
    return
  }

  watching.add(key)
  $.clock.after(at - now, () => {
    void (async () => {
      const state = await read($, tasks)
      const asked_item = by_ref(state.items, `usage:${key}`)

      if (asked_item?.note === USAGE_OPTIONS[1] || by_ref(state.items, `reset:${key}`) !== undefined) {
        return
      }

      const ref = `reset:${key}`
      const given = await stored_answer($, ref)
      let id = ''
      await write_tasks($, s => {
        const applied = apply(s, [
          {
            op: 'add',
            kind: 'decision',
            title: `${usage_label(w.kind)} limit has reset: go on?`,
            description: `The ${usage_label(w.kind).toLowerCase()} limit reset at ${w.resetsAt}. Resume picks the work up where it stopped; Wait leaves Claude idle until you say what to do.`,
            options: RESET_OPTIONS,
            ref,
          },
        ])
        id = applied.lines[0]?.replace('added ', '') ?? ''
        return applied.state
      })

      if (given !== undefined) {
        await adopt($, id, given)
        return
      }

      follow($, id, ref)
      $.ui.toast(`${usage_label(w.kind)} limit has reset; answer in the conversation pane to go on`)
    })()
  })
}

// Usage and reset answers, kept across sessions by decision ref so a window
// past the threshold is asked about once, not once per session
const ANSWERS = 'usage-answers'
const FOLLOW_MS = 30_000

async function stored_answer($: EngineInterface, ref: string): Promise<string | undefined> {
  const all = ((await $.store.get(ANSWERS)) ?? {}) as Record<string, string>
  return all[ref]
}

async function store_answer($: EngineInterface, ref: string, reply: string): Promise<void> {
  const all = ((await $.store.get(ANSWERS)) ?? {}) as Record<string, string>
  // keeps the 50 most recent, oldest dropped first
  const kept = Object.entries({ ...all, [ref]: reply }).filter(([k]) => k !== ref).slice(-49)
  await $.store.set(ANSWERS, Object.fromEntries([...kept, [ref, reply]]))
}

// Closes decision id with an answer given in another session and acts on it
// as if it were given here, telling Claude rather than starting a turn,
// except for a resume, which is the person's ask to go on
async function adopt($: EngineInterface, id: string, reply: string): Promise<void> {
  const item = (await read($, tasks)).items.find(i => i.id === id)

  if (item === undefined || item.status !== 'waiting') {
    return
  }

  await write_tasks($, s => apply(s, [{ op: 'update', id, status: 'done', note: `${reply} (answered earlier)` }]).state)

  if (item.ref?.startsWith('reset:') === true && reply === RESET_OPTIONS[0]) {
    await $.prompt.submit({ text: 'The usage limit has reset. Resume the work in the conversation pane where it stopped.' })
    return
  }

  const said = item.ref?.startsWith('usage:') === true ? await usage_reply($, item, reply) : reply
  await tell($, `${id} (${item.title}) was answered in another session: ${said}`)
}

// While decision id waits, checks the store for an answer given elsewhere
function follow($: EngineInterface, id: string, ref: string): void {
  $.clock.after(FOLLOW_MS, () => {
    void (async () => {
      const item = (await read($, tasks)).items.find(i => i.id === id)

      if (item === undefined || item.status !== 'waiting') {
        return
      }

      const given = await stored_answer($, ref)

      if (given === undefined) {
        follow($, id, ref)
      } else {
        await adopt($, id, given)
      }
    })()
  })
}

// Resumes the conversation at the time a halt chose, while the session lives
function arm_resume($: EngineInterface, at: number, now: number): void {
  $.clock.after(Math.max(0, at - now), () => {
    void update($, resumeAt, () => 0)
    void $.prompt.submit({ text: 'The usage limit has reset. Resume the work in the conversation pane where it stopped.' })
  })
}

// What a usage decision's options ask of Claude; free text passes through
async function usage_reply($: EngineInterface, item: Item, reply: string): Promise<string> {
  if (reply === USAGE_OPTIONS[0]) {
    return `${reply}. Work leaner from here: shorter replies, fewer and narrower tool calls and reads, no subagents or wide searches, and finish the current task before starting another.`
  }

  if (reply === USAGE_OPTIONS[1]) {
    const reset = item.ref?.match(/@(.+)$/)?.[1]
    const at = reset === undefined ? NaN : Date.parse(reset)

    if (!Number.isNaN(at)) {
      await update($, resumeAt, () => at)
      arm_resume($, at, await $.clock.now())
    }

    return `${reply}. Finish only the step in progress, leave its state committed or noted in the pane, and stop; the plugin resumes this conversation${Number.isNaN(at) ? ' when the limit resets' : ` at ${reset}`}.`
  }

  if (reply === USAGE_OPTIONS[2]) {
    return `${reply}. Stop after the step in progress, make sure the pane shows where everything stands, and wait for my updated instructions.`
  }

  return reply
}

async function answer($: EngineInterface, item: Item, text: string): Promise<void> {
  const reply = text.trim()

  if (reply === '') {
    return
  }

  if (item.kind === 'decision') {
    await write_tasks($, s => apply(s, [{ op: 'update', id: item.id, status: 'done', note: reply }]).state)
  }

  if (item.ref?.startsWith('usage:') === true || item.ref?.startsWith('reset:') === true) {
    await store_answer($, item.ref, reply)
  }

  await write_tasks($, s => apply(s, [{ op: 'update', id: item.id, comment: reply, by: 'person' }]).state)

  const said = item.ref?.startsWith('usage:') === true ? await usage_reply($, item, reply) : reply
  await $.prompt.submit({ text: `${item.id} (${item.title}): ${said}` })
}

async function add_note($: EngineInterface, text: string): Promise<void> {
  const body = text.trim()

  if (body === '') {
    return
  }

  const kind = await read($, noteKind)
  let id = ''
  await write_tasks($, s => {
    const applied = apply(s, [{ op: 'note', text: body, kind }])
    id = applied.lines[0]?.replace('added ', '') ?? ''
    return applied.state
  })
  await tell($, `The person added ${kind} ${id} in the conversation pane: ${body}`)
}

async function add_task($: EngineInterface, text: string): Promise<void> {
  const title = text.trim()

  if (title === '') {
    return
  }

  let id = ''
  await write_tasks($, s => {
    const applied = apply(s, [{ op: 'add', title }])
    id = applied.lines[0]?.replace('added ', '') ?? ''
    return applied.state
  })
  // a prompt, not a note, so Claude takes it up now (queued behind a running turn)
  await $.prompt.submit({ text: `${id} (${title}): new task added in the conversation pane.` })
}

async function remove_note($: EngineInterface, id: string): Promise<void> {
  await write_tasks($, s => apply(s, [{ op: 'remove', id }]).state)
  await tell($, `The person removed note ${id} from the conversation pane.`)
}

// Deletes this conversation and closes its tab through /delete, after the
// person confirmed it in the pane
async function delete_conversation($: EngineInterface): Promise<void> {
  await update($, askDelete, () => false)
  await $.command.run({ command: 'delete' })
}

// Asks Claude to bring the task tree up to date with where the work stands
async function sync_tasks($: EngineInterface): Promise<void> {
  await $.prompt.submit({ text: SYNC_PROMPT })
}

const SYNC_PROMPT =
  'Update the task tree in the conversation pane to match the current state of this conversation: add missing tasks and steps, ' +
  'fix statuses and notes (commits, PRs, blockers), close what is finished, and add decisions for open questions. Change no code.'

async function finalize($: EngineInterface): Promise<void> {
  await set_phase($, 'finalize')
  await $.prompt.submit({ text: 'Finalize this conversation now.' })
}

// ---------------------------------------------------------------- helpers

// Answers the main checkout holding path, or null for a worktree or no repo
async function main_checkout_of($: EngineInterface, path: string): Promise<string | null> {
  let dir = path.replace(/\/[^/]*$/, '')

  while (dir !== '') {
    const git = `${dir}/.git`

    if (await $.fs.exists(git)) {
      const { kind } = await $.fs.stat(git)
      return kind === 'dir' ? dir : null
    }

    dir = dir.replace(/\/[^/]*$/, '')
  }

  return null
}

// Answers the careful-mode refusal of an edit to path, or null to let it run
async function refusal($: EngineInterface, path: string): Promise<{ deny: string } | null> {
  if ((await read($, mode)) === 'prototype' || EXEMPT.test(path)) {
    return null
  }

  const checkout = await main_checkout_of($, path)

  return checkout === null
    ? null
    : {
        deny: `conversation: careful mode refuses edits in the main checkout ${checkout}. Create a worktree and branch first, or pick prototype mode in the conversation pane.`,
      }
}

// The rules reach the model as a note on its next request; a system-prompt
// section would wait for a new thread, and a policy plugin skips it anyway
async function tell($: EngineInterface, text: string): Promise<void> {
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
}

async function set_mode($: EngineInterface, value: Mode): Promise<void> {
  await update($, mode, () => value)
  await tell($, MODE_RULES[value])
  $.ui.toast(`Switched to ${MODE_LABELS[value]} mode`)
}

async function set_phase($: EngineInterface, value: Phase): Promise<void> {
  await update($, phase, () => value)
  await tell($, PHASE_RULES[value])
  $.ui.toast(`Switched to the ${PHASE_LABELS[value]} phase`)
}

// ---------------------------------------------------------------- tool

const TOOL_DESCRIPTION = [
  "Keeps the conversation's task tree, shown to the person in the always-open conversation pane.",
  'Every request from the person is a top-level item, unless it continues an earlier one, when it goes',
  'under that item. Group related work under what triggered it: a step goes under the task it serves, a',
  'fix found while testing goes under that test step, a follow-up under the item it follows, a question',
  'under the step that raised it. Nest as deep as the causes go rather than flattening related items',
  'into siblings, and move a misplaced item with update and parent. Every question or choice for the',
  'person is a decision item with options and an explanation: the full prose the person needs to choose,',
  'since text written in the chat may not be on their screen: the context and what you found, what each',
  'option means and costs, and which you recommend and why, in as many paragraphs as it takes (separate',
  'them with blank lines). The person answers from the pane and the answer arrives as a message naming',
  'the id.',
  'Keep it current as work happens: add items when they appear, set status active while working on',
  'one, waiting when it waits on the person or on CI, done or dropped when finished, and put commit',
  'hashes, PR numbers or the blocker in note. Ids are fixed for the conversation (a, a1, a2, b, b1, ...);',
  'refer to items by id in replies. Notes hold what is not a task: findings, context, and decisions',
  'once made (op note with kind decision), as n1, n2, ...; op remove deletes a note, and update with a',
  'note id rewrites its text from note. Each call takes a list of ops and answers the ids, the outline and',
  'the notes; a call with no ops reads the pane, the conversation state to read at its start and at the',
  'end of each task.',
].join(' ')

const TOOL_SCHEMA = {
  type: 'object',
  properties: {
    ops: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['add', 'update', 'note', 'remove'] },
          text: { type: 'string', description: 'note: the note text' },
          id: { type: 'string', description: 'update: the item to change' },
          parent: {
            type: 'string',
            description: 'add: the item that triggered this one, absent only for a new request; update: move it',
          },
          kind: { type: 'string', enum: ['task', 'decision', 'note'], description: 'add: task or decision; note: note or decision' },
          title: { type: 'string', description: 'a short line' },
          description: { type: 'string', description: 'what it is and why, shown when the row is expanded' },
          status: { type: 'string', enum: [...STATUSES] },
          note: { type: 'string', description: 'commit hash, PR, blocker or the answer, shown beside the title' },
          comment: { type: 'string', description: "update: a reply to the person's comments on the item, kept in its thread" },
          options: { type: 'array', items: { type: 'string' }, description: 'decision: the choices offered' },
          explanation: {
            type: 'string',
            description:
              'decision: the full prose behind the choice: context, findings, what each option means and costs, your recommendation; paragraphs separated by blank lines',
          },
        },
        required: ['op'],
      },
    },
  },
  required: ['ops'],
}

// ---------------------------------------------------------------- hooks

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'work-mode',
      description: 'Show or set the work mode (careful, prototype) or phase (plan, act, review, finalize)',
    })
    await $.tool.register({ name: TOOL, description: TOOL_DESCRIPTION, inputSchema: TOOL_SCHEMA, isDeferred: false })
    await restore_once($)
    void $.ui.open({ id: PANE, title: 'Conversation' })
    $.clock.every(POLL_MS, () => void poll_prs($))

    // the latest usage reading, and a halt's resume carried over a restart
    try {
      await take_usage($, (await $.session.usage()).rateLimits)
    } catch {
      // no reading yet; session.measure brings the first
    }

    const at = await read($, resumeAt)
    if (at > 0) arm_resume($, at, await $.clock.now())

    return next(e)
  })

  // a finished watched task compacts once the turn has ended
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined && e.reason === 'answer') $.clock.after(0, () => void compact_if_due($))
    return done
  })

  on('session.measure', async ($, e, next) => {
    await restore_once($)
    await take_usage($, e.rateLimits)
    return next(e)
  })

  // every write of this plugin's state is saved, whoever made it
  on('state.set', { plugin: 'conversation' }, async ($, e, next) => {
    const done = await next(e)
    await save($)
    return done
  })

  on('tool.run', { tool: `mcp__conversation__${TOOL}` }, async ($, e) => {
    const ops = ((e as unknown as { ops?: Op[] }).ops ?? []) as Op[]
    let lines: string[] = []

    await write_tasks($, s => {
      const applied = apply(s, ops)
      lines = applied.lines
      return applied.state
    })

    const text = [...lines, '', ...pane_text(await read($, tasks))].join('\n')

    return { result: text, text } as never
  })

  // /work-mode shows both; /work-mode <mode or phase> sets one
  on('command.run', { command: 'work-mode' }, async ($, e) => {
    const asked = e.args.trim()

    if (MODES.includes(asked as Mode)) {
      await set_mode($, asked as Mode)
    } else if (PHASES.includes(asked as Phase)) {
      await set_phase($, asked as Phase)
    } else if (asked !== '') {
      return { text: `Unknown "${asked}"; pick careful, prototype, plan, act, review or finalize.` }
    }

    return { text: `Work mode: ${await read($, mode)}, phase: ${await read($, phase)}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Select, Input, Progress } = $.ui.resolve(e)
    const shut_sections = await read($, shutSections)
    // a section heading that folds the section to itself
    const heading = (id: string, title: string) => (
      <Button
        key={`section-${id}`}
        plain
        dimColor
        label={`${shut_sections.includes(id) ? '▸' : '▾'} ${title}`}
        onPress={() => update($, shutSections, list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]))}
      />
    )
    const windows = await read($, usage)
    const limit = await read($, threshold)
    const now = await $.clock.now().catch(() => Date.now())
    const state = await read($, tasks)
    const open = new Set(await read($, expanded))
    const shut = new Set(await read($, folded))
    const all = await read($, showDone)
    const tree = tree_of(state.items)

    const flip = (list: string[], id: string) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])
    const toggle = (id: string) => update($, expanded, list => flip(list, id))
    const fold = (id: string) => update($, folded, list => flip(list, id))

    // Collapse all folds every top-level item that has children; Expand all opens every fold
    const parents = tree.filter(n => n.children.length > 0).map(n => n.id)
    const isAllFolded = parents.length > 0 && parents.every(id => shut.has(id))
    const fold_all = () => update($, folded, () => (isAllFolded ? [] : parents))

    // Expand open folds every finished branch and opens every branch with work left
    const branches = (nodes: Node[]): Node[] => nodes.flatMap(n => (n.children.length > 0 ? [n, ...branches(n.children)] : []))
    const expand_open = () => update($, folded, () => branches(tree).filter(is_finished).map(n => n.id))

    // a title waits on a decision when it is one or one under it is open
    const awaits = (n: Node): boolean =>
      (n.kind === 'decision' && n.status === 'waiting') || n.children.some(awaits)
    const title_color = (n: Node): string | undefined =>
      is_closed(n.status) ? undefined : awaits(n) ? 'warning' : 'suggestion'

    const descendants = (n: Node): number => n.children.reduce((k, c) => k + 1 + descendants(c), 0)

    // a decision's explanation, a Text per paragraph so blank lines read as breaks
    const prose = (item: Item, where: 'tree' | 'list') =>
      (item.explanation ?? '')
        .split(/\n\s*\n/)
        .map(p => p.trim())
        .filter(p => p !== '')
        .map((p, k) => <Text key={`explain-${where}-${item.id}-${k}`}>{p}</Text>)

    // what an item asks of the person: its options and a free box; where says
    // which copy, since an expanded decision is drawn in the tree and the list
    const reply_box = (item: Item, where: 'tree' | 'list') => (
      <Box key={`reply-${where}-${item.id}`} flexDirection="column" gap={1}>
        {item.options.length > 0 && (
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            {item.options.map((o, i) => (
              <Button
                key={`pick-${where}-${item.id}-${i}`}
                variant={i === 0 ? 'primary' : 'secondary'}
                label={o}
                onPress={() => answer($, item, o)}
              />
            ))}
          </Box>
        )}
        <Input
          key={`input-${where}-${item.id}`}
          placeholder={item.kind === 'decision' ? 'Or answer in your own words' : `Comment on ${item.id}`}
          submitLabel="send"
          onSubmit={text => answer($, item, text)}
        />
      </Box>
    )

    // one row per item, guide lines drawn from the ancestors' last-child flags
    const rows = (nodes: Node[], lasts: boolean[]): RenderChildren[] => {
      const shown = all ? nodes : nodes.filter(n => !is_finished(n))
      const hidden = nodes.length - shown.length
      const lead = lasts.map(l => (l ? '   ' : '│  ')).join('')

      return shown.flatMap((n, i) => {
        const isLast = i === shown.length - 1 && hidden === 0
        const guide = lead + (lasts.length === 0 ? '' : isLast ? '└─ ' : '├─ ')
        const isOpen = open.has(n.id)
        const isDecision = n.kind === 'decision' && n.status === 'waiting'
        const body = lead + (lasts.length === 0 ? '' : isLast ? '   ' : '│  ')

        return [
          <Box key={`row-${n.id}`} flexDirection="row" flexWrap="nowrap" alignItems="center">
            <Text dimColor mono>{guide}</Text>
            <Box key={`slot-${n.id}`} width={4} flexShrink={0}>
              {n.children.length > 0 && (
                <Button key={`fold-${n.id}`} plain dimColor label={shut.has(n.id) ? '▸' : '▾'} onPress={() => fold(n.id)} />
              )}
            </Box>
            <Box width={3} flexShrink={0} justifyContent="center">
              <Text color={COLOR[n.status]}>{isDecision ? DECISION_ICON : ICON[n.status]}</Text>
            </Box>
            <Button
              key={`ref-${n.id}`}
              plain
              dimColor
              label={n.id}
              onPress={() => $.prompt.fill({ text: `${n.id} (${n.title}) `, mode: 'insert' })}
            />
            <Text> </Text>
            <Box flexShrink={1} minWidth={0}>
            <Button key={`details-${n.id}`} plain dimColor={is_closed(n.status)} label={short(n.title)} onPress={() => toggle(n.id)}>
              <Text
                bold={lasts.length === 0}
                color={title_color(n)}
                dimColor={is_closed(n.status)}
                strikethrough={n.status === 'dropped'}
                wrap="truncate-end"
              >
                {short(n.title)}
              </Text>
            </Button>
            </Box>
            {shut.has(n.id) && <Text dimColor>{`  +${descendants(n)}`}</Text>}
            {n.note !== '' && (
              <Box flexShrink={2} minWidth={0}>
                <Text color={n.status === 'waiting' ? 'warning' : 'subtle'} wrap="truncate-end">
                  {`  ${n.note}`}
                </Text>
              </Box>
            )}
            {n.kind === 'task' && !is_closed(n.status) && (
              <Box flexDirection="row" flexWrap="nowrap" flexShrink={0} gap={1} marginLeft={2}>
                <Button key={`run-${n.id}`} plain dimColor label="▶" onPress={() => run_task($, n)} />
                <Button key={`done-${n.id}`} plain dimColor label="✓" onPress={() => mark($, n.id, 'done')} />
                <Button key={`drop-${n.id}`} plain dimColor label="✕" onPress={() => mark($, n.id, 'dropped')} />
              </Box>
            )}
          </Box>,
          ...(isOpen
            ? [
                <Box key={`detail-${n.id}`} flexDirection="row">
                  <Text dimColor mono>{body + '    '}</Text>
                  <Box flexDirection="column" gap={1} paddingY={1} flexShrink={1}>
                    <Text bold>{n.title}</Text>
                    {(n.description !== '' || n.explanation === undefined) && (
                      <Text dimColor={n.description === ''}>{n.description === '' ? 'No description yet.' : n.description}</Text>
                    )}
                    {prose(n, 'tree')}
                    {(n.comments ?? []).map((c, k) => (
                      <Box key={`comment-${n.id}-${k}`} flexDirection="row">
                        <Text bold color={c.by === 'person' ? 'suggestion' : 'claude'}>{c.by === 'person' ? 'You' : 'Claude'}: </Text>
                        <Box flexShrink={1}>
                          <Text>{c.text}</Text>
                        </Box>
                      </Box>
                    ))}
                    {!is_closed(n.status) && reply_box(n, 'tree')}
                  </Box>
                </Box>,
              ]
            : []),
          ...(shut.has(n.id) ? [] : rows(n.children, [...lasts, isLast])),
          ...(hidden > 0 && i === shown.length - 1
            ? [
                <Box key={`hidden-${n.id}`} flexDirection="row">
                  <Text dimColor mono>{lead + (lasts.length === 0 ? '' : '└─ ')}</Text>
                  <Text dimColor>✓ {hidden} done</Text>
                </Box>,
              ]
            : []),
        ]
      })
    }

    const decisions = state.items.filter(i => i.kind === 'decision' && i.status === 'waiting')
    const notes = state.notes ?? []

    return (
      <Box flexDirection="column" paddingX={1} paddingY={1} gap={1} backgroundColor={HALON.frame}>
        <Box flexDirection="row" gap={2} flexWrap="wrap">
          <Select
            key="phase"
            label="Phase: "
            value={await read($, phase)}
            options={PHASES.map(value => ({ value, label: PHASE_LABELS[value] }))}
            onSelect={value => set_phase($, value as Phase)}
          />
          <Select
            key="mode"
            label="Mode: "
            value={await read($, mode)}
            options={MODES.map(value => ({ value, label: MODE_LABELS[value] }))}
            onSelect={value => set_mode($, value as Mode)}
          />
          <Button key="sync-tasks" variant="secondary" label="Sync tasks" onPress={() => sync_tasks($)} />
          <Button key="finalize" variant="primary" label="Finalize" onPress={() => finalize($)} />
          {(await read($, askDelete)) ? (
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text color="error">Delete this conversation?</Text>
              <Button key="delete-yes" variant="secondary" label="Delete" onPress={() => delete_conversation($)} />
              <Button key="delete-no" plain dimColor label="Cancel" onPress={() => update($, askDelete, () => false)} />
            </Box>
          ) : (
            <Button key="delete" variant="secondary" label="Delete" onPress={() => update($, askDelete, () => true)} />
          )}
        </Box>
        <Box key="card-tasks" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap">
          <Box flexDirection="row" gap={2} flexWrap="wrap">
            <Text color="claude">● {count(tree, 'active')} active</Text>
            <Text color="warning">◐ {count(tree, 'waiting')} waiting</Text>
            <Text>○ {count(tree, 'open')} open</Text>
            <Text color="success">✓ {count(tree, 'done')} done</Text>
          </Box>
          <Box key="tree-controls" flexDirection="row" columnGap={2} flexWrap="wrap">
            <Button
              key="auto-compact"
              plain
              dimColor
              label={(await read($, autoCompact)) ? 'Auto-compact: on' : 'Auto-compact: off'}
              onPress={() => update($, autoCompact, v => !v)}
            />
            {(await read($, autoCompact)) && (
              <Select
                key="compact-depth"
                label="after "
                value={String(await read($, compactDepth))}
                options={COMPACT_DEPTHS}
                onSelect={value => update($, compactDepth, () => Number(value))}
              />
            )}
            <Button
              key="auto-close"
              plain
              dimColor
              label={(await read($, autoClose)) ? 'Auto-close: on' : 'Auto-close: off'}
              onPress={() => update($, autoClose, v => !v)}
            />
            <Button
              key="fold-all"
              plain
              dimColor
              label={isAllFolded ? 'Expand all' : 'Collapse all'}
              onPress={() => fold_all()}
            />
            <Button key="expand-open" plain dimColor label="Expand open" onPress={() => expand_open()} />
            <Button
              key="toggle-done"
              plain
              dimColor
              label={all ? 'Hide done' : 'Show done'}
              onPress={() => update($, showDone, v => !v)}
            />
          </Box>
        </Box>
        {tree.length === 0 ? (
          <Text dimColor>No tasks yet; Claude adds them as the conversation goes.</Text>
        ) : (
          <Box flexDirection="column">{rows(tree, [])}</Box>
        )}
        <Input key="new-task" placeholder="New task" submitLabel="add" onSubmit={text => add_task($, text)} />
        </Box>
        {decisions.length > 0 && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            <Text bold color="warning">Open decisions</Text>
            {decisions.map(d => (
              <Box key={`decision-${d.id}`} flexDirection="column" marginTop={1} gap={1}>
                <Text>
                  <Text dimColor>{d.id}</Text> {d.title}
                </Text>
                {d.description !== '' && <Text dimColor>{d.description}</Text>}
                {prose(d, 'list')}
                {reply_box(d, 'list')}
              </Box>
            ))}
          </Box>
        )}
        <Box key="card-notes" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
          {heading('notes', `Notes${notes.length > 0 ? ` (${notes.length})` : ''}`)}
          {!shut_sections.includes('notes') && notes.length === 0 && <Text dimColor>No notes yet.</Text>}
          {!shut_sections.includes('notes') && notes.map(n => (
            <Box key={`note-${n.id}`} flexDirection="row" flexWrap="nowrap" alignItems="flex-start" gap={1}>
              <Box flexDirection="row" flexWrap="nowrap" flexShrink={0} gap={1}>
              <Text color={n.kind === 'decision' ? 'claude' : 'subtle'}>{n.kind === 'decision' ? '◆' : '•'}</Text>
              <Button
                key={`ref-${n.id}`}
                plain
                dimColor
                label={n.id}
                onPress={() => $.prompt.fill({ text: `${n.id} (${n.text.slice(0, 40)}) `, mode: 'insert' })}
              />
              </Box>
              <Box flexGrow={1} flexShrink={1} minWidth={0}>
                <Text>{n.text}</Text>
              </Box>
              <Box flexShrink={0}>
                <Button key={`unnote-${n.id}`} plain dimColor label="✕" onPress={() => remove_note($, n.id)} />
              </Box>
            </Box>
          ))}
          {!shut_sections.includes('notes') && <Box flexDirection="row" gap={1} alignItems="center">
            <Box width={14} flexShrink={0}>
            <Select
              key="note-kind"
              value={await read($, noteKind)}
              options={[
                { value: 'note', label: 'Note' },
                { value: 'decision', label: 'Decision' },
              ]}
              onSelect={value => update($, noteKind, () => value as NoteKind)}
            />
            </Box>
            <Box flexGrow={1} minWidth={0}>
              <Input key="note-input" placeholder="Add a note" submitLabel="add" onSubmit={text => add_note($, text)} />
            </Box>
          </Box>}
        </Box>
        <Box key="card-usage" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={2} flexWrap="wrap">
            {heading('usage', 'Usage')}
            <Box width={18}>
            <Select
              key="usage-threshold"
              label="Ask at "
              value={String(limit)}
              options={[50, 70, 80, 90, 95].map(p => ({ value: String(p), label: `${p}%` }))}
              onSelect={value => update($, threshold, () => Number(value))}
            />
            </Box>
          </Box>
          {!shut_sections.includes('usage') && windows.length === 0 && <Text dimColor>No usage reading yet; it arrives with the next response.</Text>}
          {!shut_sections.includes('usage') && windows.map(w => (
            <Box key={`usage-${w.kind}`} flexDirection="row" gap={2} alignItems="flex-end">
              <Box flexGrow={1} minWidth={0}>
                <Progress
                  label={usage_label(w.kind)}
                  value={Math.min(w.percentUsed, 100)}
                  max={100}
                  valueText={`${w.percentUsed}%`}
                  color={w.percentUsed >= limit ? 'error' : w.percentUsed >= limit - 20 ? 'warning' : 'success'}
                />
              </Box>
              <Box width={18} flexShrink={0}>
                <Text dimColor>{until(w.resetsAt, now)}</Text>
              </Box>
            </Box>
          ))}
        </Box>
        <Text dimColor size="caption">Click an id to reference it, a title for its details, ▾ to fold its children.</Text>
      </Box>
    )
  })

  on('tool.call', { tool: 'Edit' }, async ($, e, next) =>
    (await refusal($, e.file_path)) ?? next(e),
  )

  on('tool.call', { tool: 'Write' }, async ($, e, next) =>
    (await refusal($, e.file_path)) ?? next(e),
  )

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if ((await read($, mode)) === 'prototype' && GIT_PUSH.test(e.command)) {
      return { deny: 'conversation: prototype mode commits locally only. Switch to careful mode to push and land.' }
    }

    const ran = await next(e)

    // a refused call ran nothing; a failed one may have run its first steps
    if (ran.deny === undefined && /\b(git|gh)\b/.test(e.command)) {
      const out = ran.result as { stdout?: string; stderr?: string } | undefined
      const output = `${out?.stdout ?? ''}\n${out?.stderr ?? ''}\n${ran.text ?? ''}`
      const home = await home_of($)
      const cwd = await $.session.cwd().catch(() => '/')
      const steps = steps_of(e.command, cwd, home)
      const facts = await facts_of($, steps, home)
      const hasFailed = ran.isError === true
      const before = await read($, tasks)
      const after = track(before, steps, output, facts, hasFailed)

      if (JSON.stringify(after) !== JSON.stringify(before)) {
        await write_tasks($, s => track(s, steps, output, facts, hasFailed))
      }
    }

    return ran
  })
}
