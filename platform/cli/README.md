# Agent Kit CLI

Use Node 24. From the repository root, run `bun run ak --help` or `node platform/cli/ak.mjs --help`. To install the `ak` command from this checkout, run `npm install --global ./platform/cli`. There are no runtime dependencies. The [foreground controller](../controller/README.md) handles device pairing and local approvals separately.

## Choose a login

- **Interactive** — Run `ak login`. Check the client name and loopback address, sign in as the owner and approve in the browser. Use `ak login --no-browser` to open the link manually on the same computer. The CLI saves a short-lived access token under `~/.agent-kit/cli/` in an origin-specific file with mode 0600 on Unix. Run `ak status` to check access and `ak login` again after expiry. There is no background refresh. Signing out of the approving browser ends access. Run `ak logout` to disconnect an active grant and clear the local token. Remove older grants in Connections.
- **Automation** — Open [Settings → Connections → CLI & MCP](https://agent-kit.flooper.me/connections). Give the key a unique name and a lifetime of 1–90 days. Copy it once to a secret manager and inject it as `AK_API_KEY` in the job environment. That variable takes precedence over your local login. Run `ak status` to check it. Keys survive browser sign-out. To rotate, create and test a replacement, update jobs, then revoke the old key in Connections. Keys are marked as expiring in the last seven days.

Use only an Agent Kit key. Keep provider tokens and API keys out of arguments, prompts, setup scripts and source. New OAuth grants act as the owner. Reconnect older grants once before using cloud messaging. API keys have selectable permissions. `read` covers conversations, roles and environment inventory. `threads` covers sending, thread creation and role drafts. `setup` covers checkout and publication. `credentials` covers provider and binding management. Cloud sends need both `threads` and `runs`. Existing keys retain all permissions except `runs`. Give access only to trusted clients.

The default origin is `https://agent-kit.flooper.me`. For a separate deployment, set `AK_URL` to its trusted HTTPS origin without a trailing slash. Local tests use `http://127.0.0.1:8896` and disposable credentials. An API key goes to the selected origin. Do not let untrusted projects set this variable.

## Set up a provider

Run `ak setup status` for the first-run check. Follow the [provider guide](../compute/README.md#connect-your-claude-subscription) to provision the value on Cloudflare. Then use only the binding name and the real UTC expiry.

```sh
ak credentials bindings
ak providers link '{"alias":"default","slot":"AK_OWNER_CLAUDE_BLUE","expiresAt":"2027-01-01T00:00:00Z"}'
ak providers list
ak setup status
```

A subscription uses an `AK_OWNER_CLAUDE_` binding. An `AK_OWNER_ANTHROPIC_` binding uses API billing. Agent Kit keys only authenticate management commands. Provider accounts can be selected in Chat and across revisions.

## Start a cloud review

```sh
ak tools
ak credentials list
ak help create_environment
ak environments create '{"name":"Agent Kit","repository":"flooper68/agent-kit","setup":"node -v && pnpm -v && ffmpeg -version"}'
```

Check the returned commit and runtime. Public setup needs no provider. For a private repository, create with `privateRepo: true`, then link a GitHub credential using the returned revision ID before testing. For example, `ak credentials manage '{"change":{"action":"link","provider":"github","environment":"ENVIRONMENT_UUID","alias":"default","slot":"AK_OWNER_GITHUB_READ","expiresAt":"2027-01-01T00:00:00Z"}}'`. See the [compute guide](../compute/README.md) for private repositories, named subscriptions and supported setup commands.

```sh
ak environments test '{"environment":"ENVIRONMENT_UUID"}'
ak threads start '{"environment":"ENVIRONMENT_UUID","title":"Review this checkout"}'
ak threads send '{"thread":"THREAD_UUID","message":"Review the codebase."}'
ak threads read '{"thread":"THREAD_UUID"}'
```

Replace the example IDs with the returned IDs. Sending starts the model turn automatically. Omit `environment` to start plain Chat. Messages from the CLI keep their client identity and cannot acquire owner-only Chat tools.

## Implementation workflows

Use [the workflow guide](../../docs/guides/mac-cloud-review.md) for trusted workspace registration and the `ak workflows` commands. New OAuth consent discloses local execution. The `workflows` permission explicitly permits API-key launches including model spend, checks and draft PR creation.

## Command reference

| Command                                                          | Action                                                               |
| ---------------------------------------------------------------- | -------------------------------------------------------------------- |
| `setup status`, `providers list`, `providers link`               | `get_setup`, `list_providers`, `manage_credentials`                  |
| `threads list`, `threads read`, `threads send`                   | `list_threads`, `read_thread`, `send_message`                        |
| `threads start`, `threads role`, `threads delegate`              | `start_environment_thread`, `start_thread`, `request_child`          |
| `roles list`, `roles draft`                                      | `list_roles`, `draft_role`                                           |
| `environments list`, `environments create`, `environments test`  | `list_environments`, `create_environment`, `test_environment`        |
| `credentials list`, `credentials bindings`, `credentials manage` | `list_credentials`, `list_credential_bindings`, `manage_credentials` |

`ak help ACTION` prints the live JSON schema. `ak call ACTION` also supports newly registered actions. Pass one JSON object or use `-` to read it from stdin. For example, `ak call create_environment - < environment.json`. Send and delegate generate a request UUID if omitted. Supply the same explicit `request` UUID for retries. Successful responses use JSON on stdout. Errors use stderr and a nonzero exit code.

Commands use the JSON endpoint `POST /api/cli`. Browser login shares the existing OAuth resource and permissions with MCP. No MCP client, JSON-RPC session or provider SDK is needed. See the [release guide](../../docs/processes/release.md) for migration and deployment order.
