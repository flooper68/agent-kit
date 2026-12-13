# 0002. Grant environment setup to Chat for one approved turn

- Status — Proposed
- Date — 2026-12-13

## Context

An owner needs to ask an agent to prepare a repository before any repository-specific environment exists. External MCP clients already have access to threads, and a repository being reviewed may contain untrusted instructions.

## Decision

Use repository-free Chat as the default. Attach environment tools to approved direct Chat turns. Bind requests to the turn through a private Worker entrypoint or a signed controller. Include environment access in ordinary OAuth consent as described in [0003](0003-credential-bindings.md). Keep the model approval path outside MCP.

Run checkout and setup in a disposable guest. Save the tested SHA, configuration and receipt only if the caller still has authority. Install named Debian packages from the image's configured sources before checkout. Run optional Bash as an unprivileged user without subscription credentials. Use the reviewed deployment process to publish Dockerfile images. Expose a link that opens a new thread with the saved revision.

## Consequences

The owner can bootstrap without configuring a repository first. Each guest repeats setup, so optional packages cost time and versions may vary. Preinstall stable toolchains in a named image. Tests establish workspace readiness and credential presence only. Subscription eligibility still requires a separately approved model turn.

## Alternatives considered

Giving repository agents permanent management access would expose the owner’s setup operations to repository content. Giving chat agents deployment credentials to build arbitrary Dockerfiles would couple setup to production releases. Requiring a separate form for every tool would prevent a general text-driven workflow.
