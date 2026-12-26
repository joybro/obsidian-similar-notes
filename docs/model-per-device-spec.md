# The embedding model is chosen per device

## Rule

The model choice belongs to the device: provider, built-in model, Ollama and
OpenAI-compatible server address and model, Gemini model, GPU use, the custom
max tokens, and the cached description of the model. Everything else in
`data.json` is shared by the devices that sync the plugin's settings with the
vault (in Obsidian Sync that is off by default and turned on per device).
Without it nothing here is shared, and each device always had its own model.

Why: the index never syncs. When the choice did, a model applied on a computer
was used on the phone at its next start, against the index of the phone's old
model. With the same vector size nothing noticed it, and results were unrelated
notes; with another size the whole vault was sent and paid for again. A built-in
model can also be too heavy for a phone (ADR 0003), and a server address such as
`localhost` means another machine there.

## Where it is kept

- **On the device**: `app.saveLocalStorage("similar-notes-model")`, per vault.
  This is what the plugin uses.
- **In `data.json`**: the choice applied last on any device. A new device starts
  with it, and so does an older version of the plugin. Only Apply writes it.
  Saving another setting writes back the values that were in the file, and the
  GPU being turned off after it failed stays on that device.

## Start

| Device | Model |
| --- | --- |
| Has its own choice | That choice, whatever the file says |
| Has none, and indexed this vault before (updated from an older version) | The file's: the one in use until now |
| Has none, no index, a phone, and the file names a built-in model | OpenAI, as in a new installation |
| Has none, no index, otherwise | The file's |
| Has none, and there is no file yet (a new installation) | The default: built-in, or OpenAI on a phone |

The choice is stored at that first start, so a later sync does not change it,
also when the settings of another device arrive only after it.
"Indexed before" is whether the index metadata database of this vault exists. If
the databases cannot be listed, the file's model is kept.

## API keys

Keys sync, so that they are entered once. An OpenAI-compatible key belongs to
the server it was saved for (`model-apply-confirmation-spec.md`), and the file
holds that server beside it. A device takes the key from the file only when it
uses the same server (scheme, host and port); otherwise the key it stored itself
stays. A file without a key removes nothing here. The Gemini key has one server
and is read from the file.

## In the settings

"Current model" has an info icon (ⓘ) after its name. The reason is not spread out
on the page: the icon shows one sentence, on hover, and on a press where there is
no pointer (a phone):

> Not synced: each device keeps its own model, so your phone can use a lighter one.

## Limits

- An index that was already built with another model before the update is not
  found out. Reindexing once fixes it.
- A device with an older version still takes the model from the file.
