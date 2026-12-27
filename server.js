"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");

const HOST = "0.0.0.0";
const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const PUBLIC_DIR = path.join(__dirname, "public");
const DEFAULT_MODEL = (process.env.DEFAULT_MODEL || "qwen2.5:7b").trim() || "qwen2.5:7b";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const STATUS_TIMEOUT_MS = 15000;
const CHAT_TIMEOUT_MS = 10 * 60 * 1000;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

const settings = {
  backendUrl: normalizeBackendUrl(process.env.BACKEND_URL || ""),
  backendApiKey: (process.env.BACKEND_API_KEY || "").trim(),
  defaultModel: DEFAULT_MODEL,
};

function normalizeBackendUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    let pathname = parsed.pathname.replace(/\/+$/, "");
    if (pathname.endsWith("/v1")) {
      pathname = pathname.slice(0, -3);
    }
    parsed.pathname = pathname || "/";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest();
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) {
    crypto.timingSafeEqual(sha256(left), sha256(right));
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function signAdminToken() {
  const payload = Buffer.from(
    JSON.stringify({ exp: Date.now() + ADMIN_SESSION_TTL_MS, n: crypto.randomBytes(8).toString("hex") })
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", ADMIN_PASSWORD).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyAdminToken(token) {
  if (!ADMIN_PASSWORD || !token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto.createHmac("sha256", ADMIN_PASSWORD).update(payload).digest("base64url");
  if (!safeEqual(sig, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return Number(data.exp) > Date.now();
  } catch {
    return false;
  }
}

function readAdminToken(req) {
  const header = req.headers["x-admin-token"];
  if (typeof header === "string" && header.trim()) return header.trim();
  const auth = req.headers.authorization || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return "";
}

function requireAdmin(req, res) {
  if (!ADMIN_PASSWORD) {
    json(res, 503, { ok: false, error: "ADMIN_PASSWORD is not configured on the server." });
    return false;
  }
  if (!verifyAdminToken(readAdminToken(req))) {
    json(res, 401, { ok: false, error: "Admin authentication required." });
    return false;
  }
  return true;
}

function backendHeaders(extra) {
  const headers = { Accept: "application/json", ...(extra || {}) };
  if (settings.backendApiKey) {
    headers.Authorization = `Bearer ${settings.backendApiKey}`;
  }
  return headers;
}

function publicConfig() {
  return {
    defaultModel: settings.defaultModel,
    backendConfigured: Boolean(settings.backendUrl),
    adminConfigured: Boolean(ADMIN_PASSWORD),
  };
}

function publicSettings() {
  return {
    backendUrl: settings.backendUrl,
    backendApiKeySet: Boolean(settings.backendApiKey),
    defaultModel: settings.defaultModel,
  };
}

async function readJsonBody(req, limitBytes = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) {
      const error = new Error("Request body too large");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error("Invalid JSON body");
    error.statusCode = 400;
    throw error;
  }
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function extractModels(payload) {
  if (!payload || typeof payload !== "object") return [];
  if (Array.isArray(payload.data)) {
    return payload.data
      .map((item) => (item && (item.id || item.name)) || "")
      .filter(Boolean);
  }
  if (Array.isArray(payload.models)) {
    return payload.models
      .map((item) => (typeof item === "string" ? item : item && (item.name || item.model || item.id)) || "")
      .filter(Boolean);
  }
  return [];
}

async function probeBackend() {
  if (!settings.backendUrl) {
    return {
      ok: false,
      connected: false,
      backendConfigured: false,
      model: settings.defaultModel,
      models: [],
      error: "Backend URL is not configured. Open Backend Settings and paste the Colab tunnel URL.",
    };
  }

  const headers = backendHeaders();
  const attempts = [`${settings.backendUrl}/v1/models`, `${settings.backendUrl}/api/tags`];
  let lastError = "Backend did not respond.";

  for (const url of attempts) {
    try {
      const response = await fetchWithTimeout(url, { method: "GET", headers }, STATUS_TIMEOUT_MS);
      const text = await response.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          connected: false,
          backendConfigured: true,
          model: settings.defaultModel,
          models: [],
          error: "Backend rejected the bearer token.",
        };
      }

      if (!response.ok) {
        lastError = `Backend returned HTTP ${response.status}.`;
        continue;
      }

      const models = extractModels(payload);
      return {
        ok: true,
        connected: true,
        backendConfigured: true,
        model: settings.defaultModel,
        models,
        error: null,
      };
    } catch (error) {
      lastError = error && error.name === "AbortError" ? "Backend connection timed out." : "Could not reach the backend URL.";
    }
  }

  return {
    ok: false,
    connected: false,
    backendConfigured: true,
    model: settings.defaultModel,
    models: [],
    error: lastError,
  };
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      role: ["system", "user", "assistant"].includes(item.role) ? item.role : "user",
      content: String(item.content == null ? "" : item.content),
    }))
    .filter((item) => item.content.length > 0)
    .slice(-40);
}

async function proxyChat(req, res) {
  if (!settings.backendUrl) {
    json(res, 503, { ok: false, error: "Backend URL is not configured." });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    json(res, error.statusCode || 400, { ok: false, error: error.message });
    return;
  }

  const messages = sanitizeMessages(body.messages);
  if (!messages.length) {
    json(res, 400, { ok: false, error: "messages must be a non-empty array." });
    return;
  }

  const model = String(body.model || settings.defaultModel || DEFAULT_MODEL).trim() || settings.defaultModel;
  const stream = body.stream !== false;
  const payload = {
    model,
    messages,
    stream,
  };
  if (typeof body.temperature === "number") payload.temperature = body.temperature;

  let upstream;
  try {
    upstream = await fetchWithTimeout(
      `${settings.backendUrl}/v1/chat/completions`,
      {
        method: "POST",
        headers: backendHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      },
      CHAT_TIMEOUT_MS
    );
  } catch (error) {
    const message = error && error.name === "AbortError" ? "Backend chat request timed out." : "Could not reach the backend.";
    json(res, 502, { ok: false, error: message });
    return;
  }

  if (!upstream.ok) {
    const text = await upstream.text();
    let detail = text;
    try {
      const parsed = JSON.parse(text);
      detail = parsed.error?.message || parsed.error || parsed.message || text;
    } catch {
      // keep raw text
    }
    json(res, upstream.status === 401 ? 401 : 502, {
      ok: false,
      error: typeof detail === "string" && detail ? detail : `Backend returned HTTP ${upstream.status}.`,
    });
    return;
  }

  if (!stream) {
    const text = await upstream.text();
    res.writeHead(200, {
      "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(text);
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  if (!upstream.body) {
    res.write(`data: ${JSON.stringify({ error: "Backend returned an empty stream." })}\n\n`);
    res.end();
    return;
  }

  const reader = upstream.body.getReader();
  req.on("close", () => {
    reader.cancel().catch(() => {});
  });

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) res.write(Buffer.from(value));
    }
  } catch (error) {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ error: "Stream interrupted." })}\n\n`);
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}

function sendFile(res, filePath) {
  fs.readFile(filePath, (error, data) => {
    if (error) {
      json(res, 404, { ok: false, error: "Not found" });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=300",
    });
    res.end(data);
  });
}

function serveStatic(req, res, pathname) {
  const relative = pathname === "/" ? "/index.html" : pathname;
  const decoded = decodeURIComponent(relative);
  const resolved = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    json(res, 403, { ok: false, error: "Forbidden" });
    return;
  }
  fs.stat(resolved, (error, stats) => {
    if (error || !stats.isFile()) {
      sendFile(res, path.join(PUBLIC_DIR, "index.html"));
      return;
    }
    sendFile(res, resolved);
  });
}

async function handleApi(req, res, pathname) {
  if (req.method === "GET" && pathname === "/api/config") {
    json(res, 200, publicConfig());
    return;
  }

  if (req.method === "GET" && pathname === "/api/status") {
    const status = await probeBackend();
    json(res, 200, status);
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/unlock") {
    if (!ADMIN_PASSWORD) {
      json(res, 503, { ok: false, error: "ADMIN_PASSWORD is not configured on the server." });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req, 10_000);
    } catch (error) {
      json(res, error.statusCode || 400, { ok: false, error: error.message });
      return;
    }
    if (!safeEqual(body.password || "", ADMIN_PASSWORD)) {
      json(res, 401, { ok: false, error: "Incorrect admin password." });
      return;
    }
    json(res, 200, { ok: true, token: signAdminToken() });
    return;
  }

  if (req.method === "GET" && pathname === "/api/settings") {
    if (!requireAdmin(req, res)) return;
    json(res, 200, { ok: true, ...publicSettings() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/settings") {
    if (!requireAdmin(req, res)) return;
    let body;
    try {
      body = await readJsonBody(req, 20_000);
    } catch (error) {
      json(res, error.statusCode || 400, { ok: false, error: error.message });
      return;
    }

    if (Object.prototype.hasOwnProperty.call(body, "backendUrl")) {
      const normalized = normalizeBackendUrl(body.backendUrl);
      if (String(body.backendUrl || "").trim() && !normalized) {
        json(res, 400, { ok: false, error: "Backend URL must be an http or https URL." });
        return;
      }
      settings.backendUrl = normalized;
    }

    if (Object.prototype.hasOwnProperty.call(body, "backendApiKey")) {
      const nextKey = String(body.backendApiKey == null ? "" : body.backendApiKey).trim();
      if (nextKey) settings.backendApiKey = nextKey;
      if (body.clearApiKey === true) settings.backendApiKey = "";
    }

    if (Object.prototype.hasOwnProperty.call(body, "defaultModel")) {
      const nextModel = String(body.defaultModel || "").trim();
      if (!nextModel) {
        json(res, 400, { ok: false, error: "Model name cannot be empty." });
        return;
      }
      settings.defaultModel = nextModel;
    }

    json(res, 200, { ok: true, ...publicSettings() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/chat") {
    await proxyChat(req, res);
    return;
  }

  json(res, 404, { ok: false, error: "Not found" });
}

const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || `localhost:${PORT}`;
    const url = new URL(req.url || "/", `http://${host}`);
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/healthz") {
      json(res, 200, { ok: true });
      return;
    }

    if (pathname.startsWith("/api/")) {
      await handleApi(req, res, pathname);
      return;
    }

    if (req.method === "GET" || req.method === "HEAD") {
      serveStatic(req, res, pathname);
      return;
    }

    json(res, 405, { ok: false, error: "Method not allowed" });
  } catch (error) {
    if (!res.headersSent) {
      json(res, 500, { ok: false, error: "Internal server error" });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Listening on http://${HOST}:${PORT}`);
});
