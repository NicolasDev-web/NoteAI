# NoteAI

A local-first, AI-powered note-taking desktop app built with **Tauri 2**, **React**, and a **local LLM** (via `llama.cpp`'s `llama-server`). No cloud dependency — your notes and the AI inference both run entirely on your machine.

## Features

- **Rich text editor** (TipTap) with structural slash commands (`/titulo`, `/subtitulo`, `/lista`, `/checklist`, `/tabela`, `/citacao`, `/codigo`) and AI slash commands (`/corrigir`, `/resumir`, `/reescrever`, `/melhorar`, `/traduzir`, ...).
- **Inline AI actions** on selected text via a floating bubble menu — fix grammar, summarize, rewrite, change tone, explain, translate — with a preview card offering Replace / Insert below / Copy / Retry / Cancel.
- **Sidebar chat** for multi-turn conversations grounded in the current note's content.
- **Full-text search** powered by SQLite FTS5 (BM25 ranking).
- **Notes organized in groups** — collapsible sections, drag-and-drop, custom colors, rename/delete.
- **Reading preferences** — font family, size, line height, weight, and reading theme (sepia/high-contrast), persisted locally.
- **Hardware-aware model recommendation** — detects available RAM and suggests a suitable local model on first run.
- **Fully offline AI inference**: a `llama-server` sidecar process is spawned on demand (lazy load, auto-shutdown after idle), talking to the app over loopback HTTP with streaming responses.

## Screenshots

| Notes & groups sidebar | AI chat grounded in the note | Streaming response |
|---|---|---|
| ![Home screen with sidebar, groups and notes list](docs/screenshots/home.png) | ![Side chat panel answering a question about the open note](docs/screenshots/ai-chat-1.png) | ![Side chat panel with a longer streamed answer](docs/screenshots/ai-chat-2.png) |

## Tech stack

| Layer | Technology |
|---|---|
| Desktop shell | [Tauri 2](https://tauri.app/) |
| Frontend | React 18 + TypeScript + Vite |
| Editor | [TipTap](https://tiptap.dev/) |
| Backend | Rust (async, Tokio) |
| Database | SQLite (bundled `rusqlite`, WAL mode, FTS5) |
| AI runtime | [`llama.cpp`](https://github.com/ggml-org/llama.cpp)'s `llama-server`, spawned as a sidecar |
| Default model | Qwen3-4B (GGUF, quantized) |

## Project structure

```
NoteAI/
├── src/                    # React frontend
│   ├── App.tsx              # main layout (sidebar / editor / AI rail / chat)
│   ├── editor/               # TipTap editor, slash commands
│   ├── ipc.ts                # typed IPC bridge to the Rust backend
│   ├── Sidebar.tsx            # notes & groups navigation
│   ├── ChatSidebar.tsx        # AI chat panel
│   ├── ModelsPanel.tsx        # onboarding / model recommendation
│   └── PrefsPanel.tsx         # reading/editor preferences
├── src-tauri/               # Rust backend
│   └── src/
│       ├── ai/                # sidecar process manager, SSE streaming, prompt orchestration
│       ├── db/                 # SQLite connection & migrations
│       ├── notes/              # notes CRUD
│       ├── groups/             # note groups CRUD
│       ├── search/             # FTS5 full-text search
│       └── models/             # hardware detection & model registry
├── ai/
│   ├── prompt-templates/    # prompt templates for each AI action
│   └── models-registry.json # available/recommended models metadata
├── database/migrations/     # versioned SQLite schema migrations
└── models/                  # (gitignored) local GGUF model files
```

## Getting started

### Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [Rust](https://www.rust-lang.org/tools/install) (stable toolchain)
- Tauri OS-level dependencies — see the [Tauri prerequisites guide](https://tauri.app/start/prerequisites/)
- On Windows: the MSVC build tools (Visual Studio Build Tools with the "Desktop development with C++" workload)

### Install dependencies

```bash
npm install
```

### Set up local AI inference (optional, but required for AI features)

The `llama-server` binary and the GGUF model are **not** part of this repository (they're large, platform-specific binaries). To enable AI features locally:

1. Download a CPU (or GPU) build of `llama-server` from [ggml-org/llama.cpp releases](https://github.com/ggml-org/llama.cpp/releases) and place it in `src-tauri/binaries/`.
2. Download a GGUF model (default: [Qwen3-4B-GGUF](https://huggingface.co/Qwen/Qwen3-4B-GGUF), `Q4_K_M` quantization) into `models/`.
3. Point the app to the model via an environment variable when running dev mode:

   ```bash
   # macOS/Linux
   export NOTAS_MODEL_PATH="$(pwd)/models/Qwen3-4B-Q4_K_M.gguf"

   # Windows (PowerShell)
   $env:NOTAS_MODEL_PATH = "$PWD\models\Qwen3-4B-Q4_K_M.gguf"
   ```

Without this setup, the app still runs — AI actions will simply return a clear `ai://error` event instead of a completion.

### Run in development

```bash
npm run tauri dev
```

### Build for production

```bash
npm run tauri build
```

## Roadmap

- Inline autocomplete (ghost text)
- Remaining AI actions from the full action list
- Multiplatform release builds
- Semantic search (sqlite-vec)
- Markdown / PDF export
- In-app model download & switching
- Auto-update & installers

## License

Not yet defined.
