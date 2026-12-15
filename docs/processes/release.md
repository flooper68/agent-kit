# Closing a version

A version is closed when the owner says its plan in Brain is done.

1. In a pull request `chore(release): 0.x.y`:
   - raise `version` in `package.json`, `apps/desktop/package.json`,
     `apps/service/package.json` and `apps/storybook/package.json`;
   - in `CHANGELOG.md`, move the lines under `## [Unreleased]` to a new
     `## [0.x.y] - YYYY-MM-DD`, leave `## [Unreleased]` empty above it, and
     update the links at the bottom.
2. Merge it as [git.md](git.md#merging) says.
3. Tag the squash commit and make the release from its section:

   ```
   git fetch origin main
   git tag -a v0.x.y <squash commit> -m "Agent Kit 0.x.y"
   git push origin v0.x.y
   gh release create v0.x.y --title "Agent Kit 0.x.y" --notes-file <the section, saved to a temporary file>
   ```

4. Delete the temporary file. Updating the installed apps and services is a
   separate step, only on the owner's word.
