# 0006. Keep the owner console mounted during navigation

- Status — Proposed
- Date — 2026-12-13

## Context

Switching from chat to a management page recreated the React root, lost UI state and interrupted updates. The Cloudflare Starter uses TanStack Router. Agent Kit already has working Astro handlers for owner forms, including credential changes.

## Decision

Use TanStack Router in the React workspace. Keep existing deep links and encode the thread layout in the URL. The shell owns the inbox and renders a route outlet for management content. Astro remains responsible for authorization, validation and the HTML returned for management requests. Only mount the owner workspace. Bind behavior on mount and abort outstanding reads on navigation. Avoid storing form responses in the route cache because they may contain a one-time key.

## Consequences

The sidebar and polling survive route changes. Keep sign-in, sign-out, OAuth consent, downloads and external links as document operations. Add new destinations to the router and verify direct visits, back and forward, form errors and mobile layout. Management pages must initialize interactive controls through the route lifecycle.

## Alternatives considered

Astro document swaps would need separate coordination with the React root. Replacing every form with a new JSON API would duplicate the existing server contracts during migration.
