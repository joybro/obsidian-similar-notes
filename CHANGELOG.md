# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Changed

-   **Built-in model for multilingual notes**: Recommended models now offers `multilingual-e5-small`, and says to choose it if your notes are not in English. If you already use the previous multilingual model, it stays selected.

-   **Each device keeps its own embedding model**: the provider, model, server address and GPU setting are saved with the rest of the plugin's settings, so if you sync the plugin's settings between devices too (in Obsidian Sync this is off by default), a model applied on your computer was also used on your phone from its next start, there with the index of the old model, and the panel could list unrelated notes. Now a model you apply stays on that device, and the ⓘ next to "Current model" says so. Your devices keep the model they use today, API keys and all other settings sync as before, and a new device that gets those settings starts with the model you applied last (a phone starts with OpenAI when that is a built-in model).

-   **Results** · right-click menu: `Open to the right`, `Open in new window`

-   **Go to the similar passage**: expand a result and click the passage to open the note right there, as in Obsidian's own search. The passage looked clickable before, but nothing happened.

-   **Settings say when a reindex is needed**: "Include frontmatter in indexing and search" and "Content patterns" always carried a note about Reindex. It now shows only after you change the setting while notes are indexed, and Content patterns has a Reindex button next to it. Both go away once you reindex.

-   **Settings name an exclusion rule that matches nothing**: a path pattern with a typo, or one whose folder was renamed outside Obsidian or on another device, kept nothing out and nothing told you. A line under "Path patterns" or "Frontmatter properties" now names it. The patterns every new vault starts with, such as `Templates/`, are not named.

-   **A renamed folder that a wildcard rule no longer keeps out**: a rule with a wildcard before the name, such as `**/drafts/*`, stays as it is when you rename the folder in Obsidian. A notice now tells you that the folder is no longer excluded.

### Fixed

-   **An exclusion rule that arrives while a link suggestion is waiting now counts**: with OpenAI or Gemini, the text after `;;` is checked against your current rules once more right before it is sent.

-   **An exclusion rule added on another device is no longer ignored and lost**: this is for you if you sync the plugin's settings between devices too (in Obsidian Sync this is off by default). When changed settings came in while Obsidian was open, the plugin went on with the old ones, and its next save wrote them back over the new ones. With a cloud API that happened after every request, so a note you had just excluded on one device could still be sent by the other, and the rule was gone from the settings file. Changed settings now apply as soon as the file arrives, and a save keeps them. A changed API key is used from the next start.
-   **Without a connection, a phone no longer points to the model settings**: when OpenAI, Gemini or your own server could not be reached from a phone, the notice and the panel said "Check the model in Settings." They now name the connection or the server, and notes that failed for this are tried again once the server answers. On iOS this works with the phone set to English.

-   **"Show in sidebar" and the ribbon icon** open the panel on the first press, also when the right sidebar is closed. The first press used to do nothing you could see.
-   **Writing in a canvas card**: the sidebar now lists the notes similar to the note in the card you are in, with its Link button, and Alt+Enter in semantic search puts the link in the card. The sidebar used to say "Open a note and similar notes will appear here.", and the search asked you to open a note in edit mode.
-   **Notes shown by another plugin**, such as a Kanban board: the sidebar now lists the notes similar to that note, without the Link button. It used to keep the list of the note you were in before.
-   **Closing a tab right after using the sidebar**: the sidebar now moves on to the note that comes to the front. It used to keep the list of the note you had closed until you clicked into a note.
-   **Exclusion rules find the folder you name**: a path pattern now also excludes the folder with exactly that name, such as `[2024-01] Work/`, `Private` without the slash, or `/Private/`. These used to match nothing, so the notes stayed in the index and, with OpenAI or Gemini, were sent there. Accented and Korean names pasted from Finder match too, also in frontmatter rules. If you have a rule like this, those notes leave the index when the plugin is updated.
-   **Renaming or moving an excluded folder in Obsidian** no longer brings its notes into the index. An exclusion rule such as `Private/` went on naming the old folder, so after the rename its notes were indexed and, with OpenAI or Gemini, sent there. The new name is now added to Path patterns, and a notice tells you. This also works for a folder above it and for a single excluded note. It does not cover a rename outside Obsidian or on another device.
-   **Excluding by tag covers nested tags**: the rule `tags: private` now also excludes notes tagged `private/health`, as Obsidian's own search for a tag does, and notes with several tags on one line (`tags: private, work`). You can also write the rule as `#private` or `tag:#private`, which used to match nothing. The notes these rules missed stayed in the index and, with OpenAI or Gemini, were sent there. They leave the index when the plugin is updated.
-   **Enter in semantic search opens the first result**, also when the mouse lies where the results appear. The row under the mouse used to be chosen though you had not moved it, so Enter opened that note, and the arrow keys started from there. Moving the mouse still chooses the row under it.
-   **Links added at the end of a note**: the Link button now leaves a blank line when the note ends with a named block (`^name`), a footnote, a list, a quote or HTML. The link used to become part of that block: links to a named block stopped working, and after HTML the link was only text. If you undo the link right away, the Link button also comes back.
-   **On a phone, the sidebar's "Expand all" and "Semantic search" buttons** can be tapped again. They sat under Obsidian's floating bar at the bottom; now they are above the list.

## [1.12.0] - 2026-12-30

### Changed

-   **`；；` works like `;;`**: with a Japanese or Chinese input method on, the `;` key types a full-width `；`, and link suggestions opened only after you switched the input method off. The full-width form now opens them too.

-   **Results open where an Obsidian link would**: clicking a result with Cmd/Ctrl+Alt now opens the note in a pane beside the current one, and with Cmd/Ctrl+Alt+Shift in a new window; both opened a new tab before. A middle click, which did nothing, opens a new tab. The same keys work with a click or Enter in semantic search, where Cmd/Ctrl+Alt used to insert a link; Alt alone still does.

### Fixed

-   **Changing an exclusion rule no longer sends the notes it keeps out**: settings take effect at every key, so while you changed a path pattern such as `Private/` or a property rule such as `tags: noindex`, a note it excluded that was edited or synced in that moment was indexed, and with a cloud API its text was sent. The rule you had now keeps applying until you leave the field or close the settings. Closing Obsidian in the middle of a change still ends it.

-   **Link suggestions (`;;`) respect content patterns**: with a cloud API they no longer open on text that a content pattern hides.

-   **The sidebar's Link button no longer adds a link you did not choose**: with the note you were reading in its own window, a press on Link in the main window's sidebar first brought that window forward, so the list changed to the note there and the press added another link to that other note. Nothing is written now, and a notice says that the current note has changed.

-   **Typing a content pattern while notes are being indexed no longer empties them**: settings take effect at every key, so on the way to `.*draft.*` the pattern `.` matched all text, and the notes whose turn it was were counted as indexed with nothing in the index. They never appeared in results until you edited them or pressed Reindex. The same happened to every note when a newly chosen model finished loading in the middle of the typing. They are now indexed again with the pattern you ended on, when you leave the field or close the settings.

-   **Changing a content pattern no longer sends the lines it hides**: settings take effect at every key, so while you shortened or cleared a pattern such as `.*draft.*` to write another one, the notes indexed in that moment were taken with the lines it had been hiding, and with a cloud API those lines were sent. The pattern you had now keeps hiding them until you leave the field or close the settings. Then the new one applies, and those notes are indexed again with it.

-   **Typing an exclusion rule while notes are being indexed no longer leaves notes out**: settings take effect at every key, so on the way to `**/drafts/*` the pattern `**` matched every note, and the notes whose turn it was were skipped for good. They were missing from the results until you pressed Apply rules or restarted Obsidian. When a newly chosen model finished loading in the middle of the typing, that could be every note. They are now indexed when you leave the field, close the settings or press Apply rules, if the finished rule no longer excludes them. An edit to a note that a typed but never applied rule excluded for a while is no longer lost either.

-   **Taking back exclusion rules right after applying them brings the notes back**: if you applied a rule that matched too much and removed it while the notes were still leaving the index, Apply rules counted only the notes that had already left, or said that no changes were needed, and the rest left anyway. Pressing Apply rules after you remove the rule now keeps or brings back all of them, and the message counts them.

-   **A new note with a renamed note's old name is indexed**: if you renamed a note, made a new one with the old name and then edited, renamed or deleted the first while both were waiting to be indexed, the new note was left out of the index until you edited it or restarted Obsidian. The same happened when the server refused the renamed note's first request, for example for a rate limit, and the new note's text then showed up in the results under the renamed note.

-   **Your OpenAI key is not sent to another server**: with a saved key, changing only the Server URL (for example to a local server) and pressing Test or Apply Changes sent that key to the new server. The key field now empties when the URL points to another server, and says which server the saved key is for. Enter a key there if the new server needs one; the saved key returns when you put the old address back before you apply. Typing a letter in the key field and deleting it does not change that.

-   **"Copy environment info" leaves out secrets in the server address**: a user name, password or key written into the server URL (`https://me:password@host/v1?key=...`) was copied as it is into text meant for a public bug report. These are left out now, and so is any part of the path that may be a key or an account name (`https://gateway.example/…/v1`).

-   **Every inserted link follows "Use [[Wikilinks]]"**: with that Obsidian setting off, the Link button wrote a Markdown link, but dragging a result into a note, picking a link suggestion (`;;`) and Alt+Enter in semantic search still wrote `[[Note]]`. All of them now write `[Note](Note.md)`. With wikilinks on, nothing changes.

-   **Display and exclusion settings show in every open panel at once**: with notes side by side, the panel of the pane you were not in kept its old list after you changed the number of results, the minimum similarity, the display mode, the title property, the Link button or the excluded paths, until you went to that pane. In the note you were in, more sidebar results and newly excluded notes also waited until you opened the note again, and the source chunk could take longer still. All panels now follow as you change the setting. Notes you no longer exclude come back once you press Apply rules and open the note again.

-   **Typing Japanese or Chinese in semantic search no longer opens a note**: the Enter that confirms the text you are composing also opened the highlighted result and closed the search, and the arrow keys moved the highlight while you were choosing a candidate. These keys now only go to the input method; press Enter once more to open the result.

-   **Semantic search results keep up with deleted and renamed notes**: when a note in the results was deleted or renamed while the search was open, its row stayed as it was and opening it created an empty note with the old name. The row now goes away or shows the new name, also when a whole folder is deleted or renamed.

-   **The "linked" tag follows your links in every pane**: with notes side by side, when you typed a link and moved to the other pane, the row of the linked note in the first pane kept its Link button until you went back, and pressing it added the same link again. A link removed there kept its "linked" tag. The tag now follows in every pane as soon as the note is saved, and in the open note it no longer waits until the note has been indexed again.

-   **The panel in the other pane keeps up too**: with notes side by side, the panel of the pane you were not in kept the row of a note you had deleted, and clicking it created an empty note with that name; a renamed note kept its old name there. When you opened the note you were in in the other pane as well, that pane's panel kept the list of the note it had shown before. The panels in all panes now follow renames and deletions, and a pane that gets another note no longer keeps the old note's list.

-   **Coming back to a note shows similar notes written since**: the panel kept the list it had found when you first opened a note, until you edited that note or restarted Obsidian. A similar note written in the meantime was missing from it, and so was the effect of an edit when you left the note and came back before the edit was indexed. When you come back, the panel now looks again if the index has changed.

-   **Deleted and renamed notes leave the panel's list**: when you deleted a note that the panel listed, its row stayed, also after you opened another note and came back, and clicking it created an empty note with that name. A renamed note kept its old name in the list. The list now follows at once, and after a deletion the next best note takes the free place.

-   **Notes edited while the model server could not be reached are indexed once it is back**: such a note was tried three times and then stayed in the errored list, so its results kept following the old text until you edited it again or ran "Retry errored notes", even after the server was back. These notes are now tried again by themselves the next time the server answers, for example for another note or a semantic search, or when the network comes back. Notes that failed for another reason still wait for "Retry errored notes".

-   **Indexing waits out a rate limit or a short server failure**: when the server refused requests for a rate or usage limit (429) or had an error of its own (such as 503) while notes were being indexed, every note still waiting failed three times within a moment and stayed in the errored list until you ran "Retry errored notes". A first indexing that hit a limit could leave most of the vault out of the results. Indexing now pauses for 10 seconds, then for a minute at a time while the server keeps failing, and goes on by itself. A note that keeps failing still ends up in the errored list.

-   **The status bar menu offers Retry when the model server could not be reached**: after a model load that reached no server, the status bar menu did not always have Retry. For example, with Gemini and no internet connection, or an OpenAI-compatible server whose host name was not found, it said "Check the model in Settings." with Settings only, also after the server was back. Retry is now there after such a load too, and loads the model again without opening a note. It is also there when the server answered with an error that can pass, such as a rate or usage limit (429) or a server error (503).

-   **A model server that fails by itself no longer points to the model settings**: when an OpenAI-compatible or Gemini server answered the model load with an error of its own, such as 503, the notice at start said "HTTP 503. Check the model in Settings." and the panel kept "Couldn't load the model. Check the model in Settings." on every note, also after the server had recovered. They now say that the model server had an error, or didn't answer in time, and opening a note loads the model again. A failed semantic search and a note that could not be indexed name the same cause.

-   **An Ollama server that fails to embed is no longer reported as a missing model**: when Ollama was running but its answer to the first embedding request was an error, the notice at start and the status bar menu said "Model not found - check if model is installed in Ollama", whatever the error was. They now name the cause or give the HTTP status, and say the model was not found only when Ollama says so.

-   **The panel says when a rate or usage limit is the cause**: when OpenAI, Gemini or another server refused for a limit (429), the panel said "Check the model in Settings.", where there was nothing to fix. It now says whose limit was reached and how to try again, and a semantic search made meanwhile names the limit too instead of "Check your model settings and try again." A single note that could not be analyzed because the server could not be reached, had an error of its own or didn't answer in time also names that cause.

-   **A semantic search before the model is ready says so**: while the built-in model was still being downloaded or loaded, for example right after the first install, or after its download had failed, a semantic search or semantic link suggestion said "Check your model settings and try again." It now says that the model is still being downloaded or loading, or that it couldn't be downloaded and how to try again.

-   **A busy Ollama server no longer makes chunks too large for a small model**: when the server failed for a moment (for example 503) while the plugin asked for the model's context length, the model was loaded without that limit. With a small-context model such as all-minilm, notes indexed after that were split into chunks twice the intended size, and the server cut off the text that did not fit. The load now says that the model server had an error, and opening a note loads the model again.

-   **Listed OpenAI models ignore the saved custom Max tokens limit**: a small limit saved for a custom model could still split notes into small chunks with a listed OpenAI model, even though the field was hidden. Listed models now use their default limit. If you indexed notes with the affected settings, run "Reindex all notes" to rebuild their chunks.

-   **Semantic link suggestions keep the results for what you typed last**: while typing after the semantic link trigger (`;;` by default), a slow answer for an earlier query replaced the suggestions for the text you had typed since. Late answers for an earlier query are now ignored.

-   **The chunk count in settings is current**: after you edited notes, "Indexed: N notes (M chunks)" in the settings kept the old number of chunks until the number of indexed notes changed or the plugin was restarted. It is now counted again each time the settings tab is opened.

-   **Indexing recovers when the browser closes the index databases**: for example after the disk was full for a moment, new and changed notes were no longer indexed and the panel said "Couldn't search for similar notes" until you restarted Obsidian. The plugin now opens the databases again and continues.

-   **Semantic link suggestions stay closed inside fenced code blocks**: typing the trigger inside a fenced code block, as in `for (;;) x`, opened the suggestion popup and sent a search for the rest of the line. The trigger is now ignored inside fenced code blocks.

-   **The Ollama Test button says what went wrong**: every failed test showed "Connection failed: Model test failed", even when the server answered and only the model was missing. The notice now says whether the server could not be reached, the server does not have the model, or shows the error the server returned.

-   **The Ollama model list keeps the current model on a server with no models**: on a server with no models, the list showed only "No models found" while Apply and Test still used the saved model. The current model now stays selected there, marked "(not found)".

-   **A lost index is rebuilt at the next start**: if the stored index was removed while the list of indexed notes remained, the notes still counted as indexed but the panel said "No similar notes found." until you ran "Reindex all notes". The next start now indexes every note again by itself.

-   **The OpenAI and Gemini Test buttons say what went wrong**: every failed test showed "Connection failed: Could not generate test embedding", whether the key was rejected, the model did not exist or the server could not be reached. The notice now names the cause, or shows the error the server returned.

-   **Opening the settings contacts the Ollama server only when Ollama is selected**: with the built-in model, OpenAI or Gemini selected, opening the plugin settings still asked the Ollama server URL (by default `http://localhost:11434`) for its model list. The request is now sent only while Ollama is the selected provider.

-   **One notice per connection test**: the "Testing connection..." notice stayed next to the result, and on a slow server it disappeared before the result came. It now stays until the answer comes and is then replaced by it.

-   **Copy Obsidian URL encodes the vault name and note path**: the link copied from a result's right-click menu contained both as they are, so a `&` or `#` in a note path ended the path early and a space in the vault name split the link. Both are now percent-encoded, as the Obsidian URI format asks.

-   **The RegExp tester leaves out frontmatter like indexing does**: with "Include frontmatter in indexing and search" off, the tester's result box still showed the frontmatter of the text you pasted, although it is not indexed. The result now leaves it out, and follows the setting when you change it.

-   **Without a connection, a failed model load points to the connection**: with OpenAI or Gemini selected and no internet (the server's name could not be resolved), the notice at start and the "Current model" line in the settings said "Check the model in Settings." They now say "couldn't reach the OpenAI server. Check your internet connection." (or "the Gemini server"). With an OpenAI-compatible server at an address you typed, they say "couldn't reach the server at <URL>. Check the server URL and that the server is running." instead. A failed semantic search and the Test button name the same cause.

-   **Notes with old Mac line ends in the frontmatter are indexed**: when a note's frontmatter contained a lone carriage return as a line end (a file saved with classic Mac line ends), the text after the frontmatter was left out of the index with "Include frontmatter" off. Line ends are now counted the way Obsidian counts them. Run "Reindex all notes" to index such notes.

-   **A model server that could not be reached is tried again when you open a note**: when the model server could not be reached at start, for example because Obsidian was opened before Ollama was running, the panel kept "Couldn't load the model. Check the model in Settings." on every note, even after the server was back, until you reindexed, chose Retry in the status bar menu (offered for Ollama only), changed the model or restarted Obsidian. The panel now says "Couldn't reach the model server." with what to check, and opening a note loads the model again. OpenAI and Gemini without a connection at start are retried the same way. While the server stays unreachable, the notice is shown at most once a minute.

-   **Semantic search works again once the model server is back**: after a start where the model server could not be reached, semantic search failed with "search failed. Check your model settings and try again.", and kept failing after the server was back until you reindexed, loaded the model again from the status bar menu (Ollama only), changed the model or restarted Obsidian. A search now loads the model again first, and if the server still cannot be reached its notice says so, with what to check. Semantic link suggestions use the same search.

-   **An Ollama server that answers with an error is no longer called unreachable**: when the server answered the model load with an HTTP error, for example 404 because the server URL points to something else, the notice at start and the status bar menu said "Cannot connect to Ollama server - check if Ollama is running". They now name the cause when it is known, for 404 "the model or API address wasn't found. Check the model name and server URL in settings.", or give the HTTP status.

-   **An Ollama server that goes away after the model has loaded is named as the cause**: when the server's host name could no longer be resolved, for example because the computer it runs on was turned off, a semantic search said "search failed. Check your model settings and try again." and a changed note said "Check the model in Settings." Both now say "couldn't reach the model server. If you use Ollama, check that it's running."

-   **Results with the same title can be told apart**: with **Title property** set, two notes whose property has the same title looked the same in the panel and in semantic search, even with "Note display mode" on "Smart (path when duplicates exist)". In that mode both now show their path. Two notes with the same file name but different titles now show their titles instead of their paths.

-   **With Gemini, counting tokens sends no request**: after each start, the plugin still sent the first text it had to count (a piece of a note, or what you searched for) to Google's retired counting model, which only answers "not found". Token counts are now always estimated on your device. How notes are split does not change, so no reindex is needed.

## [1.11.0] - 2026-12-26

### Added

-   **Show a note property instead of the file name**: set **Title property** in Settings → Display (for example `title` or `aliases`) and the similar notes panel and semantic search show that property's value instead of the file name. Notes without the property keep their file name. Empty by default, so nothing changes until you set it. For a list property such as `aliases`, the first entry is shown.

### Changed

-   **The built-in model runs on a newer Transformers.js**: the built-in embedding model now runs on Transformers.js 4.3.2 (was 3.8.1), which also clears the known security advisories in two of the plugin's dependencies (sharp is updated, tar is no longer used). Results should be the same as before. If the built-in model fails to load, or results look different from 1.10.0, please open an issue.

### Fixed

-   **Link suggestions no longer send an excluded note's text to a cloud API**: with OpenAI or Gemini, what you wrote after `;;` in an excluded note was sent each time you paused, although the settings promise that an excluded note's text is never sent. Link suggestions now don't open in excluded notes while a cloud API is in use. With a local model they work as before.

-   **Property rules match whatever the case of the property name**: a note with `Tags: noindex` or `Private: true` was not excluded by the rules `tags: noindex` and `private`, so it was indexed and, with a cloud API, sent. Such notes are now excluded. Those already in the index leave it when you press Apply rules or restart Obsidian.

-   **Properties stay out of the index when they were just added**: with "Include frontmatter" off, a note indexed before Obsidian had read its latest properties, for example during a large sync, could be indexed with them. When its properties had just been removed, its first lines could be missing from the index instead.

-   **The panel follows a new note you name before writing**: after the open note was renamed, the panel no longer updated while you wrote. A new note that you named first and then wrote in kept "Write a few lines and similar notes will appear here." until you opened it again. The panel now keeps up with the note after a rename.

-   **Reindex all works after the model failed to load at start**: when the model could not be loaded at start (for example Ollama was not running yet), starting the provider and running "Reindex all notes" showed "Reindexing all notes..." and then nothing: no notes were indexed and the panel kept saying it couldn't load the model. Reindex all now loads the model again and rebuilds the index. If the model still cannot be loaded, "Reindexing started" no longer appears.

-   **The similar notes panel shows at the bottom of notes in the reading view**: the panel disappeared when you switched a note to the reading view, and a note opened in the reading view had no panel at all. It now shows at the bottom of the note in both the reading view and the editing view.

-   **Path exclusion patterns with parentheses exclude the folder**: a pattern such as `Archive (2023)/` excluded nothing, so notes in that folder were still indexed and shown. Parentheses in a path pattern are now matched as written. Groups such as `@(a|b)/` and `(a|b)/` keep working.

-   **Creating a note from the semantic search query no longer makes a second empty note**: when new notes go to the vault's top folder, Shift+Enter created the note and then opened a second, empty note named "<query> 1". If a note with that name was already there, Shift+Enter did nothing. It now creates one note and opens it, or opens the existing note.

-   **Semantic search says why a note from the query could not be created**: when the file system refused the name (for example a query too long for a file name), Shift+Enter did nothing and showed no message. It now shows a notice with the reason and keeps the search open so you can shorten the query.

-   **Gemini's "free tier is not available" error no longer points to Ollama**: when Gemini refused to load the model because its free tier was unavailable in your country or for your project, the notice pointed to a missing Ollama model. The notice now gives the HTTP 400 status and points to Settings for the country error, or asks you to check your API key permissions for the project error.

-   **A Gemini permission error that names the model no longer says the model is missing**: when Gemini refused access with a message naming the model (for example "Permission denied for models/gemini-embedding-001"), the "Failed to load Gemini model" notice said "Model not found - check if the model ID is correct". It now says "Permission denied - check your API key permissions", as it already did for permission errors that do not name the model. A model that is really not found still gets the model notice.

-   **A Gemini request that times out no longer says the model is missing**: when the Gemini server did not answer the model's test request within 5 minutes, the "Failed to load Gemini model" notice said "Model not found - check if the model ID is correct", because the request address names the model. It now says "Check the model in Settings.", like a timeout with the other providers.

-   **Clearing a custom model's Max tokens removes the limit**: for a custom model on an OpenAI-compatible server, emptying the "Max tokens" field and pressing Apply Changes saved the previous limit again (for example 256), so the field showed it again after the plugin reloaded. An empty field now removes the saved limit, and the default limit of 8191 tokens applies.

-   **Max tokens ignores 0 and negative numbers**: in the OpenAI / Compatible settings, a custom model's "Max tokens" of 0 or below is no usable limit. Typing one now keeps the saved limit and leaves "Apply Changes" off, the same as text that is not a number. Empty still clears the limit.

-   **Model settings show a value saved outside the tab**: after "Yes, disable GPU" in the GPU error dialog, the model settings now show GPU acceleration off and leave "Load & Apply" disabled. Fields you have edited but not applied keep your edit.

-   **Leaving the settings tab drops unapplied model edits**: closing the settings or opening another settings tab now discards a model setting you edited but did not apply, so reopening the tab shows the settings in use with "Apply Changes" off. Cancelling the confirm dialog still keeps your edit in the field.

-   **The status bar no longer counts errored notes that are gone or excluded**: when a note that had failed to index was deleted while Obsidian was closed, or its folder was excluded afterwards, the status bar menu still said "(1 errored)" and offered "Retry errored", while Settings showed 0 errored files. The menu now counts errored notes the same way as Settings.

-   **Semantic search discards a late answer from a replaced model**: when an embedding model was changed while a search request was still in flight, the old model’s answer could be sent to the new index with a different vector size. The pending search now stops before querying the new index, and subsequent searches use the new model.

-   **Turning the plugin off or updating it while it starts no longer leaves an old copy running**: if Similar Notes was turned off within a moment of being turned on, its status bar item, sidebar view and commands stayed after it was off. If it was updated in that moment, a second status bar item and an "existing view type" error appeared. The copy that was turned off now releases what it built.

-   **No false "Failed to process" notice after changing an API model mid-note**: with an OpenAI-compatible model, changing to a model with a different vector size while a note was being indexed showed "Failed to process '<note>'" for that note when the old model's answer arrived late, even though the note was then indexed with the new model. The old model's late answer is now dropped and the note is indexed with the new model without a notice.

-   **No load error from a model you already switched away from**: if you changed the model while an OpenAI model was still loading, and that earlier load then failed, a "Failed to load OpenAI model" notice appeared even though the new model was already in use. A load that a newer model replaced now ends quietly. The same applies to Gemini and Ollama models.

-   **The built-in model keeps indexing after one note fails**: with the built-in model, once embedding one note failed, every note after it also failed with the same error and was not indexed. Now only the note that failed is affected, and the next notes are indexed.

-   **Indexing keeps going when a built-in model setting is applied mid-note**: with the built-in model, applying a model setting change (such as turning GPU on or off) while a note was being indexed could stop indexing, and it did not resume. The note that was being indexed is now queued again without a failure notice, and indexing continues.

-   **A custom model with Max tokens of 100 or less can index notes**: for a custom model on an OpenAI-compatible server with "Max tokens" set to 100 or less, notes could not be split into sections and none were indexed. These small limits now use a smaller overlap between sections, so notes are indexed. Limits above 100 work as before.

-   **A moved note keeps its index entries when saving the move fails**: when a note is moved or renamed, its index entries are now moved in one save. If that save fails, the note keeps its existing title and text embeddings at the old path, so the next try can carry them over.

-   **The export command reports a failure when it cannot embed the note**: running "Export similar notes for active note" on a note that was not indexed yet, while the embedding model failed (for example, the server was down), wrote `"ok": true` with an empty `results` list and showed "Similar notes exported", which reads as "no similar notes". It now writes `"ok": false` with `"code": "SEARCH_FAILED"`.

-   **Ollama batches stay within the request size limit for notes with tables or code**: a batch of sections was measured by its text alone, so sections with many quotes, backslashes or line breaks (tables, code) made a request larger than the 8 KB limit the plugin keeps to. Batches are now measured as the request that is sent.

-   **Gemini token counting no longer calls a retired model**: the model used to count tokens (`gemini-2.0-flash-lite`) was retired, so every count first sent a request that could only fail, many times per note, before falling back to a local estimate. After the first "not found" answer the plugin now estimates directly.

## [1.10.2] - 2026-12-24

### Fixed

-   **An excluded note is not sent to a cloud provider before Obsidian has read its properties**: with a rule under "Frontmatter properties" and OpenAI or Gemini, the text of an excluded note could still be sent when the plugin reached the note before Obsidian had read its properties, for example just after the note was created or synced. Until then the plugin took it for a note without properties. The plugin now also reads the properties from the note's text before it sends anything. For the same reason, the properties of other notes could end up in the index with "Include frontmatter in indexing and search" off; they no longer do.

## [1.10.0] - 2026-12-19

### Changed

-   **"Couldn't load the model" has an Open settings button too**: when the model fails to load, the panel line "Couldn't load the model. Check the model in Settings." now has the same "Open settings" button as the missing API key line, opening the plugin's settings tab. The button leaves with the line once the next model load starts.
-   **"Couldn't analyze this note" has an Open settings button too**: when analyzing the open note fails, the panel line "Couldn't analyze this note. Check the model in Settings, then reopen the note." now has the same "Open settings" button, opening the plugin's settings tab.

### Fixed

-   **A provider that fails every request no longer shows one notice per note**: when the embedding server refuses every request (for example a wrong server URL or key), indexing used to show a "Failed to process '<note>'" notice for every note at once. The same failure now shows one notice a minute: it names the note when only one note fails, and says "Couldn't index N notes" when more fail with the same reason. The notice gives the reason in words (or the HTTP status and "Check the model in Settings.") instead of the server's raw response; the "Failed to load <provider> model" notice and the provider error notice give their reason the same way. The notes are still retried, and the ones that keep failing are counted as errored as before.

-   **A new install without an API key asks for the key instead of reporting a model error**: with OpenAI or Gemini selected and no API key (a new install on mobile starts on OpenAI), the plugin showed a "Failed to load OpenAI model" notice and the panel said "Couldn't load the model." It now sends no request, shows no notice, and the panel says "Add your OpenAI API key in Settings to see similar notes." (or Gemini) until you add the key in Settings, with an "Open settings" button under the line that opens the plugin's settings tab. Semantic search and `;;` link search in that state also ask for the key instead of a general "search failed" notice. An OpenAI-compatible server at another URL is still loaded without a key, as before.

-   **Apply Changes works after changing only the Ollama server URL**: with Ollama already selected, typing a different server URL enabled "Apply Changes", but pressing it did nothing and the new URL was not saved. Pressing it now opens the confirm dialog that applies the change.

-   **Typing an OpenAI or Gemini API key enables Apply Changes**: in the model settings, typing the API key, server URL, model or max tokens for OpenAI, or the API key or model for Gemini, left "Apply Changes" disabled until something else redrew the section, so a key you had just entered could not be applied. The button now turns on as you type, its description says what pressing it will do, and pressing it opens the confirm dialog that applies the change.

-   **The Apply Changes dialog says what will happen**: adding the first API key or a server URL asked "Your embedding model will be changed and all notes will be reindexed" although the model stayed the same and nothing was indexed yet. When the index is empty the dialog now says "Similar Notes will index your notes with OpenAI." (or Gemini, Ollama), and when only the key or URL changes it says all notes will be reindexed with that provider. A custom OpenAI-compatible server is named by its host. Switching to another model keeps the old wording when the index already contains notes or its size is unknown. The built-in provider keeps its download confirmation.

-   **Very long notes no longer leave old sections in search**: for a note split into more than 100 sections, editing or deleting it removed only the first 100 sections from the in-memory search index, so the rest stayed until Obsidian restarted. A deleted long note could still come up first in semantic search. All of the note's sections are now removed.

-   **A note deleted and created again at once stays indexed**: when a note was deleted and a note with the same name and text was created right after (a sync tool or a git checkout can do this), and both changes reached the indexing queue together with an OpenAI-compatible server or Gemini, the two could run at the same time and the note ended up missing from the index until Obsidian restarted. Changes to the same note are now always processed one after another.

-   **A note that keeps failing after an edit is not retried on every launch**: when an indexed note's later edit failed three times, it was counted as errored but indexed again at every Obsidian start, failing the same way each time. Like a note that never indexed, it now waits until it is edited again or "Retry errored notes" is run, and keeps its earlier search results in the meantime.

-   **A note is no longer marked indexed when the embedding server answers with the wrong vectors**: when an OpenAI-compatible or Gemini server answered a note with fewer vectors than sections, or with vectors of a different size than the loaded model (for example another model now served under the same name), the note's sections were dropped without a notice or an errored entry, so the note looked indexed but never appeared in similar notes. Such a note now fails like any other indexing error: it shows the "Failed to process '<note>': Check the model in Settings." notice, is retried, and is counted as errored if it keeps failing.

-   **Apply Changes with the same model now uses the new server URL**: with an OpenAI-compatible server already loaded, applying only a new server URL reindexed every note through the previous server. Applying a new server URL, API key or max tokens for the same model (OpenAI-compatible, Ollama or Gemini) now reconnects with them before the reindex.

-   **Indexing no longer stops after a model change that failed to load**: switching to a model with a different vector size while it could not be loaded (for example the server was not running), and then loading it on the next start, left the index empty with no notice, and no note was sent to the new model. The plugin now discards the old index on that start and indexes every note with the new model.

-   **A note whose title update fails to save is no longer dropped from the index**: on the first start after updating from a version before 1.8.0, each indexed note gets its title added in the background. If saving that title failed (for example an IndexedDB write error), the note's existing sections had already been removed: the note was not counted as errored, and after the next start it was gone from similar notes and search until it was edited or the vault was reindexed. A failed save now leaves the note's sections as they were, the failure is retried and counted as errored like other indexing errors, and the title is added on a later start.

-   **Semantic search shows the results of the query in the box**: with a slow embedding server, a search for an earlier query that answered after a newer one replaced the newer query's results and stayed there, so the list no longer matched what you had typed. Erasing the query below three characters while a search was running also filled the list under the "Type at least 3 characters to search" hint. Late answers for an earlier query are now dropped.

-   **Insert as link in reading view asks you to switch to edit mode**: with the target note in reading view, Alt+Enter or Alt+click in semantic search could insert a link at a hidden editor cursor without showing a notice. It now leaves the note unchanged and shows the same "open a note in edit mode to insert a link" notice as when no note is open.

-   **Very long notes can be indexed with OpenAI and Gemini**: all of a note's sections were sent to the provider in one request. For a very long note that request went over the provider's per-request limit (OpenAI: 2048 inputs or 300,000 tokens; Gemini: 100 sections), the server refused it, and the note showed a "Failed to process" notice and was counted as errored after its retries. Long notes are now sent in several smaller requests one after another (up to 256 sections for OpenAI and compatible servers, 100 for Gemini). If any of them fails, the note fails as a whole and is retried as before.

## [1.9.1] - 2026-12-13

### Fixed

-   **Indexing keeps going after the GPU drops out**: when Obsidian's GPU process restarted during indexing (a driver reset, or a model that exhausts GPU memory), the built-in GPU model kept failing on every later note, and each note ended up marked as failed after its retries. The model now restarts its worker once and repeats the request, so indexing continues on the GPU. If the restarted worker fails too, it doesn't restart again until a request succeeds.
-   **Idle GPU models release their worker memory** (#61): after a minute without a model request, the built-in GPU model's worker shuts down. The next semantic search, `;;` link search or edit reloads the model from cache; the existing index is kept, and the panel's results for notes that are already indexed don't need the model. CPU models are unchanged.
-   **Reindexing while the model is still downloading no longer breaks the panel**: "Reindex all notes" pressed during the first model download (or a model change) failed without a word: the reindex didn't happen, and the panel stopped saying "downloading" and could stay on "Looking for similar notes…" or show an error. The reindex now waits for the model and starts as soon as it has loaded.
-   **Changing the model while the previous one is still loading no longer leaves the panel on an error**: if the earlier load finished or gave up after the new one had started, it could end the new model's "loading" line early or put every note on "the model failed to load" although the new model worked. Only the newest load now decides what the panel shows.
-   **A model server that stops answering no longer stops indexing for good**: when Ollama or a cloud provider accepted a request but never answered, indexing waited on it forever and every later note stayed queued until Obsidian was restarted. A provider request now fails after 5 minutes without an answer, and indexing retries and goes on once the server answers again. A note that times out three times is counted as errored in the settings; run "Retry errored notes" to index it again.
-   **A failed similar-notes search now says so**: when the panel's search itself fails, the panel shows an error line instead of the previous note's results or "Looking for similar notes…". Reopening the note searches again; if it keeps failing, restarting Obsidian does.
-   **Switching notes quickly no longer leaves the panel following the note you left**: when a note that isn't indexed yet was still being analyzed as you opened the next one, its results arrived late and took over the panel, so the new note's "Indexing your vault" line and the results that fill in as indexing goes on didn't appear until you reopened it. The late results are now kept for when you come back to that note.
-   **Giving a note the name of a note you just deleted no longer mixes the two in search**: if the deletion was still waiting in the indexing queue (for example during the first indexing), the renamed note kept the deleted note's sections under the same name, so other notes could show it as similar because of text it no longer has. The deleted note's sections are now removed before the renamed note takes the name.
-   **Opening a long note that isn't indexed yet no longer sends a request per section at once**: the panel now embeds the note's sections in one batch, the way indexing does. With a cloud provider or Ollama, many parallel requests could hit a rate limit and show "Couldn't analyze this note."

## [1.9.0] - 2026-12-06

### Added

-   **Similar Notes settings show up in Obsidian's settings search** (Obsidian 1.13 and later): typing a setting's name in the settings search box finds it, and clicking the result opens the Similar Notes tab at that setting. The exclusion settings also match the words people use for them (exclude folders, exclude files, exclude by property, YAML, exclude content), and provider names (OpenAI, Gemini, Ollama, OpenRouter), "API key" and "Server URL" lead to the model provider picker. On Obsidian 1.11 and 1.12 the settings tab looks and works as before.

### Fixed

-   **Semantic search no longer flashes "No similar notes found" while you type**: the message now appears only after the query you typed has actually been searched and found nothing. Before, from the third character on, it showed after each keystroke while the search was still waiting to start.
-   **A failed semantic search now says so**: when the search itself fails (for example, the model provider can't be reached), a notice says the search failed (once while the modal is open, not once per keystroke pause) instead of showing "No similar notes found", and the modal stays open so you can try again. When the cause is clear, the notice names it without guessing past what the provider said: the API key was rejected (only when the provider says so), authentication failed, access was refused, the model (or, when the provider doesn't say which, the model or API address) wasn't found, the rate limit was reached (wait and retry) or a usage limit was reached (check your plan), or the model server (for example Ollama) couldn't be reached. Any other failure keeps the general notice and never shows the raw error.
-   **A failed `;;` link search now says so**: when the search behind the `;;` link suggestions fails, the same notice as in semantic search says so (once while you type after that `;;`, again after a search succeeds or when you type `;;` again, even at the same place) instead of the suggestions silently not appearing.
-   **`;;` link suggestions no longer offer the note you are editing**: the current note is left out of the suggestions, so you can't insert a link to the note itself by accident.
-   **Disabling or updating the plugin before it has finished starting no longer stops with an error** (for example while Obsidian is still opening, or after the plugin failed to start): it now cleans up whatever had already started.
-   **No more `TypeError` in the developer console when Obsidian starts** (#59): two errors ("Cannot read properties of undefined (reading 'catch')") were logged while the plugin was still loading. Nothing was broken by them; they no longer appear.

## [1.8.0] - 2026-11-27

### Added

-   **Searching by part of a note's title finds the note** (#26): semantic search and the `;;` link suggestion now also match against each note's title on its own, so a query with a few words of the title ranks that note near the top even in long notes. When a note matches by its title, the preview shows the start of the note. The Similar notes panel is unchanged. After updating, existing notes get their title indexed in the background (one short embedding per note; with a cloud provider that is one short text per note).
-   **Link similar notes**: Enable **Show link button on results** in Display settings to add a Link button to unlinked results in the sidebar and bottom panel. The button appends a link to the current note.
-   **Sidebar toolbar with Expand all and Semantic search**: the Similar notes sidebar has a **Semantic search…** button under its header. When the list is open and has results, an **Expand all** or **Collapse all** button appears beside it. **Expand all** opens every result's preview and keeps them open as you move between notes and after you restart Obsidian, until you choose **Collapse all**; a single row's arrow still opens or closes just that row. **Semantic search…** opens the semantic search box, same as the command. The panel under a note is unchanged.
-   **README tip: keep the similar notes list in view** (#4): a CSS snippet that pins the list at the bottom of the editor while you scroll through a long note.

### Fixed

-   **Indexing note titles after an update no longer shows a progress pop-up again and again**: while only the titles of existing notes are being filled in, the status bar shows how many are left and the pop-up that appeared every 100 notes is skipped. Progress notices for regular indexing are unchanged.

-   **Quick renames no longer leave the old note in the search index**: when a rename is still waiting in the indexing queue, renaming the note again, editing it or deleting it now cleans up the original path too. Consecutive renames that have not started indexing reuse the existing body embeddings and update only the final title. Renaming again while retrying a failed title update also removes the intermediate path. A pending edit timer can no longer overwrite a newer rename.
-   **The status bar's Indexed count no longer includes excluded notes**: the total in "Indexed: X/Y notes" now leaves out notes your exclusion rules match, so it reaches Y once indexing finishes and matches the Indexed line in settings.
-   **Token usage "Today" follows your local day**: the usage counter for OpenAI and Gemini now starts a new day at your local midnight instead of midnight UTC.
-   **Similar notes refresh sooner after edits**: once a saved edit's indexing delay has passed, indexing starts without waiting for the next polling interval. Your delay setting stays the same. Stopping or reloading the indexer also no longer leaves an old processing loop running alongside the new one.
-   **Excluded notes are no longer sent to a cloud API when you open them**: with OpenAI or Gemini as the provider, opening a note excluded by path or frontmatter no longer embeds its text on the fly, so it never leaves your device. That note's own Similar notes panel shows a line saying it is excluded instead of results. With a built-in model or Ollama nothing changes.
-   **Path patterns now also stop notes that were already waiting to be indexed**: a note that was edited just before you added a matching path pattern, or that you retry from the errored list, is now removed from the index instead of embedded. With OpenAI or Gemini, its text is no longer sent in those cases.
-   **Newly excluded notes disappear from results right away**: after you exclude a note (path pattern or frontmatter rule), it no longer shows up in other notes' Similar notes panels, even ones whose results were already shown before. Previously those panels could keep showing it until the note you were viewing was edited.
-   **Newly excluded notes no longer show up in semantic search or `;;` link suggestions**: a note you just excluded (path pattern or frontmatter rule) is left out of the search box and the link suggestions right away, without waiting for **Apply rules**.
-   **Indexing no longer stops until restart after an unexpected error**: if an unexpected error happens while the plugin picks the next notes to index, it now logs the error and tries again a second later. Before, indexing quietly stopped until Obsidian was restarted.
-   **Regex-excluded content no longer leaves the vault when you open a note that isn't indexed yet**: when a note has no indexed chunks (not indexed yet, or excluded by path or frontmatter), the plugin embeds it on the fly to find similar notes. That on-the-fly embedding now strips text matched by the **Exclude content from index** patterns first, just like indexing does, so that text is never sent to a cloud provider.
-   **Ollama no longer depends on the server's CORS settings**: requests to your Ollama server now go through Obsidian's own request API instead of the browser's `fetch`, so a server on another computer (or one your phone reaches) does not need `OLLAMA_ORIGINS` to allow Obsidian.
-   **Ollama's Test connection checks what you just picked**: after you choose a model or edit the server URL, **Test** now tests that model at that URL. Before, it could say "Please select a model first" or test the previous model, and its message showed the old URL.
-   **The status bar menu names the right provider**: the Model line in the status bar menu now shows the provider you picked in settings (Built-in Models, Ollama, OpenAI / Compatible or Google Gemini). Before, OpenAI and Gemini models were labeled "Built-in".
-   **nomic-embed-text's model details are read correctly**: the Ollama model description in settings now shows its dimensions (768-dim), and its context length (2048) now caps the embedding input size as intended.
-   **Similar notes fill in when indexing finishes, even if a few already show**: on a large vault's first index, the panel could find one or two similar notes partway through and then stay at that short list until you reopened the note. When indexing finishes it now searches once more, and reopening the note no longer brings back the short list.
-   **Notes in a split pane that you haven't selected no longer say they are looking for similar notes**: when Obsidian starts or the plugin is turned back on, the bottom panel of a note you haven't selected yet leaves its status line empty. It shows a status or results once you select that note.
-   **The note already open when Obsidian starts, or when the plugin is updated or turned on, now refreshes its similar notes without opening another note**: before, the bottom panel was missing and the sidebar said "No similar notes found." for that note until you opened another one.
-   **The panel no longer says "No similar notes found." before it has looked**: for the first few seconds after Obsidian starts or the plugin is turned on or updated, it now says "Looking for similar notes…" until the first results arrive.
-   **While the built-in model downloads, the panel says so**: on a first install it now shows "Downloading the model: 45%. Similar notes will appear when it's ready." instead of "Looking for similar notes…", and a note opened during the download waits on that line instead of showing "Couldn't analyze this note." in red. If the model fails to load, the panel says why instead of staying on "Looking for similar notes…": "Couldn't download the model. Check your connection, then reopen the note." when the download could not reach the server (opening a note then tries again), and "Couldn't load the model. Check the model in Settings." otherwise.
-   **The status bar no longer flashes a download percent at every start**: reading a model that is already on disk was shown as a download for a moment. A percent now appears only for a real download. A model already on disk is not called a download however long reading it takes.
-   **The sidebar no longer says "No similar notes found." when there is no note to compare**: with every note closed, or with a canvas, PDF or image as the tab you used last, it now says "Open a note and similar notes will appear here."
-   **The plugin no longer hangs on load after it was turned off with the sidebar open**: the instance that was turned off kept its index database connections open, so deleting the index or a later database upgrade waited forever and the plugin loaded with no status bar. It now closes them when it is turned off and whenever another connection needs the database.

### Changed

-   **Requires Obsidian 1.11.0 or later**: the settings tab has used setting groups, which arrived in Obsidian 1.11, since plugin version 1.0.0, so on an older Obsidian it could not open. The plugin now declares this, and Obsidian versions older than 1.11.0 are offered 1.7.0 instead of 1.8.0.
-   **An empty Similar notes panel now says why**: instead of always "No similar notes found.", the panel tells you when the note has no text yet, when it's excluded and not sent to OpenAI or Gemini, when the model couldn't analyze it, when results are hidden by your minimum similarity, or when your vault is still being indexed (with the number of notes left).
-   **README and settings text now match what the plugin does**: the README says mobile installs start with a cloud API (key needed), that Ollama on mobile needs a server the phone can reach, and that settings including API keys live in plain text in the plugin's `data.json` inside the vault. The mobile warning for built-in models now recommends OpenAI or Gemini and mentions the one-time model download from Hugging Face.
-   **Path patterns setting explains what exclusion covers**: the description now says how excluded notes behave when you open them with a cloud API versus a local model.
-   **Path patterns setting points to Apply rules, not Reindex**: the description now says that excluded notes leave other notes' results right away and that **Apply rules** removes newly excluded notes from the index (and indexes notes you no longer exclude). Previously it pointed to Reindex, which re-embeds the whole vault (and with a cloud provider, pays for it again).
-   **"Couldn't analyze this note" shows in red**: when the model fails on the open note, the panel line uses the error color so it no longer reads like the other grey hints.
-   **The Similar notes sidebar stays where you put it when the plugin reloads**: disabling or updating the plugin no longer closes the sidebar view, so Obsidian puts it back in the same place when the plugin loads again (Obsidian's plugin guidelines).
-   **Settings and dialog text describe what actually happens**: the OpenAI-compatible **Max tokens** setting now says it is the model's maximum input tokens (not tokens per chunk). When the GPU fails and a built-in model loads on CPU, the dialog now says only that load fell back to CPU and that the next load tries the GPU again, instead of claiming GPU acceleration was turned off for the session.
-   **Settings labels use sentence case**: Apply rules, Copy to clipboard, API key, Debug and support, and the GPU dialog's buttons.
-   **Smaller plugin download**: the plugin no longer bundles the LangChain library, which it used only to split notes into chunks. `main.js` is about 380 KB smaller. Notes are split exactly as before, so your existing index stays valid.
-   **Title search gives a small boost to titles that share your query's letters**: in semantic search and the `;;` link suggestion, a note whose title shares character pairs with what you typed now gets a small ranking boost among the search candidates, so it can rank above a note whose title only means something similar when their scores are close. This mostly helps short queries and languages such as Korean, where a few typed syllables used to lose to other, similar-sounding titles. The score shown next to each result is unchanged, and the Similar notes panel is unaffected.

## [1.7.0] - 2026-09-05

### Added

-   **Hover preview on similar-note results** (#55): Hovering a note in the Similar notes bottom panel, the sidebar view, or the `;;` link-suggestion popup while holding Ctrl (Cmd on macOS) now shows Obsidian's native page preview, just like hovering a regular link. Uses the Page Preview core plugin, which gains a "Similar Notes" toggle in its settings to control whether the modifier key is required.
-   **Frontmatter-based note exclusion** (#42): Notes can now opt out of indexing from inside the note. Settings → Exclude files from index gains a **Frontmatter properties** input (one rule per line): `key` excludes notes where the property exists, `key: value` excludes notes where the property equals the value or the list contains it — so `tags: noindex`, `categories: [[Private]]`, and `embed: false` all work. The excluded-files preview badges each file with what excluded it (`path` / `frontmatter`), and the **Apply Rules** button syncs the index against both path patterns and frontmatter rules.

### Changed

-   **"Folder patterns" setting renamed to "Path patterns"**: the glob patterns have always matched full file paths (e.g. `Private/secret.md`, `**/drafts/*`), not just folders. The setting's stored value is unchanged.

### Improved

-   **Unchanged indexable notes no longer regenerate embeddings** (#51): Writes that only change excluded frontmatter or regex-filtered content now advance indexing state without rerunning local or API embeddings, reducing unnecessary CPU use and provider calls.
-   **RegExp exclusion tester matches indexing exactly**: an invalid pattern in the list no longer blanks the whole preview — it is skipped with a note, and the remaining patterns still apply, exactly as indexing treats them.

## [1.6.0] - 2026-07-03

### Added

-   **Export similar notes for active note** (#47): New command **Similar Notes: Export similar notes for active note** writes the current note's similar-notes results to `.obsidian/plugins/similar-notes/similar-notes-export.json`. Lets external tools (e.g. coding agents) reuse the plugin's similarity search without touching embeddings or the index — open a note, run the command, read the JSON. Each result has `path`, `title`, `score`, `excerpt`, and `linked`; the payload carries a `version` for forward compatibility, is written atomically (no partial reads), and on failure reports a stable `code` (`NO_ACTIVE_FILE`, `SEARCH_FAILED`) alongside `ok: false`.

### Changed

-   **Already-linked notes now appear in Similar notes**: previously the panel hid any note the active note already linked to, so the most obvious matches were missing from recommendations. Linked notes now show, ranked by score alongside everything else, with a small muted "linked" tag marking them as already linked. The agent export gains a matching `linked` field per result.
-   **Built-in models on mobile now warn about memory use**: built-in models run entirely on-device and have to hold the whole model in memory, which a phone often can't spare, so on lower-memory devices Obsidian can crash outright. The Built-in model settings now show a warning on mobile recommending a remote provider (Ollama, OpenAI, or Gemini) instead, and the plugin description notes that cloud APIs are recommended on mobile. High-memory phones and tablets can still choose built-in models.

### Improved

-   **Bug reports now include CPU and memory**: the "Copy environment info" output adds your CPU core count, architecture, and total RAM (desktop only). These help diagnose memory- and performance-sensitive issues with the built-in on-device model.

### Fixed

-   **"Copy environment info" now reports OpenAI and Gemini models correctly**: with the model provider set to OpenAI API or Google Gemini, the Debug & Support environment report still showed `Model: Built-in (...)` with the built-in model name, so bug reports misidentified the active model. The report now shows the actual provider and model (e.g. `OpenAI (perplexity/pplx-embed-v1-0.6b)`), and for OpenAI and Ollama providers adds a `Server URL` line so reports distinguish real OpenAI, OpenRouter, and local servers.
-   **Built-in model no longer crashes when indexing large notes** (with GPU acceleration off): the on-device model could fail with a bare number (e.g. `8934496`) in the Errored files list, and once it hit one problem note the rest of the vault tended to fail too. The cause was embedding all of a note's chunks in a single pass; on a large note (e.g. a long config or README) that one pass exceeded the on-device engine's memory limit and aborted it. That limit is fixed and independent of how much RAM you have, so a powerful desktop was affected just like a small machine. Notes are now embedded in smaller batches, so a single large note can no longer exhaust the limit. Any crash that still occurs now shows a readable message instead of a bare number. After updating, retry the affected notes (Index settings → Retry errored, or Reindex).
-   **Hiding the ribbon icon now sticks across restarts** (#50): if you hid the Similar Notes icon from the left ribbon (right-click → uncheck), it came back every time you reopened Obsidian. The icon was registered too late in startup to receive Obsidian's "hidden ribbon items" preference, so it always reappeared. It now registers early like core plugins, so a hidden icon stays hidden.
-   **Clicking the ribbon icon during startup no longer opens an empty pane** (#50): registering the icon early (above) briefly made it clickable before the plugin finished loading, which could open a blank Similar Notes pane. It now shows a "still loading" notice until the view is ready.
-   **"Copy environment info" now reports your current settings**: the Debug & Support "Copy to Clipboard" button captured settings once when the settings tab was opened, so after switching the model (or toggling an option like GPU / Include Frontmatter) the copied report showed a stale value, usually the model from one or two changes earlier. It now reads your settings at click time, so bug reports match what you actually have selected.
-   **Better recommendations for long, multi-topic notes on large-context models**: chunk size was tied to the embedding model's context window, so with a large-context model (e.g. Ollama `bge-m3`, OpenAI) a long note mixing several topics was split into chunks so coarse that any single topic's signal was averaged away. Genuinely related notes were then missed, or buried under unrelated notes that merely shared structure (tables, headings). Notes are now chunked at a focused semantic size regardless of the model. In testing, a long note covering many topics now surfaces a focused related note clearly at the top, with the matching passage as the excerpt, where before it ranked only marginally above unrelated notes. **Run a full reindex** (Index settings → Reindex) on existing vaults to apply the finer chunking.

## [1.5.0] - 2026-06-13

### Added

-   **Semantic Link Suggestions in the Editor** (#35): Type a trigger (default `;;`) followed by a description to get semantic note suggestions inline and insert a `[[link]]`
    -   Same inline dropdown as Obsidian's `[[` linker — type a rough description (e.g. `;;book with zombie`) and pick the note you meant, even when you've forgotten its exact title
    -   Selecting a result replaces the `;;…` text with a `[[wikilink]]` at your cursor
    -   New "Semantic link trigger" field under Display settings — change the trigger (e.g. `@@`) or leave it empty to disable. The trigger is standalone (not `[[`) so Obsidian's built-in link autocomplete is left untouched
-   **Errored notes are visible and retryable** (#45, #46): Notes that fail to index now appear under a new "Errored files" list in the Index settings, with the error reason — separate from excluded files. A "Retry errored" button (also in the status-bar menu and as a "Retry errored notes" command) re-attempts them after you fix the cause (e.g. switch model, restore Ollama). Editing a note retries it automatically.

### Changed

-   **Index settings reorganized**: The single crowded Index section is split into three focused sections. **Index** keeps statistics, indexing delay, Include frontmatter, Reindex, and the errored-files list (Reindex now sits after the two indexing options instead of between them). **Exclude folders from index** holds the folder/glob patterns, the excluded-files preview, and the Apply action (renamed from "Apply exclusion patterns" to **"Apply folder patterns"**, since it only adds/removes files by folder pattern — content patterns take effect on reindex). **Exclude content from index** holds the content-regex field and its RegExp tester (the field now appears above the tester, previously below it).
-   **Excalidraw excluded from indexing by default** (#46): New installs now skip the default `Excalidraw/` folder. Excalidraw drawings are stored as base64-compressed binary data that can't be embedded and isn't meaningful to search. Existing users' exclusion settings are unchanged — remove the pattern if you want those files indexed.

### Improved

-   **Faster Ollama indexing** (#46): A note's chunks are now embedded in batched requests instead of one network round-trip per chunk, so indexing on Ollama is quicker — most noticeable on large vaults and with small-context models (which split notes into many chunks).

### Fixed

-   **Non-English notes failing to index on Ollama** (#46): Notes with Korean/CJK (or other multi-byte) content could fail to index with an "input length exceeds the context" error. The chunk-size estimate assumed English-length tokens and packed far too much text into each chunk for the model's context window. The estimate is now based on UTF-8 byte length, so chunks stay within the model's limit regardless of script.
-   **Token-dense notes failing to index on Ollama** (#46): Notes packed with tables, numbers, code, or file paths could still fail with an "input length exceeds the context length" error — even after the byte-based estimate above — because that content tokenizes into more tokens than any byte estimate predicts, overflowing the model's context window. Two changes fix it: indexing now uses Ollama's modern `/api/embed` endpoint with truncation enabled, so an over-long chunk is trimmed to fit instead of failing the whole note; and chunk size is now capped against the model's real context length (read from the model info), not just an empirical size probe. For these documents, `bge-m3` (8K context) and `nomic-embed-text` (2K) have the most headroom.
-   **Honest indexing status** (#45, #46): Indexing failures are no longer hidden. The plugin previously reported the whole vault as indexed — and lumped failed notes into the "Excluded" count — even when notes had silently failed to index. The Index settings now show separate **Indexed / Errored / Excluded** counts, and the status bar shows how many notes errored. A note is retried a few times before being marked errored, and a terminally-errored note is no longer re-attempted on every restart (which previously crashed at the same point each launch).

## [1.4.0] - 2026-06-06

### Added

-   **Create Note from Semantic Search** (#37): Press Shift+Enter in the semantic search popup (Ctrl+Shift+O) to create a new note named after your query
    -   Mirrors Obsidian's Quick Switcher — type a rough title, create the note, refine the title later
    -   If a note with that name already exists, it opens the existing note instead of creating a duplicate

### Changed

-   **Semantic Search Shortcuts Reworked** (#37): Aligned with Obsidian's Quick Switcher
    -   "Insert as link" moved from Shift+Enter / Shift+Click to **Alt+Enter / Alt+Click** (Shift+Enter now creates a note)
    -   Inserting a link no longer closes the popup, so you can insert several links in a row (Alt+Enter, navigate, Alt+Enter, …) and press Esc when done

### Fixed

-   **Major Memory Leak on Reload** (#8): The embedding model's Web Worker was never terminated when the plugin unloaded or reloaded, leaving the loaded model in memory (potentially several GB) and accumulating across reloads. The worker is now terminated on unload, reclaiming that memory
-   **Ollama Server URL Input** (#43): The server URL field no longer loses focus after each typed character — you can now type the full URL normally

## [1.3.0] - 2026-05-30

### Added

-   **Minimum Similarity Threshold** (#39): Filter out low-relevance recommendations
    -   New "Minimum similarity" field under Display settings (0.00 – 1.00, default 0 keeps every result)
    -   Suggestions scoring below the threshold are hidden from both the sidebar and the in-document panel

### Changed

-   **New Plugin Icon** (#39): Ribbon, sidebar tab, and status bar now use a telescope icon
    -   Replaces the previous "files" icon, which visually collided with Obsidian's copy and insert-template buttons

### Improved

-   **Faster File Renames** (#39): Moving a file between folders no longer triggers full re-embedding
    -   Embeddings are now preserved on pure renames; only the indexed path is updated

### Fixed

-   **Sidebar Now Clears on Note Close** (#39): Stale recommendations no longer linger after closing the active note or switching to a non-markdown file
-   **Clear Error for Missing Local Models** (#38): Model loads that fail because ONNX files are missing now show an actionable error instead of a generic "Network error"

## [1.2.0] - 2026-02-09

### Added

-   **Insert as Link from Semantic Search**: Insert a `[[link]]` directly from the semantic search popup (Ctrl+Shift+O)
    -   Press Shift+Enter or Shift+Click to insert the selected note as a wiki link at your cursor position
    -   No need to remember exact note names — search semantically, then link directly

### Improved

-   **Smarter Link Format**: Inserted links now respect Obsidian's "New link format" setting
    -   Applies to both drag-and-drop and the new insert-as-link feature
    -   Uses shortest path when possible, or includes folder path only when needed to disambiguate duplicate names
-   **Default Note Display**: Note display mode now defaults to "smart" for better readability

## [1.1.0] - 2026-02-02

### Added

-   **Google Gemini Embedding Support**: Use Google's Gemini API for embeddings
    -   Support for gemini-embedding-001 model
    -   Real-time usage statistics with accurate token counting via Gemini's countTokens API

### Improved

-   **Embedding Performance**: Parallel processing and batching optimization
    -   Faster indexing of large vaults through optimized embedding generation
    -   More efficient API usage with batched requests
-   **Settings UI Stability**: Prevents input focus loss during real-time stats updates
    -   API usage statistics now update without disrupting user input
    -   Smoother experience when configuring settings while indexing is in progress
-   **Error Notifications**: Error messages now include the note name that caused the issue
    -   Makes it easier to identify and troubleshoot problematic notes
    -   Better context for debugging indexing failures

## [1.0.0] - 2026-02-01

### Added

-   **OpenAI Embeddings API Integration**: Use OpenAI's embedding models or any OpenAI-compatible API
    -   Support for text-embedding-3-small, text-embedding-3-large, and text-embedding-ada-002
    -   Compatible with any OpenAI-compatible API endpoints (e.g., Azure OpenAI, local servers)
    -   Custom model support for OpenAI-compatible APIs
    -   Real-time usage statistics tracking during indexing
    -   API usage stats display in settings (total tokens used)
-   **Configurable Indexing Delay**: New setting to control delay between indexing notes
    -   Helps prevent rate limiting when using cloud APIs
    -   Configurable from 0ms to 5000ms

### Changed

-   Default to OpenAI provider on mobile for new installations

### Fixed

-   Filter non-embedding models in Ollama model dropdown

### Improved

-   Consistent settings UI using Obsidian's SettingGroup API

## [0.12.0] - 2026-01-18

### Added

-   **Configurable Result Count**: Control how many similar notes are displayed
    -   Separate settings for sidebar and bottom panel
    -   Choose between 3, 5, 10, 15, or 20 results per view
-   GitHub issue templates for bug reports and feature requests

### Fixed

-   Retry button now only appears for Ollama connection errors

## [0.11.1] - 2026-01-04

### Added

-   Bug reporting button in settings
-   Clickable status bar menu with stats and actions
-   Note titles included in embeddings for better search (#26)

### Changed

-   Dragged links now insert at drop position instead of cursor (#23)
-   Improved status bar icon and tooltip
-   Added CI workflow, resolved ESLint warnings

## [0.11.0] - 2025-12-21

### Added

-   **Semantic Search**: New Quick Switcher-style modal for searching notes by meaning
    -   Press `Cmd/Ctrl + Shift + O` to open the semantic search modal
    -   Search across all indexed notes using natural language queries
    -   Results ranked by semantic similarity, not just keyword matching

### Changed

-   **Clearer Command Names**: Renamed commands for better clarity
    -   "Show Similar Notes" → "Show in sidebar"
    -   "Toggle in-document view" → "Toggle footer view"

## [0.10.5] - 2025-12-20

### Added

-   **Drag and Drop Support**: Drag similar notes to insert links directly into your documents
    -   Drag any similar note from the results to insert a `[[note-link]]` at the drop location
    -   Works in both sidebar and bottom view
-   **Model Information Display**: Settings now show detailed model information
    -   Built-in models display dimension, size, and language support
    -   Ollama models show embedding dimensions from the server
    -   Model info is cached to reduce API calls

### Other

-   Added ESLint configuration for code quality
-   Various code refactoring and type safety improvements

## [0.10.4] - 2025-12-14

### Fixed

-   **Skip Non-Markdown Files**: Binary files (images, PDFs, etc.) no longer trigger unnecessary embedding generation
    -   Previously, opening an image or PDF would attempt to embed the binary data as text
    -   Now only `.md` files are processed for similar notes lookup
    -   Eliminates wasted API calls and meaningless search results

### Improved

-   **Ollama Bug Workarounds**: Added automatic detection and workarounds for Ollama v0.12.5+ bugs
    -   Auto-detect max token limits to avoid random embedding failures
    -   Conservative token counting (3.5 chars/token) for better payload estimation
    -   Sequential processing to match Ollama's server-side queuing behavior
-   **Duplicate Embedding Prevention**: Check repository before generating new embeddings
    -   Avoids regenerating embeddings for already-indexed chunks
    -   Reduces unnecessary API calls during similar notes lookup
-   **Enhanced Logging**: Comprehensive logging for troubleshooting Ollama issues
    -   Payload sizes, token counts, and timing information logged
    -   Helps diagnose embedding failures and performance issues

## [0.10.3] - 2025-11-01

### Fixed

-   **File Rename/Move Handling**: Plugin now properly detects and handles file rename/move operations
    -   Automatically removes old path data from index when files are renamed or moved
    -   Re-indexes files at their new location
    -   Prevents stale data accumulation in the index

### Improved

-   **Ollama Error Notifications**: Added user-friendly error notifications for Ollama connection failures
    -   Clear notifications when Ollama server is unreachable
    -   Throttled notifications (1 per minute) to prevent spam
    -   Error states propagated to UI via observables
    -   Graceful error handling - indexing continues even when embedding fails
-   **Error Message Clarity**: All error notifications now include "Similar Notes:" prefix
    -   Makes it easy to identify which plugin the error is from
    -   Consistent error message format across the plugin
-   **Stale Data Logging**: Added error logging when similar notes reference non-existent files
    -   Helps diagnose cases where index contains outdated file references
    -   Logs include file path for easier debugging
    -   Makes it clear when fewer similar notes are shown due to stale data

## [0.10.2] - 2025-10-29

-   **Fix Reindex for 0.10.0 Users**: Extended automatic reindex to include users upgrading from v0.10.0
    -   v0.10.0 had migration issues that could result in corrupted data
    -   Users upgrading from v0.10.0 or earlier will now automatically trigger reindex
    -   Ensures all users have clean, valid IndexedDB data

## [0.10.1] - 2025-10-29

-   **Automatic Reindex on Upgrade**: Changed migration strategy to ensure data integrity
    -   Previous JSON storage format had issues where embeddings were not properly stored in some cases
    -   Instead of attempting to migrate potentially corrupted JSON data, plugin now automatically triggers full reindex on upgrade to v0.10.1
    -   All notes will be re-indexed with the new IndexedDB storage format
    -   Ensures all users start with clean, valid data in IndexedDB

## [0.10.0] - 2025-10-28

-   **IndexedDB Storage Migration**: Migrated from JSON file storage to IndexedDB for better performance and reliability
    -   Automatic one-time migration from JSON to IndexedDB on first load
    -   Original JSON files backed up with timestamp during migration
    -   Data automatically persists on write - removed auto-save interval setting
-   **Vault Isolation**: Each Obsidian vault now maintains its own separate IndexedDB instance
    -   Uses `app.appId` to create vault-specific databases
    -   Prevents data conflicts when using multiple vaults on the same device
-   **Chunk Validation**: Added validation to prevent corrupted data from being stored
    -   Validates embedding arrays before inserting into database
    -   Filters out invalid chunks during migration
-   **Multi-Device Usage**: Updated README to clarify that IndexedDB data does not sync across devices
    -   Each device maintains its own independent index
    -   Automatic re-indexing when opening vault on a new device

## [0.9.0] - 2025-08-05

-   **Database Location Change**: Moved database files from `.obsidian/` to `.obsidian/plugins/similar-notes/`
    -   Allows cleaner exclusion of plugin directory for users who sync `.obsidian` but not plugins
    -   Affected files: `similar-notes.json` and `similar-notes-file-mtimes.json`
-   **Folder/File Exclusions**: Added ability to exclude specific folders and files from indexing
    -   Configure excluded paths in settings
    -   Supports glob patterns for flexible exclusion rules
-   **Enhanced Index Statistics**: Settings now display additional index information
    -   Total chunk count across all indexed notes
    -   Database file size
    -   Number of excluded files based on exclusion rules

## [0.8.0] - 2025-07-28

-   **Mobile Support**: Plugin now fully works on Obsidian mobile apps (iOS/Android)
    -   All features function identically to desktop version
-   **Model Download Progress**: Real-time download progress indicator
    -   Shows percentage in status bar during model downloads
    -   Updates current model display in settings with download progress
-   **Enhanced Error Handling**: Improved error messages and recovery
    -   Model loading failures now display clear error reasons in settings
    -   User-friendly error messages for common issues (GPU, network, etc.)
-   **GPU Fallback**: Automatic CPU fallback when GPU acceleration fails
    -   Seamlessly retries with CPU mode on GPU errors
    -   Prompts to disable GPU setting after successful CPU fallback
    -   No manual intervention required for GPU-incompatible devices

## [0.7.1] - 2025-07-27

### Added

-   **Command Palette Integration**: Three new commands accessible via command palette (Cmd/Ctrl+P)
    -   **Show Similar Notes**: Opens the similar notes sidebar
    -   **Toggle in-document view**: Toggles the display of similar notes at the bottom of documents
    -   **Reindex all notes**: Forces a complete rebuild of the note index

### Changed

-   n/a

### Fixed

-   n/a

### Other

-   n/a

## [0.7.0] - 2025-07-25

### Added

-   **Similar Notes Sidebar**: New sidebar view accessible via ribbon icon
    -   Displays similar notes in Obsidian's right sidebar
    -   Automatically tracks the currently active file
    -   Same UI and functionality as bottom view but in a dedicated panel
    -   Toggleable independently from bottom view display
-   **Bottom View Toggle**: New setting to show/hide similar notes at the bottom of notes
    -   Located in Display section: "Show similar notes at the bottom of notes"
    -   Enabled by default for backward compatibility
    -   When disabled, similar notes are hidden from note bottoms but sidebar remains available

### Changed

-   **Architecture Improvements**: Major refactoring for better maintainability
    -   Introduced ViewManager abstraction for managing view lifecycles
    -   Improved dependency injection following SOLID principles
    -   Enhanced error handling with graceful degradation
    -   Better separation of concerns between components

### Fixed

-   **Error Handling**: Improved stability when views fail to create (e.g., missing backlinks container)

### Other

-   n/a

## [0.6.0] - 2025-07-24

### Added

-   **Configurable Note Display Modes**: Three options for how note names appear in similar notes results
    -   **Title only**: Show just the note title (default behavior)
    -   **Full path**: Display complete file path for all notes
    -   **Smart**: Show path only when duplicate note names exist, otherwise show title
-   **Tooltip Support**: Hover over any note title to see the full file path regardless of display mode
-   **New Display Settings Section**: Organized display-related options in a dedicated settings section
-   **Path Truncation**: Long file paths are automatically truncated with CSS ellipsis for better readability

### Changed

-   **Settings UI Reorganization**: Moved "Show source chunk in results" option from Debug section to the new Display section

### Fixed

-   **GPU Acceleration Toggle**: GPU acceleration setting changes now properly trigger model reload when Apply button is clicked

### Other

-   n/a
