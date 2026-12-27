const STORAGE_KEY = "colab-render-llm-chat.history";
const ADMIN_TOKEN_KEY = "colab-render-llm-chat.admin";

const state = {
  conversations: [],
  activeId: null,
  streaming: false,
  abortController: null,
  models: [],
  defaultModel: "qwen2.5:7b",
};

const els = {
  sidebar: document.getElementById("sidebar"),
  overlay: document.getElementById("overlay"),
  historyList: document.getElementById("historyList"),
  messages: document.getElementById("messages"),
  composer: document.getElementById("composer"),
  promptInput: document.getElementById("promptInput"),
  systemPrompt: document.getElementById("systemPrompt"),
  sendBtn: document.getElementById("sendBtn"),
  stopBtn: document.getElementById("stopBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  menuBtn: document.getElementById("menuBtn"),
  settingsBtn: document.getElementById("settingsBtn"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  settingsDrawer: document.getElementById("settingsDrawer"),
  unlockForm: document.getElementById("unlockForm"),
  settingsForm: document.getElementById("settingsForm"),
  adminPassword: document.getElementById("adminPassword"),
  unlockError: document.getElementById("unlockError"),
  backendUrl: document.getElementById("backendUrl"),
  backendApiKey: document.getElementById("backendApiKey"),
  defaultModel: document.getElementById("defaultModel"),
  tokenHint: document.getElementById("tokenHint"),
  testBtn: document.getElementById("testBtn"),
  lockBtn: document.getElementById("lockBtn"),
  settingsStatus: document.getElementById("settingsStatus"),
  statusDot: document.getElementById("statusDot"),
  statusText: document.getElementById("statusText"),
  modelSelect: document.getElementById("modelSelect"),
};

function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random());
}

function loadHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    state.conversations = Array.isArray(parsed) ? parsed : [];
  } catch {
    state.conversations = [];
  }
}

function saveHistory() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.conversations));
}

function activeConversation() {
  return state.conversations.find((item) => item.id === state.activeId) || null;
}

function ensureConversation() {
  let conversation = activeConversation();
  if (conversation) return conversation;
  conversation = {
    id: uid(),
    title: "New chat",
    updatedAt: Date.now(),
    systemPrompt: els.systemPrompt.value,
    model: els.modelSelect.value || state.defaultModel,
    messages: [],
  };
  state.conversations.unshift(conversation);
  state.activeId = conversation.id;
  saveHistory();
  return conversation;
}

function setStatus(kind, text) {
  els.statusDot.dataset.state = kind;
  els.statusText.textContent = text;
}

function renderModels(models) {
  const unique = [...new Set([state.defaultModel, ...(models || []), els.modelSelect.value].filter(Boolean))];
  els.modelSelect.innerHTML = unique.map((model) => `<option value="${escapeHtml(model)}">${escapeHtml(model)}</option>`).join("");
  const conversation = activeConversation();
  els.modelSelect.value = (conversation && conversation.model) || state.defaultModel;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderHistory() {
  if (!state.conversations.length) {
    els.historyList.innerHTML = `<p class="sidebar-note">No conversations yet.</p>`;
    return;
  }
  els.historyList.innerHTML = state.conversations
    .map((conversation) => {
      const active = conversation.id === state.activeId ? " active" : "";
      return `<div class="history-item${active}" data-id="${conversation.id}">
        <button type="button" data-open="${conversation.id}" style="all:unset;cursor:pointer">
          <strong>${escapeHtml(conversation.title || "New chat")}</strong>
          <small>${new Date(conversation.updatedAt).toLocaleString()}</small>
        </button>
        <button class="history-delete" type="button" data-delete="${conversation.id}" aria-label="Delete conversation">×</button>
      </div>`;
    })
    .join("");
}

function renderMessages() {
  const conversation = activeConversation();
  if (!conversation || !conversation.messages.length) {
    els.messages.innerHTML = `<div class="empty-state">
      <h1>Talk to the Colab GPU</h1>
      <p>Start a chat after the backend is connected. Conversation history is stored in this browser.</p>
    </div>`;
    return;
  }
  els.messages.innerHTML = conversation.messages
    .map(
      (message) => `<article class="bubble ${message.role}">
        <span class="role">${escapeHtml(message.role)}</span>
        <div>${escapeHtml(message.content)}</div>
      </article>`
    )
    .join("");
  els.messages.scrollTop = els.messages.scrollHeight;
}

function openConversation(id) {
  const conversation = state.conversations.find((item) => item.id === id);
  if (!conversation) return;
  state.activeId = id;
  els.systemPrompt.value = conversation.systemPrompt || "";
  if (conversation.model) els.modelSelect.value = conversation.model;
  renderHistory();
  renderMessages();
  closeMobileSidebar();
}

function newChat() {
  state.activeId = null;
  els.systemPrompt.value = "";
  els.promptInput.value = "";
  renderHistory();
  renderMessages();
  closeMobileSidebar();
}

function deleteConversation(id) {
  state.conversations = state.conversations.filter((item) => item.id !== id);
  if (state.activeId === id) state.activeId = state.conversations[0]?.id || null;
  saveHistory();
  if (state.activeId) openConversation(state.activeId);
  else newChat();
}

function closeMobileSidebar() {
  els.sidebar.classList.remove("open");
  if (els.settingsDrawer.classList.contains("hidden")) {
    els.overlay.classList.add("hidden");
  }
}

function openSettings() {
  els.settingsDrawer.classList.remove("hidden");
  els.overlay.classList.remove("hidden");
  const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
  if (token) {
    showSettingsForm();
    loadSettings();
  } else {
    showUnlockForm();
  }
}

function closeSettings() {
  els.settingsDrawer.classList.add("hidden");
  els.overlay.classList.add("hidden");
}

function showUnlockForm() {
  els.unlockForm.classList.remove("hidden");
  els.settingsForm.classList.add("hidden");
  els.unlockError.classList.add("hidden");
}

function showSettingsForm() {
  els.unlockForm.classList.add("hidden");
  els.settingsForm.classList.remove("hidden");
}

function setSettingsStatus(text, isError) {
  els.settingsStatus.textContent = text;
  els.settingsStatus.classList.toggle("hidden", !text);
  els.settingsStatus.classList.toggle("form-error", Boolean(isError));
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
  if (token) headers["X-Admin-Token"] = token;
  const response = await fetch(path, { ...options, headers });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : await response.text();
  return { response, payload };
}

async function refreshStatus() {
  try {
    const { payload } = await api("/api/status");
    state.models = payload.models || [];
    if (payload.model) state.defaultModel = payload.model;
    renderModels(state.models);
    if (payload.connected) {
      setStatus("connected", `Connected · ${payload.model}`);
    } else if (!payload.backendConfigured) {
      setStatus("disconnected", "Backend URL needed");
    } else {
      setStatus("disconnected", payload.error || "Backend unreachable");
    }
    return payload;
  } catch {
    setStatus("disconnected", "Status check failed");
    return null;
  }
}

async function loadConfig() {
  const { payload } = await api("/api/config");
  state.defaultModel = payload.defaultModel || "qwen2.5:7b";
  renderModels([]);
}

async function loadSettings() {
  const { response, payload } = await api("/api/settings");
  if (!response.ok) {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    showUnlockForm();
    return;
  }
  els.backendUrl.value = payload.backendUrl || "";
  els.defaultModel.value = payload.defaultModel || state.defaultModel;
  els.backendApiKey.value = "";
  els.tokenHint.textContent = payload.backendApiKeySet
    ? "A bearer token is already saved. Leave the field blank to keep it."
    : "No token saved yet.";
}

async function unlockSettings(event) {
  event.preventDefault();
  els.unlockError.classList.add("hidden");
  const { response, payload } = await api("/api/admin/unlock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: els.adminPassword.value }),
  });
  if (!response.ok) {
    els.unlockError.textContent = payload.error || "Could not unlock settings.";
    els.unlockError.classList.remove("hidden");
    return;
  }
  sessionStorage.setItem(ADMIN_TOKEN_KEY, payload.token);
  els.adminPassword.value = "";
  showSettingsForm();
  await loadSettings();
}

async function saveSettings(event) {
  event.preventDefault();
  setSettingsStatus("Saving…");
  const { response, payload } = await api("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      backendUrl: els.backendUrl.value,
      backendApiKey: els.backendApiKey.value,
      defaultModel: els.defaultModel.value,
    }),
  });
  if (!response.ok) {
    setSettingsStatus(payload.error || "Save failed.", true);
    return;
  }
  state.defaultModel = payload.defaultModel;
  els.backendApiKey.value = "";
  setSettingsStatus("Saved. Settings apply immediately.");
  await loadSettings();
  await refreshStatus();
}

async function testConnection() {
  setSettingsStatus("Testing connection…");
  const payload = await refreshStatus();
  if (payload && payload.connected) {
    setSettingsStatus(`Connected. Active model: ${payload.model}`);
  } else {
    setSettingsStatus((payload && payload.error) || "Connection failed.", true);
  }
}

function lockSettings() {
  sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  showUnlockForm();
}

function parseSseChunk(buffer, onEvent) {
  const parts = buffer.split("\n\n");
  const rest = parts.pop();
  for (const part of parts) {
    const dataLines = part
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim());
    if (!dataLines.length) continue;
    const data = dataLines.join("\n");
    onEvent(data);
  }
  return rest;
}

async function sendMessage(event) {
  event.preventDefault();
  const text = els.promptInput.value.trim();
  if (!text || state.streaming) return;

  const conversation = ensureConversation();
  conversation.systemPrompt = els.systemPrompt.value;
  conversation.model = els.modelSelect.value || state.defaultModel;
  conversation.messages.push({ role: "user", content: text });
  conversation.messages.push({ role: "assistant", content: "" });
  conversation.title = conversation.messages.find((item) => item.role === "user")?.content.slice(0, 42) || "New chat";
  conversation.updatedAt = Date.now();
  els.promptInput.value = "";
  saveHistory();
  renderHistory();
  renderMessages();

  const outbound = [];
  if (conversation.systemPrompt.trim()) {
    outbound.push({ role: "system", content: conversation.systemPrompt.trim() });
  }
  outbound.push(...conversation.messages.filter((item) => item.role !== "assistant" || item.content));

  state.streaming = true;
  state.abortController = new AbortController();
  els.sendBtn.classList.add("hidden");
  els.stopBtn.classList.remove("hidden");

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: conversation.model,
        stream: true,
        messages: outbound.filter((item) => item.content),
      }),
      signal: state.abortController.signal,
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => ({ error: "Chat request failed." }));
      throw new Error(payload.error || "Chat request failed.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const assistant = conversation.messages[conversation.messages.length - 1];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = parseSseChunk(buffer, (data) => {
        if (data === "[DONE]") return;
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) throw new Error(typeof parsed.error === "string" ? parsed.error : "Stream error");
          const token = parsed.choices?.[0]?.delta?.content || parsed.choices?.[0]?.message?.content || "";
          if (token) {
            assistant.content += token;
            conversation.updatedAt = Date.now();
            renderMessages();
          }
        } catch (error) {
          if (error instanceof SyntaxError) return;
          throw error;
        }
      });
    }

    if (!assistant.content) assistant.content = "(No tokens returned.)";
  } catch (error) {
    const assistant = conversation.messages[conversation.messages.length - 1];
    if (error.name === "AbortError") {
      if (!assistant.content) assistant.content = "(Stopped.)";
    } else {
      assistant.content = assistant.content || `Error: ${error.message}`;
    }
  } finally {
    state.streaming = false;
    state.abortController = null;
    els.sendBtn.classList.remove("hidden");
    els.stopBtn.classList.add("hidden");
    saveHistory();
    renderHistory();
    renderMessages();
    refreshStatus();
  }
}

els.composer.addEventListener("submit", sendMessage);
els.newChatBtn.addEventListener("click", newChat);
els.menuBtn.addEventListener("click", () => {
  els.sidebar.classList.add("open");
  els.overlay.classList.remove("hidden");
});
els.settingsBtn.addEventListener("click", openSettings);
els.closeSettingsBtn.addEventListener("click", closeSettings);
els.overlay.addEventListener("click", () => {
  closeSettings();
  closeMobileSidebar();
});
els.unlockForm.addEventListener("submit", unlockSettings);
els.settingsForm.addEventListener("submit", saveSettings);
els.testBtn.addEventListener("click", testConnection);
els.lockBtn.addEventListener("click", lockSettings);
els.stopBtn.addEventListener("click", () => state.abortController && state.abortController.abort());
els.modelSelect.addEventListener("change", () => {
  const conversation = activeConversation();
  if (conversation) {
    conversation.model = els.modelSelect.value;
    saveHistory();
  }
});
els.systemPrompt.addEventListener("change", () => {
  const conversation = activeConversation();
  if (conversation) {
    conversation.systemPrompt = els.systemPrompt.value;
    saveHistory();
  }
});
els.historyList.addEventListener("click", (event) => {
  const openId = event.target.closest("[data-open]")?.dataset.open;
  const deleteId = event.target.closest("[data-delete]")?.dataset.delete;
  if (deleteId) deleteConversation(deleteId);
  else if (openId) openConversation(openId);
});
els.promptInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    els.composer.requestSubmit();
  }
});

loadHistory();
if (state.conversations[0]) openConversation(state.conversations[0].id);
else newChat();
loadConfig().then(refreshStatus);
setInterval(refreshStatus, 20000);
