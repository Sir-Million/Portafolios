const $ = (selector) => document.querySelector(selector);
const toast = $("#toast");
let toastTimer;

function formatTime(timestamp) {
  if (!timestamp) return "Sin eventos";
  return new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .format(new Date(timestamp));
}

function showToast(message, error = false) {
  toast.textContent = message;
  toast.classList.toggle("toast-error", error);
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, 2500);
}

async function sendMessage(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (result && result.error) throw new Error(result.error);
  return result;
}

function renderLogs(logs) {
  const list = $("#log-list");
  list.replaceChildren();
  if (!logs.length) {
    const empty = document.createElement("li");
    empty.className = "log-empty";
    empty.textContent = "Todavía no hay eventos registrados.";
    list.append(empty);
    return;
  }
  for (const entry of logs.slice(0, 8)) {
    const item = document.createElement("li");
    item.className = `log-entry log-${entry.level}`;
    const time = document.createElement("time");
    time.textContent = formatTime(entry.at);
    const message = document.createElement("span");
    message.textContent = entry.message;
    item.append(time, message);
    list.append(item);
  }
}

async function refresh() {
  try {
    const result = await sendMessage({ type: "GET_DIAGNOSTICS" });
    const diagnostics = result.diagnostics || {};
    const serverStatus = diagnostics.lastServerStatus || "unknown";
    const responseIsRecent = diagnostics.lastServerResponseAt && Date.now() - diagnostics.lastServerResponseAt < 60000;
    const serverLabel = serverStatus === "connected" && responseIsRecent && !result.tokenConfigured
      ? "Conectado · falta token"
      : serverStatus === "connected" && responseIsRecent ? "Conectado"
      : serverStatus === "connected" ? "Sin señal reciente"
      : serverStatus === "error" ? "Error"
        : serverStatus === "not-configured" ? "Falta token" : "Sin probar";
    $("#server-status").textContent = serverLabel;
    $("#server-dot").className = serverStatus === "connected" && responseIsRecent ? "dot-connected"
      : serverStatus === "error" || serverStatus === "not-configured" ? "dot-error" : "";

    const sources = Object.values(result.sources || {});
    const activeSources = sources.filter((source) => Date.now() - source.lastSeenAt < 30000);
    const currentSource = activeSources.sort((left, right) => right.lastSeenAt - left.lastSeenAt)[0];
    $("#source-status").textContent = currentSource ? "Detectado" : "Esperando";
    $("#extension-dot").className = currentSource ? "dot-connected" : "";
    $("#current-title").textContent = diagnostics.latestTitle || "Aún no se detecta un vídeo";
    $("#current-playback").textContent = diagnostics.latestStatus || "Sin reproducción";
    $("#last-event").textContent = formatTime(diagnostics.lastSourceEventAt);
    $("#sent-count").textContent = String(diagnostics.sentCount || 0);
    $("#failed-count").textContent = String(diagnostics.failedCount || 0);
    $("#tab-count").textContent = String(activeSources.length);
    $("#http-status").textContent = diagnostics.lastServerHttpStatus || "—";

    const error = $("#last-error");
    error.hidden = !diagnostics.lastError;
    error.textContent = diagnostics.lastError || "";
    renderLogs(result.logs || []);
  } catch (error) {
    $("#server-status").textContent = "Service worker sin respuesta";
    $("#server-dot").className = "dot-error";
  }
}

$("#refresh").addEventListener("click", refresh);
$("#check-server").addEventListener("click", async () => {
  $("#server-status").textContent = "Probando…";
  try {
    const result = await sendMessage({ type: "CHECK_SERVER" });
    await refresh();
    showToast(result.connected ? "Servidor local conectado." : result.error, !result.connected);
  } catch (error) {
    showToast(error.message, true);
  }
});
$("#open-options").addEventListener("click", () => chrome.runtime.openOptionsPage());
$("#clear-logs").addEventListener("click", async () => {
  await sendMessage({ type: "CLEAR_LOGS" });
  await refresh();
  showToast("Registro de actividad limpiado.");
});
$("#copy-report").addEventListener("click", async () => {
  try {
    const result = await sendMessage({ type: "GET_DIAGNOSTICS" });
    const diagnostics = result.diagnostics || {};
    const report = {
      extensionVersion: chrome.runtime.getManifest().version,
      serverOrigin: result.serverOrigin,
      tokenConfigured: result.tokenConfigured,
      diagnostics,
      activity: (result.logs || []).slice(0, 40),
    };
    await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
    showToast("Informe copiado. No incluye el token ni la URL del vídeo.");
  } catch (error) {
    showToast(`No se pudo copiar el informe: ${error.message}`, true);
  }
});

refresh();
window.setInterval(refresh, 3000);
