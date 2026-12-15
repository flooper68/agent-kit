---
name: pr-pictures
description: Put before and after pictures of an Agent Kit pull request on the pr-media branch and get their addresses for the template's Pictures table. Use when a pull request changes something a person can see and no browser is at hand.
---

Read `docs/processes/pictures.md` first: invented data only, and look at every
picture before it goes up.

```
.claude/skills/pr-pictures/push.sh <pull request number> <picture>...
```

It adds the pictures under `pr-<number>/` on the orphan branch `pr-media`
without touching your working tree or branch, refuses a file of 300 KB or more,
and prints one address per picture. Put them into the Pictures table, one row
per state and theme:

```
| Folded | ![before, light](<address>) | ![after, light](<address>) |
```
