# Agent Kit site

The homepage and media live in `public/`. The [documentation package](../docs/README.md)
builds the guides, search index and Markdown pages. Both ship as one static
site at [agent-kit.flooper.me](https://agent-kit.flooper.me/). The website
does not connect to a running Agent Kit service.

## Build and preview

From the repository root, using Bun 1.3 and Node.js 24, run

```sh
bun install
bun run build:site
python3 -m http.server 4173 --bind 127.0.0.1 --directory apps/site/dist
```

Open the [homepage](http://127.0.0.1:4173/), [guides](http://127.0.0.1:4173/docs/)
and [Markdown index](http://127.0.0.1:4173/llms.txt). Use the combined build
for preview. It includes the shared styles, fonts and media. The Python server
previews files only. Use `bunx wrangler dev --local` from this directory
to check the Worker’s headers and routing.

`assemble.mjs` rebuilds `dist/` from the homepage and the generated docs
and exposes the index at both `/llms.txt` and `/docs/llms.txt`. `verify.mjs`
checks internal links, fragments and the Markdown index after assembly.
The normal workspace build runs the same steps. Never edit `dist/` by hand.

## What to check

- Try keyboard navigation, the phone menu, both themes and reduced motion.
- Search for “permission” with Ctrl K or ⌘ K. Open a result and check
  **Copy page**, **View as Markdown** and the command copy buttons.
- Listen to each walkthrough and preview. Check captions and transcripts,
  and verify that autoplay stays muted until someone requests narration.
  On a browser with an English voice, try **Listen to page** and stop or
  pause it. Page reading uses the browser. The videos carry their own audio.
  Follow the [media notes](media.md) when refreshing the recordings.
- The site requires same-origin scripts and media. Pagefind loads its own
  WebAssembly index. Keep inline executable scripts out of the generated HTML.

## Deploy

Deployment requires the owner’s approval. Run `bun run build:site` at the
root, then from `apps/site` run `bunx wrangler deploy`. Wrangler serves the
assembled directory on the existing `agent-kit-site` Worker. There are no
bindings or server-side code. Merging a pull request does not deploy it.
