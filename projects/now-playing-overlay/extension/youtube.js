(() => {
  const SEND_INTERVAL_MS = 10000;
  const TIME_UPDATE_THROTTLE_MS = 5000;
  const REBIND_INTERVAL_MS = 1000;
  const VIDEO_EVENTS = ["play", "playing", "waiting", "pause", "ended", "loadedmetadata", "durationchange", "emptied", "ratechange"];

  let video = null;
  let isBuffering = false;
  let lastUrl = location.href;
  let lastReportedKey = "";
  let lastReportedAt = 0;
  let lastTimeUpdateAt = 0;
  let extensionContextInvalidated = false;
  let lastTransportWarningAt = 0;
  let syncInterval;
  let heartbeatInterval;

  function handleMessageError(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("Extension context invalidated")) {
      extensionContextInvalidated = true;
      window.clearInterval(syncInterval);
      window.clearInterval(heartbeatInterval);
      return;
    }
    const now = Date.now();
    if (now - lastTransportWarningAt >= 60000) {
      lastTransportWarningAt = now;
      console.warn("Now Playing: no se pudo contactar al service worker; se reintentará.");
    }
  }

  function readMeta(selector) {
    return document.querySelector(selector)?.getAttribute("content")?.trim() || "";
  }

  function getTitle() {
    const pageTitle = readMeta('meta[property="og:title"]');
    const visibleTitle = document.querySelector(
      "h1.ytd-watch-metadata yt-formatted-string, h1.title yt-formatted-string, h1"
    )?.textContent?.trim();
    const title = pageTitle || visibleTitle || document.title;
    return title.replace(/\s+-\s+YouTube$/, "").trim().slice(0, 500);
  }

  function getChannel() {
    const visibleChannel = document.querySelector(
      "#owner #channel-name a, ytd-channel-name a, #upload-info #channel-name"
    )?.textContent?.trim();
    const normalized = (visibleChannel || readMeta('meta[name="author"]') || "Canal no disponible")
      .trim()
      .replace(/\s+/g, " ");
    const words = normalized.split(" ");
    const midpoint = words.length / 2;
    if (Number.isInteger(midpoint)) {
      const firstHalf = words.slice(0, midpoint).join(" ");
      const secondHalf = words.slice(midpoint).join(" ");
      if (firstHalf.toLowerCase() === secondHalf.toLowerCase()) return firstHalf.slice(0, 200);
    }
    return normalized.slice(0, 200);
  }

  function getThumbnail() {
    const thumbnail = readMeta('meta[property="og:image"]');
    try {
      const url = new URL(thumbnail);
      return url.protocol === "https:" && ["i.ytimg.com", "img.youtube.com"].includes(url.hostname)
        ? url.toString()
        : null;
    } catch {
      return null;
    }
  }

  function getVideoUrl() {
    const url = new URL(location.href);
    if (url.hostname === "youtu.be") {
      return `https://youtu.be${url.pathname}`;
    }
    const videoId = url.searchParams.get("v");
    if (videoId) return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    if (url.pathname.startsWith("/shorts/") || url.pathname.startsWith("/live/")) {
      return `https://www.youtube.com${url.pathname}`;
    }
    return null;
  }

  function getVideoId(url = new URL(location.href)) {
    const pathVideoId = url.pathname.match(/^\/(?:shorts|live)\/([^/]+)/)?.[1];
    const videoId = url.hostname === "youtu.be"
      ? url.pathname.slice(1)
      : url.searchParams.get("v") || pathVideoId;
    return videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId) ? videoId : null;
  }

  function getPlaylist() {
    const pageUrl = new URL(location.href);
    const id = pageUrl.searchParams.get("list");
    if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;

    const currentVideoId = getVideoId(pageUrl);
    const renderers = Array.from(document.querySelectorAll("ytd-playlist-panel-renderer"));
    const candidates = renderers.map((renderer) => {
      const renderedItems = Array.from(renderer.querySelectorAll("ytd-playlist-panel-video-renderer"))
        .map((element) => {
          const link = element.querySelector("a#wc-endpoint, a#video-title, a#thumbnail");
          if (!link?.href) return null;
          let itemUrl;
          try {
            itemUrl = new URL(link.href, location.origin);
          } catch {
            return null;
          }
          const videoId = getVideoId(itemUrl);
          const title = element.querySelector("#video-title")?.textContent?.trim()
            || link.getAttribute("title")?.trim()
            || "";
          if (!videoId || !title) return null;
          const thumbnail = element.querySelector("img")?.currentSrc
            || element.querySelector("img")?.src
            || "";
          let safeThumbnail = null;
          try {
            const thumbnailUrl = new URL(thumbnail);
            if (thumbnailUrl.protocol === "https:" && ["i.ytimg.com", "img.youtube.com"].includes(thumbnailUrl.hostname)) {
              safeThumbnail = thumbnailUrl.toString();
            }
          } catch {
            safeThumbnail = null;
          }
          return {
            element,
            item: { videoId, title: title.slice(0, 300), thumbnail: safeThumbnail },
          };
        })
        .filter(Boolean);
      return { renderer, renderedItems };
    });
    const candidate = currentVideoId
      ? candidates.find(({ renderedItems }) => renderedItems.some(({ item }) => item.videoId === currentVideoId))
      : candidates[0];
    if (currentVideoId && !candidate) return null;
    const renderer = candidate?.renderer;
    const renderedItems = candidate?.renderedItems || [];
    const items = renderedItems.map(({ item }) => item);
    const selectedIndex = renderedItems.findIndex(({ element }) =>
      element.hasAttribute("selected") ||
      element.hasAttribute("active") ||
      element.getAttribute("aria-selected") === "true" ||
      element.classList.contains("selected") ||
      Boolean(element.querySelector('[aria-current="true"], [aria-selected="true"]'))
    );
    const selectedMatchesCurrent = selectedIndex >= 0 &&
      (!currentVideoId || items[selectedIndex]?.videoId === currentVideoId);
    const firstMatchingIndex = items.findIndex((item) => item.videoId === currentVideoId);
    const matchingIndex = selectedMatchesCurrent ? selectedIndex : firstMatchingIndex;
    const requestedIndex = Number(pageUrl.searchParams.get("index")) - 1;
    const currentIndex = matchingIndex >= 0
      ? matchingIndex
      : selectedIndex >= 0
        ? selectedIndex
        : Number.isInteger(requestedIndex) && requestedIndex >= 0 && requestedIndex < items.length
          ? requestedIndex
          : null;
    const startIndex = currentIndex === null
      ? 0
      : Math.max(0, Math.min(currentIndex - 2, items.length - 5));
    const visibleItems = items.slice(startIndex, startIndex + 5);
    const title = renderer?.querySelector("#title, #playlist-title, h2")?.textContent?.trim()
      || "Lista actual";

    return {
      id,
      title: title.slice(0, 200),
      currentIndex: currentIndex === null ? null : currentIndex - startIndex,
      items: visibleItems,
    };
  }

  function getStatus() {
    if (!video || !getVideoUrl()) return "idle";
    if (video.ended) return "ended";
    if (video.paused) return "paused";
    return isBuffering ? "buffering" : "playing";
  }

  function sendUpdate(force = false) {
    if (extensionContextInvalidated) return;
    const status = getStatus();
    const url = getVideoUrl();
    const playlist = status === "idle" ? null : getPlaylist();
    const currentVideoId = getVideoId();
    const currentPlaylistItem = playlist?.items.find((item) => item.videoId === currentVideoId);
    const data = {
      platform: "youtube",
      status,
      title: status === "idle" ? "" : currentPlaylistItem?.title || getTitle(),
      artist: status === "idle" ? "" : getChannel(),
      thumbnail: status === "idle" ? null : currentPlaylistItem?.thumbnail || getThumbnail(),
      url: status === "idle" ? null : url,
      currentTime: video && Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0,
      duration: video && Number.isFinite(video.duration) ? Math.max(0, video.duration) : null,
      playbackRate: video && Number.isFinite(video.playbackRate)
        ? Math.max(0.25, Math.min(2, video.playbackRate))
        : 1,
      playlist,
    };
    const key = JSON.stringify([
      data.status,
      data.url,
      data.title,
      data.artist,
      data.thumbnail,
      data.duration,
      data.playbackRate,
      data.playlist && [
        data.playlist.id,
        data.playlist.title,
        data.playlist.currentIndex,
        data.playlist.items.map((item) => [item.videoId, item.title, item.thumbnail]),
      ],
    ]);
    const now = Date.now();
    if (!force && key === lastReportedKey && now - lastReportedAt < SEND_INTERVAL_MS) return;
    lastReportedKey = key;
    lastReportedAt = now;

    try {
      chrome.runtime.sendMessage({ type: "CONTENT_UPDATE", data }).catch(handleMessageError);
    } catch (error) {
      handleMessageError(error);
    }
  }

  function onVideoEvent(event) {
    if (event.type === "waiting" || event.type === "emptied" || event.type === "play") {
      isBuffering = true;
    } else if (event.type === "playing" || event.type === "pause" || event.type === "ended") {
      isBuffering = false;
    }
    if (event.type === "timeupdate") {
      const now = Date.now();
      if (now - lastTimeUpdateAt < TIME_UPDATE_THROTTLE_MS) return;
      lastTimeUpdateAt = now;
    }
    sendUpdate(true);
  }

  function bindVideo(nextVideo) {
    if (video === nextVideo) return;
    if (video) {
      for (const eventName of VIDEO_EVENTS) video.removeEventListener(eventName, onVideoEvent);
      video.removeEventListener("timeupdate", onVideoEvent);
    }
    video = nextVideo;
    isBuffering = Boolean(video && !video.paused && video.readyState < 3);
    if (video) {
      for (const eventName of VIDEO_EVENTS) video.addEventListener(eventName, onVideoEvent);
      video.addEventListener("timeupdate", onVideoEvent);
    }
  }

  function syncVideo() {
    const urlChanged = location.href !== lastUrl;
    const previousVideo = video;
    if (urlChanged) {
      lastUrl = location.href;
      lastReportedKey = "";
    }
    bindVideo(document.querySelector("video.html5-main-video") || document.querySelector("video"));
    if (urlChanged && video && !video.paused && video.readyState < 3) isBuffering = true;
    sendUpdate(urlChanged || video !== previousVideo);
  }

  function onNavigation() {
    syncVideo();
  }

  document.addEventListener("yt-navigate-finish", onNavigation);
  document.addEventListener("yt-page-data-updated", onNavigation);
  window.addEventListener("popstate", onNavigation);
  window.addEventListener("pagehide", () => {
    const previousVideo = video;
    video = null;
    sendUpdate(true);
    video = previousVideo;
  }, { once: true });

  syncInterval = window.setInterval(syncVideo, REBIND_INTERVAL_MS);
  heartbeatInterval = window.setInterval(() => sendUpdate(true), SEND_INTERVAL_MS);
  syncVideo();
})();