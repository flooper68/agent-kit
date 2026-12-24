# Documentation

Where each kind of knowledge lives and how docs are kept true. Use when you write, move or delete a doc, or decide where a fact belongs. Shared page: change it in the [Cloudflare Starter](https://github.com/flooper68/cloudflare-starter/blob/main/docs/processes/documentation.md) first.

## Kinds of docs

[project.md](project.md) names the folders of this repository.

| Kind         | Test: it belongs here if…                                                     |
| ------------ | ----------------------------------------------------------------------------- |
| Agent guide  | `AGENTS.md`: a rule that applies to every task, or a link to an index         |
| Guide        | it tells someone how to set up or do something, and is read while doing it    |
| Architecture | it is a contract or principle that would survive a rewrite of the code        |
| Process      | it describes how we work: plan, review, document, release                     |
| Decision     | it records why a choice was made, and what was rejected                       |
| README       | it is a fact that goes out of date when that folder changes, next to the code |
| Changelog    | it is a change a user notices, listed under its release                       |
| Skill        | it is a short task procedure an agent runs, pointing at the guide             |
| Plan         | it says what will be built and why. It does not describe the built system     |

What is built and how to work on it is in the repository. What will be built, and why, is where [project.md](project.md) says plans live.

## Rules

- **One home per fact.** Write it once, where its kind says, and link to it from elsewhere.
- **The agent guide is short.** `AGENTS.md` holds what the repository is, the few rules that always apply, and links. `CLAUDE.md` is only a link to it, so every agent reads the same text.
- **An index says when to read each page.** Each entry has a "Use when …", so a reader finds the page from the task.
- **Current state, not history.** Docs describe what holds now. History is in git, decision records and the changelog.
- **Delete what no longer holds,** together with the links to it.
- **Docs ship with the change** that makes them wrong.
- **Each page starts with its purpose,** in one paragraph.
- **Plain and specific.** Real paths, commands and names, tables for comparisons, no sales language.
- **Relative links** between files of the repository, and no paths of one machine.
