# Record a walkthrough

Use the [walkthrough-video skill](../../.claude/skills/walkthrough-video/SKILL.md) and [recorder](../../apps/web/media/film/) for captioned product demos. The recorder and renderer are adapted from Cloudflare Starter revision `9e944ff9` under the [starter license](../../platform/LICENSE.starter). This version uses the Agent Kit console, Geist fonts and a fictional owner.

## Prepare locally

Install both workspaces as described in [testing](../architecture/testing.md). Use Node 24, Bun 1.3, FFmpeg with libx264 and ffprobe. Use the project's Playwright Chromium build or set `FILM_BROWSER=chrome` in the recording and rendering terminal to use installed Chrome.

Run from the root in the first terminal.

```sh
bun run --cwd platform build
bun run film:serve
```

Wait for the local server on `http://127.0.0.1:8896`. Set `FILM_PORT` in both terminals to use a different local port. The simulator copies the built app to a fresh ignored directory, creates an independent signing key, applies local migrations and seeds a fictional owner. It binds a local queue, simulated mail and [fixture compute](../../apps/web/media/film/fixture.mjs). No live sign-in, GitHub access or subscription is needed.

The fixture returns a fixed sample checkout and Opus review. Label these parts as simulated. For a different workflow change the fixture and assertions together. Never use these results as production evidence. Use `signInForFilm` only with this simulator so the local login finishes before screen capture.

## Rehearse and record

Create `apps/web/tmp/film/script.md` and a `*.film.ts` take using the example in the skill. In a second terminal run the following.

```sh
bun run film:test
bun run film:rehearse
```

Inspect the PNGs under `apps/web/tmp/film-rehearsal/`. Restart the simulator with Ctrl+C and `bun run film:serve` for clean data before another take. Then run the recording and locate its manifest.

```sh
bun run film:record
find apps/web/tmp/film-takes -name film.json
```

Use the printed path for the first argument below. Do not start another recording until you have saved any take you need. Playwright replaces that pass's output directory.

```sh
bun run film:render <path-to-film.json> --out tmp/walkthrough.mp4 --stills tmp/stills
```

## Deliver

Check the sheet, full-size stills and `.check.json` report. The final output should be a 1920 × 1080, 30 fps MP4 with legible captions, matched pointer and picture, a clear simulation disclosure, and no identifying details. Include the generated chapter Markdown. The default score is instrumental. See the skill for narration and sound options.

Stop the simulator. Keep the local state, simulated mail, takes and final film in ignored storage. The tools do not publish or attach any file.
