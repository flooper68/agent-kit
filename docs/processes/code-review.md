# Code review

Who reviews a change, which findings count and how each one is settled. It applies to self-review, the independent [reviewer](../../.claude/agents/reviewer.md) and people. Use when you review a diff, answer a review, or decide whether a change needs an independent reviewer. Shared page: change it in the [Cloudflare Starter](https://github.com/flooper68/cloudflare-starter/blob/main/docs/processes/code-review.md) first.

The questions to ask of a diff in this repository, and the rules its checks already cover, are in [review-checklists.md](review-checklists.md).

## Risk tiers

| Tier  | Applies to                                                                                                                                                                                                                                                         | Review                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Small | A local change that touches none of the risky areas                                                                                                                                                                                                                | Self-review with all checklists                                                              |
| Risky | Sign-in and access, stored data and migrations, money and limits, new resources or permissions, public routes and agent tools, checks and deployment, `AGENTS.md` and the process pages, a change across several features, and anything the author is unsure about | An independent reviewer, then self-review. The author challenges, then settles, each finding |

[project.md](project.md) may add risky areas, or ask for an independent review of every change. It never removes one.

## The independent review

1. The author finishes first: checks, tests, pictures, docs and changelog. A pull request that misses one of these goes back without a review.
2. The reviewer is a fresh agent or a person who has not seen the work. It gets the task contract (the plan with the owner's answers) and the diff, not the conversation. It changes nothing.
3. A large risky change may get two or three reviewers at once, each with one subject: access and security, data and concurrency, or screens and tests.
4. One round. After that, only the fixes are checked again. A second full review follows only when a fix changes the approved design or touches more than about 100 lines of risky code.

## Which findings count

A finding counts only when all of these hold:

1. **The diff caused it.** Older problems go into a separate note.
2. **It breaks something stated:** a requirement in the task contract, an API or data contract, a principle of the architecture, or a checklist item.
3. **It is concrete:** `file:line`, and an input that leads to a wrong result, a failing command, or the exact rule broken.
4. **It has a proportional fix,** smaller than the problem.

Style preferences, "another design would also work", needs nobody has yet, and anything a green check already covers do not count.

## Challenge each finding

Before a finding is fixed or reported, try to disprove it. Read the code around it and run the input. Is it real, does it come from this diff, is it handled elsewhere, is this the smallest fix? A failing test or a reproduction beats an argument. Then give it one verdict:

- **confirmed:** settle it as the table below says;
- **refuted:** keep it in the record, with the reason;
- **unresolved:** a Critical or High one is investigated before the merge; a lower one is listed as unresolved.

## Severities

| Severity | Meaning                                                                                                                                                             | What happens                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Critical | A security hole, lost data, a broken deployment, the product is down                                                                                                | Fixed and checked again before the merge           |
| High     | Wrong behaviour for users or agents, a missing test that the change needs, a broken contract, no evidence for a visible change, a setup step that is not documented | Fixed and checked again before the merge           |
| Medium   | A real defect with limited reach, such as an edge case or a poor error message                                                                                      | Fixed, or the owner accepts it with a reason       |
| Low      | Minor, with no effect on users                                                                                                                                      | Fixed, or listed for the owner in the pull request |

A fix that would change the agreed scope is not made. It goes to the owner as a **scope conflict**, with options and a recommendation.

## The record

- **In the pull request:** every finding with its severity, `file:line`, and how it was settled (fixed, refuted with the reason, accepted by the owner, scope conflict).
- **As a comment after an independent review:** what was read, and the result.

  ```markdown
  Independent review: passed

  Reviewed commit <full sha> against <the plan>. Findings: <none, or how many and how they were settled>. Not checked: <what, and why>.
  ```

  Write "changes needed" instead of "passed" while a finding is open. Commits added after the reviewed one are checked again and named in a new comment.

## Learning loop

When the owner makes a general point in a review, the author proposes it as a checklist item or an automated rule. The owner decides which are added.
