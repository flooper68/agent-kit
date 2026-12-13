# Changelog

## [Unreleased]

### Added

- Record captioned [walkthrough videos](docs/guides/how-to-record-walkthrough-videos.md) with an isolated owner simulator, camera movements, soundtrack and export checks.
- Configure a read-only Cloudflare review thread with a GitHub ref, Claude subscription profile, model and effort. Apply D1 migration 0017 and follow the [compute guide](platform/compute/README.md) before use.
- Use the [contributor index](docs/README.md) for agent briefs, Brain handoffs, verification and code review.

### Changed

- The platform deployment scripts check for a clean checkout at the recorded upstream main revision before deploying. See the [release process](docs/processes/release.md).
