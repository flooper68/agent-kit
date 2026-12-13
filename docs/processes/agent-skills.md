# Agent catalogue

Use the task-specific files below for repository work. Claude Code can discover the files in `.claude/`. Other agents can read them through this index. These procedures are separate from Agent Kit's runtime skills and do not grant any external permissions.

| Procedure                                                            | Use when                                                                                |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [Add a feature](../../.claude/skills/add-feature/SKILL.md)           | Following a product change from the React console through the Worker and execution path |
| [Brain handoff](../../.claude/skills/brain-handoff/SKILL.md)         | Starting a brief, reconciling local evidence or preparing the next session              |
| [Release](../../.claude/skills/release/SKILL.md)                     | Checking source provenance or performing an authorized Cloudflare release               |
| [Walkthrough video](../../.claude/skills/walkthrough-video/SKILL.md) | Rehearsing, recording and verifying an isolated captioned product demo                  |
| [Reviewer](../../.claude/agents/reviewer.md)                         | Reviewing a scoped change independently with the brief and diff                         |

Keep one procedure per folder with a precise description, a link to the canonical process and clear stopping conditions. Update this table when adding, moving or removing a skill or agent. Run `bun run check:docs` and try a representative task without publishing, deploying or spending model credits.
