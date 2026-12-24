# Title property spec

How result rows can show a note's frontmatter title instead of its file name.

## 1. Why

Some vaults name files by timestamp or id (Zettelkasten) and keep the readable
title in frontmatter (`title:`, `aliases:`). Rows that show `202412150931`
cannot be read without opening each note.

## 2. Setting

- `titleProperty: string`, default `""` (empty). Empty keeps today's behavior:
  rows show the file name. Existing users see no change.
- Settings tab, right under "Note display mode": text field "Title property",
  placeholder `title`.
- Leading and trailing spaces in the field are ignored.

## 3. Which text a row shows

For each result file, read its parsed frontmatter from Obsidian's metadata
cache (never raw YAML) and take the value of `titleProperty`:

1. a string with non-space text: that string, trimmed;
2. a list: the first entry that is such a string (so `aliases` works);
3. anything else (missing, empty, number, object): fall back to the file name.

The resolved text replaces the file name wherever "Note display mode" would
show the file name: "Title only", and "Smart" when it does not switch to the
path. "Full path" still shows the path. The hover tooltip keeps the path, so
the file stays identifiable.

"Smart" switches a row to its path when another row of the same list has the
same resolved text, so two rows never read the same. Text that differs only in
its Unicode form (NFC, NFD) counts as the same. It compares what the rows
show, not the file names: two files named `a.md` and `b.md` with the same
`title:` both show their path, and two files named `index.md` with different
titles show those titles. With an empty `titleProperty` the resolved text is
the file name, so this is the file-name comparison Smart always made.

## 4. Where it applies

- The similar notes panel (sidebar and bottom of note).
- The semantic search modal.

Out of scope: the semantic link suggestions (opened by the editor trigger,
default `;;`, see `docs/ux-map.md` T3) and the `[[wikilink]]` text they insert
keep using file names, since the link target is the file.
The agent export (`docs/agent-export.md`) also keeps the file name in `title`:
an agent pairs it with `path`, and a display setting must not change the
export contract.

## 5. Freshness

- Changing the setting shows in every panel on the page at once
  (`docs/obsidian-host-integration-spec.md` §7).
- Panel rows are resolved each time a list is shown, also when it comes from
  the panel's cache (up to 20 lists by source note). Editing a result note's
  title property therefore shows up when the user comes back to the note that
  lists it. A list already on the page is not watched for property edits.
- A renamed note's row shows the new title at once
  (`docs/obsidian-host-integration-spec.md` §6).
- The search modal resolves on each search.
