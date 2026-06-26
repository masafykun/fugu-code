(function () {
  const vscode = acquireVsCodeApi();
  const messagesEl = document.getElementById("messages");
  const inputEl = document.getElementById("input");
  const sendBtn = document.getElementById("sendBtn");
  const cancelBtn = document.getElementById("cancelBtn");
  const statusEl = document.getElementById("status");
  const modelBadge = document.getElementById("modelBadge");

  let currentAssistantEl = null;
  let currentAssistantRaw = "";

  function scrollDown() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function escapeHtml(s) {
    return s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  // Minimal, CSP-safe markdown: fenced code, inline code, bold, line breaks.
  function renderMarkdown(text) {
    const parts = text.split(/(```[\s\S]*?```)/g);
    return parts
      .map((part) => {
        if (part.startsWith("```")) {
          const inner = part.replace(/^```[^\n]*\n?/, "").replace(/```$/, "");
          return "<pre><code>" + escapeHtml(inner) + "</code></pre>";
        }
        let html = escapeHtml(part);
        html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
        html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
        html = html.replace(/\n/g, "<br>");
        return html;
      })
      .join("");
  }

  function addMessage(role, html) {
    const wrap = document.createElement("div");
    wrap.className = "msg " + role;
    const r = document.createElement("div");
    r.className = "role";
    r.textContent = role === "user" ? "You" : "Fugu";
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.innerHTML = html;
    wrap.appendChild(r);
    wrap.appendChild(bubble);
    messagesEl.appendChild(wrap);
    scrollDown();
    return bubble;
  }

  function addInfo(text, cls) {
    const el = document.createElement("div");
    el.className = "msg " + (cls || "info");
    el.textContent = text;
    messagesEl.appendChild(el);
    scrollDown();
  }

  function send() {
    const text = inputEl.value.trim();
    if (!text) return;
    inputEl.value = "";
    vscode.postMessage({ type: "send", text });
  }

  sendBtn.addEventListener("click", send);
  cancelBtn.addEventListener("click", () =>
    vscode.postMessage({ type: "cancel" })
  );
  inputEl.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      send();
    }
  });

  function setBusy(busy) {
    sendBtn.disabled = busy;
    cancelBtn.hidden = !busy;
    statusEl.textContent = busy ? "Fugu が考えています…" : "";
  }

  window.addEventListener("message", (event) => {
    const m = event.data;
    switch (m.type) {
      case "model":
        modelBadge.textContent = m.model;
        break;
      case "clear":
        messagesEl.innerHTML = "";
        break;
      case "loadTranscript":
        messagesEl.innerHTML = "";
        (m.items || []).forEach((it) =>
          addMessage(it.role, renderMarkdown(it.text))
        );
        setBusy(false);
        break;
      case "inject":
        inputEl.value = m.text + inputEl.value;
        inputEl.focus();
        break;
      case "userMessage":
        addMessage("user", renderMarkdown(m.text));
        setBusy(true);
        break;
      case "assistantStart":
        currentAssistantRaw = "";
        currentAssistantEl = addMessage("assistant", "");
        currentAssistantEl.classList.add("typing");
        break;
      case "assistantDelta":
        currentAssistantRaw += m.text;
        if (currentAssistantEl)
          currentAssistantEl.innerHTML = renderMarkdown(currentAssistantRaw);
        scrollDown();
        break;
      case "assistantEnd":
        if (currentAssistantEl) currentAssistantEl.classList.remove("typing");
        break;
      case "approvalRequest":
        renderApproval(m.id, m.action);
        break;
      case "actionResult":
        renderActionResult(m);
        break;
      case "info":
        addInfo(m.text, "info");
        break;
      case "error":
        addInfo(m.text, "error");
        break;
      case "done":
        setBusy(false);
        break;
    }
  });

  function renderApproval(id, action) {
    const card = document.createElement("div");
    card.className = "action-card";
    const label =
      action.kind === "write"
        ? "ファイル書き込み"
        : action.kind === "run"
        ? "コマンド実行"
        : "ファイル読み込み";
    const arg = action.arg || "";
    const body = action.body || "";

    card.innerHTML =
      '<div class="head">' +
      '<span class="kind ' + action.kind + '">' + action.kind + "</span>" +
      '<span class="arg">' + escapeHtml(arg) + "</span>" +
      "</div>" +
      (body
        ? "<pre><code>" + escapeHtml(body.slice(0, 4000)) + "</code></pre>"
        : "") +
      '<div class="buttons">' +
      '<button class="approve">承認</button>' +
      '<button class="secondary reject">拒否</button>' +
      "</div>";

    card.querySelector(".approve").addEventListener("click", () => {
      card.querySelector(".buttons").remove();
      vscode.postMessage({ type: "approval", id, approved: true });
    });
    card.querySelector(".reject").addEventListener("click", () => {
      card.querySelector(".buttons").remove();
      vscode.postMessage({ type: "approval", id, approved: false });
    });

    messagesEl.appendChild(card);
    scrollDown();
  }

  function renderActionResult(m) {
    const el = document.createElement("div");
    el.className = "result " + (m.ok ? "ok" : "fail");
    const head = (m.ok ? "✓ " : "✗ ") + m.kind + " " + (m.arg || "");
    el.textContent = head + (m.output ? " — " + m.output.slice(0, 500) : "");
    messagesEl.appendChild(el);
    scrollDown();
  }

  vscode.postMessage({ type: "ready" });
})();
