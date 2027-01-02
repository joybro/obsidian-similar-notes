# Applying and confirming model settings

## Apply button

The apply button is enabled when the provider is changed in settings, or when any
of the values below for the selected provider differs from the saved value. The
built-in model shows it as `Load & Apply`, and external providers show it as
`Apply Changes`.

| Selected provider | Settings waiting to be applied |
|---|---|
| Built-in model | Model, use of GPU |
| Ollama | Server URL, model |
| OpenAI / Compatible | Server URL, API key, model selection or custom model ID, `Max tokens` of a custom model |
| Google Gemini | API key, model selection or custom model ID |

For the built-in provider, **Recommended models** labels `all-MiniLM-L6-v2` for English (the default) and `multilingual-e5-small` for multilingual notes. Its description says which one to choose and what it costs: "Choose Multilingual if your notes are not in English. It is a larger download (470 MB instead of 90 MB)." A saved `paraphrase-multilingual-MiniLM-L12-v2` remains selectable while it is the saved model. It also remains available by ID under **Custom model**. Recommendations do not apply a model or change the minimum similarity setting. Similarity scores come from the selected model, so a cutoff tuned for one model can show a different number of results with another.

The text input fields in the table above (URL, API key, custom model ID and `Max tokens` for every provider, the Ollama server URL and model, and the built-in `Custom model`) update the button and its description on every keystroke. They do not wait until the field loses focus or the settings screen is redrawn. When there is a change, it shows "Apply the selected model configuration. This will rebuild the similarity index." When the selected provider and all its values are back to the saved values, the button is disabled and shows "No changes to apply. Modify settings above to enable this button."

Setting fields start from the saved values, and only the fields a person edited keep their edited value until applied. If another path outside the settings screen changes a saved value (the GPU failure dialog's "Yes, disable GPU" turns off `useGPU`), fields the person did not edit show the new saved value the next time they are drawn, and that difference does not enable the apply button.

`Price per 1M tokens` is a setting used to calculate usage cost, and its input value is saved separately. Changing only the price keeps the model apply button disabled.

When the button is pressed, it reads the provider selected and the values entered at that moment, and opens a confirmation dialog if there is a change to apply. Pressing `Continue` in the dialog saves the selected provider's settings, then reloads the model and rebuilds the index. Cancelling does not apply the model with the values being edited and saves nothing. The values being edited stay in the fields and the button stays enabled, so the person can press it again to apply, or return the values to the saved values to disable the button. Leaving the settings tab (closing the settings window, picking another settings tab) discards unapplied edits, and when it is reopened the fields show the saved values and the button is disabled. There is no confirmation dialog when leaving. Redrawing after switching the provider within the same tab is not leaving, so the edited values are kept. Clearing `Max tokens` and applying releases the saved custom limit, so the provider's default limit is used. Input that is non-empty and cannot be parsed as a number, and numbers smaller than 1 (`0`, negatives), cannot be used as a limit, so the existing saved value is used when applying, and that input alone does not enable the button.

`Max tokens` belongs to a custom model. While the selected model is one of the listed models, at any server URL, the field is hidden and the saved limit is not used: the provider's default limit applies. An edit made before the field was hidden does not enable the button and is not saved. The saved limit is kept, so applying the custom model again uses it again.

After `Continue` is pressed and before saving, the model information (parameter count, vector size) is looked up. The built-in model asks Hugging Face, Ollama asks the server URL being applied this time, and OpenAI and Gemini look it up in a table of known models without sending a request. If the lookup fails (server unreachable, no such model) or there is no answer, saving is not blocked: the settings are saved without model information and the model is reloaded. A wrong server URL, API key or model shows up in that model load, and the person sees the notice "Similar Notes: Failed to load <provider> model: <reason>". If the API key is empty for the OpenAI default URL or for Gemini, no request is sent and it stops in a state that says the key is missing.

## The API key belongs to its server

The OpenAI / Compatible section has one URL field and one key field, and a key
given to one service must not reach another because only the URL was changed
(most local servers are plain http, so it would also be readable on the network).

- When the URL points to another server than the saved one (scheme, host or
  port differs, or the address cannot be read) and nothing was typed in the key
  field, the key field empties. `Test` and `Apply Changes` then send no key. Its
  description says: "Your saved key is for api.openai.com, so it is not sent to
  this server. Apply Changes removes it. Enter a key if this server needs one."
- The description names the server the key was saved for by host and port, never
  its credentials, path or query (as in the confirmation dialog). An empty saved
  URL is `api.openai.com`, and one that cannot be read is `another server`. When
  only the scheme differs, the name includes it (`https://host`), since the host
  alone would name both servers.
- A key typed in this visit is used whatever the URL is, before or after it. A
  field that is back to what it shows untouched counts as not typed in: a letter
  added and deleted does not free the saved key for another server, and at the
  other server an emptied field shows the description above again.
- When the URL points to the saved server again, the saved key is back in the
  field. Another path on the same server keeps the key.
- Applying saves what the field shows, so the old key is gone: going back to the
  old server later asks for it again. One key per server is not kept.
- Tests: `src/components/__tests__/openaiKeyScope.test.ts`.

## Confirmation dialog

When indexing for the first time into an empty index or reindexing with the same model, the confirmation dialog shows the provider name.
For OpenAI-compatible settings, the URL being applied this time takes priority over the saved URL.
An empty URL and the default OpenAI URL are shown as `OpenAI`, and any other valid URL is shown as its host including the port.
Credentials, path and query are not shown, and a URL that cannot be parsed is shown as `configured server`.

When the provider or model is changed while an index exists or its size is unknown, the existing model change wording is kept.
For the built-in provider, the existing download wording is kept.

## After applying

Even when applied with the same provider and the same model, the provider connection is created anew: the URL, API key, max tokens (for a custom model) and GPU settings applied this time are used in the reindexing that follows.
If a new model load fails and the stored index stays with the old model's vectors, and then the new model loads on the next start (or retry), stored vectors of a different size are not opened but discarded, and all notes are reindexed.
Changing the model, like `Reindex all notes`, clears the note metadata (the list of indexed notes with their modification times) at once, but the stored rows only after the new model has loaded, which can be a long download. If Obsidian closes in between, the next start finds stored rows with no note metadata and no errored notes: it discards those rows and starts from an empty index, and all notes are indexed again (`src/__tests__/interruptedModelChange.test.ts`). Kept rows would never be removed for a note deleted in the meantime, and rows of an old model with the same vector size would be searched with the new model's vectors. Errored notes alone mean indexing ran: that start keeps what is stored and does not queue them again.

## Map delta

- Flow T4 shows provider settings editing and confirmation.
- Applying from `partial-unapplied-model` of the screen `settings` transitions to `load-model-modal`.
