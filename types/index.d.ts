export type Mode = 'careful' | 'prototype'
export type Phase = 'plan' | 'act' | 'review' | 'finalize'

export type ItemStatus = 'active' | 'open' | 'waiting' | 'done' | 'dropped'
export type ItemKind = 'task' | 'decision'
export type Comment = { by: 'person' | 'claude'; text: string }

export type Item = {
  id: string
  parent: string | null
  kind: ItemKind
  title: string
  description: string
  status: ItemStatus
  note: string
  options: string[]
  // a decision's full prose for the person: context, what each option means,
  // trade-offs, a recommendation; absent when none was written
  explanation?: string
  // what the plugin tracks it by: worktree:<name>, pr:<repo>#<n>
  ref?: string
  // the thread on the item, oldest first; absent before any comment
  comments?: Comment[]
}

export type NoteKind = 'note' | 'decision'
export type Note = { id: string; kind: NoteKind; text: string }

// notes and noteCount are absent in trees saved before notes existed
// one rate-limit window as the session reports it
export type UsageWindow = { kind: string; percentUsed: number; resetsAt?: string }

export type Tasks = {
  items: Item[]
  roots: number
  counters: Record<string, number>
  notes?: Note[]
  noteCount?: number
}

declare module 'claude-code' {
  interface PluginState {
    conversation: { mode: Mode; phase: Phase; tasks: Tasks; expanded: string[]; folded: string[]; showDone: boolean; autoClose: boolean; noteKind: NoteKind; usage: UsageWindow[]; threshold: number; asked: string[]; resumeAt: number; autoCompact: boolean; compactDepth: number; compactDue: boolean; shutSections: string[]; askDelete: boolean }
  }
}
