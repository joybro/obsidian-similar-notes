# Obsidian Host Integration Specification

How the plugin uses Obsidian's own facilities where a browser API or a
plugin-side shortcut would also work. Each choice changes something a user
can see, so it is recorded here rather than only in code comments.

## 1. Ollama requests use `requestUrl`

Every call to an Ollama server (model list, model info, embeddings,
connection and model tests) goes through Obsidian's `requestUrl`, not the
browser `fetch`.

- `requestUrl` is not subject to CORS. A desktop or phone pointing at an
  Ollama server on another machine on the LAN works without setting
  `OLLAMA_ORIGINS` on that server. With `fetch` the request was blocked
  unless the server's allowed origins included Obsidian's.
- Requests pass `throw: false`, so 4xx/5xx responses still reach the
  client's own status checks and produce the same error messages as before
  (`Failed to generate embedding: HTTP <status>. <body>`).
- Obsidian's plugin review asks plugins to use `requestUrl` for network
  calls.

The OpenAI-compatible and Gemini clients are out of scope for this section.

## 2. The sidebar view survives a plugin reload

`onunload` does not detach the Similar notes sidebar leaves. When the
plugin is disabled and enabled again, or updated, Obsidian restores the
sidebar in the same place. Detaching the leaves on unload closed the
sidebar on every update, and Obsidian's plugin guidelines ask plugins not
to detach their leaves.

Obsidian does not await `onunload`; service teardown runs as one async
step after it returns, and a failure there is logged, not thrown.
Before that step the settings tab stops following the index counts: they
reach it up to 250 ms late (`docs/indexing-status-spec.md` §4.6), and a count
after the index is released only logs an error.

A model load still running at unload (the startup load or the download
retry) is not waited for either, nor is the index open that follows it.
When either ends, the unloaded instance does not open the index (after a
model load) and does not restart its indexing loop, whose stores are
closed (`src/__tests__/unloadDuringModelLoad.test.ts`). With the built-in
model the unload already makes such a load fail; the guard covers a load
that still succeeds.

The index worker can also be terminated while its remote constructor, initial
log-level request or database open is pending. These requests reject with
`ResourceReleasedError` on disposal or replacement, and a superseded
initialization cannot install its worker proxy over a newer one.

The services themselves are built after layout ready and the build awaits
IndexedDB, so it can also end after the unload. The unloaded instance then
registers no view, status bar item or command, loads no model, and
releases what was built (`src/__tests__/unloadDuringServiceBuild.test.ts`).

Because the restored sidebar keeps the old view, the instance that was
turned off can stay referenced, and with it its IndexedDB connections.
Teardown closes the main-thread connections (mtimes, errored notes; the
chunk database lives in the index worker, which is terminated), and every
connection closes itself on `versionchange`. A connection left open blocks
a `deleteDatabase` or a version upgrade, and the next instance's open
queues behind that request forever: the plugin then loads with no status
bar and no results (seen with the sidebar open: turn off, delete the index
databases, turn on).

The browser can also close a connection on its own (a full disk, other storage
trouble, an app put in the background on a phone). It fires `close`, and every later
transaction on that connection throws. The next read or write then opens the
same database again (`src/infrastructure/IdbConnection.ts`), so notes keep
being saved without a restart. A connection closed on purpose, by the
teardown or on `versionchange`, stays closed. If the browser removed the
database as well, the reopen fails and creates nothing: a new empty one would
hold only the notes saved from then on, while the other databases still list
every note as indexed.

A chunk database that is gone is rebuilt at the next start, with no setting or
command. The start opens a new empty chunk database; when the note metadata
lists indexed notes but not one body row is stored, the metadata is cleared and
every note is indexed again, as on a first install
(`src/__tests__/interruptedModelChange.test.ts`). When all three databases are
gone, nothing lists a note as indexed, and the start is a first install. A vault
whose indexed notes all have no indexable text matches the same condition and
is queued again at each start; those notes send no embedding request.

## 3. The editor drop handler defers to earlier handlers

The `editor-drop` handler that turns a dragged Similar notes result into a
link does nothing when the drop event is already `defaultPrevented`
(another plugin or Obsidian took it). It also does nothing unless the
dragged `[[path]]` resolves to a file (`TFile`), so a dropped folder path
or a stale path is left to Obsidian's default handling.

## 4. Notes already open at startup get results

Services start in `onLayoutReady`. By then Obsidian has already restored the
workspace and fired `file-open` and `active-leaf-change` for the restored
notes, while the handlers still had nothing to call. Without a catch-up, the
note open at startup showed no bottom panel and the sidebar said "No similar
notes found." until the user switched notes, on desktop and mobile alike.

As soon as the services exist, before the model is loaded, the plugin
therefore attaches a bottom view to every open markdown leaf that does not
have one yet and handles the active file as if it had just been opened. The
model is not usable yet, so the panel waits on the "looking" or "downloading"
line (panel-empty-states spec, "Model load") and the search for the active
file runs when the model and the index are ready. Leaves that gained a view
from an event during initialization keep it (no duplicate panel).

## 5. The bottom panel follows the note's backlinks between modes

The bottom panel sits right before Obsidian's own "Linked mentions" block
(the `.embedded-backlinks` element of the note view), in
the editing view and in the reading view alike.

Obsidian keeps one backlinks element per note and moves it when the note
switches modes: in the editing view it lives in the editor (`.cm-sizer`), in
the reading view in the preview footer (`.mod-footer`, the preview
renderer's `footer.el`, which is off the page until the reading view is
drawn). The panel used to be inserted next to the backlinks once, at
creation, so switching a note to the reading view left the panel behind in
the hidden editor, and a note opened straight into the reading view got no
panel at all.

The panel therefore:

- looks for the backlinks element in the view and, when it is not on the
  page, in the reading view footer;
- watches both places and moves itself right before the backlinks whenever
  Obsidian moves them, so it shows in whichever mode the note is in.

Obsidian 1.15.1 keeps that element in every markdown view even when the
Backlinks core plugin is off or "Backlinks in document" is off (the element
stays, empty or hidden), so the panel shows in those vaults too. A view with no backlinks
element at all gets no bottom panel; the sidebar is unchanged.

## 6. The panel follows the vault and the index

Users act on what the panel shows: they delete a duplicate or rename a note
they found there. The lists used to be renewed only when the open note itself
was edited, so the row of a deleted note stayed, also after coming back to the
note, and a renamed note kept its old name.

- When a note in the shown list is renamed or moved, its row shows the new
  title, path and tooltip at once. No search runs: the order does not change.
  Moved to an excluded place, the row goes away.
- When a note in the shown list is deleted, its row goes away at once. When
  the queue of notes to index has emptied, the panel searches once more, so
  the next best note takes the free place. Deleting many notes runs that
  search once.
- Only the row of the note an event is for is touched. Renaming a folder sends
  one event per note, and a note whose own event has not come yet can be
  missing from the vault under its new path; looking up every row dropped
  those rows until the next search.
- With panes side by side, only the active note is searched, but the lists of
  the other panes are on the page too and their rows can be clicked. They
  follow renames and deletions the same way, without a search: the next note
  already found takes the free place. Before, the row of a deleted note stayed
  there and clicking it created an empty note with that name.
- The "linked" tag follows the links of the note the list is for, in every
  pane that shows it, without a search. The signal is Obsidian's `resolve`
  event: it comes once the links of a saved note are known, also when a
  property changed, when another device or plugin wrote the note, or when the
  target of a link is made or renamed later. The kept list of the note is
  updated too. Before, the tag waited until the note was indexed again, and a
  pane beside the active one did not follow at all: its row kept the Link
  button, and pressing it added the same link a second time.
- A pane beside the active one does not keep the list of a note it has left.
  Obsidian sends no `file-open` when such a pane gets another note (only
  `layout-change`), nor when the active note is opened in another pane. On
  `layout-change` each lower panel looks at its pane's note again: the active
  note's list shows in every pane that has that note, and a pane with a note
  not searched yet keeps only the title until it is selected
  (`docs/panel-empty-states-spec.md`). In the active pane the previous rows
  stay until the new note's results arrive, since a search is on its way. When
  the user goes to another pane before that, `active-leaf-change` makes the
  panels look again too: the pane is left with the title only, not with the
  rows of the note before.
- A tab closed while a sidebar has the focus brings another note to the front,
  with a `layout-change` and no `file-open`. The sidebar went on showing the
  list of the closed note, whose Link buttons answered "The current note has
  changed" from then on. A moment after each `layout-change` the note in front
  is compared with the one opened last, and searched if it is another.
- The panel keeps the lists of the last 20 notes, so going back and forth
  between notes does not search again. A kept list is only good for the index
  it was found on: when the indexed text of any note has changed, all kept
  lists are dropped. They used to be kept until the note itself was edited,
  so a similar note written since was missing on return, an edit that was
  indexed after leaving and coming back never reached the list, and "Reindex
  all notes" with another model left the lists of the old one. The search on
  return reads stored vectors; only a note without any (excluded, or not
  indexed yet) is embedded again.
- A kept list is read against the vault as it is now: titles are resolved
  again, and a list that lost a note to a deletion is searched again.
- The open note is remembered as a file, not as a path. Obsidian sends no
  `file-open` when the open note is renamed, it only changes the path of the
  same `TFile`. Compared by path, every result found after the rename looked
  like one for a note already left, and the panel stopped following what was
  written until the note was opened again.

## 7. A settings change shows in every panel at once

A setting that decides what a result list shows takes effect on the lists
already on the page, in the sidebar and in the lower panel of every pane. The
settings are: both result counts, minimum similarity, note display mode, title
property, the Link button, the source chunk, path patterns and frontmatter
rules.

- Before, a pane beside the active one kept its old list for every one of
  them until it was selected. In the active pane, a raised sidebar count and
  exclusions waited until the note was opened again, although the setting says
  excluded notes disappear "starting right away". The source chunk did not
  show even then, because the kept list was served again.
- The result counts and the source chunk need more than the kept list holds,
  so the kept lists are dropped and the search runs again. Every other setting
  is applied to the kept list without a search: the exclusion fields are saved
  on every key press.
- A pane beside the active one redoes only a list it already shows. A pane
  whose note has not been searched yet still waits until it is selected, and a
  search that fails leaves the pane's list as it was.
- Other settings (usage counts, model information) do not touch the panels.

## 8. Links follow Obsidian's link settings

Every link the plugin writes into a note is the one Obsidian itself would
write there (`fileManager.generateMarkdownLink`): the Link button, a dragged
result, a picked link suggestion and Alt+Enter in semantic search.

- With "Use [[Wikilinks]]" off (Settings → Files and links), all four write
  `[Note](Note.md)`. Before, only the Link button did, and the other three
  wrote `[[Note]]`, so one plugin put two kinds of link in the same note.
- With wikilinks on (Obsidian's default) nothing changes, for each choice of
  "New link format".
- What a dragged result carries stays `[[full path]]`: it is only read back by
  the drop handler (section 3), and is what another app gets.

The Link button puts its link on the line after the note's last line, so links
added one after another stay together. Where the last block would take that
line in, it leaves a blank line first (`gapBeforeLinkAtEnd`):

- a block with a name (`^name`): the name counts only at the end of its block,
  so the link made it plain text and every link to that block was broken;
- a footnote, a list item, a quote or a callout: the link became part of it;
- HTML: Obsidian shows what follows as text, so the link was no link.

The text decides, not Obsidian's cache, which is behind while the user types. A
blank line too many is harmless, so a doubtful last block gets one. A code
block or a comment left open at the end of the note still takes the link in.

The row says "linked" at once. A link undone before Obsidian saved the note
never reached its link records, and no event would come to take the tag back:
5 seconds after the press the records are read once more, and the Link button
returns when the link is not there.

## 9. Results open where an Obsidian link would

A click on a result, and Enter in semantic search, open the note in the place
Obsidian's own links use for the same keys (`Keymap.isModEvent`). `Mod` is Cmd
on macOS and Ctrl elsewhere.

| | Opens in |
|---|---|
| click, Enter | the current tab |
| Mod, middle click | a new tab |
| Mod+Alt | a new pane beside it |
| Mod+Alt+Shift | a new window |

- Before, every combination with Cmd or Ctrl opened a new tab, a middle click
  did nothing, and in semantic search Mod+Alt inserted a link.
- Cmd or Ctrl that is not the platform's own `Mod` keeps opening a new tab, as
  it always has here.
- In semantic search Alt alone still inserts a link and Shift+Enter still
  creates a note.
- In semantic search the first result is the chosen one until an arrow key or
  the mouse chooses another. Only a mouse that moves does: a row that is drawn
  or scrolled under a mouse nobody moved is not chosen, as in Obsidian's quick
  switcher.

A press on the similar passage under an expanded result opens the note at that
passage, with the same keys, the way a press on a match in Obsidian's own
search does (`eState.match` of `openLinkText`). The passage has always looked
like such a match, and a press did nothing.

- The place is where the passage stands in the note now. When the whole passage
  is no longer there (edited since it was indexed, or a content pattern took a
  part out), the first of its lines of 20 characters or more that is still in
  the note tells the place; with none left the note opens at its top.
- The part of the open note ("Source") is no target: it is on screen already,
  and it does not light up under the pointer or a finger.
- The title of a result still opens the note where Obsidian opens it.

### 지도 변경분

- `note-footer`와 `sidebar`의 결과 메뉴는 `Open in new tab` 다음에
  `Open to the right`, `Open in new window` 순으로 지원하는 항목만 표시한다.
  각 항목은 위 표의 Mod+Alt, Mod+Alt+Shift와 같은 위치에 연다.
- `search-modal`의 단축키 안내에는 두 항목을 추가하지 않는다. 분할 하나만
  추가해도 기본 테마에서 폭 698px인 안내 영역이 한 줄에서 두 줄로 늘어난다.
- Obsidian이 제공하는 `canSplit`, `canPopoutWindow`를 열 때마다 우선한다.
  값이 없는 버전에서는 폰 이외에서 분할을, 데스크톱 앱의 데스크톱 모드에서
  새 창을 표시한다. 접는 폰은 펼쳤을 때 분할 가능 여부가 달라질 수 있다.

## 10. A note in a canvas card or another plugin's view is the note in use

A canvas shows notes as cards, and a card can be written in. Obsidian counts
the note of the selected card as the active file (its backlinks pane follows
it), but there is no markdown view for it, only `workspace.activeEditor`.

- The sidebar shows the list of the note in the selected card, and follows what
  is written there. It used to say "Open a note and similar notes will appear
  here." while the user was writing in one.
- The Link button writes into the card's editor while it is being edited, and
  into the file when the card is only selected. In a card narrowed to a heading
  the editor holds that section alone, so the link goes to the end of it.
- Alt+Enter in semantic search inserts at the cursor of the card. It used to ask
  for a note in edit mode. `;;` always worked in cards.
- A press in the sidebar takes `activeEditor` away without a `file-open`, though
  the card stays open for editing. So the card is remembered at `file-open`
  (`rememberCard`) until the next one: another card, the canvas itself, a card of
  plain text, another tab. A card whose canvas has left the screen no longer
  counts: its editor would accept text and lose it.
- There is no lower panel in a card.

A note opened in the view of another plugin (a Kanban board, a drawing) has no
markdown view either. The sidebar shows the list of that note, as the backlinks
pane does, but without Link buttons: such a file can end with the plugin's own
data, and a link after it could break it. It used to keep the list of the note
before, whose Link buttons were refused.

## 11. Verification

- `src/adapter/ollama/__tests__/OllamaClient.test.ts` covers the
  `requestUrl` calls and the error paths.
- Sections 2 and 3 are checked by hand in a test vault: reload the plugin
  with the sidebar open and confirm it reopens in place; drag a result into
  a note and confirm one link is inserted.
- Section 4: `src/application/__tests__/BaseViewManager.test.ts` covers the
  catch-up attach. By hand: with a note open, reload Obsidian and confirm
  the bottom panel and the sidebar show results without switching notes.
- Section 5: `src/application/__tests__/BottomPanelAnchor.test.ts` covers
  finding the backlinks in either place and following them across mode
  switches. By hand: open a note in the reading view and switch it between
  modes; the panel shows above "Linked mentions" in both.
- Section 6: `src/application/__tests__/panelFollowsVault.test.ts`,
  `renamedOpenNote.test.ts` and `panelFreshLists.test.ts` beside it. By hand:
  with a note open, rename and delete notes listed in its panel; then create
  a note, rename it while it is open, write a sentence and wait for results.
- Section 7: `src/application/__tests__/panelSettings.test.ts`. By hand: with
  two notes side by side, change each setting and compare both panels.
- Section 8: `src/editor/__tests__/insertedLinkFormat.test.ts`. By hand: turn
  "Use [[Wikilinks]]" off, then insert a link in each of the four ways.
  `src/utils/__tests__/linkAtEnd.test.ts` covers the blank line. By hand: end
  a note with `Text ^name`, press Link, and follow a link to `#^name`.
- Section 10: `src/utils/__tests__/viewUtils.test.ts` and
  `src/components/__tests__/noteLinkAction.test.ts`. By hand: put a note on a
  canvas, write in the card, then use Link in the sidebar and Alt+Enter in
  semantic search.
- Section 9: `resultRowHandlers.test.ts`, `SearchResultRow.test.tsx` and
  `SemanticSearchModal.rowActions.test.tsx` in `src/components/__tests__/`,
  and `src/utils/__tests__/findPassage.test.ts`. By hand: expand a result that
  is a long note and press its passage, in both views.
