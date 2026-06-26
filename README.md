# Fugu Code

Agentic coding assistant for **Sakana Fugu / Fugu Ultra**, built as a native VS Code sidebar.

## Why this exists

General agentic clients (Cline, etc.) force the model into the strict OpenAI
`tool_calls` protocol. Fugu — being a multi-agent orchestration model — does not
reliably satisfy that format, producing errors like *"Invalid API Response:
returned tool calls that Cline cannot process."*

Fugu Code uses a **tolerant text protocol** instead: the model emits plain
fenced code blocks, which any chat model can produce. This keeps the agentic
loop (read → write → run → observe → continue) robust on Fugu.

## Action protocol

The model drives the workspace by emitting fenced blocks:

- Write a file (full content):
  ````
  ```fugu-write path/to/file.ext
  <entire file content>
  ```
  ````
- Run a shell command (in workspace root):
  ````
  ```fugu-run
  npm test
  ```
  ````
- Read a file into context:
  ````
  ```fugu-read path/to/file.ext
  ```
  ````

Each action requires approval in the sidebar (configurable per kind).

## Setup

1. Open the **Fugu Code** view in the activity bar.
2. On first message, paste your Sakana API key (`fish_…`), or run
   **Fugu: Set API Key**. The key is stored in VS Code SecretStorage.
   - Fallbacks if SecretStorage is empty: `FUGU_API_KEY` env var, or `~/.fugu/key`.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `fuguCode.model` | `fugu-ultra` | `fugu-ultra` (quality) or `fugu` (fast) |
| `fuguCode.baseUrl` | `https://api.sakana.ai/v1` | OpenAI-compatible endpoint |
| `fuguCode.autoApproveReads` | `true` | Auto-approve read-only file reads |
| `fuguCode.autoApproveCommands` | `false` | Auto-approve shell commands (keep off) |
| `fuguCode.autoApproveWrites` | `false` | Auto-approve file writes |
| `fuguCode.maxIterations` | `12` | Agentic loop cap per message |

## Debugging

All API calls and key resolution are logged to the **Fugu Code** output channel
(View → Output → "Fugu Code").

## License

MIT
