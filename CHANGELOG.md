# Changelog

## [Unreleased]

### Mac implementation and Cloudflare review

- Start a [bounded implementation workflow](docs/guides/mac-cloud-review.md) from the console, CLI or MCP. Each round creates an independent cloud review of the pushed commit and wakes the Mac for fixes or final verification. Apply migration 0023 and sign in to a dedicated local profile.
- Resume ordinary Claude sessions with per-thread Cloudflare workspace checkpoints.

### Changed

- Simplify the landing page and Overview. The console uses TanStack Router, compact screens and shared selects. Thread drafts and split layouts survive navigation.
- Apply migration 0022 before shipping the console. Triggers support schedules and signed webhooks. Existing schedules retain delivery keys. Prior incident, pipeline and GitHub rules become historical records.
- Retire Missions, the Cases UI and configurable token and concurrency limits. Keep usage reporting, policy history, per-controller capacity, provider permissions and local approvals. Development fixtures remain available from the terminal.

### Fixed

- Handle a single Claude subscription token wrapped across terminal lines on private compute. API keys and GitHub bindings keep their existing behavior.

- Claude setup flags malformed values before launch. Cloud failures distinguish denied access, rejected credentials and missing sign-in without storing upstream error text.

### Added

- Configure [provider accounts](platform/compute/README.md#connect-your-claude-subscription) separately from environment credentials. The first-run screen, CLI and MCP guide setup. Cloud messages start on send for the owner and newly authorized OAuth clients. API keys have selectable permissions. Follow the [coordinated upgrade](docs/processes/release.md#upgrade-from-release-21) for migration 0021.

- Run the [management CLI](platform/cli/README.md) with browser OAuth or expiring Agent Kit keys from Settings → Connections. It shares the MCP action catalogue and uses a JSON endpoint. Apply migration 0020 before deploying web.

- Choose a Claude account per cloud thread. [Credentials](platform/compute/README.md#connect-your-claude-subscription) manages private Claude and GitHub bindings, expiration reminders and bulk rotation or removal through Settings and MCP. Apply migration 0019 and explicitly link existing bindings before use.
- Open a repository-free Chat and ask an agent to [prepare a Cloudflare workspace](platform/compute/README.md#start-with-chat). A verified checkout creates a reusable revision and a Start thread action. Apply migration 0018 and deploy the web entrypoint before compute.
- Record captioned [walkthrough videos](docs/guides/how-to-record-walkthrough-videos.md) with an isolated owner simulator, camera movements, soundtrack and export checks.
- Configure a read-only Cloudflare review thread with a GitHub ref, Claude subscription profile, model and effort. Apply D1 migration 0017 and follow the [compute guide](platform/compute/README.md) before use.
- Use the [contributor index](docs/README.md) for agent briefs, Brain handoffs, verification and code review.

### Changed

- OAuth clients now receive environment tools and credential reference management automatically. Existing clients can refresh their tool lists. Model approval is still separate.
- The platform deployment scripts check for a clean checkout at the recorded upstream main revision before deploying. See the [release process](docs/processes/release.md).
