const SERVER_ORIGIN = "http://localhost:3001";
const API_ORIGIN = `${SERVER_ORIGIN}/api/now-playing`;
const SOURCE_KEY = "youtubeSources";
const DIAGNOSTICS_KEY = "diagnostics";
const LOG_KEY = "debugLog";
const PENDING_ERROR_KEY = "pendingErrors";
const TOKEN_RETRY_KEY = "tokenRetryAfter";
const SERVER_RETRY_KEY = "serverRetryAfter";
const SOURCE_EXPIRY_MS = 30000;
const RETRY_DELAY_MS = 60000;
const MAX_LOG_ENTRIES = 80;
const MAX_PENDING_ERRORS = 20;

let sourceQueue = Promise.resolve();
let cachedConnectionToken = "";
let tokenRetryAfter = 0;
let serverRetryAfter = 0;
const recentErrorKeys = new Map();

async function recordError(code, message) {
  const now = Date.now();
  const safeMessage = String(message || "Error sin detalle")
    .replace(/\bBearer\s+[^\s]+/gi, "Bearer [REDACTED]")
    .replace(/\b[a-f0-9]{64}\b/gi, "[REDACTED]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[URL]")
    .slice(0, 240);
  const key = `${code}|${safeMessage}`;
  if (now - (recentErrorKeys.get(key) || 0) < RETRY_DELAY_MS) return false;
  recentErrorKeys.set(key, now);
  if (recentErrorKeys.size > MAX_LOG_ENTRIES * 2) {
    for (const [recentKey, at] of recentErrorKeys) {
      if (now - at >= RETRY_DELAY_MS) recentErrorKeys.delete(recentKey);
    }
  }

  const entry = { at: now, level: "error", code, message: safeMessage };
  try {
    const stored = await chrome.storage.local.get({ [LOG_KEY]: [], [PENDING_ERROR_KEY]: [] });
    const logs = Array.isArray(stored[LOG_KEY]) ? stored[LOG_KEY] : [];
    if (logs.some((item) =>
      item.code === code && item.message === safeMessage && now - item.at < RETRY_DELAY_MS
    )) return false;
    const pending = Array.isArray(stored[PENDING_ERROR_KEY]) ? stored[PENDING_ERROR_KEY] : [];
    await chrome.storage.local.set({
      [LOG_KEY]: [entry, ...logs].slice(0, MAX_LOG_ENTRIES),
      [PENDING_ERROR_KEY]: [
        ...pending,
        { at: now, source: "extension", code, message: safeMessage },
      ].slice(-MAX_PENDING_ERRORS),
    });
    return true;
  } catch {
    return false;
  }
}

async function updateDiagnostics(changes) {
  try {
    const stored = await chrome.storage.local.get({ [DIAGNOSTICS_KEY]: {} });
    await chrome.storage.local.set({
      [DIAGNOSTICS_KEY]: {
        ...stored[DIAGNOSTICS_KEY],
        ...changes,
        updatedAt: Date.now(),
      },
    });
  } catch {
    return false;
  }
  return true;
}

async function incrementFailedCount() {
  const stored = await chrome.storage.local.get({ [DIAGNOSTICS_KEY]: {} })
    .catch(() => ({ [DIAGNOSTICS_KEY]: {} }));
  await updateDiagnostics({
    failedCount: (stored[DIAGNOSTICS_KEY].failedCount || 0) + 1,
  });
}

async function getConnectionToken(force = false) {
  let stored = { token: "", [TOKEN_RETRY_KEY]: 0 };
  try {
    stored = await chrome.storage.local.get(stored);
  } catch (error) {
    await recordError("EXTENSION_STORAGE_UNAVAILABLE", error.message);
  }
  const token = /^[a-f0-9]{64}$/.test(stored.token || "") ? stored.token : cachedConnectionToken;
  if (token) return token;

  const retryAt = Math.max(tokenRetryAfter, Number(stored[TOKEN_RETRY_KEY]) || 0);
  if (!force && Date.now() < retryAt) return null;
  tokenRetryAfter = Date.now() + RETRY_DELAY_MS;
  try {
    await chrome.storage.local.set({ [TOKEN_RETRY_KEY]: tokenRetryAfter });
  } catch {
    // Keep the in-memory cooldown when extension storage is unavailable.
  }

  try {
    const response = await fetch(`${API_ORIGIN}/extension-token`, {
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(6000),
    });
    let result = {};
    try {
      result = await response.json();
    } catch {
      if (response.ok) throw new Error("El servidor devolvió una respuesta no válida.");
    }
    if (!response.ok) throw new Error(result.error || `El servidor respondió ${response.status}.`);
    if (typeof result.token !== "string" || !/^[a-f0-9]{64}$/.test(result.token)) {
      throw new Error("El servidor devolvió un token local no válido.");
    }

    cachedConnectionToken = result.token;
    tokenRetryAfter = 0;
    try {
      await chrome.storage.local.set({ token: result.token, [TOKEN_RETRY_KEY]: 0 });
    } catch (error) {
      await recordError("TOKEN_STORAGE_FAILED", error.message);
    }
    await updateDiagnostics({ lastError: "", lastErrorLoggedAt: 0 });
    return result.token;
  } catch (error) {
    await recordError("TOKEN_LOOKUP_FAILED", error.message);
    await incrementFailedCount();
    await updateDiagnostics({
      lastServerStatus: "error",
      lastError: "No se pudo obtener el token; se reintentará en un minuto.",
      lastErrorLoggedAt: Date.now(),
    });
    return null;
  }
}

async function setServerRetry(delay = RETRY_DELAY_MS) {
  serverRetryAfter = Date.now() + delay;
  try {
    await chrome.storage.local.set({ [SERVER_RETRY_KEY]: serverRetryAfter });
  } catch {
    // Keep the in-memory cooldown when extension storage is unavailable.
  }
}

async function clearConnectionToken() {
  cachedConnectionToken = "";
  tokenRetryAfter = Date.now() + RETRY_DELAY_MS;
  try {
    await chrome.storage.local.set({ token: "", [TOKEN_RETRY_KEY]: tokenRetryAfter });
  } catch {
    // The in-memory cooldown still prevents a tight retry loop.
  }
}

async function flushPendingErrors(token) {
  try {
    const stored = await chrome.storage.local.get({ [PENDING_ERROR_KEY]: [] });
    const pending = Array.isArray(stored[PENDING_ERROR_KEY]) ? stored[PENDING_ERROR_KEY] : [];
    if (pending.length === 0) return;
    const batch = pending.slice(0, MAX_PENDING_ERRORS);
    const response = await fetch(`${API_ORIGIN}/errors`, {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(6000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        type: "ERROR_REPORT",
        errors: batch.map(({ source, code, message }) => ({ source, code, message })),
      }),
    });
    if (!response.ok) return;
    const sentKeys = new Set(batch.map((entry) => `${entry.at}|${entry.code}|${entry.message}`));
    await chrome.storage.local.set({
      [PENDING_ERROR_KEY]: pending.filter((entry) =>
        !sentKeys.has(`${entry.at}|${entry.code}|${entry.message}`)
      ),
    });
  } catch {
    return;
  }
}

async function sendPlayback(data, force = false) {
  try {
    const stored = await chrome.storage.local.get({ [SERVER_RETRY_KEY]: 0 });
    const retryAt = Math.max(serverRetryAfter, Number(stored[SERVER_RETRY_KEY]) || 0);
    if (!force && Date.now() < retryAt) return { sent: false, deferred: true };
  } catch {
    if (!force && Date.now() < serverRetryAfter) return { sent: false, deferred: true };
  }

  const token = await getConnectionToken(force);
  if (!token) return { sent: false, deferred: true };

  try {
    const response = await fetch(`${API_ORIGIN}/events`, {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(6000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ type: "NOW_PLAYING_UPDATE", data }),
    });
    let result = {};
    try {
      result = await response.json();
    } catch {
      if (response.ok) throw new Error("El servidor devolvió una respuesta no válida.");
    }
    if (!response.ok) {
      if (response.status === 401) await clearConnectionToken();
      else await setServerRetry();
      const code = response.status === 401 ? "TOKEN_REJECTED" : `PLAYBACK_HTTP_${response.status}`;
      await recordError(code, result.error || `El servidor respondió ${response.status}.`);
      await incrementFailedCount();
      await updateDiagnostics({
        lastServerStatus: "error",
        lastServerHttpStatus: response.status,
        lastError: result.error || `El servidor respondió ${response.status}.`,
      });
      await flushPendingErrors(token);
      return { sent: false, error: result.error || `El servidor respondió ${response.status}.` };
    }

    serverRetryAfter = 0;
    try {
      await chrome.storage.local.set({ [SERVER_RETRY_KEY]: 0 });
    } catch {
      // The successful request clears the in-memory cooldown.
    }
    const diagnostic = await chrome.storage.local.get({ [DIAGNOSTICS_KEY]: {} })
      .catch(() => ({ [DIAGNOSTICS_KEY]: {} }));
    await updateDiagnostics({
      lastServerStatus: "connected",
      lastServerResponseAt: Date.now(),
      lastServerHttpStatus: response.status,
      lastError: "",
      sentCount: (diagnostic[DIAGNOSTICS_KEY].sentCount || 0) + 1,
    });
    await flushPendingErrors(token);
    return { sent: true, receivedAt: result.receivedAt };
  } catch (error) {
    await setServerRetry();
    const message = error instanceof Error ? error.message : "Error de conexión desconocido.";
    await recordError("SERVER_UNAVAILABLE", message);
    await incrementFailedCount();
    await updateDiagnostics({
      lastServerStatus: "error",
      lastServerHttpStatus: null,
      lastError: "Servidor sin conexión; se reintentará en un minuto.",
    });
    return { sent: false, deferred: true };
  }
}

function statusPriority(status) {
  return { playing: 5, buffering: 4, paused: 3, ended: 2, idle: 1 }[status] || 0;
}

async function processContentUpdate(message, sender) {
  const tabId = sender.tab && sender.tab.id;
  const { data } = message;
  if (!Number.isInteger(tabId) || !data || !["playing", "buffering", "paused", "ended", "idle"].includes(data.status)) {
    throw new Error("La actualización recibida desde YouTube no es válida.");
  }

  const stored = await chrome.storage.session.get({ [SOURCE_KEY]: {} });
  const sources = { ...stored[SOURCE_KEY] };
  const now = Date.now();
  for (const [id, source] of Object.entries(sources)) {
    if (now - source.lastSeenAt > SOURCE_EXPIRY_MS) delete sources[id];
  }
  sources[String(tabId)] = { data, lastSeenAt: now };
  await chrome.storage.session.set({ [SOURCE_KEY]: sources });

  const selected = Object.values(sources).sort((left, right) =>
    statusPriority(right.data.status) - statusPriority(left.data.status) ||
    right.lastSeenAt - left.lastSeenAt
  )[0];
  const playback = selected ? selected.data : { platform: "youtube", status: "idle", currentTime: 0 };

  await updateDiagnostics({
    latestStatus: playback.status,
    latestTitle: playback.title || "",
    activeYouTubeTabs: Object.keys(sources).length,
    lastSourceEventAt: now,
  });
  return sendPlayback(playback);
}

async function checkServer() {
  const token = await getConnectionToken(true);
  if (!token) {
    return {
      connected: false,
      error: "No se pudo obtener el token. Se volverá a intentar automáticamente.",
    };
  }

  try {
    const response = await fetch(`${API_ORIGIN}/extension/health`, {
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(6000),
      headers: { Authorization: `Bearer ${token}` },
    });
    let result = {};
    try {
      result = await response.json();
    } catch {
      if (response.ok) throw new Error("El servidor devolvió una respuesta no válida.");
    }
    if (!response.ok) {
      if (response.status === 401) await clearConnectionToken();
      const error = new Error(result.error || `El servidor respondió ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    const successAt = Date.now();
    serverRetryAfter = 0;
    try {
      await chrome.storage.local.set({ [SERVER_RETRY_KEY]: 0 });
    } catch {
      // The successful health check clears the in-memory cooldown.
    }
    await updateDiagnostics({
      lastServerStatus: "connected",
      lastServerResponseAt: successAt,
      lastServerHttpStatus: response.status,
      lastError: "",
    });
    return {
      connected: true,
      authenticated: true,
      tokenConfigured: true,
      checkedAt: successAt,
      status: result.state ? result.state.status : "disponible",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo conectar con el servidor local.";
    if (!error.status || error.status >= 500) await setServerRetry();
    await recordError("SERVER_CHECK_FAILED", message);
    await updateDiagnostics({
      lastServerStatus: "error",
      lastServerHttpStatus: error.status || null,
      lastError: message,
    });
    return { connected: false, error: message };
  }
}

async function getDiagnostics() {
  const [local, session] = await Promise.all([
    chrome.storage.local.get({ [DIAGNOSTICS_KEY]: {}, [LOG_KEY]: [], token: "" }),
    chrome.storage.session.get({ [SOURCE_KEY]: {} }),
  ]);
  return {
    diagnostics: local[DIAGNOSTICS_KEY],
    logs: local[LOG_KEY],
    sources: session[SOURCE_KEY],
    tokenConfigured: /^[a-f0-9]{64}$/.test(local.token),
    serverOrigin: SERVER_ORIGIN,
  };
}

async function handleMessage(message) {
  if (message.type === "GET_DIAGNOSTICS") return getDiagnostics();
  if (message.type === "CHECK_SERVER") return checkServer();
  if (message.type === "CLEAR_LOGS") {
    await chrome.storage.local.set({ [LOG_KEY]: [], [PENDING_ERROR_KEY]: [] });
    return { cleared: true };
  }
  if (message.type === "SAVE_TOKEN") {
    const token = typeof message.token === "string" ? message.token.trim() : "";
    if (!/^[a-f0-9]{64}$/.test(token)) {
      return { saved: false, error: "El token debe tener 64 caracteres hexadecimales." };
    }
    cachedConnectionToken = token;
    tokenRetryAfter = 0;
    serverRetryAfter = 0;
    await chrome.storage.local.set({
      token,
      [TOKEN_RETRY_KEY]: 0,
      [SERVER_RETRY_KEY]: 0,
    });
    await updateDiagnostics({ lastError: "", lastErrorLoggedAt: 0, lastServerStatus: "unknown" });
    return { saved: true };
  }
  return { error: "Acción de extensión desconocida." };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;
  if (message.type === "CONTENT_UPDATE") {
    sourceQueue = sourceQueue.catch(() => undefined).then(() => processContentUpdate(message, sender));
    sourceQueue.then(sendResponse).catch(async (error) => {
      const messageText = error instanceof Error ? error.message : "Error interno de la extensión.";
      await recordError("CONTENT_UPDATE_FAILED", messageText);
      sendResponse({ sent: false, error: messageText });
    });
    return true;
  }

  handleMessage(message)
    .then(sendResponse)
    .catch(async (error) => {
      const messageText = error instanceof Error ? error.message : "Error interno de la extensión.";
      await recordError("EXTENSION_MESSAGE_FAILED", messageText);
      sendResponse({ error: messageText });
    });
  return true;
});