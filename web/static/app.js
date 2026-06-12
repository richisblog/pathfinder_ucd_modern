const messagesEl = document.getElementById("messages");
const inputEl = document.getElementById("messageInput");
const sendBtn = document.getElementById("sendBtn");
const newChatBtn = document.getElementById("newChatBtn");
const sessionListEl = document.getElementById("sessionList");

const API_BASE = location.protocol === "file:" ? "http://127.0.0.1:5050" : "";
const STORAGE_KEY = "pathfinder.ucd.chat.sessions.v1";
const ACTIVE_SESSION_KEY = "pathfinder.ucd.chat.activeSession.v1";
const WELCOME_MESSAGE = "Ask about UC Davis professors, courses, RMP comments, workload, exams, grading, or teaching style.";
const MAX_SESSIONS = 60;

let history = [];
let sessions = [];
let activeSessionId = null;

function addMessage(role, content, options = {}) {
  const article = document.createElement("article");
  article.className = `message ${role}`;
  article.innerHTML = `
    <div class="avatar">${role === "user" ? "U" : "AI"}</div>
    <div class="message-stack">
      <div class="bubble markdown-body"></div>
    </div>
  `;
  const bubble = article.querySelector(".bubble");
  if (role === "assistant") bubble.innerHTML = renderMarkdown(content);
  else bubble.textContent = content;
  messagesEl.appendChild(article);
  scrollToBottom();
  if (options.save !== false) {
    history.push({ role, content });
    persistActiveSession();
  }
  return article;
}

function createAssistantStreamMessage() {
  const article = document.createElement("article");
  article.className = "message assistant";
  article.innerHTML = `
    <div class="avatar">AI</div>
    <div class="message-stack">
      <div class="tool-events" aria-live="polite"></div>
      <div class="bubble markdown-body streaming"></div>
    </div>
  `;
  messagesEl.appendChild(article);
  scrollToBottom();
  return {
    article,
    toolsEl: article.querySelector(".tool-events"),
    bubble: article.querySelector(".bubble"),
  };
}

async function sendMessage() {
  const message = inputEl.value.trim();
  if (!message) return;
  ensureActiveSession();

  const historyForRequest = [...history];
  inputEl.value = "";
  resizeInput();
  addMessage("user", message);
  setBusy(true);

  const streamMessage = createAssistantStreamMessage();
  let answer = "";

  try {
    const res = await fetch(apiUrl("/api/chat/stream"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, history: historyForRequest }),
    });
    if (!res.ok || !res.body) {
      const data = await safeJson(res);
      throw new Error(data.error || "Chat failed");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === "tool_start") {
          addToolEvent(streamMessage.toolsEl, "running", event.label, event.args);
        } else if (event.type === "tool_result") {
          addToolEvent(streamMessage.toolsEl, "done", event.label, event.summary);
        } else if (event.type === "warning") {
          addToolEvent(streamMessage.toolsEl, "warning", "Notice", event.message);
        } else if (event.type === "delta") {
          answer += event.content;
          streamMessage.bubble.innerHTML = renderMarkdown(answer);
          scrollToBottom();
        } else if (event.type === "error") {
          throw new Error(event.message || "Stream failed");
        }
      }
    }
    if (buffer.trim()) {
      const event = JSON.parse(buffer);
      if (event.type === "delta") answer += event.content;
    }
    streamMessage.bubble.classList.remove("streaming");
    streamMessage.bubble.innerHTML = renderMarkdown(answer || "(No answer)");
    history.push({ role: "assistant", content: answer || "(No answer)" });
    persistActiveSession();
  } catch (error) {
    streamMessage.bubble.classList.remove("streaming");
    streamMessage.bubble.innerHTML = renderMarkdown(`**Connection failed**: ${error.message}\n\nOpen the app at http://127.0.0.1:5050 and make sure the Flask server is running.`);
    history.push({ role: "assistant", content: `Connection failed: ${error.message}` });
    persistActiveSession();
  } finally {
    setBusy(false);
  }
}

function loadSessions() {
  try {
    const parsed = JSON.parse(readLocalValue(STORAGE_KEY, "[]"));
    sessions = Array.isArray(parsed) ? parsed.filter(isValidSession) : [];
  } catch {
    sessions = [];
  }
  activeSessionId = readLocalValue(ACTIVE_SESSION_KEY, null);
  if (!sessions.some(session => session.id === activeSessionId)) {
    activeSessionId = sessions[0]?.id || null;
  }
}

function isValidSession(session) {
  return session && typeof session.id === "string" && Array.isArray(session.messages);
}

function saveSessions() {
  sessions = sessions
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_SESSIONS);
  writeLocalValue(STORAGE_KEY, JSON.stringify(sessions));
  if (activeSessionId) writeLocalValue(ACTIVE_SESSION_KEY, activeSessionId);
}

function ensureActiveSession() {
  if (activeSessionId && sessions.some(session => session.id === activeSessionId)) return;
  createNewSession({ render: false });
}

function createNewSession(options = {}) {
  if (sendBtn.disabled && options.allowBusy !== true) return null;
  const now = Date.now();
  const session = {
    id: `chat-${now}-${Math.random().toString(16).slice(2)}`,
    title: "New chat",
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  sessions.unshift(session);
  activeSessionId = session.id;
  history = [];
  saveSessions();
  renderSessionList();
  if (options.render !== false) renderActiveSession();
  return session;
}

function getActiveSession() {
  return sessions.find(session => session.id === activeSessionId) || null;
}

function persistActiveSession() {
  ensureActiveSession();
  const session = getActiveSession();
  if (!session) return;
  session.messages = history.map(item => ({ role: item.role, content: item.content }));
  session.title = buildSessionTitle(session.messages);
  session.updatedAt = Date.now();
  saveSessions();
  renderSessionList();
}

function buildSessionTitle(messages) {
  const firstUser = messages.find(item => item.role === "user" && item.content);
  if (!firstUser) return "New chat";
  const clean = firstUser.content.replace(/\s+/g, " ").trim();
  return clean.length > 34 ? `${clean.slice(0, 34)}...` : clean;
}

function renderActiveSession() {
  messagesEl.innerHTML = "";
  const session = getActiveSession();
  history = session ? session.messages.map(item => ({ role: item.role, content: item.content })) : [];
  if (!history.length) {
    addMessage("assistant", WELCOME_MESSAGE, { save: false });
  } else {
    history.forEach(item => addMessage(item.role, item.content, { save: false }));
  }
  renderSessionList();
}

function renderSessionList() {
  sessionListEl.innerHTML = "";
  if (!sessions.length) {
    const empty = document.createElement("div");
    empty.className = "session-meta";
    empty.textContent = "No chats yet";
    sessionListEl.appendChild(empty);
    return;
  }
  sessions.forEach(session => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `session-item${session.id === activeSessionId ? " active" : ""}`;
    item.dataset.sessionId = session.id;
    item.innerHTML = `
      <span>
        <span class="session-title">${escapeHtml(session.title || "New chat")}</span>
        <span class="session-meta">${escapeHtml(formatSessionTime(session.updatedAt))}</span>
      </span>
      <span class="session-delete" title="Delete chat" aria-label="Delete chat">&times;</span>
    `;
    item.addEventListener("click", event => {
      if (event.target.closest(".session-delete")) {
        deleteSession(session.id);
        return;
      }
      switchSession(session.id);
    });
    sessionListEl.appendChild(item);
  });
}

function switchSession(sessionId) {
  if (sendBtn.disabled) return;
  if (sessionId === activeSessionId) return;
  activeSessionId = sessionId;
  saveSessions();
  renderActiveSession();
}

function deleteSession(sessionId) {
  if (sendBtn.disabled) return;
  sessions = sessions.filter(session => session.id !== sessionId);
  if (activeSessionId === sessionId) activeSessionId = sessions[0]?.id || null;
  if (!activeSessionId) createNewSession({ render: false });
  saveSessions();
  renderActiveSession();
}

function formatSessionTime(value) {
  if (!value) return "";
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function readLocalValue(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

function writeLocalValue(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Local storage can be unavailable in private mode or when quota is full.
  }
}

function addToolEvent(container, state, label, detail) {
  if (state === "done") {
    const existing = Array.from(container.querySelectorAll(".tool-event.running"))
      .reverse()
      .find(item => item.dataset.label === label);
    if (existing) {
      existing.className = "tool-event done";
      existing.querySelector(".tool-detail").textContent = formatToolDetail(detail);
      return;
    }
  }

  const item = document.createElement("div");
  item.className = `tool-event ${state}`;
  item.dataset.label = label || "Tool";
  item.innerHTML = `
    <span class="tool-dot"></span>
    <span class="tool-label">${escapeHtml(label || "Tool")}</span>
    <span class="tool-detail">${escapeHtml(formatToolDetail(detail))}</span>
  `;
  container.appendChild(item);
  scrollToBottom();
}

function formatToolDetail(detail) {
  if (!detail) return "";
  if (typeof detail === "string") return detail.replace(/\s+/g, " ").trim();
  if (Array.isArray(detail.keywords)) return `checking comments for: ${detail.keywords.slice(0, 4).join(", ")}`;
  if (detail.table) {
    const sort = detail.sort_by ? ` sorted by ${detail.sort_by} ${detail.sort_order || "desc"}` : "";
    const filterCount = Array.isArray(detail.filters) ? `, ${detail.filters.length} filter(s)` : "";
    return `${detail.table}${sort}${filterCount}`;
  }
  if (detail.course || detail.include_long_fields !== undefined) {
    const course = detail.course ? `course: ${detail.course}` : "course catalog";
    const mode = detail.include_long_fields ? "details" : "compact";
    return `${course}, ${mode}`;
  }
  if (detail.query) return `query: ${detail.query}`;
  if (detail.course) return `course: ${detail.course}`;
  if (detail.professor_numeric_id) return `professor: ${detail.professor_numeric_id}`;
  return "";
}

function setBusy(isBusy) {
  sendBtn.disabled = isBusy;
  sendBtn.textContent = isBusy ? "..." : "Send";
  inputEl.disabled = isBusy;
  newChatBtn.disabled = isBusy;
}

function renderMarkdown(source) {
  const lines = String(source ?? "").replace(/\r\n/g, "\n").split("\n");
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    if (/^```/.test(trimmed)) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      html.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push("<hr>");
      i += 1;
      continue;
    }

    if (/^#{1,6}\s+/.test(trimmed)) {
      const match = trimmed.match(/^(#{1,6})\s+(.+)$/);
      const level = Math.min(match[1].length + 2, 6);
      html.push(`<h${level}>${renderInline(match[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (isTableStart(lines, i)) {
      const tableLines = [lines[i], lines[i + 1]];
      i += 2;
      while (i < lines.length && looksLikeTableRow(lines[i])) {
        tableLines.push(lines[i]);
        i += 1;
      }
      html.push(renderTable(tableLines));
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      html.push(`<blockquote>${renderMarkdown(quoteLines.join("\n"))}</blockquote>`);
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i += 1;
      }
      html.push(`<ul>${items.map(item => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ""));
        i += 1;
      }
      html.push(`<ol>${items.map(item => `<li>${renderInline(item)}</li>`).join("")}</ol>`);
      continue;
    }

    const paragraph = [];
    while (i < lines.length && shouldContinueParagraph(lines, i)) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    html.push(`<p>${renderInline(paragraph.join("\n")).replace(/\n/g, "<br>")}</p>`);
  }

  return html.join("");
}

function shouldContinueParagraph(lines, index) {
  const trimmed = lines[index].trim();
  if (!trimmed) return false;
  if (isTableStart(lines, index)) return false;
  if (/^(```|#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/.test(trimmed)) return false;
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return false;
  return true;
}

function isTableStart(lines, index) {
  return looksLikeTableRow(lines[index]) && isTableSeparator(lines[index + 1] || "");
}

function looksLikeTableRow(line) {
  const trimmed = (line || "").trim();
  return trimmed.includes("|") && splitTableRow(trimmed).length >= 2;
}

function isTableSeparator(line) {
  const cells = splitTableRow((line || "").trim());
  return cells.length >= 2 && cells.every(cell => /^:?-{2,}:?$/.test(cell.trim()));
}

function renderTable(tableLines) {
  const headers = splitTableRow(tableLines[0]);
  const rows = tableLines.slice(2).map(splitTableRow).filter(row => row.length);
  const thead = headers.map(cell => `<th>${renderInline(cell)}</th>`).join("");
  const tbody = rows.map(row => {
    const cells = headers.map((_, index) => `<td>${renderInline(row[index] || "")}</td>`).join("");
    return `<tr>${cells}</tr>`;
  }).join("");
  return `<div class="table-wrap"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`;
}

function splitTableRow(line) {
  return String(line || "").trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
}

function renderInline(raw) {
  const codeTokens = [];
  let text = String(raw ?? "").replace(/`([^`]+)`/g, (_, code) => {
    const token = `%%INLINECODE${codeTokens.length}%%`;
    codeTokens.push(`<code>${escapeHtml(code)}</code>`);
    return token;
  });

  text = escapeHtml(text)
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<img src="$2" alt="$1">')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/_([^_]+)_/g, "<em>$1</em>");

  codeTokens.forEach((html, index) => {
    text = text.replace(`%%INLINECODE${index}%%`, html);
  });
  text = text.replace(/@@INLINE_?CODE_?\d+@@/g, "");
  return text;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  })[char]);
}

function apiUrl(path) {
  return `${API_BASE}${path}`;
}

function resizeInput() {
  inputEl.style.height = "auto";
  inputEl.style.height = `${Math.min(inputEl.scrollHeight, 170)}px`;
}

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

async function safeJson(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

function showFileModeNotice() {
  if (location.protocol !== "file:") return;
  addMessage("assistant", "This page was opened as a file. AI/API calls work best at **http://127.0.0.1:5050**.");
}

sendBtn.onclick = sendMessage;
newChatBtn.onclick = () => createNewSession();
inputEl.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});
inputEl.addEventListener("input", resizeInput);

window.renderMarkdown = renderMarkdown;
loadSessions();
if (!activeSessionId) createNewSession({ render: false });
renderActiveSession();
showFileModeNotice();
