const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const express = require("express");
const { WebSocket, WebSocketServer } = require("ws");

const DEFAULT_SETTINGS = Object.freeze({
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
});

const SOURCE_TIMEOUT_MS = 30000;
const VIDEO_CHECK_CACHE_MS = 5 * 60 * 1000;
const MAX_PLAYLIST_ITEMS = 8;
const MAX_ERROR_LOG_ENTRIES = 250;
const ERROR_LOG_COOLDOWN_MS = 60000;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const TRUSTED_EXTENSION_ORIGIN = "chrome-extension://mkaebfpefenejokdhdkafjloaikmecfd";
const YOUTUBE_URL_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);
const THUMBNAIL_HOSTS = new Set(["i.ytimg.com", "img.youtube.com"]);
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

function isColor(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

function isWithin(value, minimum, maximum) {
  return Number.isInteger(value) && value >= minimum && value <= maximum;
}

function normalizeSettings(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw Object.assign(new Error("La configuración debe ser un objeto JSON."), { status: 400 });
  }

  const allowedKeys = new Set(Object.keys(DEFAULT_SETTINGS));
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    throw Object.assign(new Error("La configuración contiene opciones desconocidas."), { status: 400 });
  }

  const settings = { ...DEFAULT_SETTINGS };
  for (const [key, value] of Object.entries(input)) {
    if (["backgroundColor", "primaryTextColor", "secondaryTextColor", "accentColor", "progressColor"].includes(key)) {
      if (!isColor(value)) {
        throw Object.assign(new Error(`El valor de ${key} debe ser un color hexadecimal válido.`), { status: 400 });
      }
      settings[key] = value.toLowerCase();
    } else if (["showCover", "showPlatform", "showChannel", "showProgress", "showTime", "showStatus", "keepWhenPaused", "hideWhenIdle"].includes(key)) {
      if (typeof value !== "boolean") {
        throw Object.assign(new Error(`El valor de ${key} debe ser verdadero o falso.`), { status: 400 });
      }
      settings[key] = value;
    } else if (key === "animation") {
      if (!["none", "fade", "slide"].includes(value)) {
        throw Object.assign(new Error("La animación seleccionada no es válida."), { status: 400 });
      }
      settings[key] = value;
    } else if (key === "alignment") {
      if (!["left", "center", "right"].includes(value)) {
        throw Object.assign(new Error("La alineación seleccionada no es válida."), { status: 400 });
      }
      settings[key] = value;
    } else {
      const limits = {
        cardWidth: [320, 520],
        coverSize: [56, 112],
        borderRadius: [0, 32],
        backgroundOpacity: [0, 100],
        titleSize: [12, 28],
      }[key];
      if (!limits || !isWithin(value, limits[0], limits[1])) {
        throw Object.assign(new Error(`El valor de ${key} está fuera del rango permitido.`), { status: 400 });
      }
      settings[key] = value;
    }
  }
  return settings;
}

function parseAllowedUrl(value, allowedHosts, label) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 2048) {
    throw Object.assign(new Error(`${label} no es una URL válida.`), { status: 400 });
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Object.assign(new Error(`${label} no es una URL válida.`), { status: 400 });
  }
  if (url.protocol !== "https:" || !allowedHosts.has(url.hostname.toLowerCase()) || url.username || url.password) {
    throw Object.assign(new Error(`${label} debe usar un dominio HTTPS permitido.`), { status: 400 });
  }
  return url.toString();
}

function normalizePlaylist(value) {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw Object.assign(new Error("La lista de reproducción no es válida."), { status: 400 });
  }

  const { id, title, currentIndex, items } = value;
  if (
    typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
    typeof title !== "string" || title.length > 200 ||
    !Array.isArray(items) || items.length > MAX_PLAYLIST_ITEMS ||
    (currentIndex !== null && (!Number.isInteger(currentIndex) || currentIndex < 0 || currentIndex > 100000))
  ) {
    throw Object.assign(new Error("Los datos de la lista de reproducción no son válidos."), { status: 400 });
  }

  const normalizedItems = items.map((item) => {
    if (
      !item || typeof item !== "object" || Array.isArray(item) ||
      typeof item.videoId !== "string" || !VIDEO_ID_PATTERN.test(item.videoId) ||
      typeof item.title !== "string" || item.title.length > 300
    ) {
      throw Object.assign(new Error("Un elemento de la lista de reproducción no es válido."), { status: 400 });
    }
    return {
      videoId: item.videoId,
      title: item.title.trim(),
      thumbnail: parseAllowedUrl(item.thumbnail, THUMBNAIL_HOSTS, "La miniatura de la lista"),
      url: `https://www.youtube.com/watch?v=${item.videoId}&list=${encodeURIComponent(id)}`,
    };
  });

  return {
    id,
    title: title.trim() || "Lista de reproducción",
    currentIndex,
    items: normalizedItems,
  };
}

function normalizePlaybackEvent(body) {
  if (!body || body.type !== "NOW_PLAYING_UPDATE" || !body.data || typeof body.data !== "object") {
    throw Object.assign(new Error("El formato del evento de reproducción no es válido."), { status: 400 });
  }

  const { data } = body;
  if (!["playing", "buffering", "paused", "idle", "ended"].includes(data.status)) {
    throw Object.assign(new Error("El estado de reproducción no es válido."), { status: 400 });
  }
  if (data.platform !== undefined && data.platform !== "youtube") {
    throw Object.assign(new Error("La fuente no es compatible."), { status: 400 });
  }

  const title = data.title === undefined || data.title === null ? "" : data.title;
  const artist = data.artist === undefined || data.artist === null ? "" : data.artist;
  if (typeof title !== "string" || title.length > 500 || typeof artist !== "string" || artist.length > 200) {
    throw Object.assign(new Error("El título o el canal superan el tamaño permitido."), { status: 400 });
  }

  const currentTime = data.currentTime === undefined ? 0 : data.currentTime;
  const duration = data.duration === undefined || data.duration === null ? null : data.duration;
  const playbackRate = data.playbackRate === undefined ? 1 : data.playbackRate;
  if (
    typeof currentTime !== "number" || !Number.isFinite(currentTime) || currentTime < 0 ||
    (duration !== null && (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0)) ||
    typeof playbackRate !== "number" || !Number.isFinite(playbackRate) || playbackRate < 0.25 || playbackRate > 2
  ) {
    throw Object.assign(new Error("Los tiempos de reproducción no son válidos."), { status: 400 });
  }

  return {
    platform: "youtube",
    status: data.status,
    title: title.trim(),
    artist: artist.trim(),
    thumbnail: parseAllowedUrl(data.thumbnail, THUMBNAIL_HOSTS, "La miniatura"),
    url: parseAllowedUrl(data.url, YOUTUBE_URL_HOSTS, "El enlace del vídeo"),
    playlist: normalizePlaylist(data.playlist),
    currentTime: Math.min(currentTime, 86400),
    duration: duration === null ? null : Math.min(duration, 86400),
    playbackRate,
  };
}

function isTrustedLoopbackOrigin(origin, port) {
  if (typeof origin !== "string") return false;
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname) && url.port === String(port);
  } catch {
    return false;
  }
}

function isChromeExtensionOrigin(origin) {
  return origin === TRUSTED_EXTENSION_ORIGIN;
}

function setExtensionCors(response, origin, methods) {
  response.set({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  });
}

function isLoopbackRequest(request) {
  const hostname = String(request.hostname || "").replace(/^\[|\]$/g, "").toLowerCase();
  return LOOPBACK_HOSTS.has(hostname);
}

function registerNowPlayingRoutes(app, { dataDirectory, port }) {
  const settingsPath = path.join(dataDirectory, "settings.json");
  const tokenPath = path.join(dataDirectory, "extension-token.json");
  const errorLogPath = path.join(dataDirectory, "error-log.json");
  let settings = { ...DEFAULT_SETTINGS };
  let token;
  let initialization;
  let errorLog = [];
  let errorLogLoaded = false;
  let errorLogQueue = Promise.resolve(true);
  let lastLogStorageWarningAt = 0;
  const recentErrorKeys = new Map();
  let playback = {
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
  };
  let sourceLastSeenAt = null;
  let lastError = null;
  let webSocketServer;
  let previousSourceConnected = false;
  const videoCheckCache = new Map();

  async function writeJson(filePath, data) {
    await fs.mkdir(dataDirectory, { recursive: true });
    const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    await fs.rename(temporaryPath, filePath);
  }

  function sanitizeErrorMessage(value) {
    return String(value || "Error sin detalle")
      .replace(/\bBearer\s+[^\s]+/gi, "Bearer [REDACTED]")
      .replace(/\b[a-f0-9]{64}\b/gi, "[REDACTED]")
      .replace(/https?:\/\/[^\s"'<>]+/gi, "[URL]")
      .replace(/([?&](?:token|access_token|key)=)[^&\s]+/gi, "$1[REDACTED]")
      .slice(0, 500);
  }

  function reportLogStorageFailure(error) {
    const now = Date.now();
    if (now - lastLogStorageWarningAt < ERROR_LOG_COOLDOWN_MS) return;
    lastLogStorageWarningAt = now;
    console.warn("No se pudo guardar error-log.json; el servicio continuará.", error.message);
  }

  async function loadErrorLog() {
    if (errorLogLoaded) return;
    errorLogLoaded = true;
    try {
      const saved = JSON.parse(await fs.readFile(errorLogPath, "utf8"));
      if (!Array.isArray(saved)) throw new Error("El formato del registro de errores no es válido.");
      errorLog = saved.slice(-MAX_ERROR_LOG_ENTRIES);
    } catch (error) {
      if (error.code !== "ENOENT") reportLogStorageFailure(error);
    }
  }

  async function recordError({ source = "server", code = "UNEXPECTED_ERROR", message }) {
    await loadErrorLog();
    const entry = {
      at: Date.now(),
      source: ["extension", "panel", "overlay", "server"].includes(source) ? source : "server",
      code: /^[A-Z0-9_]{1,64}$/.test(code) ? code : "UNEXPECTED_ERROR",
      message: sanitizeErrorMessage(message),
    };
    const key = `${entry.source}|${entry.code}|${entry.message}`;
    const previous = recentErrorKeys.get(key);
    if (previous && entry.at - previous.at < ERROR_LOG_COOLDOWN_MS) {
      return { persisted: previous.persisted, deduplicated: true };
    }
    recentErrorKeys.set(key, { at: entry.at, persisted: false });
    if (recentErrorKeys.size > MAX_ERROR_LOG_ENTRIES * 2) {
      for (const [recentKey, value] of recentErrorKeys) {
        if (entry.at - value.at >= ERROR_LOG_COOLDOWN_MS) recentErrorKeys.delete(recentKey);
      }
    }

    const write = errorLogQueue.catch(() => false).then(async () => {
      errorLog = [...errorLog, entry].slice(-MAX_ERROR_LOG_ENTRIES);
      await writeJson(errorLogPath, errorLog);
      return true;
    });
    errorLogQueue = write.catch((error) => {
      reportLogStorageFailure(error);
      return false;
    });
    const persisted = await errorLogQueue;
    recentErrorKeys.set(key, { at: entry.at, persisted });
    return { persisted, deduplicated: false };
  }

  function normalizeErrorReports(body) {
    if (
      !body || body.type !== "ERROR_REPORT" || !Array.isArray(body.errors) ||
      body.errors.length < 1 || body.errors.length > 20
    ) {
      throw Object.assign(new Error("El formato del informe de errores no es válido."), { status: 400 });
    }
    return body.errors.map((entry) => {
      if (
        !entry || typeof entry !== "object" || Array.isArray(entry) ||
        !["extension", "panel", "overlay"].includes(entry.source) ||
        typeof entry.code !== "string" || !/^[A-Z0-9_]{1,64}$/.test(entry.code) ||
        typeof entry.message !== "string" || entry.message.length > 500
      ) {
        throw Object.assign(new Error("Un error del informe no contiene datos válidos."), { status: 400 });
      }
      return { source: entry.source, code: entry.code, message: entry.message };
    });
  }

  async function initialize() {
    if (initialization) return initialization;
    initialization = (async () => {
      await loadErrorLog();
      try {
        await fs.mkdir(dataDirectory, { recursive: true });
      } catch (error) {
        await recordError({ source: "server", code: "DATA_DIRECTORY_UNAVAILABLE", message: error.message });
      }
      try {
        const savedSettings = JSON.parse(await fs.readFile(settingsPath, "utf8"));
        settings = normalizeSettings(savedSettings);
      } catch (error) {
        settings = { ...DEFAULT_SETTINGS };
        if (error.code !== "ENOENT") {
          await recordError({ source: "server", code: "SETTINGS_LOAD_FAILED", message: error.message });
        }
        try {
          await writeJson(settingsPath, settings);
        } catch (writeError) {
          await recordError({ source: "server", code: "SETTINGS_SAVE_FAILED", message: writeError.message });
        }
      }
      try {
        const savedToken = JSON.parse(await fs.readFile(tokenPath, "utf8"));
        if (typeof savedToken.token !== "string" || !/^[a-f0-9]{64}$/.test(savedToken.token)) {
          throw new Error("El token local de la extensión no tiene un formato válido.");
        }
        token = savedToken.token;
      } catch (error) {
        if (error.code !== "ENOENT") {
          await recordError({ source: "server", code: "TOKEN_LOAD_FAILED", message: error.message });
        }
        token = crypto.randomBytes(32).toString("hex");
        try {
          await writeJson(tokenPath, { token });
        } catch (writeError) {
          await recordError({ source: "server", code: "TOKEN_SAVE_FAILED", message: writeError.message });
        }
      }
    })();
    initialization = initialization.catch(async (error) => {
      await recordError({ source: "server", code: "INITIALIZATION_FAILED", message: error.message });
      if (!token) token = crypto.randomBytes(32).toString("hex");
    });
    return initialization;
  }

  function getState() {
    const now = Date.now();
    const sourceConnected = sourceLastSeenAt !== null && now - sourceLastSeenAt <= SOURCE_TIMEOUT_MS;
    return {
      ...playback,
      sourceConnected,
      sourceLastSeenAt,
      receivedAt: playback.updatedAt,
    };
  }

  function getDiagnostics() {
    return {
      serverConnected: true,
      extensionConnected: getState().sourceConnected,
      lastEventAt: sourceLastSeenAt,
      connectedClients: webSocketServer
        ? Array.from(webSocketServer.clients).filter((client) => client.readyState === WebSocket.OPEN).length
        : 0,
      lastError,
      version: "0.1.0",
    };
  }

  function sendToClients(type, data) {
    if (!webSocketServer) return;
    const message = JSON.stringify({ type, data });
    for (const client of webSocketServer.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      try {
        client.send(message);
      } catch (error) {
        void recordError({ source: "server", code: "WEBSOCKET_SEND_FAILED", message: error.message });
      }
    }
  }

  function currentSnapshot() {
    return { state: getState(), settings, diagnostics: getDiagnostics() };
  }

  function requireLocalOrigin(request, response, next) {
    const origin = request.get("origin");
    if (!isLoopbackRequest(request) || (origin && !isTrustedLoopbackOrigin(origin, port))) {
      return response.status(403).json({ error: "Este recurso solo está disponible desde el panel local." });
    }
    next();
  }

  function requireTokenOrigin(request, response, next) {
    const origin = request.get("origin");
    if (
      !isLoopbackRequest(request) ||
      (origin && !isTrustedLoopbackOrigin(origin, port) && !isChromeExtensionOrigin(origin))
    ) {
      return response.status(403).json({ error: "El origen de la solicitud no está permitido." });
    }
    if (isChromeExtensionOrigin(origin)) setExtensionCors(response, origin, "GET, OPTIONS");
    next();
  }

  function requireEventOrigin(request, response, next) {
    const origin = request.get("origin");
    if (
      !isLoopbackRequest(request) ||
      (!isTrustedLoopbackOrigin(origin, port) && !isChromeExtensionOrigin(origin))
    ) {
      return response.status(403).json({ error: "El origen de la solicitud no está permitido." });
    }
    if (isChromeExtensionOrigin(origin)) setExtensionCors(response, origin, "GET, POST, OPTIONS");
    next();
  }

  app.get("/api/now-playing/status", async (_request, response) => {
    await initialize();
    response.set("Cache-Control", "no-store");
    response.json({
      ...currentSnapshot(),
      overlayUrl: `http://localhost:${port}/projects/now-playing-overlay/overlay`,
    });
  });

  app.get("/api/now-playing/settings", async (_request, response) => {
    await initialize();
    response.set("Cache-Control", "no-store");
    response.json(settings);
  });

  app.get("/api/now-playing/video-check/:videoId", requireLocalOrigin, async (request, response) => {
    const { videoId } = request.params;
    if (!VIDEO_ID_PATTERN.test(videoId)) {
      return response.status(400).json({ error: "El identificador del vídeo no es válido." });
    }

    const cached = videoCheckCache.get(videoId);
    if (request.query.refresh !== "1" && cached && Date.now() - cached.checkedAt < VIDEO_CHECK_CACHE_MS) {
      response.set("Cache-Control", "no-store");
      return response.json(cached);
    }

    const oembedUrl = new URL("https://www.youtube.com/oembed");
    oembedUrl.searchParams.set("url", `https://www.youtube.com/watch?v=${videoId}`);
    oembedUrl.searchParams.set("format", "json");

    let youtubeResponse;
    try {
      youtubeResponse = await fetch(oembedUrl, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(6000),
      });
    } catch (error) {
      await recordError({ source: "server", code: "YOUTUBE_OEMBED_NETWORK", message: error.message });
      return response.status(503).json({
        available: null,
        error: "No se pudo consultar la disponibilidad. Comprueba tu conexión e inténtalo de nuevo.",
      });
    }

    if (youtubeResponse.status === 401 || youtubeResponse.status === 404) {
      const result = {
        available: false,
        message: "No disponible: puede ser privado, eliminado o no encontrado.",
        checkedAt: Date.now(),
      };
      videoCheckCache.set(videoId, result);
      response.set("Cache-Control", "no-store");
      return response.json(result);
    }
    if (!youtubeResponse.ok) {
      await recordError({
        source: "server",
        code: "YOUTUBE_OEMBED_HTTP",
        message: `YouTube oEmbed respondió HTTP ${youtubeResponse.status}.`,
      });
      return response.status(503).json({
        available: null,
        error: `No se pudo completar la comprobación (${youtubeResponse.status}).`,
      });
    }

    let metadata;
    try {
      metadata = await youtubeResponse.json();
    } catch (error) {
      await recordError({ source: "server", code: "YOUTUBE_OEMBED_JSON", message: error.message });
      return response.status(502).json({ available: null, error: "La comprobación devolvió una respuesta no válida." });
    }
    if (typeof metadata.title !== "string" || typeof metadata.author_name !== "string") {
      return response.status(502).json({ available: null, error: "La respuesta no contiene metadatos válidos." });
    }

    const result = {
      available: true,
      title: metadata.title.slice(0, 500),
      author: metadata.author_name.slice(0, 200),
      checkedAt: Date.now(),
    };
    videoCheckCache.set(videoId, result);
    response.set("Cache-Control", "no-store");
    response.json(result);
  });

  app.put(
    "/api/now-playing/settings",
    express.json({ limit: "16kb" }),
    requireLocalOrigin,
    async (request, response) => {
      await initialize();
      settings = normalizeSettings(request.body);
      await writeJson(settingsPath, settings);
      response.set("Cache-Control", "no-store");
      response.json({ saved: true, settings });
      sendToClients("settings", settings);
    },
  );

  app.get("/api/now-playing/extension-token", requireTokenOrigin, async (_request, response) => {
    await initialize();
    response.set("Cache-Control", "no-store");
    response.json({ token });
  });

  app.options("/api/now-playing/extension-token", (request, response) => {
    const origin = request.get("origin");
    if (!isChromeExtensionOrigin(origin)) return response.status(403).end();
    setExtensionCors(response, origin, "GET, OPTIONS");
    response.status(204).end();
  });

  app.get("/api/now-playing/extension/health", requireEventOrigin, async (request, response) => {
    await initialize();
    if (!isAuthorized(request.get("authorization"), token)) {
      return response.status(401).json({ error: "El token de la extensión no es válido." });
    }
    response.set("Cache-Control", "no-store");
    response.json({
      serverConnected: true,
      extensionConnected: getState().sourceConnected,
      lastEventAt: sourceLastSeenAt,
    });
  });

  app.options("/api/now-playing/events", (request, response) => {
    const origin = request.get("origin");
    if (!isChromeExtensionOrigin(origin)) return response.status(403).end();
    setExtensionCors(response, origin, "POST, OPTIONS");
    response.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    response.status(204).end();
  });

  app.options("/api/now-playing/extension/health", (request, response) => {
    const origin = request.get("origin");
    if (!isChromeExtensionOrigin(origin)) return response.status(403).end();
    setExtensionCors(response, origin, "GET, OPTIONS");
    response.set("Access-Control-Allow-Headers", "Authorization");
    response.status(204).end();
  });

  app.options("/api/now-playing/errors", (request, response) => {
    const origin = request.get("origin");
    if (!isChromeExtensionOrigin(origin)) return response.status(403).end();
    setExtensionCors(response, origin, "POST, OPTIONS");
    response.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    response.status(204).end();
  });

  app.post(
    "/api/now-playing/errors",
    express.json({ limit: "16kb" }),
    requireEventOrigin,
    async (request, response) => {
      await initialize();
      const origin = request.get("origin");
      if (
        isChromeExtensionOrigin(origin) &&
        !isAuthorized(request.get("authorization"), token)
      ) {
        return response.status(401).json({ error: "El token de la extensión no es válido." });
      }

      const reports = normalizeErrorReports(request.body);
      const results = [];
      for (const report of reports) {
        results.push(await recordError(report));
      }
      response.set("Cache-Control", "no-store");
      response.status(202).json({
        accepted: reports.length,
        persisted: results.every((result) => result.persisted),
      });
    },
  );

  app.post(
    "/api/now-playing/events",
    express.json({ limit: "16kb" }),
    requireEventOrigin,
    async (request, response) => {
      await initialize();
      if (!isAuthorized(request.get("authorization"), token)) {
        lastError = "Se rechazó un evento sin el token local válido.";
        await recordError({
          source: "server",
          code: "EXTENSION_AUTH_REJECTED",
          message: "Se rechazó un evento de reproducción sin token válido.",
        });
        sendToClients("diagnostics", getDiagnostics());
        return response.status(401).json({ error: "El token de la extensión no es válido." });
      }

      const nextPlayback = normalizePlaybackEvent(request.body);
      playback = {
        ...nextPlayback,
        updatedAt: Date.now(),
      };
      sourceLastSeenAt = Date.now();
      lastError = null;
      response.set("Cache-Control", "no-store");
      response.json({ accepted: true, receivedAt: playback.updatedAt });
      sendToClients("state", getState());
      sendToClients("diagnostics", getDiagnostics());
    },
  );

  function isAuthorized(value, expectedToken) {
    const match = typeof value === "string" && value.match(/^Bearer ([a-f0-9]{64})$/);
    if (!match) return false;
    const actual = Buffer.from(match[1], "hex");
    const expected = Buffer.from(expectedToken, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  return {
    attach(server) {
      webSocketServer = new WebSocketServer({
        noServer: true,
        maxPayload: 1024,
        perMessageDeflate: false,
      });

      server.on("upgrade", (request, socket, head) => {
        let pathname;
        try {
          pathname = new URL(request.url, `http://${request.headers.host}`).pathname;
        } catch {
          socket.destroy();
          return;
        }
        if (pathname !== "/api/now-playing/ws") {
          socket.destroy();
          return;
        }
        if (!isTrustedLoopbackOrigin(request.headers.origin, port)) {
          socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }

        webSocketServer.handleUpgrade(request, socket, head, (client) => {
          webSocketServer.emit("connection", client, request);
        });
      });

      webSocketServer.on("connection", (client) => {
        initialize()
          .then(() => client.send(JSON.stringify({ type: "snapshot", data: currentSnapshot() })))
          .catch((error) => {
            lastError = "No se pudo cargar la configuración local.";
            void recordError({ source: "server", code: "WEBSOCKET_SNAPSHOT_FAILED", message: error.message });
            client.close(1011, "Error al cargar la configuración");
          });
        client.on("error", (error) => {
          void recordError({ source: "server", code: "WEBSOCKET_CLIENT_ERROR", message: error.message });
        });
      });

      const heartbeat = setInterval(() => {
        const connected = getState().sourceConnected;
        if (connected !== previousSourceConnected) {
          previousSourceConnected = connected;
          sendToClients("diagnostics", getDiagnostics());
          sendToClients("state", getState());
        }
      }, 5000);
      heartbeat.unref();
    },
    recordError,
  };
}

module.exports = {
  registerNowPlayingRoutes,
};
