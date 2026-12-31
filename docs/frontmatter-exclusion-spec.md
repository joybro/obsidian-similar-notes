# Frontmatter-based file exclusion (#42)

Exclude whole notes from the similarity index based on their frontmatter, so a
note can opt out of indexing from inside the note itself (tag, category link,
or boolean property) instead of requiring a path pattern in settings.

## §1 Rule syntax

Setting `excludeFrontmatterRules: string[]` — one rule per line in the
settings UI. Two forms:

- `key` — exclude when the property exists and its value is not `false` and
  not `null`. Covers marker properties (`noindex: true`, `noindex:` with any
  truthy value).
- `key: value` — exclude when the property equals the value, or (for list
  properties) the list contains it. Covers `tags: noindex`,
  `categories: [[Private]]`, `embed: false`.

Matching details:

- Values are compared as strings: rule value `false` matches boolean `false`,
  `123` matches number `123`. Comparison is against Obsidian's **parsed**
  frontmatter (`metadataCache.getFileCache(file).frontmatter`), never the raw
  YAML text — so YAML formatting variants (inline list vs block list, quoted
  vs unquoted) all match the same way.
- `[[Private]]` is a plain string in parsed frontmatter (Obsidian does not
  resolve links in frontmatter values), matched literally. Renaming the
  `Private` note does not update the rule.
- For keys `tag` / `tags`, both sides are normalized: trimmed, leading `#`
  stripped, case-insensitive — mirroring Obsidian's tag semantics. A tag stands
  for the tags nested in it too: `tags: private` excludes a note tagged
  `private/health`, which Obsidian's own search finds for `tag:#private`, but
  not `privateer` or `work/private`. Tags written on one line of text
  (`tags: private, work`) are each looked at. Obsidian 1.16.2 does not take such
  a line as tags, so this goes further than its search, on purpose: the line
  says what its writer meant, and a missed rule sends the note's text out.
- A tag rule may be written as in Obsidian's search or in a note: `#private`,
  `tag:#private`, `tag: private` and `tags: private` are one rule, whichever of
  `tag` and `tags` the note uses. Several tags in a rule (`tags: private, work`)
  exclude notes with any of them, since no tag holds a space or a comma.
- The property name matches whatever its case, for every key: Obsidian finds
  tags in `Tags:` as well as in `tags:` (`parseFrontMatterTags`, 1.16.2). A rule
  that missed `Private: true` would send a note its owner believes excluded.
  Values other than tags keep their case. When a note has the name in two
  spellings, one matching property is enough.
- Rule values may be wrapped in single or double quotes (stripped), because
  vault frontmatter often quotes link values (`- "[[Private]]"`) and users
  will copy that form into the rule.
- Names and values are compared in one Unicode form (NFC), here and in path
  patterns: `개인` or `Übung` can be stored composed or split, and the two look
  the same on screen.
- The value part splits on the **first** `:` only, so values containing `:`
  work.

## §2 Where the decision is enforced

The authoritative check runs at **processing time** in
`NoteIndexingService.processChange`, not at event/queue time.

Rationale: `metadataCache` is populated asynchronously after vault events. On
`create` (and sometimes early `modify`) the cache for the file may not exist
yet, so an event-time check would silently mis-classify an excluded note as
includable. At processing time (after the indexing-delay debounce and queue
latency) the cache is usually warm, but not always: a note created or synced a
moment ago, or a large vault opened for the first time on a device, can be
processed before Obsidian has parsed it. `getFileCache` then returns `null`,
which reads the same as a note without properties, and an entry can also be
older than the text. So the check looks at both: the cached frontmatter, and
the frontmatter in the text that is about to be embedded
(`src/utils/frontmatterText.ts`, with the app's own `getFrontMatterInfo` and
`parseYaml`). Either match excludes the note. The text is read only when there
are frontmatter rules.

`VaultNoteRepository` cuts the frontmatter it finds in the text, for every
note, so properties stay out of the index unless "Include frontmatter" is on.
It does not use the cache's `frontmatterPosition`: an entry older than the text
let newly added properties into the index, and left the first lines of a note
out of it when its properties had just been removed. `splitFrontmatter` follows
the cache on a byte order mark and on lone `\r` line ends, where
`getFrontMatterInfo` alone does not.

Behavior at processing time, for any non-`deleted` change whose file is
frontmatter-excluded: remove the note's chunks from the index and delete its
mtime/hash metadata (for `renamed`, both old and new path), then stop —
exactly the end-state a path-excluded file has. This single check also
converts "user adds the marker to an indexed note" into removal, with no
special queue handling.

`NoteChangeQueue.analyzeSyncNeeds` (startup sync, Apply button, preview) also
applies the check when computing `shouldBeIndexed`: without it, an excluded
note (absent from the mtime store by design) would be re-queued as `toAdd`
on every startup, processed into a removal, and re-queued again next session.
If the cache is still cold during startup sync, the note passes the queue
check and is caught at processing time — self-healing, at the cost of one
wasted queue entry.

Event handlers (`create` / `modify` / `rename`) do **not** check frontmatter
rules; they only keep the existing path-pattern filter. An excluded note's
modify event flows through the queue and resolves to a removal no-op at
processing time.

**A finished rule keeps its notes on the device while it is being changed.**
Settings are saved at every key, so on the way from `Private/` to another rule
the saved one is `Priv`, and from `tags: noindex` it is `tags: noinde`: neither
matches the notes the rule was written for. Until the typing is over (below), a
note's text is sent only if both the rules from before the first key and the
typed ones let it in. `rulesInUse` (`src/utils/noteExclusion.ts`) is that one
decision, and everything that sends note text asks it: indexing, the open note's
own search, and the `;;` suggestions. Search results leave out the same notes.
"Before the first key" means as the user last left the field, whether or not the
rules were applied. When the typing is over only the new rules apply. The
settings tab's own list, counts and Apply rules preview show the typed rules,
since that is what they are for. The earlier rules are kept in memory
(`rulesBeforeTyping`), not in the settings file: closing the app in the middle
of the typing ends it, and the half-typed rule is in force at the next start.

**A rule that is only typed loses no change.** Settings are saved at every key,
so on the way to its final form a rule can match far more notes: `**` matches
every note, `tags` every tagged one. A change dropped meanwhile, by the path
filter at event time or by the check at processing time, is held. When the
typing is over, each held note that is no longer excluded is queued again. The
typing is over when the cursor leaves the field, the settings tab is left, or
Apply rules or Reindex is pressed. A pause does not end it: at `tags: no`, on the way to
`tags: noindex`, a pause would send the very notes the rule is typed for to a
cloud provider. Nor does another window taking the focus (looking up a folder
name). If the app closes first, the startup sync finds the held notes that the
saved rules let in.
"Only typed" means the note was not
excluded by the rules last put in force (startup sync, Apply rules, Reindex). A
note those rules excluded is not queued when a rule goes away: Apply rules adds
it back, unless it is still in the index, which then must not keep its old text.

**A model load that ends in the middle of the typing** queues every note when it
finds no index for its model. It does not put the half-typed rule in force: it
queues the notes that both the rules in force and the typed ones let in, and
holds the rest. The content patterns in force stay as they were too, so the
notes it indexes are held as below.

**Content patterns follow the same idea.** A half-typed one can match all text
(`.` on the way to `.*draft.*`), and a note indexed then has no rows. A note
whose text is taken while the content patterns differ from those last put in
force (startup sync, Reindex) is held with the patterns used. When the typing is
over (as above), each held note taken with other patterns than the current ones
is queued again, unless the rules exclude it. Until then its stored mtime is 0,
so that if the app closes first, the next startup sync reads the note again.
Notes indexed before the typing are left alone: once the pattern has changed, the
setting says Reindex applies it to all notes (indexing-status spec §4.6).

**A content pattern keeps hiding its lines while it is being changed.** Cut
short or emptied on the way to another one, `.*draft.*` would let the lines it
hides reach a cloud provider. Until the typing is over, a character stays out
of the text that is indexed, and of the open note's own search, if either the
patterns from before the typing (as last left by the user) or the typed ones
hide it. Each list is matched against the note's full text, not against what the
other left: once `secret:` is taken out, the `secret:.*` it is being changed to
matches nothing, and the rest of the line would be sent. When the typing is over
only the new patterns apply, and the notes taken meanwhile are indexed again as
above. A typed pattern hides text from the key that makes it match. Text that no
earlier pattern hid can still be sent before that key.

A line that is not a valid regular expression is not saved, and the field is
marked. While the field is being edited the patterns from before still hide
their lines. Once it is left with such a line, that pattern is gone: it hides
nothing until it is written again.

**Apply rules counts removals that are not done yet.** A note whose removal is
waiting or in progress still has its metadata, so it looks indexed. When the
rules let it in again (`**` applied by mistake, then taken back), Apply rules
queues it as added and drops the waiting removal, and the preview counts it.

The same processing-time check also applies the current **path patterns**
(`excludeFolderPatterns`), with the same removal end-state. The event-time
path filter alone is not enough: a change that was already queued (or waiting
out the indexing delay) when the user saved a new pattern, and every note
re-queued by "Retry errored" (`NoteChangeQueue.retryErrored` enqueues errored
paths without filtering), would otherwise reach the embedding provider. This
is what lets the "Path patterns" setting promise that a cloud provider never
receives an excluded note's text.

## §2.1 Exclusion is one-directional (intentional)

Exclusion removes a note as a recommendation *target*: it never appears in
other notes' similar-notes results, because it has no indexed chunks. Opening
an excluded note still shows its own similar-notes panel — the finder
generates an ad-hoc query embedding when no indexed chunks exist. This is
deliberate for local providers and matches how path-excluded notes behave.
Cloud providers skip the ad-hoc embedding as described below.

The exclusion behavior also has these consequences:

- The ad-hoc query embedding applies `excludeRegexPatterns` to the note text
  first (`SimilarNoteCoordinator.getSimilarNotes`), so regex-excluded content
  is never embedded on either side. Before 2026-11-19 the query side embedded
  the raw text.
- With a cloud provider (`openai`, `gemini`) the ad-hoc embedding is skipped
  for excluded notes: `SimilarNoteCoordinator` passes
  `allowAdHocEmbedding: false` to `SimilarNoteFinder`, which returns no results
  instead of embedding. The excluded note's own panel is empty once the
  exclusion is applied (Apply rules, Reindex, or the startup sync); until then
  the note keeps its stored chunks and still shows results, since the skip
  only applies to a note without indexed chunks. Its text never leaves the
  device: before the skip is decided, the frontmatter in the note text is
  checked as well as the cached one, as at processing time (§2). Local providers (`builtin`, `ollama`) keep the panel as
  before. An `openai` provider pointed at a local OpenAI-compatible server is
  still treated as cloud (the URL is not inspected). The "Path patterns"
  setting description states this, including "after you apply the rules".
- With a cloud provider, link suggestions (`;;`) do not open in an excluded
  note (`SemanticLinkSuggest`): the query is the rest of the note's own line, so
  every pause while writing after a `;;` would send that text. The editor's text
  is checked as well as the cached properties, so the rule holds from the moment
  the property is typed. They do not open either when a content pattern hides
  any part of the query in the note's text. The semantic search window is not limited: its query is
  what the user types there, not note text.
  The user can open them in excluded notes again with the setting "Link
  suggestions in excluded notes" (`linkSuggestionsInExcludedNotes`, off by
  default, Display group, shown with a cloud provider only): notes are often
  excluded to keep them out of results (daily notes), not to keep their text on
  the device (issue #63). Its description says that what is typed after the
  trigger is then sent. A content pattern hides its text with the setting on too.
- The results cache (`SimilarNoteCoordinator`, keyed on the source note's
  mtime and dropped when the index changes) does not decide exclusion. Every read and every refresh drops targets
  that are excluded *now* (path patterns or frontmatter rules), and an
  excluded source under a cloud provider bypasses the cache, so an exclusion
  applied after results were cached takes effect on the next open without
  editing the source.

## §2.2 A renamed or moved folder keeps its rule

A path pattern is text. When the folder it names was renamed or moved in
Obsidian, the pattern named nothing any more, and every note in the folder was
indexed as if it were new, and sent to a cloud provider, though the user had
taken no rule away. So when a file or folder gets another path, each pattern that
spells the old path gets a second pattern with the new one (`followRename`,
`src/utils/folderExclusion.ts`), and a notice names the added patterns.

- It also holds for a parent folder: `Areas/Private/` follows a rename of `Areas`.
  And for a file that a pattern names.
- **The old pattern stays.** Rename `Archive` to `Archive 2026` and make a new
  `Archive`: it is excluded as before. A pattern can only exclude, so an old one
  that names nothing does no harm.
- It is added when the new place is excluded already too. Move `Private` into
  `Archive` and later out to `Work`: the rule has to know it as `Archive/Private`
  by then, or its notes are indexed at the second move. Nothing is added when a
  pattern spells the new path already.
- A note or subfolder taken *out* of an excluded folder is included, as before:
  the pattern does not name it, and that is how a user includes it.
- A pattern whose wildcard comes before the renamed part (`**/Private/`), a
  negation (`!Inbox/`) and frontmatter rules are not followed. With `**/_*/`,
  taking the `_` away may be how a user includes a folder. When a folder is
  renamed in place and its notes are excluded no more, a notice says so and names
  the pattern to add. Nothing is said about a folder that was moved, nor about a
  single note.
- The rules change in the rename event itself, before the first await, and the
  check at processing time (§2) reads them then. So the order in which Obsidian
  reports the folder and its notes does not matter. It is no typing: no rule is
  half finished. While one is typed, the rules from before the typing follow too.
- An open "Path patterns" field shows the added pattern. With the old text in it
  the next key would save the rules without the new one.
- **Not covered:** a rename outside Obsidian, or one that a sync tool brings from
  another device. Obsidian reports a deletion and new files, which says nothing
  about where they came from.

## §3 Status accounting

`computeIndexStatus` and `visibleErroredEntries` take an
`isExcluded(path)` predicate (path patterns OR frontmatter rules) instead of
raw glob patterns, so the Excluded bucket and the excluded-files preview
include frontmatter-excluded notes. The preview badges each entry with its
source (`path` / `frontmatter`); a file matching both shows `path` (checked
first, cheaper).

## §4 UI

In the settings tab's exclusion group (renamed "Exclude files from index"):

- **Path patterns** — the existing glob textarea, renamed from "Folder
  patterns" (globs match file paths, not just folders). Internal settings key
  `excludeFolderPatterns` is unchanged (no migration).
  Parentheses in a path pattern are plain characters (`Archive (2023)/` names
  that folder), except where the pair is a group: an extglob (`@(a|b)/`), a
  bare pair with its own `|` (`(a|b)/`), or a regex group (`(?:…)`, `(?=…)`,
  `(?!…)`, `(?<…)`). Bare groups are not advertised, but they worked before
  parentheses became literal; breaking them would silently index folders the
  user had excluded, and send them to a cloud provider when one is in use.
  Besides its glob meaning, a pattern excludes the file or folder with exactly
  that path, with or without the closing slash. So `[2024-01] Work/` names that
  folder, though the brackets are a character range in a glob, and `Private`
  excludes the folder `Private`, though as a glob it is only a file of that
  name. A leading `/` is the top of the vault. This only ever adds to what is
  excluded: a rule that quietly misses its folder sends those notes to a cloud
  provider. `!` at the start stays a negation: `!Inbox/` excludes everything
  outside `Inbox` (and a folder really named `!Inbox`).
- **Frontmatter properties** — new textarea, one rule per line, syntax above.
- Excluded-files preview shows both sources with a badge per row.
- A rule that matches nothing keeps nothing out, and with a cloud provider the
  notes it was meant for are sent. So a line under the field names each such
  rule: a misspelled one, or one whose folder was renamed where §2.2 cannot
  follow it (outside Obsidian, on another device, before that version).
  - Path patterns: nothing in the vault matches, no file and no folder. A folder
    without notes counts as matched. The patterns of a new install
    (`DEFAULT_PATH_PATTERNS`) and hidden folders (`.trash/`) are never named:
    they name nothing in most vaults.
  - Frontmatter rules: no note's properties match. Nothing is said while
    Obsidian has not read every note yet. For a tag rule the line adds that only
    the tags property counts, not a tag in the text.
  - It is worked out when the tab is drawn and when a rule field is left, not at
    every key: half a name matches nothing.
  - When the field is left by pressing something with the mouse, the line comes
    or goes after that press. It comes above "Apply rules", often the next thing
    to press, and would move the button away from under the mouse: the press
    would do nothing. The Reindex line under "Content patterns" waits too.
- "Apply folder patterns" button renamed "Apply exclusion rules"; it syncs
  the index against both path patterns and frontmatter rules (both flow
  through `analyzeSyncNeeds`).
