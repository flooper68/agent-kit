# Public walkthroughs

Use an isolated development window. The public examples feature an overnight rail
guide made by three agents and a file import checked on two machines.
The services are called `atlas` and `kiln`. Their activity, provider replies,
limits and cost estimates are simulated. No live accounts are needed.

## Capture

1. Build the renderer with `bun run --cwd apps/desktop build`. Use the
   [Playwright harness](../desktop/e2e/harness.ts) as in the
   [two-machine tests](../desktop/e2e/machines.spec.ts). Start two
   `Harness` instances with `all`, each with its own directories and
   loopback port. Use `workDays` and `PRICES` from
   [invented.ts](../desktop/e2e/invented.ts) for the charts.
2. For the Projects walkthrough, use the [project fixtures](../desktop/e2e/projects.spec.ts).
   Create the Night Routes brief, give each agent a role and summary and
   start two topics for the researcher. Keep one working while queuing a third.
   Open one window and connect the other service with `addMachine`
   before recording. Use a disposable checkout of the scripted provider
   for the example replies. Leave the app and installed services unchanged.
3. Rehearse the actions in the transcripts below. Wait for a visible
   result after each input. For instance, wait for the full daily breakdown
   after the history reader finishes. Use the exact labels in the window.
4. Record the Electron renderer at 1280 × 720 CSS pixels and double density.
   The recorder and renderer used for this set are based on the earlier
   Agent Kit film tools at `79108c7^:apps/web/media/film`. The recorder
   uses the page returned by `Harness.openApp()` and its browser context
   in place of launching a new page. Keep all takes, scripts, checks and
   contact sheets outside the public directory.
5. Every published video, including each short preview, has an English
   voiceover. Use the same ElevenLabs Jamie voice across each walkthrough.
   Write a sentence for each shot and align it with the visible action. Keep
   the instrumental score below the voice in full films. Use speech alone
   on short clips. Render full films at
   1920 × 1080 and 30 fps. Check the title, captions, pointer, framing,
   loudness and frame consistency. Read every shot at full resolution.
   Reject any real path, host, user, code, credential or account data.
   Use only captures made for publication.

## Deliverables

| Subject           | Shot list and transcript                  | Main screens                                         |
| ----------------- | ----------------------------------------- | ---------------------------------------------------- |
| Projects          | [projects.txt](public/media/projects.txt) | Night Routes, the editor, researcher and topic queue |
| Your own setup    | [setup.txt](public/media/setup.txt)       | Model picker, Machines, Overview, Usage              |
| Across machines   | [handoff.txt](public/media/handoff.txt)   | Parent, remote child, question, report               |
| Your first thread | [start.txt](public/media/start.txt)       | Permissions, first turn, provider change, search     |

Keep a matching WebVTT track, accessible transcript and MP4 for each
film. Use H.264 with 4:2:0 colour and a front-loaded MP4 index for web
playback. Keep autoplay muted. Selecting **Play with narration** starts
the preview from the beginning with captions and plays it once. Include
a static alternative for reduced motion. The stills are WebP captures of the same
scenario in light and dark themes. The social preview is 1200 × 630.

Use a matching base filename for the MP4, WebVTT and text transcript.
In the transcript, put each spoken line on its own line after its
minute and second, for example `00:05  Start with the model.`. The build
checks for an audio track and matching timed text. An audio track alone
can contain music or silence, so listen to the finished delivery and
check the cue timing before publishing. The build never calls a voice
service or runs an agent.
