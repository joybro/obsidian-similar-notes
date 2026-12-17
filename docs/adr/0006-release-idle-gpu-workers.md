# 0006: Shut down idle GPU model workers

Status: Accepted

## Context

[#61](https://github.com/joybro/obsidian-similar-notes/issues/61) reported that
GPU memory stays held after indexing finishes, but restarting the plugin lets the
same index be searched with less memory. Besides the model session, the runtime
also keeps reusable GPU buffers.

## Decision

If no new request arrives for 60 seconds after the last model task finishes, the
built-in GPU worker is shut down. The next model request recreates the worker
from the cache with the same settings. `IdleResource` manages the resource
lifetime: concurrent requests share a single creation, and each one keeps the
resource marked as in use. The index and model metadata are kept separate from
idle shutdown.

## Alternatives considered

- Shut down as soon as indexing finishes: text search or editing embeddings may
  be running at the same time, and the model could be reopened after every short
  edit, so we do not choose it.
- Dispose only the model session: it is not a boundary that clears all of ONNX
  Runtime's reusable buffers, so we choose worker shutdown.
- Same policy for all providers: it would increase the reload cost of CPU
  models, which have nothing to do with this report's GPU retention, so we do not
  choose it.
- Add a new setting: first confirm resource reclamation and the cost of coming
  back with a fixed idle interval. Do not require users to choose an interval.

## Consequences

The first text query after a long idle period gets an added reload delay. Search
that uses only stored vectors does not wake the worker. The amount of VRAM
reclaimed on Windows and the delay need a separate measurement. The policy's
behavior follows `builtin-idle-memory-spec.md`.
