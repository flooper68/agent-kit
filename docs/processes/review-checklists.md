# Review checklists

What to ask of a diff in this repository. Use together with
[code-review.md](code-review.md), which says who reviews, which findings count
and how they are settled. No test runs in CI, so check that the pull request
says which ones ran.

### 1. Purpose

- [ ] It does what the title and the step say, and nothing else.
- [ ] You can name what breaks, and when: a concrete case, or none.

### 2. Protocol and data

- [ ] An older app or service still works: a new protocol field is optional, or
      the title has `!` and the description says what breaks.
- [ ] A database change is safe when the service restarts in the middle of it.
- [ ] Every action in the app has an MCP tool and an `agent-kit` command that
      use the same service routes.
- [ ] The agent's raw messages stay inside its adapter.

### 3. Privacy and security

- [ ] No secret, token, real name or real data in code, logs, tests, fixtures or
      pictures.
- [ ] Nothing gives an agent more permission than the person chose.

### 4. Tests

- [ ] Each changed rule has a test that fails without the change.
- [ ] A changed mapping has a recorded fixture.

### 5. Documentation

- [ ] The docs that describe what changed are updated, and the public guides and
      the site for a change people see.
- [ ] `CHANGELOG.md` has its line under `Unreleased`, or the pull request says
      why none.

### 6. Pictures

- [ ] They show the change, before and after, light and dark.
- [ ] Errors a person reads say what happened and what to do.
