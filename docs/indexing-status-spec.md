# Honest Indexing Status & Error Visibility

**Issue**: #45 (CPU indexing silently crashes but reports the vault as fully indexed)
**Auto-resolves**: #46 part A (the "Excluded" miscount) and part B's error-surfacing
(Ollama "too big" failures shown honestly instead of mislabeled "Excluded")
**Date**: 2026-06-06
**Status**: Implemented

Section numbers below (§1–§9) are cited directly from code and tests
(`IndexSettingsSection.tsx`, `NoteIndexingService.ts`, `indexStatus.ts`, and
their `__tests__`) — keep the numbering stable when editing this doc.

## 1. Problem

Two reported symptoms share one root cause: **the plugin had no honest model of
per-note indexing status, and silently swallowed errors.**

- **#45:** On the CPU backend, indexing fails partway through. The work loop
  keeps draining the queue (failed notes were dropped, never re-queued
  in-session), the queue reaches 0, and the UI presents a stable "done-looking"
  state — while most notes were never indexed.
- **#46-A:** The settings "Excluded" stat was computed as `total − indexed`.
  This lumped **glob-excluded + pending + errored + empty** files into one
  misleading "Excluded" number. Errored notes need to be counted separately
  from not-yet-processed ones.
- **#46-B:** Users saw "file too big" errors and assumed large files aren't
  split. They *are* split (`MarkdownNoteChunkingService`, `chunkSize =
  maxTokens`). The real cause is per-chunk embedding failures (e.g. the Ollama
  v0.12.5+ payload bug) that fail the whole note — which then surfaced as a
  bogus "Excluded" count with no visible reason.

### Key mechanics discovered while scoping

1. **The change queue is in-memory only** (`NoteChangeQueue.queue`). The only
   persistent state was `IndexedNoteMTimeStore` (IndexedDB, keyed by vaultId).
   A failed note never got an mtime written, so on every restart
   `analyzeSyncNeeds` re-added it to the queue → it failed again. This was
   #45's "reload doesn't help, dies at the same point."
2. **There was no in-session retry.** `pollFileChanges` removes items from the
   queue; on failure the catch block in `NoteIndexingService` logged but did
   **not** re-enqueue. The only "retry" was the per-restart re-queue from (1).
3. **The false "done"** was the queue draining to 0 while failed notes
   silently left the indexed set, mislabeled "Excluded".

## 2. Goals / Non-goals

**Goals**
- Introduce a persistent, terminal **Errored** state distinct from Indexed /
  Pending / Excluded.
- Stop reporting a false "fully indexed" / "Excluded" picture; counts must be
  honest and reflect reality across restarts.
- Make errored notes visible (which files, why) and recoverable (retry
  without a full reindex).
- Stop the re-crash-every-launch loop: a terminally-errored note must not be
  blindly re-queued on restart.

**Non-goals (this version)**
- Root-causing the CPU worker crash itself (#45 layer 1).
- A persistent on-disk log file (#46-C).
- Recommending an Ollama model (#46-D) — handled by an issue comment.

## 3. State model

Four user-facing states. **Counts are assigned by precedence**, because the
underlying stores can transiently overlap (an already-indexed file that was
just edited still has its old mtime *and* sits in the queue):

```
Assign each markdown file to the FIRST matching bucket:
1. Excluded  — matches an excludeFolderPatterns glob (never enters the queue)
2. Errored   — present in the ErroredNoteStore
3. Pending   — present in the change queue (new files + "edited but not yet reprocessed" indexed files)
4. Indexed   — present in the mtime store and not queued (final, up-to-date state)
```

So "Indexed: N" means *N notes are in their final, up-to-date indexed state.*
Editing an indexed note briefly moves it Indexed → Pending → Indexed; that
count dip is honest.

> **Implementation note:** the shipped `computeIndexStatus` (§4.5) derives
> Pending as the *remainder* (`total − excluded − errored − indexed`) rather
> than from live queue membership, so the helper needs no queue dependency.
> Consequence: an already-indexed note that was just edited counts as Indexed
> (its prior embedding is still valid) until reprocessed, instead of
> momentarily Pending. Real-time pending is surfaced separately by the status
> bar's existing live "N to index" queue indicator. The precedence order
> itself (Excluded > Errored > Indexed) is unchanged.

### Invariant

A file is conceptually in exactly one state *for counting*. Physical store
membership is reconciled by the precedence above and by these transition
rules:

- **Process failure:** `change.attempts = (change.attempts ?? 0) + 1`.
  - `attempts < MAX_ATTEMPTS (3)` → re-enqueue the change (in-session retry).
    State: Pending.
  - `attempts >= 3` → write `{ error, attempts, mtime }` to ErroredNoteStore,
    drop from queue. State: Errored.
- **Process success:** write mtime (Indexed); remove from ErroredNoteStore if
  present.
- **Enqueue (live edit, startup re-queue, or Retry button):** remove from
  ErroredNoteStore immediately → Pending. (Guarantees no file is both Errored
  and Pending.)
- **Reindex all:** clear ErroredNoteStore alongside the mtime store.
  After a failed model load it loads the model again before queueing every
  note (panel-empty-states spec, "Model load").
  If that load fails again (the provider is still down), nothing is queued
  and the command shows only the load failure notice, not "Reindexing
  started".

### Pause after a server failure

The three attempts of a note used to follow each other at once. While a server
refused for a rate limit or was down for a minute, every note still queued
used up its attempts in a moment, so a first indexing could leave most of the
vault errored until the user found "Retry errored notes".

When a change of a pass failed because the server refused for a limit (429,
`limitReached`) or failed by itself (5xx except 501, 408, no answer in time,
`temporaryServerFailure`), the loop waits before the next pass: 10 seconds,
then 60 seconds after each further such pass in a row in which no change
succeeded. A success goes back to 10 seconds. A minute, because providers
count requests per minute.

- The failure still counts as an attempt: a note can cause a 5xx itself
  (#46-B), and must end up errored. With only a few notes queued they are
  errored when the server fails for longer than the two pauses (70 seconds); a longer
  queue goes round more slowly and outlasts more.
- Changes that arrive during the pause wait for its end, and the status bar
  keeps "N to index". A restarted loop (model reload, Apply) starts at once.
- A server that was not reached does not pause the loop: those notes are
  queued again by themselves (next section). Other failures (a rejected key, a
  missing model, a 400) do not either, since waiting does not fix them.
- The failure Notice of a note being indexed says "Trying again in a moment."
  where the same reason elsewhere (a search, the model load, the panel's note)
  says "Wait a moment and try again."
- That Notice shows once per outage: while notes keep failing for the same
  reason no more than 150 seconds apart, no new one comes up. A used-up daily
  limit would otherwise bring up a Notice every minute until every queued note
  had failed three times.
- Pinned by `indexingPause.test.ts`; read in the real app (30 notes, 45 seconds
  of 503 or 429 during the first indexing): none errored, against 30 and 26
  before.

### Retry triggers (does it only retry on the button?)

| Situation | What happens | Automatic? |
|---|---|---|
| File edited while plugin running | `vault.on("modify")` → fresh NoteChange (attempts=0) enqueued + cleared from ErroredNoteStore | ✅ |
| File edited while plugin off | On restart, `analyzeSyncNeeds` sees vault mtime ≠ ErroredNoteStore's recorded mtime → clears errored + re-queues | ✅ |
| File unchanged, the model server was not reached (`isNoConnectionError`: refused, host name not resolved, offline; on iOS only with the system in English) | The next time the server answers (a note, a panel search or a semantic search is embedded, or a model load works) or the browser's `online` event fires, those notes are queued again (`NoteChangeQueue.retryUnreachable`) | ✅ |
| File unchanged, any other cause fixed (model swap, a server that answered with an error, settings) | No signal that says it is fixed | ❌ → **"Retry errored" button** (or reindex all) |

Rationale: *content changed → auto-retry* (trimming a too-big note is the main
self-heal path for #45/#46-B); *content unchanged, environment changed →
manual button*, except for a server that was not reached: that says nothing
about the note, so trying it again cannot bring back the #45 loop, and without
it a note edited on a train kept its old results until the user found the
button. Once errored, a 5xx or a timeout stays manual, since a note can cause those itself
(#46-B); a short one is waited out before that (above). Whether an entry is of this kind is read from its stored error text,
so the stored format is unchanged and entries from older versions count too.
The names in that text are Chromium's: on a phone these notes may still need
the button (not checked). The ErroredNoteStore therefore **records the mtime at error
time**, so an offline edit is detectable on restart.

### Stale-embedding decision

When a **previously-indexed** file fails reprocessing and goes
terminal-errored, it still has its old chunks in Orama and its old mtime.
**Decision: keep the stale embedding** (search keeps working on slightly-old
content rather than dropping the note), and rely on precedence
(Errored > Indexed) so it is counted once, as Errored, and listed in the
errored list. **Removing stale chunks was rejected**: losing search results on
a transient reprocess failure is worse than slightly-stale results.

Normal indexing validates the replacement vectors before touching the old
chunks. It replaces the stored chunks in one IndexedDB transaction and updates
Orama after that transaction succeeds. Invalid vectors and aborted storage
writes leave the old chunks available for search while the edit is retried.

## 4. Components & changes

### 4.1 `ErroredNoteStore` — `src/infrastructure/ErroredNoteStore.ts`

Mirrors `IndexedNoteMTimeStore`: an IndexedDB-backed, vaultId-keyed store with
an in-memory cache and a `BehaviorSubject<number>` count.

```
type ErroredNote = { error: string; attempts: number; mtime?: number; lastTriedAt: number };

init(vaultId): Promise<void>
get(path): ErroredNote | undefined
set(path, entry): Promise<void>
delete(path): Promise<void>
clear(): Promise<void>
getAllPaths(): string[]
getAll(): Record<string, ErroredNote>
getErroredCount$(): Observable<number>
```

Generalizes the existing `IndexedDBMTimeStorage` pattern (a parallel
`IndexedDBErroredStorage`). `lastTriedAt` is set from a timestamp passed in by
the caller (scripts/services have clock access; the store itself stays pure).

### 4.2 `NoteChange.attempts` + in-session retry — `noteChangeQueue.ts`, `NoteIndexingService.ts`

- `NoteChange` gains an optional `attempts?: number`.
- `NoteChangeQueue.requeue(change)` re-adds a failed change with an
  incremented count.
- In `NoteIndexingService`'s failure handling: re-enqueue vs. write-to-errored
  at `MAX_ATTEMPTS = 3` (see §8).
- On the success path: after marking the change processed, clear any existing
  ErroredNoteStore entry (no-op if absent).

### 4.3 `analyzeSyncNeeds` skip + offline-edit detection — `noteChangeQueue.ts`

In `analyzeSyncNeeds`, before adding a non-indexed file to `toAdd`:
- If it's in the ErroredNoteStore **and** its current vault mtime equals the
  stored error-time mtime → **skip** (don't re-queue; it stays Errored). This
  is what breaks the "re-crash every launch" loop (#45).
- If it's in the ErroredNoteStore but the vault mtime differs → it was edited
  offline → **clear from ErroredNoteStore** and add to `toAdd`.
- The same two rules apply to an **already-indexed** file whose vault mtime
  differs from its stored mtime (the stale-embedding case above: the stored
  mtime is from before the failing edit): unchanged since the error → skip
  `toUpdate`; edited since → clear the entry and add to `toUpdate`. Without
  this the previously-indexed errored note re-crashed every launch.

`NoteChangeQueue` gains an `ErroredNoteStore` dependency (constructor), same
as it already takes `IndexedNoteMTimeStore`.

### 4.4 Enqueue-clears-errored — `noteChangeQueue.ts`

The `create`/`modify` event handlers and `enqueueAllNotes` paths clear the
ErroredNoteStore entry for any path they enqueue, preserving the "not both
Errored and Pending" invariant. (The live `modify` handler is the §3
"edited while running" path.)

### 4.5 Status computation helper — `src/application/indexStatus.ts`

A single pure function computing the four precedence-based counts from:
`vault.getMarkdownFiles()`, `excludeFolderPatterns`, mtime store paths, queue
paths, errored store paths. This is the one source of truth for both the
settings section and the status bar, replacing the ad-hoc `total − indexed`
in `IndexSettingsSection.tsx`.

```
computeIndexStatus(...) => { total, excluded, errored, pending, indexed }   // sums to total
```

(See the §3 implementation note above for the shipped Pending-as-remainder
refinement, and `visibleErroredEntries` — a companion filter added during
implementation so the errored list/count agree with the "Errored: N" stat
after a folder is newly excluded or a file is deleted.)

### 4.6 UI — `IndexSettingsSection.tsx`

- Replaced the single "Excluded" stat with the honest set: **Indexed /
  Errored / Excluded**.
- Added an **errored files list** (collapsible, mirroring the existing
  excluded-files preview): each row shows the file path + its `error` reason.
  The list is capped (first 100), noting the cap if exceeded.
- Added a **"Retry errored"** button: clears the ErroredNoteStore entries and
  re-enqueues those paths (fresh attempts=0). Disabled when errored count is
  0.
- While the tab is open the counts and the list follow the stores, at most four
  times a second. One refresh goes over every note of the vault, and thousands
  of notes can enter or leave the errored list one by one in a moment (the
  server stops during the first indexing, or answers again, §3). A refresh per
  change never blocked the window (3,000 notes on a desktop, no delay over 30 ms),
  but it slowed the queue it was reporting on: emptying the errored list took
  about 9 seconds, against 2 with the limit.
- **"Include frontmatter" and "Content patterns" ask for a reindex only when one
  is needed** (`reindexHint.ts`). Notes already indexed do not follow a change of
  these two, so after a change a line under the setting says that it applies to
  notes edited from now on and that Reindex applies it to all. It shows while the
  setting differs from the one the index was built with and the index is not
  empty. It goes when the setting is put back, and whenever the index is emptied:
  Reindex, its command, a model change. "Content patterns" is far from "Reindex
  notes", so its line has a Reindex button, and it follows the field when the
  field is left, not at every key: on a phone the line would push the field down
  under the finger. Left by a press of the mouse, it waits until the press is
  over (frontmatter-exclusion spec §4).
  - Known limits: what the index was built with is remembered until Obsidian
    closes, not saved, so the line is gone after a restart. A note edited between
    switching "Include frontmatter" and switching it back keeps the text it was
    indexed with until its next edit.

### 4.7 UI — `StatusBarView.ts`

- The tooltip/menu "Indexed: X/total notes" gains an errored indicator when
  errored > 0 (e.g. `Indexed: 690/700 (10 errored)`), so "done" is never
  implied while notes are errored. As shipped, only the menu carries this:
  the status bar icon itself does not change for errored notes (it changes
  for a model error, a download, or a long queue).
- "Retry errored" is reachable from the status-bar menu too (parity with the
  existing "Reindex all").
- The menu's errored count, and whether "Retry errored" is shown, come from
  the same precedence as the settings stat and list (`computeIndexStatus`):
  a store entry for a note deleted while the plugin was off, or excluded
  since it errored, is not counted. Before this the menu read the raw store
  size and could say `(1 errored)` while settings showed "No errored files".

### 4.8 Embedding hang→error safeguard

If the CPU crash manifests as a **hung** worker (embedding promise never
resolves), the "3 strikes → Errored" transition never fires, and indexing
stops for the **whole queue**, not only that note: `NoteIndexingLoop` waits
for every change of a pass (`Promise.allSettled`) before it polls again, and a
restarted loop (model reload) first waits for the old pass. The status bar
keeps its "N to index" count and nothing more is indexed until Obsidian or
the plugin is restarted. A timeout around the embedding call would convert
hangs into catchable errors.

A worker that dies does not reject its pending calls: Comlink 4.4.2 settles a
call only when the worker's reply arrives, and `releaseProxy()` (called by
`WorkerManager.dispose`) drops the pending handlers without settling them.
`WorkerManager` adds no `error` / `messageerror` listener. Both are pinned by
tests (`comlinkPendingCall.test.ts`, `NoteIndexingLoop.test.ts`).

So that a dispose does not leave calls pending, `WorkerManager.run()` tracks
the calls sent through it, and `dispose()` (plugin unload, or the vector store
opened again by "Reindex all" or a model change) rejects the ones still
waiting with `ResourceReleasedError`. The vector store repository sends every
call through `run()`; indexing queues a cancelled note again without counting
an attempt. Without this, a vector store write in flight during a reindex kept
the old indexing pass waiting forever, and the restarted loop behind it
(pinned by `OramaNoteChunkRepository.dispose.test.ts`).

A remote provider's (OpenAI, Gemini, Ollama) embedding request is not cancelled
when the provider is disposed. If the provider was replaced (a model change or
reload) while the request was in flight, `EmbeddingService.embedTexts` rejects
with `ResourceReleasedError` instead of returning the old model's vectors, so
they are never written into the index opened for the new model, and the note
is queued again without a failure Notice. Before this, an old vector of another
size was rejected by the new store as an invalid batch and shown as a failure
for that note (pinned by `providerDisposeDuringLoad.test.ts`).

The same cancellation applies to `EmbeddingService.embedText`: a semantic
search query still waiting on a replaced provider must not query the vector
store with an embedding from the old model.

**Risk:** a fixed timeout can false-error a *slow-but-working* machine (a low-
power CPU may legitimately take long on a many-chunk note batched in one
call). The observed symptom ("queue drains to done") suggests failures
currently surface as **rejections** (catch fires), implying a timeout may be
unnecessary for the primary case.

This item was deferred rather than implemented — see "Known follow-up" below.

**Model provider requests (Ollama, OpenAI, Gemini, Hugging Face) now time out.**
Obsidian's `requestUrl` has no timeout of its own: in a running desktop app
(Obsidian 1.15.1, macOS) a request to a local server that accepted the
connection but never answered, and one to a server that sent headers and then
stalled, were both still pending after 333 seconds, with no retry or close
from the client. So a stalled provider server stopped the whole queue the same
way. Every provider call goes through `requestUrlWithTimeout`
(`src/utils/requestWithTimeout.ts`), which rejects after 300 seconds without
an answer; the rejection takes the normal retry path, and indexing goes on
once the server answers again. The slow-machine risk above is about the local
worker: a working server answers in seconds, and loading a model takes tens of
seconds, so 300 seconds does not fail it. The timeout only stops the waiting;
`requestUrl` cannot be aborted, so the request itself ends on its own. A timed
out search says that the model server didn't answer in time. Not checked: `requestUrl` on mobile.

## 5. Data flow (failure path)

```
note change → pollFileChanges (removed from queue)
  → processUpdatedNote → embedTexts
      success → putMulti + markNoteChangeProcessed(mtime) + erroredStore.delete  → Indexed
      failure → attempts++
                 < 3 → requeue(change with attempts)                              → Pending
                 = 3 → erroredStore.set(path,{error,attempts,mtime,lastTriedAt})  → Errored
```

## 6. Error handling

- All embedding/processing exceptions are caught and routed through the
  attempts machinery; the existing first-failure Notice (`showNoteErrorNotice`)
  stays, but no longer implies the note will silently retry forever. That
  Notice is throttled by its reason, not by note: a provider that refuses
  every request fails each note with the same reason, so the vault shows one
  Notice a minute for it, not one per note. With one failed note the Notice
  names it (`Failed to process '<note>': <reason>`); when another note fails
  with the same reason while it is up, it changes to `Couldn't index N notes:
  <reason>`, and notes that fail after it closed are counted in the next
  Notice once the minute is over. `<reason>` (`describeIndexFailure`) is a
  known cause (a server error or a timeout, the error pattern table, or the
  search failure causes; the table's network and GPU words are not looked for
  in the answer of a server, which can be any web page), else
  `Check the model in Settings.` with the HTTP status when there is one; never
  the raw error, which can carry a whole JSON response body. The model load
  failure Notice and the provider runtime Notice (`handleEmbeddingLoadError`,
  `handleEmbeddingRuntimeError`) give their reason by the same function, with
  the provider's own patterns (e.g. missing ONNX weights) checked first. The
  failure routing (`processChange`'s catch, §5) must own **all** processing
  exceptions — nothing downstream may swallow them, or a note can get stuck
  without ever reaching the attempts machinery.
- The chunk store is part of that rule. `OramaDatabase.putMulti` rejects the
  whole batch, before writing any row, when a chunk has no embedding or a vector
  whose length differs from the index (a provider answering with fewer vectors
  than inputs, or a different model served under the same name). Skipping those
  chunks instead marked the note processed with rows missing, so it looked
  Indexed while it was absent from results.
- ErroredNoteStore writes are awaited; a failure to persist an errored entry
  logs but does not crash the loop.

## 7. Testing (spec-item-traceable)

Hermetic Vitest, fake stores/in-memory IndexedDB mock, Obsidian mocked.

- **State transitions (§3):**
  - `failure < 3 times → note is Pending (re-enqueued), not Errored`
  - `failure reaching 3 → note moves to Errored, removed from queue, recorded with error+mtime`
  - `success after prior failures → Indexed, removed from ErroredNoteStore`
  - `enqueue clears an existing Errored entry (never both Pending and Errored)`
- **Restart behavior (§4.3):**
  - `errored note with unchanged mtime is NOT re-queued on analyzeSyncNeeds`
  - `errored note whose mtime changed offline IS cleared and re-queued`
- **Count honesty (§3 precedence):**
  - `Excluded counts only glob-excluded files (not errored/pending)` — regression test for #46-A
  - `edited-but-not-reprocessed indexed file counts as Pending, not Indexed`
  - `previously-indexed file that errors counts once, as Errored (stale embedding kept)`
  - `the four counts sum to total markdown file count`
- **Retry button (§4.6):**
  - `Retry errored clears the store and re-enqueues exactly the errored paths with fresh attempts`
- **Reindex all:** `clears ErroredNoteStore alongside the mtime store`

## 8. Design decisions

Resolved at plan time (originally scoped as open questions):

1. **Embedding timeout (§4.8):** deferred, not implemented this version — see
   "Known follow-up" below.
2. **Pending in the static settings display:** Errored + Excluded are the
   honest fix and are shown as their own stats; Pending is not a separate
   static stat (it's implied / surfaced live by the status bar's queue
   indicator).
3. **`MAX_ATTEMPTS` value: 3, as a plain module constant, not a user-facing
   setting.** Deliberate YAGNI — no reported need to tune retry count per
   vault/provider, and a setting would add UI surface and a persistence
   concern for a value with no evidence it needs to vary.

## 9. Follow-ups (separate issues / next version)

- #45 layer 1: reproduce & root-cause the CPU worker crash (likely OOM from
  batching all chunks of a note in one `embedTexts` call; candidate fix =
  chunk-batch splitting — see `docs/builtin-embedding-batch-cap-spec.md` for
  where that landed). The visibility layer here makes it diagnosable.
- #46-C: persistent diagnostic log file / export.
- #46-D: Ollama model recommendation (issue comment, e.g. `nomic-embed-text` /
  `mxbai-embed-large`).

## Known follow-up (not yet implemented)

**Embedding hang→error timeout (§4.8).** If the embedding call hangs instead
of rejecting, the "3 strikes → Errored" transition never fires and the whole
queue stops behind that note (§4.8) — the honest-status model built here
degrades to the old silent-stall failure mode for every note still queued. A timeout around the
embedding call would convert a hang into a catchable, retryable failure, but a
naive fixed timeout risks false-erroring a genuinely slow-but-working machine
on a large note, so it needs to be generous and ideally scaled to chunk count.
Deferred to the **#45 crash root-cause follow-up** rather than done here,
since a timeout value can't be tuned sensibly until the crash mechanism itself
is understood. Still not implemented for the local model worker; model provider
requests over HTTP time out after 300 seconds (§4.8).

A narrower first step that needs no timeout value: `WorkerManager` listens for
the worker's `error` event and rejects the calls still in flight (Comlink
cannot, so the manager has to track them), which turns a worker that dies
with an error into the normal retry path. Checked once in a running desktop
Obsidian: a dedicated worker that exhausted its JS heap did not die alone, it
crashed the whole window's renderer, so no listener was left to run and the
plugin starts over on reload. The listener would not help that case, so it is
not built. What stays open is a worker that lives on but never answers
(for example a wait inside WebAssembly); only a timeout covers it, and no
user report shows it happening. Not checked: whether an out-of-memory inside
the model's WebAssembly memory behaves like the JS heap case.
