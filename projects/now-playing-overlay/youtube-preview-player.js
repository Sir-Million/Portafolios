let playerApiPromise;

function loadPlayerApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (playerApiPromise) return playerApiPromise;

  playerApiPromise = new Promise((resolve, reject) => {
    const previousCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof previousCallback === "function") previousCallback();
      if (window.YT && window.YT.Player) resolve(window.YT);
      else reject(new Error("La API del reproductor no está disponible."));
    };

    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    script.onerror = () => reject(new Error("No se pudo cargar el reproductor."));
    document.head.append(script);
    window.setTimeout(() => reject(new Error("El reproductor tardó demasiado en cargar.")), 10000);
  });
  return playerApiPromise;
}

export function getYouTubeVideoId(value) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"].includes(url.hostname)) return null;
  const pathVideoId = url.pathname.match(/^\/(?:shorts|live)\/([^/]+)/)?.[1];
  const videoId = url.hostname === "youtu.be"
    ? url.pathname.slice(1)
    : url.searchParams.get("v") || pathVideoId;
  return videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId) ? videoId : null;
}

export class YouTubePreviewPlayer {
  constructor(host, container, {
    onError = () => {},
    controls = true,
    poster = null,
  } = {}) {
    this.host = host;
    this.container = container;
    this.onError = onError;
    this.controls = controls;
    this.poster = poster;
    this.player = null;
    this.ready = false;
    this.desired = null;
    this.videoId = "";
    this.isPlaying = false;
    this.playbackConfirmed = false;
    this.loading = false;
    this.failedVideoId = "";
    this.playbackTimer = null;
    this.posterCandidate = "";
    this.fallbackPosterUrl = "";
    this.posterUrl = "";
    this.appliedPlaybackRate = null;

    if (this.poster) {
      this.poster.addEventListener("error", () => {
        if (this.poster.src !== this.posterUrl) return;
        if (this.posterUrl !== this.fallbackPosterUrl && this.fallbackPosterUrl) {
          this.posterUrl = this.fallbackPosterUrl;
          this.poster.src = this.fallbackPosterUrl;
          return;
        }
        this.poster.hidden = true;
      });
    }
  }

  update(state) {
    const videoId = state && state.sourceConnected && ["playing", "buffering", "paused", "ended"].includes(state.status)
      ? getYouTubeVideoId(state.url)
      : null;
    if (!videoId) {
      this.desired = null;
      this.container.hidden = true;
      this.clearPlaybackTimer();
      if (this.player && this.ready) this.player.stopVideo();
      this.videoId = "";
      this.isPlaying = false;
      this.playbackConfirmed = false;
      this.failedVideoId = "";
      this.hideFallback();
      return false;
    }

    const videoChanged = !this.desired || this.desired.videoId !== videoId;
    if (videoChanged) {
      this.failedVideoId = "";
      this.hideFallback();
    }
    this.container.hidden = false;
    this.posterCandidate = typeof state.thumbnail === "string" ? state.thumbnail : "";
    this.fallbackPosterUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    this.desired = {
      videoId,
      playing: state.status === "playing",
      startSeconds: Math.max(0, Math.floor(Number(state.currentTime) || 0)),
      playbackRate: Math.max(0.25, Math.min(2, Number(state.playbackRate) || 1)),
    };

    if (this.failedVideoId === videoId) return true;
    if (!this.player) {
      if (!this.loading) this.initialize();
      return true;
    }
    if (!this.ready) return true;

    if (videoId !== this.videoId) {
      this.videoId = videoId;
      this.loadDesiredVideo();
    } else {
      this.syncPlaybackRate();
      if (this.desired.playing && !this.isPlaying) {
        this.player.mute();
        this.player.playVideo();
        this.isPlaying = true;
        this.watchForPlayback(videoId);
      } else if (!this.desired.playing && this.isPlaying) {
        this.clearPlaybackTimer();
        this.player.pauseVideo();
        this.isPlaying = false;
        this.playbackConfirmed = false;
      }
    }
    return true;
  }

  sync(state) {
    if (!this.player || !this.ready || !this.desired || !state?.sourceConnected) return;
    if (!["playing", "buffering", "paused", "ended"].includes(state.status)) return;
    if (state.status === "ended") return;
    if (
      this.desired.playing &&
      this.player.getPlayerState() !== window.YT.PlayerState.PLAYING
    ) return;

    const rate = this.desired.playbackRate;
    const elapsed = state.status === "playing" && Number.isFinite(state.updatedAt)
      ? Math.max(0, Date.now() - state.updatedAt) / 1000
      : 0;
    const expectedTime = Math.max(0, state.currentTime + elapsed * rate);
    const playerTime = this.player.getCurrentTime();
    if (Number.isFinite(playerTime) && Math.abs(playerTime - expectedTime) > 2) {
      this.player.seekTo(expectedTime, true);
    }
  }

  syncPlaybackRate() {
    if (!this.player || !this.ready || !this.desired || this.appliedPlaybackRate === this.desired.playbackRate) return;
    this.player.setPlaybackRate(this.desired.playbackRate);
    this.appliedPlaybackRate = this.desired.playbackRate;
  }

  initialize() {
    this.loading = true;
    loadPlayerApi()
      .then((youtube) => {
        if (!this.desired) {
          this.loading = false;
          return;
        }
        const initialVideo = this.desired;
        this.videoId = initialVideo.videoId;
        this.player = new youtube.Player(this.host, {
          width: "100%",
          height: "100%",
          videoId: initialVideo.videoId,
          playerVars: {
            autoplay: 0,
            controls: this.controls ? 1 : 0,
            enablejsapi: 1,
            playsinline: 1,
            rel: 0,
            start: initialVideo.startSeconds,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => {
              this.loading = false;
              this.player = event.target;
              this.ready = true;
              this.syncPlaybackRate();
              const iframe = this.player.getIframe();
              iframe.title = "Vista previa del vídeo";
              iframe.allow = "autoplay; encrypted-media; picture-in-picture";
              iframe.referrerPolicy = "strict-origin-when-cross-origin";
              this.player.mute();
              if (!this.desired) {
                this.player.stopVideo();
                return;
              }
              if (this.desired.videoId !== this.videoId) {
                this.videoId = this.desired.videoId;
                this.loadDesiredVideo();
              } else if (this.desired.playing) {
                this.player.playVideo();
                this.isPlaying = true;
                this.watchForPlayback(this.videoId);
              }
            },
            onStateChange: (event) => {
              if (event.data === youtube.PlayerState.PLAYING) {
                this.playbackConfirmed = true;
                this.clearPlaybackTimer();
                if (this.failedVideoId === this.videoId) {
                  this.failedVideoId = "";
                  this.hideFallback();
                }
              }
            },
            onAutoplayBlocked: () => {
              this.handlePlayerError(null, "El navegador bloqueó la reproducción automática.");
            },
            onError: (event) => this.handlePlayerError(event.data),
          },
        });
      })
      .catch((error) => {
        this.loading = false;
        this.handlePlayerError(null, error.message);
      });
  }

  loadDesiredVideo() {
    if (!this.player || !this.ready || !this.desired) return;
    const video = { videoId: this.desired.videoId, startSeconds: this.desired.startSeconds };
    this.appliedPlaybackRate = null;
    if (this.desired.playing) {
      this.player.mute();
      this.player.loadVideoById(video);
      this.syncPlaybackRate();
      this.isPlaying = true;
      this.watchForPlayback(video.videoId);
    } else {
      this.clearPlaybackTimer();
      this.player.cueVideoById(video);
      this.syncPlaybackRate();
      this.isPlaying = false;
      this.playbackConfirmed = false;
    }
  }

  watchForPlayback(videoId) {
    this.clearPlaybackTimer();
    this.playbackConfirmed = false;
    this.playbackTimer = window.setTimeout(() => {
      this.playbackTimer = null;
      if (!this.desired || this.desired.videoId !== videoId || !this.desired.playing || this.playbackConfirmed) return;
      if (this.player.getPlayerState() !== window.YT.PlayerState.PLAYING) {
        this.handlePlayerError(null, "El reproductor no inició el vídeo; se muestra la miniatura.");
      }
    }, 12000);
  }

  clearPlaybackTimer() {
    if (this.playbackTimer !== null) {
      window.clearTimeout(this.playbackTimer);
      this.playbackTimer = null;
    }
  }

  hideFallback() {
    this.host.hidden = false;
    if (this.poster) this.poster.hidden = true;
  }

  showFallback() {
    this.host.hidden = true;
    if (this.poster) {
      this.poster.hidden = false;
      const source = this.posterCandidate || this.fallbackPosterUrl;
      if (source && this.posterUrl !== source) {
        this.posterUrl = source;
        this.poster.src = source;
      }
    }
  }

  handlePlayerError(code, overrideMessage = null) {
    const failedVideoId = this.desired?.videoId || this.videoId;
    if (failedVideoId && this.failedVideoId === failedVideoId) return;
    this.failedVideoId = failedVideoId;
    this.isPlaying = false;
    this.showFallback();
    this.clearPlaybackTimer();
    const message = overrideMessage || (code === 2
      ? "El identificador del vídeo no es válido."
      : code === 5
        ? "Este navegador no puede reproducir el formato del vídeo."
        : code === 100
          ? "El vídeo no está disponible o es privado."
          : code === 101 || code === 150
            ? "El vídeo existe, pero el canal no permite reproducirlo incrustado."
            : code === 153
              ? "No se pudo verificar el origen del reproductor."
              : "No se pudo iniciar el reproductor.");
    this.onError(message, code, failedVideoId || null);
  }
}
