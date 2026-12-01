import { createOverlayCard } from "./overlay-card.js";
import { reportClientError } from "./error-reporter.js";

const root = document.querySelector("#overlay-root");
const card = createOverlayCard(root, {
  videoPreview: true,
  playlistPreview: true,
  onPlayerError: (message, code) => {
    const errorCode = Number.isInteger(code)
      ? `YOUTUBE_PLAYER_${code}`
      : message.includes("automática") ? "AUTOPLAY_BLOCKED" : "PLAYER_FALLBACK";
    reportClientError("overlay", errorCode, message);
  },
});
const emptyState = {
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
const defaultSettings = {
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
let reconnectDelay = 1000;
let socket;
let currentState = emptyState;
let currentSettings = defaultSettings;

function updateCard() {
  card.update(currentState, currentSettings);
}

function connect() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${protocol}//${window.location.host}/api/now-playing/ws`);
  socket.addEventListener("open", () => {
    reconnectDelay = 1000;
    document.documentElement.dataset.connection = "connected";
  });
  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (error) {
      reportClientError("overlay", "INVALID_SERVER_MESSAGE", error.message);
      return;
    }
    if (message.type === "snapshot") {
      currentState = message.data.state || emptyState;
      currentSettings = message.data.settings || defaultSettings;
      updateCard();
      return;
    }
    if (message.type === "state") {
      currentState = message.data;
      updateCard();
    }
    if (message.type === "settings") {
      currentSettings = message.data;
      updateCard();
    }
  });
  socket.addEventListener("close", () => {
    document.documentElement.dataset.connection = "disconnected";
    reportClientError("overlay", "WEBSOCKET_DISCONNECTED", "El overlay perdió conexión y está reintentando.");
    currentState = { ...currentState, sourceConnected: false };
    updateCard();
    window.setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  });
  socket.addEventListener("error", () => socket.close());
}

connect();
window.setInterval(() => card.tick(), 1000);
