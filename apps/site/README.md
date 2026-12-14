# Site

The public landing page at `agent-kit.flooper.me`. Plain HTML and CSS in
`public/`, served by a Cloudflare Worker with static assets only. There is no
build step.

## Preview

```sh
python3 -m http.server 4173 --directory apps/site/public
```

## Deploy

Deploying is an owner decision. From this folder:

```sh
bunx wrangler deploy
```

The Worker is named `agent-kit-site` and takes the custom domain
`agent-kit.flooper.me`.
