const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "background.js"), "utf8");

function createHarness(fetch) {
  const localData = {};
  const sessionData = {};
  let onMessage;
  let now = 1000000;
  class TestDate extends Date {
    static now() {
      return now;
    }
  }
  const storageArea = (data) => ({
    async get(defaults) {
      return { ...defaults, ...data };
    },
    async set(values) {
      Object.assign(data, values);
    },
  });
  const chrome = {
    storage: {
      local: storageArea(localData),
      session: storageArea(sessionData),
    },
    runtime: {
      onMessage: {
        addListener(listener) {
          onMessage = listener;
        },
      },
    },
  };
  vm.runInNewContext(source, {
    chrome,
    fetch,
    Date: TestDate,
    Error,
    AbortSignal,
    console,
    Math,
    Map,
    Number,
    Object,
    Promise,
    Set,
    String,
  });

  return {
    localData,
    setNow(value) {
      now = value;
    },
    dispatch(message) {
      return new Promise((resolve) => {
        onMessage(message, { tab: { id: 7 } }, resolve);
      });
    },
  };
}

test("waits one minute before retrying a missing token, then resumes delivery", async () => {
  let tokenAvailable = false;
  let tokenRequests = 0;
  let eventRequests = 0;
  let sentPayload;
  const token = "a".repeat(64);
  const harness = createHarness(async (url, options = {}) => {
    if (url.endsWith("/extension-token")) {
      tokenRequests += 1;
      if (!tokenAvailable) throw new Error("server offline");
      return { ok: true, status: 200, json: async () => ({ token }) };
    }
    if (url.endsWith("/events")) {
      eventRequests += 1;
      sentPayload = JSON.parse(options.body);
      return { ok: true, status: 200, json: async () => ({ receivedAt: 123 }) };
    }
    if (url.endsWith("/errors")) {
      return { ok: true, status: 202, json: async () => ({ accepted: 1 }) };
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  const message = {
    type: "CONTENT_UPDATE",
    data: { status: "buffering", title: "Test", currentTime: 0, playbackRate: 0.75 },
  };

  await harness.dispatch(message);
  await harness.dispatch(message);
  assert.equal(tokenRequests, 1);
  assert.equal(eventRequests, 0);
  assert.equal(harness.localData.pendingErrors.length, 1);

  tokenAvailable = true;
  harness.setNow(1060001);
  await harness.dispatch(message);

  assert.equal(tokenRequests, 2);
  assert.equal(eventRequests, 1);
  assert.equal(sentPayload.data.status, "buffering");
  assert.equal(sentPayload.data.playbackRate, 0.75);
  assert.equal(harness.localData.pendingErrors.length, 0);
});
