# Agent Kit

A desktop app, and a service on each machine that runs Claude Code, Codex and
Antigravity threads.

## Always

- The plan, the decisions and the current state live in Brain, project
  `agent-kit`. Before you change anything, read `index.md`,
  `plans/start-here.md` and `knowledge/current-state.md` there. If you cannot
  reach Brain, stop and say so.
- Publish changes to Brain pages directly, and leave a draft only when the owner
  asks for one. Read the current revision first and save with its revision ID.
  Publishing there makes nothing public; a public link still needs the owner's
  yes.
- This repository is public. No private names, machine names, addresses, tokens
  or real data in code, commits, pull requests or pictures.
- Never credit an AI agent: no `Co-Authored-By` line, no "Generated with" line
  and no agent as author, in commits, pull requests, release notes or code. The
  person who asked for the work is the author:
  [git](docs/processes/git.md#authorship).
- Commit, push, open or merge only when your task includes it.
- Work in your own worktree outside the repository folder, and leave the
  machine clean: [git](docs/processes/git.md#branches-and-worktrees).

## Docs

Everything about working in this code is in `docs/`; the index is
[docs/README.md](docs/README.md). When you add, move or change a doc, update
that index in the same change.

## Processes

Read the file in full before you do the task it names.

- [running](docs/running.md): install, run, test, package
- [public docs](apps/docs/README.md): write a guide or change the docs layout
- [site](apps/site/README.md): build or preview the static site and docs
- [walkthroughs](apps/site/media.md): prepare public screenshots or films
- [development](docs/processes/development.md): you change anything; the loop
  and what done means
- [this repository](docs/processes/project.md): you change anything; the checks,
  risky areas, code conventions, real agent turns
- [git](docs/processes/git.md): any commit, branch, pull request or merge
- [pictures](docs/processes/pictures.md): a change someone can see; pictures for
  the pull request
- [review](docs/processes/code-review.md): before a merge; which changes need an
  independent review and which findings count; the questions are in the
  [checklists](docs/processes/review-checklists.md)
- [documentation](docs/processes/documentation.md): you write, move or delete a
  doc
- [release](docs/processes/release.md): closing a version; changelog, tag,
  GitHub release
- [upgrades](docs/processes/upgrades.md): the monthly agent upgrade
- [architecture](docs/architecture.md): a change that crosses the app, the
  service and the protocol
