const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "youtube.js"), "utf8");
const videoIds = [
  "6JEdJWwcIyk",
  "SJcgOWsDwi4",
  "LbO4pg_LHUI",
  "ERo-sPa1a5g",
  "S_jBXqUzm8U",
  "ktENKp1tDO8",
  "KRVFPPYcJUc",
  "v1TaIfKctPo",
];
const titles = videoIds.map((_, index) => `Playlist title ${index}`);

function captureUpdate(currentIndex, {
  readyState = 4,
  playbackRate = 1,
  playlistId = "PLlAxrzb0ISxEZhLSKJSMmPzGVRxXx2i9z",
  renderedVideoIds = videoIds,
  channelName = "Test channel",
} = {}) {
  const currentVideoId = videoIds[currentIndex];
  const location = {
    href: `https://www.youtube.com/watch?v=${currentVideoId}&list=${playlistId}&index=${currentIndex + 1}`,
    origin: "https://www.youtube.com",
  };
  const elements = renderedVideoIds.map((videoId, index) => {
    const title = titles[videoIds.indexOf(videoId)] || `Playlist title ${index}`;
    const link = {
      href: `https://www.youtube.com/watch?v=${videoId}`,
      getAttribute: () => title,
    };
    return {
      querySelector(selector) {
        if (selector.startsWith("a#")) return link;
        if (selector === "#video-title") return { textContent: title };
        if (selector === "img") return { currentSrc: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` };
        return null;
      },
      hasAttribute: () => false,
      getAttribute: () => null,
      classList: { contains: () => false },
    };
  });
  const renderer = {
    querySelectorAll: () => elements,
    querySelector: () => ({ textContent: "Test playlist" }),
  };
  const video = {
    paused: false,
    ended: false,
    readyState,
    playbackRate,
    currentTime: 12,
    duration: 200,
    addEventListener() {},
    removeEventListener() {},
  };
  const messages = [];
  const document = {
    title: "Stale page title - YouTube",
    querySelector(selector) {
      if (selector === "ytd-playlist-panel-renderer") return renderer;
      if (selector === "video.html5-main-video" || selector === "video") return video;
      if (selector.includes("og:title")) return { getAttribute: () => "Stale page title" };
      if (selector.includes("og:image")) return { getAttribute: () => "https://i.ytimg.com/vi/6JEdJWwcIyk/hqdefault.jpg" };
      if (selector.includes('meta[name="author"]')) return { getAttribute: () => "Test channel" };
      if (selector.startsWith("h1")) return { textContent: "Stale page title" };
      if (selector.includes("#channel-name")) return { textContent: channelName };
      return null;
    },
    querySelectorAll(selector) {
      return selector === "ytd-playlist-panel-renderer" ? [renderer] : [];
    },
    addEventListener() {},
  };
  const window = { setInterval: () => 1, clearInterval() {}, addEventListener() {} };
  const chrome = {
    runtime: {
      sendMessage(message) {
        messages.push(message);
        return Promise.resolve({});
      },
    },
  };

  vm.runInNewContext(source, { URL, location, document, window, chrome, console, Date, Number, Math, Array, String, Boolean, Error });
  return messages[0].data;
}

test("uses current playlist metadata and centers five items around the active video", () => {
  const state = captureUpdate(5);

  assert.equal(state.title, titles[5]);
  assert.equal(state.thumbnail, `https://i.ytimg.com/vi/${videoIds[5]}/hqdefault.jpg`);
  assert.deepEqual(state.playlist.items.map((item) => item.videoId), videoIds.slice(3, 8));
  assert.equal(state.playlist.items.length, 5);
  assert.equal(state.playlist.currentIndex, 2);
});

test("removes repeated channel names from the source metadata", () => {
  const state = captureUpdate(0, { channelName: "Genius Genius" });

  assert.equal(state.artist, "Genius");
});

test("fills the five-item window with following videos at the start of a playlist", () => {
  const state = captureUpdate(0);

  assert.deepEqual(state.playlist.items.map((item) => item.videoId), videoIds.slice(0, 5));
  assert.equal(state.playlist.currentIndex, 0);
});

test("fills the five-item window with previous videos at the end of a playlist", () => {
  const state = captureUpdate(7);

  assert.deepEqual(state.playlist.items.map((item) => item.videoId), videoIds.slice(3, 8));
  assert.equal(state.playlist.currentIndex, 4);
});

test("reports buffering and the source playback rate to keep the overlay in sync", () => {
  const state = captureUpdate(2, { readyState: 2, playbackRate: 0.75 });

  assert.equal(state.status, "buffering");
  assert.equal(state.playbackRate, 0.75);
});

test("does not pair a new playlist URL with stale items from the previous playlist", () => {
  const state = captureUpdate(5, {
    playlistId: "PLnewPlaylist",
    renderedVideoIds: videoIds.slice(0, 5),
  });

  assert.equal(state.playlist, null);
});
