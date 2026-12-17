# Agent export result spec

The export command (`similar-notes:export-active-note-similar-notes`, UX map T6)
writes one JSON file per run. This spec fixes what each result means, so an
agent can tell "searched, nothing similar" from "could not search". The payload
shape, file path and how to drive the command are in `docs/agent-export.md`.

## Results

| Case | Payload | Why |
| --- | --- | --- |
| Search ran | `ok: true`, `results` sorted by `score` desc, possibly empty | The note was either indexed already or embedded on the fly for this run. The list holds up to the larger of the two result-count settings (sidebar, note footer). An empty list means no other indexed note came back (for example, a vault whose other notes are not indexed yet or are all excluded). |
| Excluded note, cloud provider, not indexed | `ok: true`, `results: []` | The note's text is never sent to a cloud provider once the user excluded it (frontmatter-exclusion spec §2.1), so no search runs. Same as the panel's excluded-note state. |
| Note has no text to embed | `ok: true`, `results: []` | Nothing to compare. |
| No active markdown file | `ok: false`, `code: "NO_ACTIVE_FILE"` | Nothing to export. |
| On-the-fly embedding failed | `ok: false`, `code: "SEARCH_FAILED"` | The note was not indexed yet and embedding it threw (provider unreachable, model still loading). No search ran, so an empty `ok: true` list would wrongly read as "no similar notes". The panel shows `embedding-failed` for the same cause (`docs/panel-empty-states-spec.md`). |
| Search threw | `ok: false`, `code: "SEARCH_FAILED"` | Note read, chunk lookup or vector search failed. The panel shows `search-failed`. |

- Agents branch on `ok` and `code`; the `error` string is for people and may change.
- A failure is not cached: running the command again searches again.
- The panel's minimum-similarity setting is not applied: the export returns every result with its `score` and the agent filters. The setting hides weak matches from a reader; an agent can judge scores itself, and a filtered empty list would look the same as an empty index.
- The export does not report the panel's "still indexing other notes" hint. An
  `ok: true` list taken while the vault is indexing can grow on a later run.

## Where it lives

- `ExportActiveNoteSimilarNotesCommand` maps a thrown search to `SEARCH_FAILED`.
- `SimilarNoteCoordinator.getSimilarNotes` throws when the search status is
  `embedding-failed`, instead of returning an empty list.
- Tests: `src/commands/__tests__/ExportActiveNoteSimilarNotesCommand.test.ts`.
