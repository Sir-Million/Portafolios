import { createOverlayCard } from "./overlay-card.js";
import { getYouTubeVideoId, YouTubePreviewPlayer } from "./youtube-preview-player.js";
import { reportClientError } from "./error-reporter.js";

const $ = (selector) => document.querySelector(selector);
const form = $("#settings-form");
const formFields = Array.from(form.elements).filter((element) => element.name);
const currentCard = createOverlayCard($("#current-card"));
const previewCard = createOverlayCard($("#preview-card"), {
  videoPreview: true,
  playlistPreview: true,
});
const toast = $("#toast");
const videoPlayer = new YouTubePreviewPlayer(
  $("#video-player-host"),
  $("#video-preview .video-preview-frame"),
  {
    poster: $("#video-preview-poster"),
    onError: handleEmbedPlayerError,
  },
);

const DEFAULT_SETTINGS = {
  alignment: "right",
  cardWidth: 480,
  coverSize: 88,
  borderRadius: 14,
  backgroundColor: "#191a21",
  backgroundOpacity: 94,
  primaryTextColor: "#f2f2f5",
  secondaryTextColor: "#a4a4b2",
  accentColor: "#9475f5",
  progressColor: "#9475f5",
  titleSize: 18,
  showCover: true,
  showPlatform: true,
  showChannel: true,
  showProgress: true,
  showTime: true,
  showStatus: true,
  keepWhenPaused: true,
  hideWhenIdle: true,
  animation: "fade",
};

const TEST_STATE = {
  platform: "youtube",
  status: "playing",
  title: "Una muestra de tu tarjeta Now Playing",
  artist: "Vista previa de diseño",
  thumbnail: null,
  url: null,
  currentTime: 42,
  duration: 215,
  playlist: {
    id: "preview-playlist",
    title: "Lista de ejemplo",
    currentIndex: 1,
    items: [
      { videoId: "aaaaaaaaaaa", title: "Una canción para la vista previa" },
      { videoId: "bbbbbbbbbbb", title: "El elemento actual de la lista" },
      { videoId: "ccccccccccc", title: "El siguiente vídeo" },
      { videoId: "ddddddddddd", title: "Otro vídeo de ejemplo" },
      { videoId: "eeeeeeeeeee", title: "Una última canción de muestra" },
    ],
  },
  updatedAt: Date.now(),
  sourceConnected: true,
};

let state = {
  platform: "youtube",
  status: "idle",
  title: "",
  artist: "",
  thumbnail: null,
  url: null,
  currentTime: 0,
  duration: null,
  playlist: null,
  updatedAt: null,
  sourceConnected: false,
};
let settings = { ...DEFAULT_SETTINGS };
let overlayUrl = "";
let testingPreview = false;
let socket;
let reconnectDelay = 1000;
let saveTimer;
let saveQueue = Promise.resolve();
let toastTimer;
let currentVideoId = "";
let embedPlayerError = null;
let videoCheckRequestId = 0;
const videoCheckCache = new Map();

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    cache: "no-store",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    if (response.ok) throw new Error("El servidor devolvió una respuesta no válida.");
  }
  if (!response.ok) throw new Error(payload.error || `La solicitud falló (${response.status}).`);
  return payload;
}

function readFormSettings() {
  return Object.fromEntries(formFields.map((field) => {
    if (field.type === "checkbox") return [field.name, field.checked];
    if (field.type === "range") return [field.name, Number(field.value)];
    return [field.name, field.value];
  }));
}

function fillForm(nextSettings) {
  for (const field of formFields) {
    if (!(field.name in nextSettings)) continue;
    if (field.type === "checkbox") field.checked = nextSettings[field.name];
    else field.value = nextSettings[field.name];
  }
  updateRangeLabels();
}

function updateRangeLabels() {
  $("#card-width-output").value = `${form.elements.cardWidth.value} px`;
  $("#cover-size-output").value = `${form.elements.coverSize.value} px`;
  $("#radius-output").value = `${form.elements.borderRadius.value} px`;
  $("#title-size-output").value = `${form.elements.titleSize.value} px`;
  $("#opacity-output").value = `${form.elements.backgroundOpacity.value}%`;
}

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.classList.toggle("toast-error", isError);
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 3500);
}

function setServerStatus(connected, message) {
  const serverStatus = $("#server-status");
  serverStatus.classList.toggle("is-connected", connected);
  serverStatus.classList.toggle("is-error", !connected);
  serverStatus.querySelector("span").textContent = message;
  $("#diagnostic-server").textContent = connected ? "Activo" : "Sin conexión";
}

function formatDate(timestamp) {
  if (!timestamp) return "";
  return new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .format(new Date(timestamp));
}

function renderState(nextState) {
  state = { ...state, ...nextState };
  const hasCurrentVideo = state.sourceConnected && ["playing", "buffering", "paused", "ended"].includes(state.status);
  const stateText = state.status === "playing" ? "Reproduciendo"
    : state.status === "buffering" ? "Cargando vídeo"
      : state.status === "paused" ? "En pausa"
      : state.status === "ended" ? "Finalizado"
        : state.sourceConnected ? "Sin reproducción" : "Esperando fuente";

  $("#playback-state").setAttribute("aria-label", stateText);
  $("#playback-state").querySelector("span").textContent = stateText;
  $("#playback-state").classList.toggle("is-playing", state.status === "playing" && state.sourceConnected);
  $("#playback-state").classList.toggle("is-paused", ["buffering", "paused"].includes(state.status) && state.sourceConnected);
  $("#current-empty").hidden = hasCurrentVideo;
  $("#last-updated").textContent = state.updatedAt ? `Último evento · ${formatDate(state.updatedAt)}` : "Sin eventos recibidos";

  const videoLink = $("#video-link");
  videoLink.hidden = !hasCurrentVideo || !state.url;
  if (state.url) videoLink.href = state.url;
  currentCard.update(state, settings);
  renderVideoPreview(state);
  renderPlaylist(state.playlist, state.url);
  renderPreview();
}

function setVideoCheckStatus(message, status = "") {
  const element = $("#video-check-status");
  element.textContent = message;
  element.className = `video-check-status${status ? ` is-${status}` : ""}`;
}

function handleEmbedPlayerError(message, code, videoId) {
  if (videoId && videoId !== currentVideoId) return;
  const errorCode = Number.isInteger(code)
    ? `YOUTUBE_PLAYER_${code}`
    : message.includes("automática") ? "AUTOPLAY_BLOCKED" : "PLAYER_FALLBACK";
  reportClientError("panel", errorCode, message);
  if (code === null) {
    embedPlayerError = { message, status: "unknown" };
    setVideoCheckStatus(message, "unknown");
    return;
  }
  const status = code === 100 ? "unavailable"
    : code === 101 || code === 150 ? "restricted"
      : "unknown";
  embedPlayerError = { message, status };
  setVideoCheckStatus(message, status);
}

function renderVideoPreview(nextState) {
  const videoId = nextState.sourceConnected && ["playing", "buffering", "paused", "ended"].includes(nextState.status)
    ? getYouTubeVideoId(nextState.url)
    : null;
  const changedVideo = videoId !== currentVideoId;
  currentVideoId = videoId || "";
  if (changedVideo) embedPlayerError = null;
  $("#video-preview").hidden = !videoId;
  videoPlayer.update(videoId ? nextState : null);

  if (!videoId) {
    setVideoCheckStatus("Esperando contenido.");
    return;
  }
  if (changedVideo) checkVideoAvailability(videoId);
}

async function checkVideoAvailability(videoId, force = false) {
  const requestId = ++videoCheckRequestId;
  const cached = videoCheckCache.get(videoId);
  if (!force && cached && Date.now() - cached.checkedAt < 5 * 60 * 1000) {
    showVideoAvailability(cached);
    return;
  }

  setVideoCheckStatus("Comprobando disponibilidad…");
  try {
    const refresh = force ? "?refresh=1" : "";
    const result = await requestJson(`/api/now-playing/video-check/${encodeURIComponent(videoId)}${refresh}`);
    videoCheckCache.set(videoId, { ...result, checkedAt: Date.now() });
    if (requestId === videoCheckRequestId && currentVideoId === videoId) showVideoAvailability(result);
  } catch (error) {
    if (requestId === videoCheckRequestId && currentVideoId === videoId) {
      setVideoCheckStatus(error.message, "unknown");
    }
  }
}

function showVideoAvailability(result) {
  if (embedPlayerError) {
    setVideoCheckStatus(embedPlayerError.message, embedPlayerError.status);
    return;
  }
  if (result.available) {
    setVideoCheckStatus(
      `Contenido disponible · ${result.title} — ${result.author}.`,
      "available",
    );
  } else if (result.available === false) {
    setVideoCheckStatus(result.message, "unavailable");
  } else {
    setVideoCheckStatus(result.error || "No se pudo comprobar el vídeo.", "unknown");
  }
}

function renderPlaylist(playlist, currentUrl) {
  const section = $("#playlist-preview");
  const list = $("#playlist-items");
  list.replaceChildren();
  if (!playlist || typeof playlist.id !== "string") {
    section.hidden = true;
    return;
  }

  section.hidden = false;
  $("#playlist-link").href = `https://www.youtube.com/playlist?list=${encodeURIComponent(playlist.id)}`;
  if (!Array.isArray(playlist.items) || playlist.items.length === 0) {
    const empty = document.createElement("li");
    empty.className = "playlist-empty";
    empty.textContent = "Todavía no se cargaron elementos de esta lista.";
    list.append(empty);
    return;
  }

  const currentVideoId = getYouTubeVideoId(currentUrl);
  playlist.items.slice(0, 5).forEach((item, index) => {
    const listItem = document.createElement("li");
    const link = document.createElement("a");
    link.className = "playlist-item";
    link.href = item.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    if (item.videoId === currentVideoId || index === playlist.currentIndex) {
      listItem.classList.add("is-current");
      link.setAttribute("aria-current", "true");
    }
    if (item.thumbnail) {
      const image = document.createElement("img");
      image.src = item.thumbnail;
      image.alt = "";
      image.loading = "lazy";
      link.append(image);
    }
    const title = document.createElement("span");
    title.textContent = item.title;
    link.append(title);
    listItem.append(link);
    list.append(listItem);
  });
}

function renderDiagnostics(diagnostics = {}) {
  const online = diagnostics.serverConnected !== false;
  const sourceOnline = Boolean(diagnostics.extensionConnected);
  setServerStatus(online, online ? "Servidor conectado" : "Sin conexión");
  const sourceChip = $("#source-status");
  sourceChip.classList.toggle("is-connected", sourceOnline);
  sourceChip.classList.toggle("is-warning", online && !sourceOnline);
  sourceChip.querySelector("span").textContent = sourceOnline ? "Extensión conectada" : "Extensión no detectada";
  $("#diagnostic-extension").textContent = sourceOnline ? "Conectada" : "Sin señal reciente";
  $("#diagnostic-event").textContent = diagnostics.lastEventAt ? formatDate(diagnostics.lastEventAt) : "Ninguno";
  $("#diagnostic-clients").textContent = String(diagnostics.connectedClients ?? 0);
  const errorRow = $("#diagnostic-error-row");
  errorRow.hidden = !diagnostics.lastError;
  if (diagnostics.lastError) $("#diagnostic-error").textContent = diagnostics.lastError;
}

function renderPreview() {
  const previewState = testingPreview ? { ...TEST_STATE, updatedAt: Date.now() } : state;
  previewCard.update(previewState, settings);
  $("#preview-stage").dataset.position = settings.alignment;
  $("#preview-caption").textContent = testingPreview
    ? "Vista de prueba · no se envía al overlay de OBS"
    : "Transparencia simulada · 800 × 430 px";
  $("#test-preview").textContent = testingPreview ? "Ver estado real" : "Probar diseño";
}

function connectSocket() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${protocol}//${window.location.host}/api/now-playing/ws`);
  socket.addEventListener("open", () => {
    reconnectDelay = 1000;
    setServerStatus(true, "Servidor conectado");
  });
  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (error) {
      reportClientError("panel", "INVALID_SERVER_MESSAGE", error.message);
      showToast("No se pudo leer una actualización del servidor.", true);
      return;
    }

    if (message.type === "snapshot") {
      if (message.data.settings) {
        settings = { ...DEFAULT_SETTINGS, ...message.data.settings };
        fillForm(settings);
      }
      if (message.data.state) renderState(message.data.state);
      renderDiagnostics(message.data.diagnostics);
    } else if (message.type === "state") {
      renderState(message.data);
    } else if (message.type === "settings") {
      settings = { ...DEFAULT_SETTINGS, ...message.data };
      fillForm(settings);
      renderState(state);
    } else if (message.type === "diagnostics") {
      renderDiagnostics(message.data);
    }
  });
  socket.addEventListener("close", () => {
    setServerStatus(false, "Reconectando…");
    reportClientError("panel", "WEBSOCKET_DISCONNECTED", "El panel perdió conexión y está reintentando.");
    renderState({ sourceConnected: false });
    window.setTimeout(connectSocket, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  });
  socket.addEventListener("error", () => socket.close());
}

function queueSettingsSave() {
  settings = readFormSettings();
  updateRangeLabels();
  currentCard.update(state, settings);
  renderPreview();
  $("#settings-message").textContent = "Guardando…";
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const snapshot = { ...settings };
    saveQueue = saveQueue.then(async () => {
      const result = await requestJson("/api/now-playing/settings", {
        method: "PUT",
        body: JSON.stringify(snapshot),
      });
      settings = { ...DEFAULT_SETTINGS, ...result.settings };
      $("#settings-message").textContent = "Cambios guardados";
      currentCard.update(state, settings);
      renderPreview();
    }).catch((error) => {
      $("#settings-message").textContent = `No se guardó: ${error.message}`;
      showToast(error.message, true);
      reportClientError("panel", "SETTINGS_SAVE_FAILED", error.message);
    });
  }, 250);
}

async function copyText(value, label) {
  try {
    await navigator.clipboard.writeText(value);
    showToast(`${label} copiada.`);
  } catch (error) {
    showToast(`No se pudo copiar. ${error.message}`, true);
  }
}

form.addEventListener("input", queueSettingsSave);
form.addEventListener("change", queueSettingsSave);

$("#test-preview").addEventListener("click", () => {
  testingPreview = !testingPreview;
  renderPreview();
});

$("#reset-settings").addEventListener("click", () => {
  fillForm(DEFAULT_SETTINGS);
  queueSettingsSave();
});

$("#copy-overlay-url").addEventListener("click", () => {
  if (!overlayUrl) return showToast("La dirección del overlay todavía no está disponible.", true);
  copyText(overlayUrl, "URL");
});

$("#show-extension-token").addEventListener("click", async () => {
  try {
    const result = await requestJson("/api/now-playing/extension-token");
    $("#extension-token").textContent = result.token;
    $("#extension-token-panel").hidden = false;
    $("#show-extension-token").hidden = true;
  } catch (error) {
    showToast(`No se pudo cargar el token. ${error.message}`, true);
  }
});

$("#copy-extension-token").addEventListener("click", () => copyText($("#extension-token").textContent, "Token"));

$("#check-video-again").addEventListener("click", () => {
  if (!currentVideoId) return;
  checkVideoAvailability(currentVideoId, true);
});

async function initialize() {
  try {
    const [status, savedSettings] = await Promise.all([
      requestJson("/api/now-playing/status"),
      requestJson("/api/now-playing/settings"),
    ]);
    overlayUrl = status.overlayUrl;
    $("#overlay-url").textContent = overlayUrl;
    $("#open-overlay").href = overlayUrl;
    settings = { ...DEFAULT_SETTINGS, ...savedSettings };
    fillForm(settings);
    renderState(status.state);
    renderDiagnostics(status.diagnostics);
  } catch (error) {
    setServerStatus(false, "Sin conexión");
    $("#settings-message").textContent = `No se pudo cargar el panel: ${error.message}`;
    showToast(error.message, true);
    reportClientError("panel", "PANEL_INITIALIZATION_FAILED", error.message);
  }
  connectSocket();
}

window.setInterval(() => {
  currentCard.tick();
  previewCard.tick();
  videoPlayer.sync(state);
}, 1000);

initialize();
