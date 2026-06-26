// Fugu Code — agentic coding assistant for Sakana Fugu / Fugu Ultra.
//
// Design note: Cline-style clients force the model into the strict OpenAI
// tool_calls protocol, which Fugu does not reliably satisfy ("Invalid API
// Response: returned tool calls that Cline cannot process"). Instead we use a
// TOLERANT text protocol: the model emits plain fenced code blocks tagged
// `fugu-write`, `fugu-run`, `fugu-read`. Any chat model can produce these, so
// the agentic loop is robust even for non-Claude models.

const vscode = require("vscode");
const cp = require("child_process");
const path = require("path");
const os = require("os");
const fs = require("fs");

const SECRET_KEY = "fuguCode.apiKey";
const OUTPUT = vscode.window.createOutputChannel("Fugu Code");

function log(...args) {
  const line = args
    .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
    .join(" ");
  OUTPUT.appendLine(`[${new Date().toISOString()}] ${line}`);
}

// ---------------------------------------------------------------------------
// API key resolution: SecretStorage -> env -> ~/.fugu/key  (then migrate up)
// ---------------------------------------------------------------------------
async function resolveApiKey(context) {
  let key = await context.secrets.get(SECRET_KEY);
  if (key) return key;

  if (process.env.FUGU_API_KEY) {
    key = process.env.FUGU_API_KEY.trim();
    await context.secrets.store(SECRET_KEY, key);
    log("Imported API key from FUGU_API_KEY env into SecretStorage.");
    return key;
  }

  const keyFile = path.join(os.homedir(), ".fugu", "key");
  try {
    if (fs.existsSync(keyFile)) {
      key = fs.readFileSync(keyFile, "utf8").trim();
      if (key) {
        await context.secrets.store(SECRET_KEY, key);
        log("Imported API key from ~/.fugu/key into SecretStorage.");
        return key;
      }
    }
  } catch (e) {
    log("key file read error:", String(e));
  }
  return undefined;
}

async function promptForApiKey(context) {
  const key = await vscode.window.showInputBox({
    title: "Fugu API Key",
    prompt: "Paste your Sakana Fugu API key (starts with fish_)",
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) =>
      v && v.trim().length > 8 ? undefined : "That doesn't look like a key.",
  });
  if (key) {
    await context.secrets.store(SECRET_KEY, key.trim());
    vscode.window.showInformationMessage("Fugu API key saved.");
    return key.trim();
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Session persistence — ~/.fugu/history/<id>.json
// ---------------------------------------------------------------------------
const HISTORY_DIR = path.join(os.homedir(), ".fugu", "history");

function ensureHistoryDir() {
  fs.mkdirSync(HISTORY_DIR, { recursive: true });
}
function sessionPath(id) {
  return path.join(HISTORY_DIR, `${id}.json`);
}
function genId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
function saveSession(s) {
  try {
    ensureHistoryDir();
    fs.writeFileSync(sessionPath(s.id), JSON.stringify(s, null, 2));
  } catch (e) {
    log("saveSession error:", String(e));
  }
}
function loadSessionFile(id) {
  return JSON.parse(fs.readFileSync(sessionPath(id), "utf8"));
}
function deleteSessionFile(id) {
  try {
    fs.unlinkSync(sessionPath(id));
  } catch (e) {
    log("deleteSession error:", String(e));
  }
}
function listSessions() {
  try {
    ensureHistoryDir();
    return fs
      .readdirSync(HISTORY_DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        try {
          const s = JSON.parse(fs.readFileSync(path.join(HISTORY_DIR, f), "utf8"));
          const turns = (s.history || []).filter(
            (m) => !m.synthetic && m.role !== "system"
          );
          return {
            id: s.id,
            title: s.title || "(無題)",
            updatedAt: s.updatedAt || 0,
            count: turns.length,
          };
        } catch (e) {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (e) {
    log("listSessions error:", String(e));
    return [];
  }
}

// ---------------------------------------------------------------------------
// Streaming chat completion (OpenAI-compatible SSE)
// ---------------------------------------------------------------------------
async function streamFugu({ baseUrl, apiKey, model, messages, onDelta, signal }) {
  const url = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ model, messages, stream: true }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${text}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      try {
        const json = JSON.parse(data);
        const delta = json.choices?.[0]?.delta?.content || "";
        if (delta) {
          full += delta;
          onDelta(delta);
        }
      } catch (e) {
        // Fugu may emit non-standard chunks; ignore unparsable lines.
      }
    }
  }
  return full;
}

// ---------------------------------------------------------------------------
// Action parsing — tolerant fenced-block protocol
// ---------------------------------------------------------------------------
// ```fugu-write path/to/file
// <content>
// ```
// ```fugu-run
// <shell command>
// ```
// ```fugu-read path/to/file
// ```
function parseActions(text) {
  const actions = [];
  const re = /```fugu-(write|run|read)([^\n]*)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const kind = m[1];
    const arg = (m[2] || "").trim();
    const body = m[3].replace(/\n$/, "");
    actions.push({ kind, arg, body });
  }
  return actions;
}

const SYSTEM_PROMPT = `You are Fugu Code, an agentic coding assistant embedded in VS Code, powered by Sakana Fugu Ultra.

You can take actions by emitting fenced code blocks with these exact tags. Use ONLY these formats — never use JSON tool-call syntax.

To create or overwrite a file (always provide the FULL final file content):
\`\`\`fugu-write relative/path/to/file.ext
<entire file content>
\`\`\`

To run a shell command in the workspace root:
\`\`\`fugu-run
<single shell command>
\`\`\`

To read a file into context before editing it:
\`\`\`fugu-read relative/path/to/file.ext
\`\`\`

Rules:
- Explain briefly in plain text, then emit action blocks.
- Prefer reading a file before rewriting it.
- After your actions run, you will receive their results and can continue.
- When the task is fully complete, respond with a short summary and NO action blocks.
- Keep shell commands non-interactive. Never run destructive commands without being asked.
- Paths are relative to the workspace root.`;

// ---------------------------------------------------------------------------
// Action execution
// ---------------------------------------------------------------------------
function workspaceRoot() {
  const folders = vscode.workspace.workspaceFolders;
  return folders && folders.length ? folders[0].uri.fsPath : os.homedir();
}

async function execCommand(command) {
  return new Promise((resolve) => {
    cp.exec(
      command,
      { cwd: workspaceRoot(), timeout: 120000, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        let out = "";
        if (stdout) out += stdout;
        if (stderr) out += (out ? "\n" : "") + stderr;
        if (err && err.killed) out += "\n[command timed out after 120s]";
        if (err && typeof err.code === "number")
          out += `\n[exit code ${err.code}]`;
        resolve(out.trim() || "[no output]");
      }
    );
  });
}

async function applyWrite(relPath, content) {
  const root = workspaceRoot();
  const abs = path.isAbsolute(relPath) ? relPath : path.join(root, relPath);
  const uri = vscode.Uri.file(abs);
  const dir = path.dirname(abs);
  await vscode.workspace.fs.createDirectory(vscode.Uri.file(dir));
  await vscode.workspace.fs.writeFile(uri, Buffer.from(content, "utf8"));
  return abs;
}

async function readFileForContext(relPath) {
  const root = workspaceRoot();
  const abs = path.isAbsolute(relPath) ? relPath : path.join(root, relPath);
  const buf = await vscode.workspace.fs.readFile(vscode.Uri.file(abs));
  return Buffer.from(buf).toString("utf8");
}

// ---------------------------------------------------------------------------
// Webview provider — the chat sidebar + agentic loop driver
// ---------------------------------------------------------------------------
class FuguViewProvider {
  constructor(context) {
    this.context = context;
    this.view = undefined;
    this.session = null; // {id, title, createdAt, updatedAt, history:[{role,content,synthetic?}]}
    this.pendingApprovals = new Map(); // id -> resolve fn
    this.abortController = undefined;
    this.busy = false;
  }

  ensureSession() {
    if (!this.session) {
      const now = Date.now();
      this.session = {
        id: genId(),
        title: "",
        createdAt: now,
        updatedAt: now,
        history: [],
      };
    }
    return this.session;
  }

  persist() {
    if (this.session && this.session.history.length) {
      this.session.updatedAt = Date.now();
      saveSession(this.session);
    }
  }

  resetChat() {
    this.persist(); // save current before starting fresh
    this.session = null;
    if (this.view) this.view.webview.postMessage({ type: "clear" });
  }

  renderTranscript() {
    if (!this.view || !this.session) return;
    const items = this.session.history
      .filter((m) => !m.synthetic && m.role !== "system")
      .map((m) => ({ role: m.role, text: m.content }));
    this.view.webview.postMessage({ type: "loadTranscript", items });
  }

  async loadSession(id) {
    this.persist(); // save whatever is open now
    try {
      this.session = loadSessionFile(id);
      this.renderTranscript();
    } catch (e) {
      this.post({ type: "error", text: `履歴の読み込みに失敗: ${String(e)}` });
    }
  }

  restoreLast() {
    if (this.session) return;
    const list = listSessions();
    if (list.length) {
      try {
        this.session = loadSessionFile(list[0].id);
        this.renderTranscript();
      } catch (e) {
        log("restoreLast error:", String(e));
      }
    }
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.context.extensionUri],
    };
    view.webview.html = this.getHtml(view.webview);

    view.webview.onDidReceiveMessage(async (msg) => {
      switch (msg.type) {
        case "send":
          await this.handleUserMessage(msg.text);
          break;
        case "approval":
          {
            const resolve = this.pendingApprovals.get(msg.id);
            if (resolve) {
              this.pendingApprovals.delete(msg.id);
              resolve(msg.approved);
            }
          }
          break;
        case "cancel":
          if (this.abortController) this.abortController.abort();
          break;
        case "ready":
          {
            const model = vscode.workspace
              .getConfiguration("fuguCode")
              .get("model");
            view.webview.postMessage({ type: "model", model });
            this.restoreLast(); // part A: bring back the most recent conversation
          }
          break;
      }
    });
  }

  post(message) {
    if (this.view) this.view.webview.postMessage(message);
  }

  injectUserText(text) {
    // Called by sendSelection command.
    this.post({ type: "inject", text });
  }

  async requestApproval(action) {
    const cfg = vscode.workspace.getConfiguration("fuguCode");
    if (action.kind === "read" && cfg.get("autoApproveReads")) return true;
    if (action.kind === "run" && cfg.get("autoApproveCommands")) return true;
    if (action.kind === "write" && cfg.get("autoApproveWrites")) return true;

    const id = Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      this.pendingApprovals.set(id, resolve);
      this.post({ type: "approvalRequest", id, action });
    });
  }

  async handleUserMessage(text) {
    if (this.busy) {
      this.post({ type: "info", text: "まだ処理中です…" });
      return;
    }
    if (!text || !text.trim()) return;

    const cfg = vscode.workspace.getConfiguration("fuguCode");
    const baseUrl = cfg.get("baseUrl");
    const model = cfg.get("model");
    const maxIterations = cfg.get("maxIterations") || 12;

    let apiKey = await resolveApiKey(this.context);
    if (!apiKey) apiKey = await promptForApiKey(this.context);
    if (!apiKey) {
      this.post({ type: "error", text: "APIキーが設定されていません。" });
      return;
    }

    this.busy = true;
    this.post({ type: "userMessage", text });
    const session = this.ensureSession();
    if (!session.title) session.title = text.trim().slice(0, 60);
    session.history.push({ role: "user", content: text });

    try {
      const messages = [
        { role: "system", content: SYSTEM_PROMPT },
        ...session.history.map((m) => ({ role: m.role, content: m.content })),
      ];

      for (let iter = 0; iter < maxIterations; iter++) {
        this.abortController = new AbortController();
        this.post({ type: "assistantStart" });

        let assistantText = "";
        try {
          assistantText = await streamFugu({
            baseUrl,
            apiKey,
            model,
            messages,
            signal: this.abortController.signal,
            onDelta: (d) => this.post({ type: "assistantDelta", text: d }),
          });
        } catch (e) {
          if (this.abortController.signal.aborted) {
            this.post({ type: "info", text: "キャンセルしました。" });
            break;
          }
          this.post({ type: "error", text: `API エラー: ${String(e.message || e)}` });
          break;
        }
        this.post({ type: "assistantEnd" });

        session.history.push({ role: "assistant", content: assistantText });
        messages.push({ role: "assistant", content: assistantText });
        this.persist();

        const actions = parseActions(assistantText);
        if (actions.length === 0) break; // task complete

        const results = [];
        for (const action of actions) {
          const approved = await this.requestApproval(action);
          if (!approved) {
            results.push(
              `[${action.kind} ${action.arg}] ユーザーが拒否しました。`
            );
            this.post({ type: "actionResult", kind: action.kind, arg: action.arg, ok: false, output: "拒否されました" });
            continue;
          }
          try {
            if (action.kind === "write") {
              const abs = await applyWrite(action.arg, action.body);
              results.push(`[write ${action.arg}] OK (${abs})`);
              this.post({ type: "actionResult", kind: "write", arg: action.arg, ok: true, output: "書き込み完了" });
            } else if (action.kind === "run") {
              const out = await execCommand(action.body);
              results.push(`[run] $ ${action.body}\n${out}`);
              this.post({ type: "actionResult", kind: "run", arg: action.body, ok: true, output: out });
            } else if (action.kind === "read") {
              const content = await readFileForContext(action.arg);
              results.push(`[read ${action.arg}]\n${content}`);
              this.post({ type: "actionResult", kind: "read", arg: action.arg, ok: true, output: `${content.split("\n").length} 行` });
            }
          } catch (e) {
            results.push(`[${action.kind} ${action.arg}] エラー: ${String(e.message || e)}`);
            this.post({ type: "actionResult", kind: action.kind, arg: action.arg, ok: false, output: String(e.message || e) });
          }
        }

        const feedback =
          "Action results:\n\n" +
          results.join("\n\n") +
          "\n\nContinue, or give a final summary if done.";
        session.history.push({ role: "user", content: feedback, synthetic: true });
        messages.push({ role: "user", content: feedback });

        if (iter === maxIterations - 1) {
          this.post({ type: "info", text: `反復上限 (${maxIterations}) に到達しました。` });
        }
      }
    } finally {
      this.busy = false;
      this.abortController = undefined;
      this.persist();
      this.post({ type: "done" });
    }
  }

  async showHistoryPicker() {
    const list = listSessions();
    if (!list.length) {
      vscode.window.showInformationMessage("Fugu: 保存された履歴はまだありません。");
      return;
    }
    const items = list.map((s) => ({
      label: s.title || "(無題)",
      description: `${s.count} メッセージ`,
      detail: new Date(s.updatedAt).toLocaleString(),
      id: s.id,
    }));
    const pick = await vscode.window.showQuickPick(items, {
      title: "Fugu Code — 過去のチャット",
      placeHolder: "開く会話を選択（削除するには右側のゴミ箱は使わず Fugu: Delete Chat）",
      matchOnDetail: true,
    });
    if (pick) {
      await vscode.commands.executeCommand("fuguCode.chat.focus");
      await this.loadSession(pick.id);
    }
  }

  async deleteHistoryPicker() {
    const list = listSessions();
    if (!list.length) {
      vscode.window.showInformationMessage("Fugu: 削除できる履歴がありません。");
      return;
    }
    const items = list.map((s) => ({
      label: s.title || "(無題)",
      detail: new Date(s.updatedAt).toLocaleString(),
      id: s.id,
    }));
    const pick = await vscode.window.showQuickPick(items, {
      title: "Fugu Code — チャットを削除",
      placeHolder: "削除する会話を選択",
    });
    if (pick) {
      deleteSessionFile(pick.id);
      if (this.session && this.session.id === pick.id) {
        this.session = null;
        this.post({ type: "clear" });
      }
      vscode.window.showInformationMessage("Fugu: チャットを削除しました。");
    }
  }

  getHtml(webview) {
    const nonce = Math.random().toString(36).slice(2);
    const mediaUri = (f) =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", f));
    const csp = `default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`;
    return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${mediaUri("main.css")}">
</head>
<body>
  <div id="messages"></div>
  <div id="composer">
    <div id="status"></div>
    <textarea id="input" rows="3" placeholder="Fugu Ultra にメッセージ…  (Cmd/Ctrl+Enter で送信)"></textarea>
    <div id="controls">
      <span id="modelBadge">fugu-ultra</span>
      <button id="cancelBtn" hidden>停止</button>
      <button id="sendBtn">送信</button>
    </div>
  </div>
  <script nonce="${nonce}" src="${mediaUri("main.js")}"></script>
</body>
</html>`;
  }
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------
function activate(context) {
  log("Fugu Code activating…");
  const provider = new FuguViewProvider(context);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("fuguCode.chat", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("fuguCode.setApiKey", () =>
      promptForApiKey(context)
    ),
    vscode.commands.registerCommand("fuguCode.newChat", () =>
      provider.resetChat()
    ),
    vscode.commands.registerCommand("fuguCode.history", () =>
      provider.showHistoryPicker()
    ),
    vscode.commands.registerCommand("fuguCode.deleteChat", () =>
      provider.deleteHistoryPicker()
    ),
    vscode.commands.registerCommand("fuguCode.sendSelection", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const sel = editor.document.getText(editor.selection);
      if (!sel) return;
      const lang = editor.document.languageId;
      const rel = vscode.workspace.asRelativePath(editor.document.uri);
      await vscode.commands.executeCommand("fuguCode.chat.focus");
      provider.injectUserText(
        `次のコード (${rel}) について:\n\n\`\`\`${lang}\n${sel}\n\`\`\`\n\n`
      );
    })
  );

  // Best-effort: surface key status at startup.
  resolveApiKey(context).then((k) => {
    log(k ? "API key present." : "No API key yet (will prompt on first use).");
  });
}

function deactivate() {}

module.exports = { activate, deactivate };
