# Cloud embedding: per-request batch cap

Why the Gemini and OpenAI-compatible clients split one `embedTexts` call into
several HTTP requests.

## Rule

- Indexing sends all of a note's chunks (plus its title vector) in one
  `embedTexts` call (`NoteIndexingService`). The provider client, not the caller,
  bounds how many of those go into one HTTP request.
- `GeminiClient.embedTexts` sends at most `GEMINI_MAX_BATCH_REQUESTS = 100`
  requests per `batchEmbedContents` call.
- `OpenAIClient.embedTexts` sends at most `OPENAI_MAX_BATCH_INPUTS = 256` inputs
  per `/embeddings` call.
- Sub-batches run one after another and are concatenated in input order. If any
  sub-batch fails, the whole call rejects: the note goes through the normal
  retry and Errored path and is never stored half-embedded.
- OpenAI `usage` is summed across sub-batches; it stays `undefined` when no
  sub-batch reports usage (many compatible servers omit it).

## Why these numbers

- **Gemini 100.** A `batchEmbedContents` body with more than 100 requests is
  rejected whole with `400 INVALID_ARGUMENT` ("at most 100 requests can be in
  one batch"). The public API reference and discovery document (revision
  20261211) do not state the number; it comes from two independent projects
  that measured it against the live API (one saw 101 rejected, one saw 100 pass
  and 250 rejected). Chunks are about 512 tokens with 100 overlap, so a note
  passes 100 chunks at roughly 40k tokens: about 160 KB of English, or a far
  shorter note in Korean, Japanese or Chinese, where a token is about one
  character.
- **OpenAI 256.** The API reference allows at most 2048 inputs and at most
  300,000 tokens summed across one request. Chunks are capped at 512 tokens
  (`semantic-chunk-size-spec.md`), so 256 inputs stay near 131k tokens, which
  leaves room for chunk token estimates that undercount and for compatible
  servers with smaller limits.

## Not covered

- Ollama batches by payload size (`ollama-embedding-sizing-spec.md`) and the
  built-in model by memory (`builtin-embedding-batch-cap-spec.md`).
- Rate limits (requests per minute) are a separate concern; splitting a large
  note into a few sequential requests does not change how many notes are
  indexed at once.
