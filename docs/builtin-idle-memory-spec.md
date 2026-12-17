# Idle memory of the built-in GPU model

The built-in GPU provider shuts down the model worker if no new task arrives for
60 seconds after the last model task finishes. The next embedding or token count
request recreates the worker with the same model and the device settings that
were actually in use, and waits for it to complete.

- Idle shutdown does not change the index DB, the model download cache, the model
  id, the vector size, or the maximum token count. Vector search over notes that
  are already indexed works without reloading the model.
- The idle timer does not apply to in-flight tasks or model loads. Requests that
  arrive at the same time share a single load result. The timer starts only after
  the last request succeeds or fails.
- Idle shutdown does not apply to the CPU provider. If it fell back to CPU after a
  GPU failure, CPU behavior is kept.
- Explicit unload and dispose cancel the idle timer. If a load that already
  started finishes later, it does not reuse the closed resource and shuts down.
  A load that ends because of dispose (including the CPU retry after a GPU
  failure) is a cancellation, so it raises no load-failure notice and no model
  error state.
- Unload, dispose and a worker replacement reject the requests still running on
  the worker they shut down: a terminated worker never answers, and a request
  left waiting would stall the indexing queue behind it.
  The rejection is a cancellation (`ResourceReleasedError`): indexing queues
  that note again without counting an attempt or showing a failure Notice.
- A failure to come back from idle fails the request, and the next request can
  load again.
- If a model task fails on a loaded GPU worker, that worker is discarded and the
  same task is retried once on a new worker. When the GPU process restarts, the
  old worker's WebGPU device keeps failing and the new worker works normally. If
  the retried task also fails, the error is returned, and the worker is not
  replaced again until a task has succeeded at least once afterwards (so that a
  model that itself kills the GPU process does not cause repeated restarts). This
  does not apply to CPU workers.

## Rationale and cost

Disposing an output tensor and disposing a model session are different from
shutting down the whole worker. The JSEP WebGPU implementation of ONNX Runtime
Web can leave temporary buffers in a reuse list. Instead of releasing only the
session, we shut down the worker to reclaim the resources of that execution
context. This does not guarantee an immediate drop in the memory reported by the
OS or the driver.

The 60 seconds is a value chosen to reuse the model for requests that follow
closely during editing while limiting memory retention over long inactive
periods. The next text search or edit can be delayed by the reload time of the
cached model.

After a GPU process restart, the same worker failed every request with a
`createBuffer` error, and a new worker succeeded in loading and embedding on the
GPU (confirmed by deliberately restarting the GPU process in the real app on
macOS). This error message does not match the GPU error detection text, so we
decide based on whether it is a GPU worker and on the fact of failure, not on the
message. This change does not alter embedding precision, batch size, or the
storage format, and does not require reindexing.

Verification covers survival of in-flight requests, a single load for concurrent
returns, retry after a failure, cleanup when a load completes during shutdown, and
searching again after the worker has actually shut down.
