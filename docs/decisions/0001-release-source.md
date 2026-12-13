# 0001. Tie releases to reviewed Git source

- Status — Proposed
- Date — 2026-12-13

## Context

The [release audit](../workflow-readiness.md) found platform and console files on disk that a clone of the recorded Git revision omitted. A Worker version identifies deployed code, but cannot by itself reproduce the source tree.

## Decision

Build production releases from a clean checkout of the reviewed main commit. Check the source before deployment. Record the Git SHA and web and compute Worker versions together in the Brain release log. Keep build instructions and automated checks in this repository.

## Consequences

Reviewers can retrieve the same source, and operators can trace each release. An unfinished working tree needs a separate clean checkout before release. Local Git checks cannot establish remote approval, exact image digests or the source of a prior release.

## Alternatives considered

A manual checklist alone leaves dirty uploads possible. Moving all deployment into hosted CI would centralize enforcement and needs separately approved account configuration, secrets and runners. The local guard covers the existing package commands now.
