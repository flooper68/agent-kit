# Agent Kit workflow previews

The homepage is the first delivery slice. It works without a Clerk session, live MCP servers, an agent runtime or an office machine. The six films are silent, scripted visualizations with visible captions and a chapter transcript. The marketing film includes an original Blender render made locally. The remaining activity, timing, costs, approvals and machine states are illustrative.

## Run locally

From the repository root with the workspace dependencies installed, run `bun run --cwd apps/web dev`. Open the URL printed by Vite. Try `/?demo=marketing#workflows` for the GPU workflow and `/#trace` for the trace explorer. The old signup route redirects to the landing page. Production rollout still needs owner enforcement at the identity provider and API.

The source of the chapter copy and acceptance checks is [scenarios.json](../apps/web/src/components/landing/scenarios.json). Each film has five five-second steps. When changing a step, regenerate the film and poster together. Validate the preview with `bun run --cwd apps/web test WorkflowShowcase` and `bun run --cwd apps/web build`.

### Rebuild media

The committed assets are ready for playback. Regeneration needs Blender with Cycles, FFmpeg with libx264, and Playwright with Chromium. Use an installed browser via CHROMIUM_PATH if necessary. The local sample intentionally makes no claim of GPU scheduling.

```sh
AK_FRAMES="$PWD/tmp/ak-product" blender --background --factory-startup --threads 4 --python-exit-code 1 --python apps/web/scripts/product-shot.py
node apps/web/scripts/render-demos.mjs
```

Pass a scenario ID as the final argument to render a single film. Rendering scenarios other than marketing requires no Blender frames.

## Live acceptance

All scenarios start at **Awaiting live run**. A passing UI test, scripted video or simulated job does not promote a scenario. For a real milestone, execute the scenario from the owner interface or its MCP equivalent on provisioned systems. Record a repeatable invocation, the scenario revision, target versions, independent observations and linked artifacts for every check. Repeat on a clean assignment and exercise the indicated failure. Fail closed if a required receipt, permission decision or output is missing. Keep private evidence off the public site.

| Scenario    | Required real evidence                                                                                                                                        | Failure exercise                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Development | Owner OAuth receipt, Brain and Jira context, distinct Mac and cloud leases, PR head, review receipt, CI, authorized merge and ticket transition               | Request a change after the developer sleeps. A stale review cannot authorize a changed head                                   |
| Threads     | Owner message ID, intended thread, queued and acknowledged times, reply and shared artifact digest                                                            | Reconnect a controller twice. Deliver one message to the intended thread only                                                 |
| Support     | Feedback ID linked to a case, reproduction, ticket, deployment and passing verification, draft and approval history                                           | Replay the report and deliver an unrelated deployment. Avoid duplicate cases and accidental replies                           |
| Marketing   | Approved GPU host, real device and Blender version, scene digest, render receipts, edit timeline, licensed narration, final file, captions and playback check | Disconnect mid-shot. Reject CPU fallback and resume from verified frames on an eligible machine                               |
| DevOps      | Scheduled probe, saved cursor, incident key, late matching webhook, investigation, explicit change approval and new health observations                       | Drop the initial webhook. Confirm one incident and zero model calls during healthy polls                                      |
| Attribution | Independent controller, harness, gateway and provider records reconciled to a single trace and spend ledger                                                   | Drop one receipt, duplicate a usage event and try an unsupported transport. Never display full coverage or double-count spend |

## Video Maker environment

Allow an owner-approved office machine to offer a specific capability without giving the job access to unrelated desktop data. Enrollment uses an outbound controller, device confirmation and a restricted environment assignment. Configure the approved working directory, disk allowance, availability window, GPU slot count, Blender and FFmpeg versions, supported render device, required memory and maximum runtime. Verify a real GPU test frame and its device log before advertising readiness. A driver or binary change invalidates that check. Reject a host that cannot enforce the requested isolation or egress policy.

The harness loads native tools from the environment. The environment declares MCP endpoints and the permitted upstream operations. Keep ElevenLabs credentials in a gateway outside the agent machine. A job receives only scoped access to its scene, approved media and output location. Disable public ingress. An untrusted scene must not run directly on a shared workstation.

A release or manual request creates one job per input revision. Pin scene, dependencies, fonts, edit recipe and tool versions. Reserve a GPU slot, write numbered frames, checksum each successful upload, then release the slot before editing when possible. On disconnect, fence the prior lease before rescheduling. Reuse matching validated frames only. Hand the editor the render sequence, captured footage, narration and caption timings. Verify the final container, dimensions, duration, audio, captions and sample frames. Publishing is a separate approval.

## Attribution contract

An owner request, webhook, scheduled script, poll or agent message starts a trace. Record the event ID, initiator and source version. Propagate trace and causal links through scheduling, child sessions, cross-thread messages, approvals and tool calls. A single parent tree is insufficient when a fan-in joins multiple tasks. Use a separate link for each additional cause.

- Every attempt records a stable event ID, trace ID, span ID, parent or causal links, source sequence, attempt number, session and agent IDs, role and workflow revisions, machine and lease, environment digest, harness and model version, profile reference, times, status and failure class.
- Record model invocations and the underlying network attempts separately. Include usage by token category, provider request ID when available, price revision, currency, estimated or settled charges and GPU seconds. Deduplicate billing by provider receipt. Report unknown or subscription usage separately from zero spend.
- Attribute every observed network attempt to the initiating process, tool or model operation. Keep sanitized destination, operation or route template, transport, policy decision, byte counts, latency and outcome. Record denied attempts separately from transmitted requests. No raw tokens, cookies, query strings, message bodies or full request payloads in the ledger.
- A gateway-only view cannot establish coverage of arbitrary host traffic. Require a verified capture boundary for strict placement. Account for subprocesses, browser traffic, redirects, retries, DNS, long-lived connections and non-HTTP flows. Mark unmanaged hosts, provider internals and unsupported traffic as unobserved. Block workloads that require stronger guarantees than the selected host can provide.
- Reconcile independent source sequences and receipts, including dropped-event counters and unmatched events in both directions. Compare by ID and outcome, not totals alone. Preserve the accounting stream without sampling. Restrict diagnostic payloads and set retention separately. Missing evidence yields incomplete coverage even if the task succeeded.

The sample trace includes a model request, two Jira HTTP attempts and a blocked registry request. Removing one simulated receipt demonstrates the expected incomplete state. Production instrumentation and live acceptance runners remain future work.

## Website artwork and interaction

The homepage has an interactive 25-frame assembly and three placement illustrations. The assembly is rendered from a rotating camera and moving hardware layers in Blender. The initial page shows the separated layers. Clicking the image closes or opens them, while the range input supports touch and keyboard scrubbing. Reduced-motion mode skips the transition. The intermediate frames load on interaction, and the machine cards link to the relevant simulated workflows.

Regenerate the art from the repository root with Blender 5 and cwebp installed. The website itself needs neither tool nor a client GPU.

```sh
mkdir -p tmp/ak-studio
export AK_STUDIO="$PWD/tmp/ak-studio"
FIRST=1 LAST=25 SIZE=1000 SAMPLES=12 blender --background --factory-startup --python-exit-code 1 --python apps/web/scripts/studio.py
for model in desktop cloud gpu; do
  MODEL="$model" SIZE=920 SAMPLES=16 blender --background --factory-startup --python-exit-code 1 --python apps/web/scripts/studio.py
done
sh apps/web/scripts/pack-studio.sh
```

The public entry imports only the lightweight UI primitives. Keep the product walkthrough independent of the authenticated router and its chat, editor, and streaming dependencies. The header's app link is available only in the configured web app. The standalone preview uses a link to the interactive thread tour instead.
