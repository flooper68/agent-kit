---

name: pr-pictures
description: Uploads before and after pictures for a pull request to the separate branch pr-evidence and prints their addresses for the description. Use when a pull request changes something visible and you attach pictures from a terminal.
---

Use invented or seed data only, and look at every picture before you upload it: no real people, customers, addresses, machine names or tokens. What to capture is in the process page of the repository, `docs/processes/pictures.md` or `docs/process.md`.

```bash
.claude/skills/pr-pictures/push.sh <pull request number> <picture or recording>...
```

The pictures go to the branch `pr-evidence` under `pr-<number>/`, through a temporary index, so your files and your branch stay as they are. Give every file its own name, such as `home-before.png` and `home-after.png`. A picture may be at most 300 KB, a recording (`mp4`, `webm`, `mov`, `gif`) at most 10 MB. The script prints one address per file for the description; link a recording, and show pictures in the table:

```markdown
| State | Before         | After         |
| ----- | -------------- | ------------- |
| Light | ![before](url) | ![after](url) |
```
