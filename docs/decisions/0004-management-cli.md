# 0004. Share management actions between the CLI and MCP

- Status — Proposed
- Date — 2026-12-13

## Context

Owners want the same actions from a terminal and a connected agent. Interactive sessions can use browser consent. Unattended jobs need independent expiry and revocation.

## Decision

Use one registry of validated actions for MCP and the [CLI](../../platform/cli/README.md). Serve CLI calls over JSON at `/api/cli`. Reuse the owner OAuth resource, PKCE flow and grant checks. Accept expiring Agent Kit keys only on the CLI route. Issue and revoke them in the signed-in owner UI. Store digests and metadata in D1. Recheck key validity when publishing an environment after an asynchronous test.

## Consequences

Each key grants all client actions, including credential link changes and paid setup. It persists across browser logout. Model approval stays separate. CLI messages carry their own actor. API keys and provider credentials have separate lifecycles. Migration 0020 must precede web deployment. Rolling back web disables CLI access. Retained keys can become active again on redeployment until revoked or expired.

## Alternatives considered

Wrapping an MCP client adds protocol handling to terminal automation. A separate set of CLI handlers risks permission and validation drift. A shared long-lived deployment secret would prevent independent revocation.
