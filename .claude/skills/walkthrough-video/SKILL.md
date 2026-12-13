---
name: walkthrough-video
description: Create a captioned film of a real product journey with Playwright, camera moves, a pointer, section cards, music and optional narration. Use for feature demos, release walkthroughs and PR evidence.
---

# Walkthrough video

Use the film tools under `apps/web/media/film/` to make a checked MP4. See the [Agent Kit guide](../../../docs/guides/how-to-record-walkthrough-videos.md) for running an isolated owner session. A film does not publish itself.

## Script and prepare

Save a table in `apps/web/tmp/film/script.md` before recording. Plan the title, promise and closing line. For each section specify one outcome and two to five shots. For each shot list a visible action, a caption under 71 characters, the resulting state, optional spoken line and framing. Aim for under three minutes. Use the actual control labels and keep the story understandable with sound off.

Use the local simulator with fictional data, a consistent workspace and plausible names. Keep credentials, personal details and real accounts out of the picture. Sign in or seed before capture. Start the isolated local server from the guide first. The recorder targets 127.0.0.1 on FILM_PORT (default 8896). Keep the synthetic owner and simulated provider separate from production and identify simulations on screen. Use Playwright Chromium or set FILM_BROWSER=chrome. Keep ffmpeg and ffprobe on PATH.

## Write the take

Put per-film scripts in `apps/web/tmp/film/<name>.film.ts`. This folder is ignored. Adapt this example to the feature.

```ts
import { test } from '@playwright/test';
import { startFilm } from '../../media/film';
import { signInForFilm } from '../../media/film/sign-in';

test('Review settings', async ({}, info) => {
  const film = await startFilm(info, {
    title: 'Configure a review',
    info: 'Choose the source for a read-only review.',
    closing: 'Save the revision when ready.',
    setup: signInForFilm,
    url: '/environments',
    ready: (page) => page.getByRole('link', { name: 'Cloudflare review' }),
  });
  const { page } = film;
  film.section('Environment', 'Select the repository and ref.');
  const repo = page.getByLabel('GitHub repository');
  await film.shot({
    caption: 'Open the Cloudflare review settings',
    action: () =>
      film.click(page.getByRole('link', { name: 'Cloudflare review' })),
    ready: repo,
  });
  await film.shot({
    caption: 'Check the GitHub owner and repository',
    action: () => film.hover(repo),
    ready: repo,
    zoom: repo,
  });
  await film.finish();
});
```

- The recorder owns its browser. Build locators from `film.page`. Use `film.click`, `hover`, `type`, `press`, `scroll`, `drag` and `select` for every on-camera gesture. Use `film.open` for navigation and `film.popup` with `closePopup` for another tab. Use `film.show` with an absolute file path or trusted HTML for a still. Hide the pointer on stills.
- End on the state the caption claims. Wait for a meaningful locator. Use `then` to show another step after readiness and `film.cut` for long transitions. Leave `idle` enabled except for a shot specifically about loading. Use `pace.hold` for a transient state and `minSeconds` for reading time.
- Zoom in on small controls a few times per film. Keep the whole target in view. Use `zoom: "same"` between related shots, or `film.zoom` after an action settles. The default viewport is 1280 × 720, with 3× capture. Set `page`, `colorScheme`, `now` or `look` in the take for alternatives. See `film-settings.ts` for stage colors, camera, label, SVG wordmark, timing, captions and sound.

## Rehearse, record and render

From the repository root, run the following separately. Playwright clears the corresponding output directory on each run. Keep a wanted recording outside it before starting a new take.

```bash
bun run film:rehearse
bun run film:record
find apps/web/tmp/film-takes -name film.json
bun run film:render "<path-to-film.json>" --out apps/web/tmp/release.mp4 --stills apps/web/tmp/stills
```

Rehearsal omits recording pauses. Inspect screenshots at each state and correct framing before recording. The record run writes `take.mp4` and `film.json` per spec. Pass multiple JSON files in section order for multiple takes. The first provides the opening and closing. The renderer makes an original instrumental soundtrack. Use `--music <file>` for another licensed track, `--no-music` for silence, or `--settings <file.json>` for look overrides.

For narration supply `say` for the opening, each section, each shot and `closingSay` for the end. Use one consistent voice. Match the IDs in the check report, with one trimmed 48 kHz mono WAV per sentence in `--narration <folder>`. Use only an approved voice service and budget. Keep a caption-led cut when voice is unavailable.

## Check and deliver

A final render must pass. Draft mode skips checks. Read the check JSON for timing, flicker, narration and loudness findings. Review the sheet and full-size shots for clipping, stale frames, pointer alignment, visible data and captions matching the action. Fix and rerender when necessary. Hand over the checked 1920 × 1080, 30 fps MP4 with its chapter Markdown. Mention the audio choice. Stop temporary servers and keep individual takes, data and generated films out of the code branch.
