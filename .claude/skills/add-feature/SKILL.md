---
name: add-feature
description: Implement a feature in the Agent Kit Cloudflare product, including console, Worker, data and execution changes as needed.
---

Use the [development loop](../../../docs/processes/development.md) and [code map](../../../docs/architecture/overview.md).

1. Identify the selected brief and baseline. Trace a comparable action from the React console or Astro form through the route and features package. Check which runtime imports it.
2. Write the acceptance case and denial case. For queued work distinguish message delivery, authorization, execution and settlement. Include duplicate delivery and cancellation when relevant.
3. Change only the required layers. Use ordered D1 migrations for platform data. Keep controller and cloud permissions separate. Preserve older readers during rollout.
4. Follow the [verification matrix](../../../docs/architecture/testing.md). Include the site build for console changes. Report the exact source, evidence, untested paths and release dependencies.
