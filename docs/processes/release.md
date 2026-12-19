# Closing a version

A version is closed when its planned pull requests are merged, public docs and
site updates are verified, and the release is tagged and published.

1. **Public docs, `README.md` and static site.** Before cutting the release
   pull request, make sure user-visible changes are reflected in `apps/docs/`,
   `README.md`, and `apps/site/`. Verify with `bun run build:site` (Astro
   build, Pagefind search index, and local link/media checks) and
   `bun run check`, and ship as the final pre-release pull request
   (`docs: update public docs, README and site for 0.x.y`), or include it in a
   small patch release pull request.
2. **Release pull request `chore(release): 0.x.y`** (in a clean worktree
   branched from `origin/main`):
   - run `bun run set-version 0.x.y` to raise `version` in the root
     `package.json` and every `apps/*/package.json` and
     `packages/*/package.json`;
   - in `CHANGELOG.md`, move the lines under `## [Unreleased]` to a new
     `## [0.x.y] - YYYY-MM-DD`, keep top-level bullets crisp and user-facing
     (Settings → **What's new** parses `CHANGELOG.md` directly), leave
     `## [Unreleased]` empty above it, and update the comparison links at the
     bottom;
   - run `bun run check` and `bun run build:site`, plus an independent
     pre-merge review pass ([review.md](review.md)).
3. **Merge** it as [git.md](git.md#merging) says, and remove the worktree and
   branch.
4. **Tag the squash commit and create the GitHub release** from its changelog
   section:

   ```
   git fetch origin main
   git tag -a v0.x.y <squash commit> -m "Agent Kit 0.x.y"
   git push origin v0.x.y
   gh release create v0.x.y --title "Agent Kit 0.x.y" --notes-file <the section, saved to a temporary file>
   ```

5. **Clean up and record.** Delete the temporary notes file. Publish a dated
   release note in Brain (`notes/YYYY-MM-DD-release-0-x-y.md`) with the pull
   request table, summary, and dark/light `pr-media` screenshots, and update
   Brain's current state, feature scope, plan, and journal.
6. **Stop and report.** Updating installed apps and services across machines
   and deploying the static site are separate steps, run only on the owner's
   word (see Brain's `processes/release.md` for machine rollout steps).
