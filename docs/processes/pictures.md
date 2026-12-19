# Pictures in pull requests

Read this when a change is something a person can see in the app, the site or
the storybook.

## What

- Each changed state, before and after, in light and dark. A new screen has
  only "after". Two to eight pictures are usual.
- A short video only when a flow cannot be shown in pictures. It is optional.

## How

- Take them from the window tests or the storybook, at the same window size
  before and after. The "before" pictures come from `main`, with the same test.
  The window tests write pictures when `SHOTS` names a folder:

  ```
  SHOTS=<folder> bun run --cwd apps/desktop test:e2e e2e/<file>.spec.ts
  ```

- Keep them outside the repository, for example in
  `~/agent-kit-shots/pr-<number>/`. They are not committed to code branches.

## Invented data only

The repository is public. Pictures show machine names like `studio-mac`,
folders like `~/projects/garden`, and threads and agents made up for the test.

Never in a picture: the owner's real threads, machines, folders or user name;
tokens, pairing codes or e-mail addresses. Visually inspect every picture
yourself before uploading it: check for layout overlap, clipping, alignment and
theme contrast in both light and dark modes, and confirm nothing real appears.
A picture that shows something real is not uploaded.

## Into the pull request

1. **A person** drags them into the pull request on GitHub.
2. **An agent with a signed-in browser** puts them into a comment box to get
   GitHub's attachment addresses, reads the addresses, and never sends the
   comment.
3. **An agent with only `git` and `gh`** runs
   `.claude/skills/pr-pictures/push.sh <number> <files>`, which pushes them to the branch `pr-media`
   under `pr-<number>/` and links them as
   `https://github.com/flooper68/agent-kit/raw/pr-media/pr-<number>/<file>.png`.
   - `pr-media` is an orphan branch with no code.
   - Pictures stay under about 300 KB each. Videos do not go there.
   - Every clone downloads this branch, so keep it small.
   - The same `pr-media` URLs can be reused in the Brain release note for the
     version.

The "Pictures" table of the template has one row per state and theme, with one
line saying what changed.
