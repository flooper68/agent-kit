# Dependencies

Use this when adding a dependency or updating the runtime. Identify the owner of the dependency and keep unrelated upgrades separate.

1. Inspect the root and platform manifests and lockfiles. The root owns React and shared packages. The platform owns Astro, Wrangler and Worker types. The [image](../../platform/compute/Dockerfile) separately pins guest tools and the sandbox shim.
2. Check upstream changes and compatibility with Node, Bun, Worker compatibility dates, D1 and the native CLIs where relevant. Explain the need and the effect on bundles, builds or permissions.
3. Update only the affected workspace and inspect the lockfile diff. Run `bun outdated` or `bun audit` from the appropriate workspace when relevant and network access is available. Report unresolved advisories or unavailable checks. Document the reason, owner and removal condition for an override.
4. Verify frozen installs and the [affected paths](../architecture/testing.md). For CLI and image updates check actual executable versions, checkout and receipt parsing. Keep provider tests separately approved. Document new configuration and rollback implications.
