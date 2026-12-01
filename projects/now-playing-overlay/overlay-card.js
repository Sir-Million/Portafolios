import { getYouTubeVideoId, YouTubePreviewPlayer } from "./youtube-preview-player.js";
import { getDisplayChannelName } from "./display-text.mjs";

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function formatTime(seconds) {
  const safeSeconds = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const remaining = safeSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`
    : `${minutes}:${String(remaining).padStart(2, "0")}`;
}

function colorWithOpacity(hex, opacity) {
  const red = Number.parseInt(hex.slice(1, 3), 16);
  const green = Number.parseInt(hex.slice(3, 5), 16);
  const blue = Number.parseInt(hex.slice(5, 7), 16);
  return `rgba(${red}, ${green}, ${blue}, ${Math.max(0, Math.min(100, opacity)) / 100})`;
}

export function createOverlayCard(container, {
  videoPreview = false,
  playlistPreview = false,
  onPlayerError,
} = {}) {
  const composition = createElement("div", "overlay-composition");
  const card = createElement("article", "overlay-card motion-fade");
  card.setAttribute("aria-label", "Now Playing");
  let videoPlayer = null;
  if (videoPreview) {
    const videoContainer = createElement("div", "overlay-video-container");
    const videoHost = createElement("div", "overlay-video-host");
    const poster = createElement("img", "overlay-video-poster");
    poster.alt = "Miniatura del vídeo";
    poster.hidden = true;
    videoContainer.append(videoHost, poster);
    card.append(videoContainer);
    videoPlayer = new YouTubePreviewPlayer(videoHost, videoContainer, {
      controls: false,
      poster,
      onError: onPlayerError,
    });
  }

  const cover = createElement("div", "overlay-cover");
  const image = createElement("img", "overlay-cover-image");
  image.alt = "";
  image.hidden = true;
  const placeholder = createElement("span", "overlay-cover-placeholder", "▶");
  placeholder.setAttribute("aria-hidden", "true");
  cover.append(image, placeholder);

  const content = createElement("div", "overlay-content");
  const topLine = createElement("div", "overlay-top-line");
  const status = createElement("span", "overlay-status-indicator");
  status.setAttribute("role", "img");
  for (let index = 0; index < 3; index += 1) {
    status.append(createElement("i", "overlay-status-bar"));
  }
  topLine.append(status);
  const title = createElement("strong", "overlay-title");
  const channel = createElement("span", "overlay-channel");
  const footer = createElement("div", "overlay-footer");
  const progressTrack = createElement("span", "overlay-progress-track");
  const progress = createElement("span", "overlay-progress");
  progressTrack.append(progress);
  const time = createElement("span", "overlay-time");
  footer.append(progressTrack, time);
  content.append(topLine, title, channel, footer);
  card.append(cover, content);
  composition.append(card);

  let playlistCard = null;
  let playlistList = null;
  if (playlistPreview) {
    playlistCard = createElement("article", "overlay-playlist-card motion-fade");
    playlistCard.setAttribute("aria-label", "Lista de reproducción");
    playlistCard.hidden = true;
    playlistList = createElement("ol", "overlay-playlist-items");
    playlistCard.append(playlistList);
    composition.append(playlistCard);
  }
  container.replaceChildren(composition);

  let currentThumbnail = "";
  let lastState = null;
  let lastSettings = null;
  let lastTrackKey = null;
  let lastPlaylistSignature = null;
  const animationEndHandlers = new WeakMap();

  function restartAnimation(target, className) {
    if (!target || lastSettings?.animation === "none") return;
    const previousHandler = animationEndHandlers.get(target);
    if (previousHandler) target.removeEventListener("animationend", previousHandler);
    target.classList.remove(className);
    void target.offsetWidth;
    target.classList.add(className);
    const handleAnimationEnd = (event) => {
      if (event.target !== target) return;
      target.classList.remove(className);
      target.removeEventListener("animationend", handleAnimationEnd);
      animationEndHandlers.delete(target);
    };
    animationEndHandlers.set(target, handleAnimationEnd);
    target.addEventListener("animationend", handleAnimationEnd);
  }

  image.addEventListener("load", () => {
    placeholder.hidden = true;
    image.hidden = false;
  });
  image.addEventListener("error", () => {
    image.hidden = true;
    placeholder.hidden = false;
  });

  function applySettings(target, settings) {
    target.classList.toggle("motion-none", settings.animation === "none");
    target.classList.toggle("motion-fade", settings.animation === "fade");
    target.classList.toggle("motion-slide", settings.animation === "slide");
    target.style.setProperty("--card-width", `${settings.cardWidth}px`);
    target.style.setProperty("--cover-size", `${settings.coverSize}px`);
    target.style.setProperty("--card-radius", `${settings.borderRadius}px`);
    target.style.setProperty("--card-background", colorWithOpacity(settings.backgroundColor, settings.backgroundOpacity));
    target.style.setProperty("--primary-text", settings.primaryTextColor);
    target.style.setProperty("--secondary-text", settings.secondaryTextColor);
    target.style.setProperty("--accent-color", settings.accentColor);
    target.style.setProperty("--progress-color", settings.progressColor);
    target.style.setProperty("--title-size", `${settings.titleSize}px`);
  }

  function setCardVisibility(target, visible, animation) {
    if (visible) target.hidden = false;
    target.setAttribute("aria-hidden", String(!visible));
    target.classList.toggle("is-visible", visible);
    if (!visible) {
      if (animation === "none") {
        target.hidden = true;
      } else {
        window.setTimeout(() => {
          if (!target.classList.contains("is-visible")) target.hidden = true;
        }, 240);
      }
    }
  }

  function tick() {
    if (!lastState || !lastSettings) return;
    if (videoPlayer) videoPlayer.sync(lastState);
    const active = lastState.sourceConnected && lastState.status === "playing";
    const currentTime = active && lastState.updatedAt
      ? lastState.currentTime + (Date.now() - lastState.updatedAt) / 1000 * (lastState.playbackRate || 1)
      : lastState.currentTime;
    if (lastState.duration > 0) {
      progress.style.width = `${Math.max(0, Math.min(100, currentTime / lastState.duration * 100))}%`;
      progressTrack.hidden = !lastSettings.showProgress;
    } else {
      progress.style.width = "0%";
      progressTrack.hidden = !lastSettings.showProgress || !lastState.duration;
    }
    time.textContent = `${formatTime(currentTime)} / ${formatTime(lastState.duration || 0)}`;
    time.hidden = !lastSettings.showTime;
  }

  function update(state, settings) {
    const previousState = lastState;
    lastState = state;
    lastSettings = settings;
    container.dataset.position = settings.alignment || "right";
    const statusText = {
      playing: "Reproduciendo",
      buffering: "Cargando vídeo",
      paused: "En pausa",
      ended: "Finalizado",
      idle: "Sin reproducción",
    }[state.status] || "Sin reproducción";
    const isAvailable = Boolean(state.sourceConnected);
    const hasPlayback = isAvailable && ["playing", "buffering", "paused", "ended"].includes(state.status);
    const hasVideoPreview = videoPlayer ? videoPlayer.update(hasPlayback ? state : null) : false;
    const currentVideoId = hasPlayback ? getYouTubeVideoId(state.url) : null;
    const playlist = playlistPreview && state.playlist && typeof state.playlist.id === "string"
      ? state.playlist
      : null;
    const trackKey = hasPlayback
      ? currentVideoId || `${state.title || ""}|${state.artist || ""}`
      : null;
    const trackChanged = lastTrackKey !== null && trackKey !== null && trackKey !== lastTrackKey;
    const startedPlaying = previousState && previousState.status !== "playing" &&
      state.status === "playing" && state.sourceConnected;
    const trackPlaylistItems = playlist && Array.isArray(playlist.items) ? playlist.items : [];
    const playlistSignature = playlist
      ? `${playlist.id}:${playlist.currentIndex}:${trackPlaylistItems.map((item) => item.videoId || item.title).join("|")}`
      : null;
    const playlistChanged = lastPlaylistSignature !== null &&
      playlistSignature !== null && playlistSignature !== lastPlaylistSignature;

    const shouldShow = isAvailable && (
      state.status === "playing" ||
      state.status === "buffering" ||
      (state.status === "paused" && settings.keepWhenPaused) ||
      (state.status === "ended" && !settings.hideWhenIdle) ||
      (state.status === "idle" && !settings.hideWhenIdle)
    );

    setCardVisibility(card, shouldShow, settings.animation);
    card.classList.toggle("has-video-preview", hasVideoPreview);
    card.dataset.playbackState = isAvailable ? state.status : "disconnected";
    if (startedPlaying) restartAnimation(card, "animate-playback-start");
    if (trackChanged) {
      restartAnimation(title, "animate-track-change");
      restartAnimation(cover, "animate-track-cover");
    }
    if (playlistCard) {
      const showPlaylist = Boolean(playlist && shouldShow);
      setCardVisibility(playlistCard, showPlaylist, settings.animation);
      playlistCard.dataset.playbackState = isAvailable ? state.status : "disconnected";
      if (playlistChanged) restartAnimation(playlistCard, "animate-playlist-refresh");
    }

    for (const target of playlistCard ? [card, playlistCard] : [card]) {
      applySettings(target, settings);
    }

    topLine.hidden = !settings.showStatus || hasVideoPreview;
    status.hidden = topLine.hidden;
    status.setAttribute("aria-label", isAvailable ? statusText : "Desconectado");
    title.textContent = hasPlayback ? (state.title || "Título no disponible") : "Esperando reproducción";
    channel.textContent = hasPlayback ? getDisplayChannelName(state.artist) : "Fuente no disponible";
    channel.hidden = !settings.showChannel;
    cover.hidden = !settings.showCover || hasVideoPreview;

    const thumbnail = hasPlayback && typeof state.thumbnail === "string" ? state.thumbnail : "";
    if (thumbnail !== currentThumbnail) {
      currentThumbnail = thumbnail;
      image.hidden = true;
      placeholder.hidden = false;
      if (thumbnail) {
        image.src = thumbnail;
        if (image.complete && image.naturalWidth > 0) {
          image.hidden = false;
          placeholder.hidden = true;
        }
      } else {
        image.removeAttribute("src");
      }
    }

    if (playlistList) {
      playlistList.replaceChildren();
      if (playlist) {
        const items = trackPlaylistItems;
        if (items.length === 0) {
          playlistList.append(createElement("li", "overlay-playlist-empty", "No hay elementos en cola"));
        } else {
          items.slice(0, 5).forEach((item, index) => {
            const listItem = createElement("li", "overlay-playlist-item");
            const marker = createElement("span", "overlay-playlist-marker");
            marker.setAttribute("aria-hidden", "true");
            const itemTitle = createElement("span", "overlay-playlist-item-title", item.title || "Vídeo");
            if (playlistChanged && settings.animation !== "none") {
              listItem.classList.add("animate-playlist-item");
              listItem.style.animationDelay = `${index * 55}ms`;
            }
            if (item.videoId === currentVideoId || index === playlist.currentIndex) {
              listItem.classList.add("is-current");
              listItem.setAttribute("aria-current", "true");
            }
            listItem.append(marker, itemTitle);
            playlistList.append(listItem);
          });
        }
      }
    }
    lastTrackKey = trackKey;
    lastPlaylistSignature = playlistSignature;
    tick();
  }

  return { update, tick };
}

export { formatTime };
