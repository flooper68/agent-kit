# 0003. Manage user-scoped references to Cloudflare credentials

- Status — Proposed
- Date — 2026-12-13

## Context

The owner needs multiple subscriptions for one environment. Deployment-wide implicit profile lookup has no per-user expiration, lifecycle or approval history. The deployed application still admits only one owner.

## Decision

Store user-owned Claude and GitHub values in Cloudflare Secrets Store. Bind them only to private compute. D1 records a user ID, provider, alias, binding name, expiration and revision. Only named, user-scoped provider bindings qualify. Keep the existing single-owner bindings as an explicit migration path. Reference management never accepts or returns raw provider tokens.

Include environment tools and credential reference management with authenticated MCP consent. Remove the extra environment grant and retain the consent, client and owner session checks. Direct Chat agents can discover aliases but cannot change them. Per-turn model approval remains separate.

Pin account identity for the conversation and credential versions for each approval. Recheck before dispatch. Rotation changes the binding for the same account. Removing a credential invalidates its identity. Expired and missing references fail closed.

## Consequences

Changing credentials requires an owner-managed Cloudflare binding. The product cannot silently renew an upstream token or revoke a token already in use. Account rotation requires a fresh binding. Disconnect any OAuth client that should no longer have management access. The old grants table remains unused for rolling upgrades.

## Alternatives considered

Encrypting tokens inside the application database would give application code both storage and decryption duties. A general Cloudflare management token would let the application change account infrastructure. Keeping provisioning outside the app avoids both requirements.
