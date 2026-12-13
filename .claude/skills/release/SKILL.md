---
name: release
description: Check Agent Kit release readiness or ship an authorized web or compute Worker from a reviewed Git revision.
---

Use the [release process](../../../docs/processes/release.md).

1. Identify the requested target and matched commit. Verify source, checks, environment and bindings. Stop before any upload if the source cannot be reproduced.
2. For readiness only, report the local guard result, dry runs, checks and blockers. Keep remote migrations, secrets and deployment outside a readiness check.
3. For an authorized release, apply the reviewed rollout order. Record each resulting Worker version, smoke results and remaining gaps. Follow the [Brain log procedure](../../../docs/processes/brain.md#write-back-safely) for authorized release records.
