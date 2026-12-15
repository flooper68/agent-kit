# The review pass

Read this before a merge.

## 1. Check your own work

`bun run check`, the tests that fit ([develop.md](develop.md)), a look at it,
the pictures ([pictures.md](pictures.md)), the template.

## 2. One independent review by a fresh agent

An agent that has not seen the work reviews it. In Claude Code it is the
`reviewer` agent in `.claude/agents/reviewer.md`, which holds the questions
below.

- **What it gets:** the pull request number, its "What and why", and these
  questions:
  1. Does it do what the title and the step say?
  2. What breaks, and when: a concrete case.
  3. Protocol and data: does an older app or service still work? Is a database
     change safe on restart?
  4. Privacy: secrets, tokens, real names or data in code, logs, tests or
     pictures?
  5. Are the changed rules tested?
  6. Do the pictures show the change?
- **How it works:** it reads the diff against `main` and may run checks. It
  changes nothing.
- **What it returns:** each finding with a severity, `file:line`, and what goes
  wrong in which case. Nothing more.
  - **Must fix:** a bug a person would hit, data loss, a privacy or security
    problem, a broken older client.
  - **Should fix:** a real problem, but a rare or small one.
  - **Note:** taste, naming, a smaller idea.

## 3. Settle every finding

List each under "Review" in the pull request:

- Must fix: always fixed.
- Should fix: fixed, or a reason is written.
- Notes: free.

A second review only when a fix changed the protocol or the database, or more
than about 100 lines.

## 4. Merge

When the CI checks are green, no Must fix is open and the template is filled.
How: [git.md](git.md#merging). The owner's word is needed first for a title
with `!` and for a database change.
