# 5. Skip the progress popup for title backfill

Date: 2026-11-23

Status: Accepted

## Context

Filling title vectors into an existing index adds one queue entry per note. When
titles are processed one at a time, quickly, the existing popups shown every 100
items pile up one after another. The status bar already shows the same queue
count.

## Decision

Title backfill counts toward the status bar's total queue count but is excluded
only from the progress popup calculation. When backfill and regular indexing are
mixed, the existing threshold is computed from the queue count of regular
changes. The normative behavior lives in the
[title vector spec](../title-vector-spec.md#backfill).

## Alternatives considered

- One title indexing notice at the start: it reduces repeated popups, but it
  needs new wording and notice lifetime management on top of the progress
  information the status bar already has, so it was not adopted.
- Remove all indexing progress popups: it would also change the existing
  feedback for long regular body indexing, so the scope was not widened.
- Limit popups by time interval: to solve a problem only title backfill has, it
  would change the notice cadence of regular indexing and add time state, so it
  was not adopted.

## Consequences

Title backfill proceeds quietly through the status bar. Regular indexing progress
notices and error notices are kept. User settings and the storage format do not
change.
