# UX map — Similar Notes

Format: tasks, flows and screens, without visuals or copy.
Host app is Obsidian, so "screens" are the plugin's surfaces inside it: the
footer panel under a note, the sidebar view, the semantic-search modal, the
`;;` link suggestion popup, the status bar item and the settings tab. Feature
specs carry a "Map delta" and the shipping change edits this file.

How each (screen, state) is reproduced is in **Reproduction** at the end:
there is no DEBUG screen-entry hook in the plugin, so pairs are opened in the
disposable **PluginSandbox** vault through synthetic notes, settings and the
Obsidian CLI (`CLAUDE.md` § Manual Verification), and each pair is marked
`auto`, `manual` or `not reproducible`.

## 과업

- T1 reading or writing a note, see which other notes are about the same thing (to revisit or link them)
- T2 looking for a note whose title I don't remember, search the vault by meaning
- T3 while writing, insert a link to a related note without leaving the keyboard
- T4 after installing or changing the model, wait until the vault is indexed and know when it is ready
- T5 keep private notes or passages out of the index (rare)
- T6 let an external agent read the active note's similar notes (rare)
- T7 recover notes that failed to index (rare)
- T8 working across many notes, keep the similar-notes list open beside the editor

## 흐름

- T1: (open a note) → note-footer → hover-preview (Cmd+hover) → open result (click / Cmd-click new tab) or drag into editor (link) → note-footer of the opened note
- T8: command "Show in sidebar" or ribbon → sidebar → same actions as note-footer → note-footer of the opened note
- T8 (read previews): sidebar → Expand all → sidebar (ideal-expanded, kept across note switches)
- T2 from the sidebar: sidebar → Semantic search button → search-modal → Esc → sidebar (focus back on the button)
- T2: Cmd+Shift+O → search-modal → type (required: ≥ min length) → pick result → (opened note)
- T3: type the trigger `;;` + words in the editor → link-suggest → pick → link inserted in the editor
- T4: install, or edit the model settings in settings → confirm applying in load-model-modal → status-bar (downloading → indexing → idle)
- T5: settings → Exclude files from index / Exclude content from index → Apply rules → status-bar (indexing)
- T6: command "Export similar notes for active note" → JSON file `.obsidian/plugins/similar-notes/similar-notes-export.json` (no screen; result meanings, including `SEARCH_FAILED` vs an empty list, in `docs/agent-export-spec.md`; payload and driving in `docs/agent-export.md`)
- T7: status-bar menu (N errored) → command "Retry errored notes" → status-bar

## 화면

- 오류에서: every surface stays usable; an embedding or provider failure shows an Obsidian Notice and the status bar error state, and the user leaves by fixing the provider in settings, then Retry errored notes or reopening the note.

- screen: note-footer | states: loading, loading-downloading, empty, empty-unwritten, empty-below-threshold, empty-excluded-note, loading-indexing, partial-not-indexed, error-model-download, error-model-unreachable, error-model-server, error-model-limit, error-model-load, ideal, ideal-linked, ideal-collapsed, error-embedding, error-search
  - 무엇을 보여주나: under the open note, the top similar notes with score, optional source chunk, "linked" tag for notes already linked
  - 행동: open, open in new tab (Cmd-click or middle click), to the side (Cmd+Alt-click) or in a window (Cmd+Alt+Shift-click), hover preview (Cmd+hover), drag into editor, right-click menu (Open link, Open in new tab, Open to the right, Open in new window, Copy Obsidian URL), collapse
  - 메뉴에서 칸 분할과 새 창은 기기가 지원하는 항목만 보인다.
  - Each empty state is one grey line in the same place; only the text differs (`docs/panel-empty-states-spec.md`).
  - loading: nothing searched yet for this note (right after the plugin turns on, until the first result): "Looking for similar notes…"
  - loading-downloading: the built-in model is being downloaded; no search runs, also for notes opened meanwhile: "Downloading the model: N%. Similar notes will appear when it's ready." N follows the status bar's percent
  - empty: "No similar notes found." (the search ran, nothing came back, nothing is waiting to be indexed)
  - empty-unwritten: the note has no text (after exclusion patterns) and is not an excluded note under OpenAI or Gemini (that one shows empty-excluded-note): "Write a few lines and similar notes will appear here."
  - empty-below-threshold: results exist but all are under Minimum similarity: "No notes above the minimum similarity (0.50)."
  - empty-excluded-note: the open note is excluded and the provider is OpenAI or Gemini, so it is not embedded on the fly (frontmatter-exclusion spec §2.1): "This note is excluded from the index, so it isn't sent to OpenAI." (or Gemini); with a local provider it shows results like partial-not-indexed
  - loading-indexing: the search found nothing while notes are queued for indexing: "Indexing your vault: N notes left. Results fill in as notes are indexed." N follows the status bar's "N to index"; while it shows, the panel searches again at most every 10 s as N drops (results replace the line), and once more when the queue empties; a "No similar notes found." panel switches to this line when notes become queued
  - partial-not-indexed: the open note has no indexed chunks yet; results come from an on-the-fly embedding
  - error-search: reading the note or the search itself failed; the previous results are cleared and the results area shows "Couldn't search for similar notes. Reopen the note to try again, or restart Obsidian if it keeps happening." Reopening the note searches again.
  - error-embedding: on-the-fly embedding failed; Notice plus "Couldn't analyze this note. Check the model in Settings, then reopen the note."; when the model server is the cause (not reached, 5xx, no answer in time, a limit), the line of error-model-unreachable, error-model-server or error-model-limit instead, ending "then reopen the note."
  - error-model-download: the built-in model could not be downloaded (network error); red, held for every note until the next model load: "Couldn't download the model. Check your connection, then reopen the note."; opening a note starts the failed load again (→ loading-downloading)
  - error-model-unreachable: a cloud or Ollama model load reached no server (no internet at start, Ollama not running, a wrong server address); red, held for every note until the next model load: "Couldn't reach the model server. <what to check>, then reopen the note." with "Check your internet connection" (OpenAI's own address, Gemini), "Check the server URL and that the server is running" (an OpenAI-compatible server at a typed address) or "If you use Ollama, check that it's running" (Ollama); the last two have the `Open settings` button; opening a note, or the network coming back, starts the failed load again (→ loading), and repeated failures share one Notice a minute
  - error-model-server: the model server failed the load with an error of its own (5xx) or gave no answer in time; red, held for every note until the next model load: "The model server had an error. Wait a moment, then reopen the note." or "The model server didn't answer in time. Wait a moment, then reopen the note.", no button; opening a note starts the failed load again (→ loading), and repeated failures share one Notice a minute
  - error-model-limit: the server refused the model load for a rate or usage limit (429); red, held for every note, no button: "OpenAI's usage limit was reached. Check the limits in your OpenAI account, then click the Similar Notes icon in the status bar and choose Retry." ("Gemini's", or "The model server's" for Ollama and a typed address; "rate limit ... Wait a moment" when the answer says so; "then restart Obsidian" on a phone or tablet). Opening a note does not load again
  - error-model-load: any other failed model load (wrong model name, a cloud or Ollama server that refused the request); red, held for every note: "Couldn't load the model. Check the model in Settings."; changing the model in settings fills the panel without reopening the note
  - → hover-preview (overlay): Cmd+hover a result
  - → note-footer (replace): open a result; a press on the similar passage under an expanded result opens the note at that passage (`docs/obsidian-host-integration-spec.md` §9)

- screen: sidebar | states: loading, loading-downloading, empty, empty-no-note, ideal, ideal-linked, ideal-expanded, error-model-download, error-model-unreachable, error-model-server, error-model-limit, error-model-load, error-search
  - 무엇을 보여주나: same list as note-footer for the note in the most recently used main-area markdown tab (`docs/sidebar-toolbar-spec.md`) or in the selected canvas card, or shown by another plugin's view, then without Link buttons (`docs/obsidian-host-integration-spec.md` §10), in a right-sidebar leaf (sidebar result count setting), under a toolbar row with two buttons (`docs/sidebar-toolbar-spec.md`)
  - 행동: same as note-footer; Expand all / Collapse all (hidden in empty); Semantic search…
  - error-search: the same failure line and retry path as note-footer.
  - empty-no-note: no note to follow (no markdown editor open, or the main-area tab used last is a canvas, PDF or image): "Open a note and similar notes will appear here."; the previous results are dropped
  - ideal: rows collapsed (default mode); per-row chevrons open single rows
  - ideal-expanded: after Expand all every row shows its preview; the mode stays when the active note changes, results refresh or Obsidian restarts (saved in the view state), until Collapse all. Per-row toggles hold while the same note's results refresh and reset on note switch
  - → hover-preview (overlay): Cmd+hover a result
  - → search-modal (modal): Semantic search button (Enter or Space too)
  - → sidebar (back): close the leaf

- screen: hover-preview | states: ideal
  - 무엇을 보여주나: Obsidian's native page preview of the hovered result (Page Preview core plugin)
  - → note-footer (back): move the pointer away

- screen: search-modal | states: empty, partial-short-query, loading, ideal, empty-no-results, error-search
  - 무엇을 보여주나: query box and results ranked by meaning
  - 행동: type, move selection, open (same modifiers and middle click as note-footer, also with Enter), create a note from the query
  - 오류에서 (error-search): Notice "Similar Notes: search failed. Check your model settings and try again." (or, when describeSearchFailure knows the cause, "Similar Notes: search failed: <cause>"; a status alone names only what it means: 401 authentication, 403 refused access, 404 model or API address, 429 usage limit, 5xx except 501 an error of the model server and 408 or a request timeout no answer in time, both with "Wait a moment and try again."; the key, the model alone, or waiting out a 429 only when the response body says so; a request that reached no server names what to check by whose address it was: OpenAI's own address or Gemini says "couldn't reach the OpenAI server. Check your internet connection." (or "the Gemini server"), an OpenAI-compatible server at an address the user typed says "couldn't reach the server at <URL>. Check the server URL and that the server is running.", and Ollama says "couldn't reach the model server" with the Ollama hint for any request that reached no server (refused, host name not resolved, no route, timed out, no network); after a model load that met a rate or usage limit, the panel's limit line, which says how to load again; a model that is still being downloaded or loaded, or could not be downloaded, is named as such (panel-empty-states-spec, "Model load"); the failed model load ("Current model" line, start notice) uses the same sentence; never the raw error, unlike the "Test connection" notice, see settings) once per open modal (again after a search succeeds or on reopen, never a global cooldown), the modal stays open; edit the query or close. empty-no-results does not show for a query whose search failed
  - creating the note fails (the file system refuses the name, e.g. too long): Notice "Similar Notes: could not create <file name>: <error message>", and the modal stays open with the query so it can be shortened or changed
  - empty-no-results shows only after the search for the current query has finished; while a newer query waits for its search, the previous results (or nothing) stay
  - results always belong to the query in the box: an earlier query's search that answers after a newer query was searched, or after the query was cut below the minimum length, is dropped (no results, notice or empty line from it)
  - results follow the vault while they are on screen: a deleted note's row goes away and a renamed note shows and opens under its new name; a note the index still has under an old path is not shown. Opening a path no note has any more would make Obsidian create an empty note there
  - keys pressed while an input method is composing (Japanese, Chinese, Korean) belong to it: Enter commits the text and opens nothing, the arrows pick a candidate
  - → search-modal (back): Esc
  - → sidebar (back): Esc when opened from the sidebar button; focus returns to that button

- screen: link-suggest | states: loading, ideal, empty-no-results, error
  - 무엇을 보여주나: popup under the cursor with notes similar to the words typed after the trigger
  - 입력기로 친 여는 글자: with a Japanese or Chinese input method on, the `;` key types the full-width `；`. `；；` (or a mix) opens the popup like `;;`, and picking replaces it the same way. A one-character trigger is not matched this way, because `；` alone is ordinary punctuation in those languages.
  - 열리지 않는 곳: inside a fenced code block (``` or ~~~, also one opened on a list marker line or inside a quote; an unclosed one runs to the end of the note): no popup and no search request, because code often holds the trigger itself (`for (;;)`) and a link there is not a link. Also in an excluded note while a cloud API is in use, because the words after the trigger are that note's text (the "Path patterns" setting says so); with a local model it opens there. Inline code, code indented by four spaces without a fence, and frontmatter still open it
  - 오류에서 (error): the same Notice as search-modal error-search (searchFailureNoticeText), once per trigger (the note, line and column of the `;;`; again after a search succeeds, for a new trigger, or after the cursor leaves the `;;` (no trigger before the cursor, or the query erased) and it is typed again, even at the same place), and no popup
  - 행동: pick (inserts a link), Cmd+hover preview
  - → link-suggest (back): Esc or keep typing past the trigger

- screen: status-bar | states: ideal, loading-downloading, loading-indexing, partial-errored, error
  - 무엇을 보여주나: model download %, "N to index", or idle; menu with Indexed X/Y notes, errored count, model and provider
  - 행동: open the menu
  - 오류에서: a warning triangle with no text; the menu shows the last error ("⚠ <cause>", the cause the load's Notice names). When trying again can fix it without a settings change (the model server was not reached, or failed with 408, 429, 5xx or no answer in time, any provider; the built-in model download failed; any failed Ollama load, also one the server answered with an HTTP error) the menu has Retry, which starts the model load again and shows its failure Notice each time. Otherwise fix the provider in settings, then Retry errored notes

- screen: settings | states: ideal, ideal-mobile-warning, partial-unapplied-model, partial-needs-reindex, partial-unmatched-rule, ideal-trigger-off, error-test-connection
  - 무엇을 보여주나: model provider and model (the ⓘ after "Current model" says, on hover or a press, that the model is not synced), display options, link-suggestion trigger (empty trigger turns it off), index exclusions with preview and Apply rules (Path patterns also shows what was added when an excluded folder was renamed; a Notice says so at the rename, `docs/frontmatter-exclusion-spec.md` §2.2), usage stats, Reindex and Clear
  - partial-unapplied-model: the selected provider or model settings have a change waiting to be applied
  - partial-needs-reindex: "Include frontmatter" or "Content patterns" was changed while notes are indexed; a line under that setting says it applies to edited notes and that Reindex applies it to all. "Content patterns", far from "Reindex notes", also has a Reindex button there
  - partial-unmatched-rule: a path pattern names nothing in the vault, or a frontmatter rule matches no note; a line under that field names the rules (`docs/frontmatter-exclusion-spec.md` §4). It follows when the field is left or the tab is opened
  - 오류에서 (error-test-connection): the "Test connection" button answers with one Notice, and the settings stay as typed so they can be fixed and tested again.
    - OpenAI-compatible and Gemini: a cause the search failure notice can name (rejected key, missing model, usage or rate limit, no server reached; see search-modal) is said in the same words, "Test failed: <cause>". No answer in time is "Test failed: the model server didn't answer in time. Wait a moment and try again."
    - Any other failure shows the error as it came, "Test failed. <error>", also a 5xx that a search would name only as an error of the model server. This differs from a search on purpose: Test is where the user finds out what the server says.
    - Ollama has its own sentences: a missing model says to pull it with "ollama pull <model>" or pick another; any other error the server answered with is "Test failed. The server said: <its error text>"; an answer without an embedding is "Test failed. Invalid embedding response from Ollama"; no server reached names the URL and says to check it and that Ollama is running. No answer in time is the sentence above
  - "Copy environment info" copies text meant for a public issue: platform, CPU and memory (desktop only), Obsidian and plugin versions, provider and model, WebGPU, Include frontmatter. Add a line there only if anyone may read it; the note text, note names, exclusion patterns and API keys are not in it.
    - With Ollama and OpenAI it also has the server address, because a user name, password, key or account name can sit in it, only in part: the login, everything from the first `?` or `#`, and each path part that is not a usual one (`v1`, `api`, `openai`, `embeddings` and the like, `COMMON_PATH_PART` in `environmentInfo.ts`) are taken out. A path part leaves "…" in its place, and the line ends with "(login, query or part of the path removed)": `https://me:pw@host/sk-abc/v1?key=1` becomes `https://host/…/v1 (login, query or part of the path removed)`. The host and port always stay. An address with nothing to take out is copied as typed.
    - An address with an "@" that is not a login the URL parser can separate (`me:pw@host/v1` without `https://`, a password with `/`, `?` or `#` in it) is not shown at all, "(not shown: it may hold a password)": where the password ends would be a guess.
  - 행동: edit the provider and model settings and apply them, edit exclusions, Apply rules, Reindex, Clear, Copy environment info
  - → load-model-modal (modal): apply when the model settings have a change
  - → settings (back): close settings
  - → settings (push): Obsidian settings search result (Obsidian 1.13+; rows come from `getSettingDefinitions()`, provider rows only for the selected provider, the Model provider row also matches provider names, API key and Server URL; exclusion rows also match Exclude folders/files, Exclude by property, YAML, Exclude content; opening a result scrolls the tab to that row, no lasting highlight, checked in Obsidian 1.15.1 2026-11-19)

- screen: load-model-modal | states: loading, ideal, error
  - 무엇을 보여주나: confirmation and progress for switching model (re-embeds the whole vault)
  - 오류에서: close and fix the model id or provider
  - → settings (back): close

## Reproduction (PluginSandbox)

The vault `~/Obsidian/PluginSandbox` is disposable test data.

Install the build into the test vault:

```bash
npm run build
cp main.js manifest.json styles.css ~/Obsidian/PluginSandbox/.obsidian/plugins/similar-notes/
PATH="$PATH:/Applications/Obsidian.app/Contents/MacOS"
obsidian vault=PluginSandbox plugin:reload id=similar-notes
```

Synthetic repro for T1 note-footer `ideal` (requires the Obsidian app running with PluginSandbox open):

```bash
V=~/Obsidian/PluginSandbox
printf '# Coffee brewing\nPour-over coffee needs a medium-fine grind and 93C water.\n' > "$V/ux-coffee-a.md"
printf '# Espresso notes\nEspresso coffee uses a fine grind and high pressure.\n' > "$V/ux-coffee-b.md"
obsidian vault=PluginSandbox open path="ux-coffee-a.md"
# wait for indexing (status bar idle), then count footer results:
obsidian vault=PluginSandbox eval code="document.querySelectorAll('.search-result-file-title').length"
```

| Pair | How | Kind |
|---|---|---|
| note-footer ideal, ideal-linked | two related notes as above; for linked add `[[ux-coffee-b]]` to note a | auto |
| note-footer empty | a note about a topic no other note shares, after indexing finishes | auto |
| note-footer empty-below-threshold | Minimum similarity = 1 in settings, reopen the note | auto (settings via `data.json` + plugin:reload) |
| note-footer empty-unwritten | create an empty note and open it | auto |
| note-footer loading-indexing | Reindex, then open a note right away (large vault so the queue is still long) | auto (timing-dependent) |
| note-footer empty-excluded-note | Path patterns `ux-*` and provider OpenAI (any key; no call is made), Reindex, open note a | auto |
| note-footer partial-not-indexed | same with the built-in model | auto |
| note-footer, sidebar error-search | Close the chunk store's connection, then reopen the note; after the store is initialized again, open the same note and check that it searches again | auto (Vitest with the real store lifecycle; not checked in the running app) |
| note-footer error-embedding | provider OpenAI with an invalid key | manual (key entry) |
| note-footer ideal-collapsed, hover-preview | click the header; CDP `Input.dispatchMouseEvent` with Cmd (`CLAUDE.md` § UI verification) | auto (CDP) |
| sidebar * | command `similar-notes:show-similar-notes` then as note-footer | auto |
| sidebar loading | disable then enable the plugin with a note open; read the sidebar within the first 2 seconds | auto (timing-dependent) |
| sidebar empty-no-note | sidebar open, then close every note tab (or open a PDF, or a canvas with no note card selected, in the main area) | auto |
| sidebar ideal-expanded | sidebar ideal, then click `.similar-notes-sidebar-toolbar [aria-label="Expand all"]` via eval | auto |
| sidebar → search-modal → sidebar | click `[aria-label="Semantic search…"]` via eval, then CDP Escape; read `document.activeElement` | auto (CDP) |
| search-modal * | command `similar-notes:semantic-search`, then CDP `Input.insertText` | auto (CDP) |
| link-suggest * | focus editor, CDP `Input.insertText` `;;coffee` | auto (CDP) |
| status-bar loading-downloading | first install of a builtin model not cached yet | manual (network, one-time) |
| note-footer, sidebar loading-downloading | first install of a builtin model not cached yet; open another note while it downloads | manual (network, one-time) |
| status-bar loading-indexing, ideal | command `similar-notes:reindex-all-notes` | auto |
| status-bar partial-errored, error | invalid provider URL (Ollama on a closed port) | auto |
| settings ideal-mobile-warning | only on a phone (`Platform.isMobile`) | not reproducible on desktop |
| load-model-modal * | change the model settings in settings, then `Load & Apply` or `Apply Changes` | manual (button in settings UI) |

The note-footer states empty-unwritten, empty-below-threshold, empty-excluded-note, loading-indexing, error-embedding and ideal were rendered in Obsidian with runtime overrides for the cloud provider, threshold and a failing embedding. The other states remain subject to the reproduction conditions above.
