const RETRY_DELAY_MS = 60000;
const MAX_PENDING_ERRORS = 20;
const errorQueue = [];
const recentErrors = new Map();
let flushing = false;
let retryTimer = null;

function sanitizeMessage(message) {
  return String(message || "Error sin detalle")
    .replace(/\bBearer\s+[^\s]+/gi, "Bearer [REDACTED]")
    .replace(/\b[a-f0-9]{64}\b/gi, "[REDACTED]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[URL]")
    .slice(0, 500);
}

export function reportClientError(source, code, message) {
  if (!["panel", "overlay"].includes(source) || !/^[A-Z0-9_]{1,64}$/.test(code)) return;
  const safeMessage = sanitizeMessage(message);
  const key = `${source}|${code}|${safeMessage}`;
  const now = Date.now();
  if (now - (recentErrors.get(key) || 0) < RETRY_DELAY_MS) return;
  recentErrors.set(key, now);
  if (recentErrors.size > MAX_PENDING_ERRORS * 4) {
    for (const [recentKey, at] of recentErrors) {
      if (now - at >= RETRY_DELAY_MS) recentErrors.delete(recentKey);
    }
  }

  errorQueue.push({ source, code, message: safeMessage });
  if (errorQueue.length > MAX_PENDING_ERRORS) errorQueue.shift();
  void flushErrors();
}

async function flushErrors() {
  if (flushing || errorQueue.length === 0) return;
  flushing = true;
  const batch = errorQueue.slice(0, MAX_PENDING_ERRORS);
  try {
    const response = await fetch("/api/now-playing/errors", {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "ERROR_REPORT", errors: batch }),
    });
    if (!response.ok) throw new Error(`Registro de errores: HTTP ${response.status}`);
    errorQueue.splice(0, batch.length);
  } catch {
    if (retryTimer === null) {
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        void flushErrors();
      }, RETRY_DELAY_MS);
    }
  } finally {
    flushing = false;
    if (errorQueue.length > 0 && retryTimer === null) void flushErrors();
  }
}
