# The settings file and other devices

Settings are kept in Obsidian's `data.json` for the plugin. A sync tool (Obsidian
Sync, iCloud, Syncthing) can bring in the file of another device while the app is
open. `SettingsService` holds the settings in use and owns the file.

1. **A change from another device is put in use at once.** Obsidian calls
   `onExternalSettingsChange` when the file changed on disk. The keys that differ
   from what this device last read or wrote are taken over; the others stay. An
   exclusion rule added on another device is in force here as if it was typed
   here and the field was left (frontmatter-exclusion spec section 2).
2. **A save here does not undo it.** The plugin saves often on its own: with a
   cloud API the usage counts are saved after every request. Each save reads the
   file first and takes over what changed, then writes. Obsidian tells of a change
   a moment after it happened, and not at all when the sync tool kept an older file
   time, so rule 1 alone is not enough.
3. **One setting changed on both devices:** the change saved last stays. This goes
   for the usage counts too: they are not added up.
4. **The model of another device is not used here** ([model-per-device-spec](model-per-device-spec.md)).
   A changed provider, model, server address, OpenAI-compatible key or GPU setting
   only stays in the file. A replaced key for the server this device uses, or for
   Gemini, is used from the next model load: for the former that is the next start.
5. **While a rule is typed here**, the rules in the file are not taken over: the
   user at this device is the last to write them, and leaving the field writes all
   three lists. The settings tab is not built anew meanwhile, as Obsidian does when
   the file changed: that would take the field away and end the typing.
6. A file that is missing or cannot be read (a sync tool can be in the middle of
   writing it) changes nothing.
7. **A save here is not a change from elsewhere.** Obsidian compares the file's time
   with the time of the plugin's last save. On Android the file's time is later, so
   the plugin reads the file after each save, which makes Obsidian note its time.

Not covered: until a sync tool has delivered the file, or while Obsidian is not
told of it and nothing is saved here, the earlier rules are in force. Two saves on
two devices before either file is delivered are for the sync tool to settle.

**A known limit: a half-typed rule can reach another device.** A rule is saved at
every key, and the rules from before the typing are kept in memory only
(frontmatter-exclusion spec section 2). If a sync tool delivers the file while
`Private/` is cut down to `Priv` on one device, an open device follows `Priv` until
the finished rule arrives, and indexes a note of that folder that is edited meanwhile.
Writing the earlier rules to the file as well would close this, for one more entry
in the file and rules that go on applying after the user changed them. That was
judged not worth it for a case this rare.
