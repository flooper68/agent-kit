# Pictures in pull requests

How a visible change is shown. Use when a change can be seen in an app, a site, the docs or a component library. Shared page: change it in the [Cloudflare Starter](https://github.com/flooper68/cloudflare-starter/blob/main/docs/processes/pictures.md) first.

## What to capture

- Each changed screen and state (empty, loading, error, filled), in light and dark when the app has both, and at desktop and phone width where the layout differs.
- Before and after for a change to something that exists; only after for something new.
- For a flow of several steps, pictures of each step. A short recording when still pictures cannot show it.
- Again after a merge of `main` that changed the same screens.

Take them from the running app, not only from a component story.

## Invented data only

Pictures show seed data, fixtures or invented examples. Never real people, customers, organizations, addresses, machine names, tokens or production content, also in a private repository. **Look at every picture before you upload it**, for real data and for layout mistakes.

## Uploading

Pictures never go into a code branch.

- **In a browser:** drag the files into the description on GitHub.
- **From a terminal or an agent:** the `pr-pictures` skill puts them on the separate branch `pr-evidence` under `pr-<number>/` and prints their addresses:

  ```bash
  .claude/skills/pr-pictures/push.sh <pull request number> <picture or recording>...
  ```

A picture may be at most 300 KB, a recording at most 10 MB. Files of one pull request need different names, such as `home-before.png` and `home-after.png`. The branch shares no history with the code; when it grows too large, delete the folders of old pull requests from it. In a private repository the pictures show only to people who can open it.
