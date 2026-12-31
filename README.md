# Similar Notes for Obsidian

When you open a note, similar notes appear at the bottom of it, and they refresh a few seconds after you edit.

It finds them by meaning, with a small AI model. On desktop the model runs on your computer, and no note text is sent anywhere unless you choose a cloud API or another server.

### Similar Notes View

![Similar Notes Demo](images/demo.gif)

[!["Buy Me A Coffee"](https://www.buymeacoffee.com/assets/img/custom_images/orange_img.png)](https://buymeacoffee.com/joybro)

### Semantic Search

Press `Cmd+Shift+O` (or `Ctrl+Shift+O`) to search your vault by meaning, not just keywords.

![Semantic Search Demo](images/semantic-search-demo.gif)

## Features

- **Similar notes while you write**: notes you didn't think to look for show at the bottom of the note and in a sidebar view, and refresh a few seconds after you edit
- **Link what you find**: type `;;` in the editor to pick a note by meaning and insert a link, or turn on **Show link button on results** in Settings → Display to link a result with one click
- **Search by meaning**: open semantic search from the command palette or the sidebar toolbar; typing part of a note's title finds it too
- **Private by default on desktop**: the built-in model runs on your computer, with no API key and no note text leaving it
- **Or bring your own model**: Ollama (desktop), any OpenAI-compatible API, or Google Gemini
- **Mobile & Desktop**: works on iOS, Android, and all desktop platforms (on mobile, a cloud API is the default; see Getting Started)

## Getting Started

1. Install the plugin
2. On desktop, the default model downloads automatically (one-time, about 90 MB)
3. Your notes will be indexed in the background
4. Similar notes will appear at the bottom of your current note

Progress appears in the status bar.

> **On mobile**: new installs start with the OpenAI provider, because built-in models can crash Obsidian on phones with little memory. Add an OpenAI (or OpenAI-compatible) API key in settings, or switch to [Gemini](#gemini). You can still choose a built-in model in settings if your device has enough memory.

## Model Options

### Built-in Models (Mobile & Desktop)

Supports any Sentence Transformer model from Hugging Face that ships ONNX weights. Local processing, no API keys required.

**Recommended:**

- `all-MiniLM-L6-v2` (English, default)
- `paraphrase-multilingual-MiniLM-L12-v2` (multilingual)

> **Custom models**: The plugin uses Transformers.js, which requires ONNX weights. Many Hugging Face repos only ship PyTorch / safetensors and will fail to load. For other models, look for an ONNX-converted version under the [`onnx-community`](https://huggingface.co/onnx-community) organization, or use the Ollama / OpenAI providers instead.

> **Mobile note**: Large models may cause crashes due to memory limits. Consider using the default model or OpenAI API on mobile.

### OpenAI / Compatible API

Supports any OpenAI-compatible embedding API.

**Recommended:**

- `text-embedding-3-small`

> **Note for CJK users**: For Chinese, Japanese, and Korean text, multilingual models like `bge-m3` (via Ollama) often outperform OpenAI models in both quality and token efficiency.

#### Using OpenRouter

[OpenRouter](https://openrouter.ai) offers embedding models from multiple vendors through one OpenAI-compatible API, often at very low cost (a whole vault typically indexes for well under a dollar). Configure it through the OpenAI provider:

1. **Model provider**: OpenAI / Compatible
2. **Server URL**: `https://openrouter.ai/api/v1`
3. **API key**: your OpenRouter key (`sk-or-...`)
4. **Model**: Custom model..., then enter the model ID from OpenRouter (e.g. `perplexity/pplx-embed-v1-0.6b`, `qwen/qwen3-embedding-8b`, or `openai/text-embedding-3-small`)
5. Use **Test connection** to verify, then select **Apply Changes**.

> **Privacy note**: OpenRouter routes your note content to the model vendor, and each vendor has its own data retention policy. OpenRouter accounts have a Zero Data Retention (ZDR) option that restricts routing to providers who confirmed they do not store your data; requests that would hit a non-ZDR endpoint fail with an error instead of going through silently. If your vault contains sensitive material, enable it once at [openrouter.ai/settings/privacy](https://openrouter.ai/settings/privacy) (Data Policies, Zero Data Retention) before indexing. It applies account-wide, so no plugin configuration is needed. (Thanks to David Torrens for testing OpenRouter and researching the ZDR setting.)

### Gemini

Supports Google's Gemini embedding API on mobile and desktop.

**Recommended:**

- `gemini-embedding-001`

1. Get an API key from [Google AI Studio](https://aistudio.google.com/apikey).
2. Open Similar Notes settings and select **Google Gemini** under **Model provider**.
3. Enter your **API key** and choose **gemini-embedding-001 (Recommended)** under **Model**.
4. Select **Test** under **Test connection**, then select **Apply Changes**.

> Your note text is sent to Google to generate embeddings.

### Ollama (Desktop)

Supports any Ollama embedding model. Ollama runs on your computer, so on mobile it works only if you point the server URL at an Ollama server your phone can reach over the network.

**Recommended:**

- `nomic-embed-text` (English)
- `bge-m3` (multilingual)

## Agent Usage

The active note's similar-notes results can be exported to a JSON file, so an external coding agent can reuse the plugin's similarity search without understanding embeddings or plugin internals:

1. Open a note in Obsidian.
2. Run the command **Similar Notes: Export similar notes for active note**.
3. Read the results from `.obsidian/plugins/similar-notes/similar-notes-export.json`.

Output format (success):

```json
{
  "version": 1,
  "ok": true,
  "sourcePath": "Projects/My Note.md",
  "generatedAt": "2026-06-09T12:34:56.000Z",
  "results": [
    {
      "path": "Knowledge/Related Note.md",
      "title": "Related Note",
      "score": 0.82,
      "excerpt": "similar content..."
    }
  ]
}
```

On error (e.g. no active markdown file, search failure), the same file is written with `{ "version": 1, "ok": false, "code": "...", "error": "..." }`, where `code` is `NO_ACTIVE_FILE` or `SEARCH_FAILED`.

For driving the command from an agent (CLI flow, validation tips, drop-in skill snippet), see [docs/agent-export.md](docs/agent-export.md).

## Tips

### Keep the bottom list in view while you scroll

By default the similar notes list sits at the end of the note, so in a long note you only see it after scrolling to the bottom. To keep it pinned to the bottom of the editor while you read and write, add this [CSS snippet](https://obsidian.md/help/snippets) and turn it on in **Settings → Appearance → CSS snippets**:

```css
/* Keep the Similar Notes list at the bottom of the editor while scrolling */
.cm-sizer > .embedded-similar-notes {
    position: sticky;
    bottom: 0;
    z-index: 1;
    max-height: 200px;
    overflow-y: auto;
    background-color: var(--background-primary);
}
```

Change `200px` to give the list more or less room. This works in the editing view (Live Preview and Source mode), where the list appears.

## Technical Details

- **Transformers.js**: Runs Hugging Face models directly in Obsidian
- **WebGPU**: GPU acceleration on desktop, automatic CPU fallback
- **Orama**: Built-in vector database for fast search
- **Web Workers**: Built-in model inference and vector search run in background threads

## Network Use and Bundled Code

The plugin makes network requests only for the provider you choose:

- **Built-in models (default)**: downloads the model files from `huggingface.co` the first time a model is loaded, and the ONNX Runtime JavaScript loader (`ort-wasm-simd-threaded.jsep.mjs`) and WebAssembly file (`ort-wasm-simd-threaded.jsep.wasm`) from `cdn.jsdelivr.net`, as part of [Transformers.js](https://github.com/huggingface/transformers.js) / [ONNX Runtime Web](https://github.com/microsoft/onnxruntime). The JavaScript module is imported and executed at runtime to load the WebAssembly engine. Model files are cached by Transformers.js; runtime files rely on the browser's HTTP cache and may be downloaded again. Your notes are not sent anywhere. The model picker also reads model details from the `huggingface.co` API.
- **OpenAI-compatible, Ollama**: sends note text to the server URL you configure (by default `api.openai.com` or `localhost:11434`).
- **Gemini**: sends note text to Google (`generativelanguage.googleapis.com`).
- **github.com**: only the "Report a bug" button in settings, which opens this repository's issue page in your browser.

There is no telemetry or analytics. The downloaded JavaScript loader and WebAssembly engine run the built-in embedding model; they come from those upstream libraries and are not built from this repository's source. Release assets (`main.js`, `manifest.json`, `styles.css`) are built by GitHub Actions from this repository and, from 1.8.0 on, carry GitHub artifact attestations.

## Multi-Device Usage

This plugin stores its index locally in IndexedDB, which is device-specific storage that **does not sync** across devices.

**What this means:**

- Each device maintains its own independent index
- Obsidian Sync, iCloud, Syncthing, or any other file sync tool will **not sync the index**
- When you open your vault on a new device, the plugin will automatically index your notes from scratch

This is by design - IndexedDB provides fast, reliable local storage that doesn't interfere with vault syncing.

**The embedding model is chosen on each device**: the provider, the model, the server address and the GPU setting are kept in Obsidian's storage on the device. Applying a model on your computer does not change the one on your phone, and it does not make the phone index your notes again. If you also sync the plugin's settings, a new device starts with the model you applied last on any device; if that is a built-in model, a phone starts with OpenAI instead, because built-in models can crash it. To use another model everywhere, apply it on each device.

**The other settings are different**: they, including any OpenAI or Gemini API key, are saved in plain text in `.obsidian/plugins/similar-notes/data.json` inside your vault. A vault sync tool can copy that file to your other devices (and to wherever your vault is backed up). A device that is open takes over the change, for example a new exclusion rule, as soon as the file arrives; a changed API key is used there from the next start. A copy of the OpenAI-compatible API key is also kept on the device with the server address it belongs to, and a key synced from another device is used only for the server it was saved for.

## License

[MIT](LICENSE)

The plugin includes code from other open source projects. Their copyright notices and licenses are in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
