# claude-conversation-pane

A Claude Code plugin that keeps a **Conversation pane** open beside the chat: a live task tree Claude
maintains, its open decisions, notes, usage limits, and pickers for how Claude should work.

![The Conversation pane in a terminal session, showing a sample task tree, an open decision, notes and usage bars](docs/pane.png)

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install conversation --marketplace BeatLink/claude-conversation-pane
```

From a shell:

```
claude plugin install conversation --marketplace BeatLink/claude-conversation-pane
```

## Features

**Task tree**
- Claude records each request and its steps with the `tasks` tool (`mcp__conversation__tasks`);
  ids (`a`, `a1`, `b`, ...) are fixed for the conversation.
- Status icons: ● active, ○ open, ◐ waiting, ? decision, ✓ done, ✕ dropped. Titles are coloured by
  state; a parent shows its busiest child.
- Per row: click the id to insert it into the prompt, the title to open its description and a comment
  thread, ▶ to start it, ✓ / ✕ to close it, ▾/▸ to fold it.
- Header: New task field, Collapse all / Expand all / Expand open, Hide done, Sync tasks.
- Auto-close: a task whose children are all finished closes and folds.
- Auto-compact: compacts the conversation after a task closes at a chosen depth.

**Decisions and notes**
- Decisions show Claude's full explanation, a button per option and a free-text answer.
- Notes (`n1`, `n2`, ...) hold findings and recorded decisions; add or remove them from the pane.

**Git tracking**
- Worktrees, commits and PRs from Claude's `git` and `gh` calls are added under the current task.
- Open PRs are polled every minute for CI and review; a merge or close closes the item.

**Usage**
- A bar per rate-limit window (session, weekly, per model) with percent used and time to reset.
- Past a threshold (80% by default) Claude asks: reduce usage, halt and resume at reset, or stop.
  The answer carries over to other sessions for the same window.

**Phase and mode**
- Phase: **Plan** (research and propose), **Act** (default), **Review** (verify and report first),
  **Finalize** (close everything out). Each adds its rules to the conversation.
- Mode: **Careful** (default; edits to a repo's main checkout are refused, work lands through a
  worktree and PR) or **Prototype** (edit main directly; `git push` is refused).
- `/work-mode` shows both; `/work-mode <name>` sets one. Finalize and Delete buttons sit beside the
  pickers.

**Persistence**
- The pane is saved per session and restored on resume, when Claude is handed the outline and notes.
  The 200 most recent conversations are kept.

## License

GPL-3.0-or-later; see [LICENSE](LICENSE).
