# Agent Kit documentation

Run `bun run build:site` at the repository root and follow the
[site preview instructions](../site/README.md). This private workspace
package generates static files under `dist/`. The site build mounts them
at `/docs/` and provides the shared fonts, theme and media.

## Add a page

Create one MDX file in `src/content/docs`. The filename determines the
URL. For instance, `threads/switch.mdx` becomes `/docs/threads/switch/`.
Only the root page uses the special name `index.mdx`.

```yaml
---
title: Switch providers
description: Give the next turn to a different program.
group: Threads
order: 1
parent: threads
---
```

Use a group from [navigation.ts](src/navigation.ts). Order is relative to
siblings. A parent is optional and must be in the same group. The layout
adds the title and description. Start sections at heading level two. Link
to other pages with root-relative paths including `/docs/` and the final
slash.

Use `Steps` around an ordered list, `Cards` around a list of linked pages,
`Callout` for notes and `Tabs` with labelled `Tab` children for alternatives.
Give each tab a unique lowercase `id` so search can link directly to the panel.
Use these as blocks with blank lines around their Markdown contents.
Add a text equivalent in [markdown.ts](src/markdown.ts) when adding any
new component. The build rejects unrecognized components.

## Verify

Run `bun run --cwd apps/docs test` and `bun run --cwd apps/docs typecheck`.
After building, check the page, its `.md` counterpart, the entry in
`/llms.txt` and a search for a distinctive phrase. Pagefind indexes the
generated articles. Search is only available after the static build.
