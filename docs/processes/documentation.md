# Documentation

Choose one home for each fact and link to it from the [index](../README.md). Start each document with the task it helps a reader complete.

| Content                                           | Home                                                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Agent discovery                                   | [AGENTS.md](../../AGENTS.md) routes to indexes. [CLAUDE.md](../../CLAUDE.md) imports that entry point. |
| Commands, setup and local details                 | README beside the code. Cross-package walkthroughs go in `docs/guides/` when needed.                   |
| Runtime contracts and test expectations           | [Architecture](../architecture/overview.md)                                                            |
| Repeatable work and agent procedures              | `docs/processes/` and short [skills](agent-skills.md) linking to the process                           |
| Reasons for lasting decisions                     | [ADRs](adrs.md)                                                                                        |
| User-visible changes                              | [Changelog](../../CHANGELOG.md) under Unreleased until shipped                                         |
| Work in progress, next steps and release receipts | [Brain](brain.md)                                                                                      |

## Audit a change

Search both old and new names in Markdown, skills, PR templates, scripts, manifests, routes and Wrangler configs. Check command working directories and the deployed runtime. Update relevant hits, add a trigger to the index and fix incoming links when moving a page. Use repository-relative links. Keep dated audits explicit about their scope. Remove obsolete instructions once their replacements are versioned.

Run `bun run check:docs`. Follow changed links and try each command in its intended environment. The check covers relative files in the process and agent documentation and catalogue entries. Review anchors, external links and the truth of claims separately. Record the search and results in the PR.

Group changelog entries by Added, Changed, Deprecated, Removed, Fixed or Security. Describe the outcome and any migration action. On release move shipped entries under the actual version or release identifier and date. Leave remaining work under Unreleased.
