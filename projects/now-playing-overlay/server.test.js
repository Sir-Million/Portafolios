const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
const { registerNowPlayingRoutes } = require("./server");

test("persists deduplicated error reports with secrets redacted", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "now-playing-errors-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const service = registerNowPlayingRoutes(express(), { dataDirectory: directory, port: 3001 });
  const secret = "a".repeat(64);

  const first = await service.recordError({
    source: "extension",
    code: "TOKEN_LOOKUP_FAILED",
    message: `Bearer ${secret}`,
  });
  const duplicate = await service.recordError({
    source: "extension",
    code: "TOKEN_LOOKUP_FAILED",
    message: `Bearer ${secret}`,
  });
  const entries = JSON.parse(await fs.readFile(path.join(directory, "error-log.json"), "utf8"));

  assert.equal(first.persisted, true);
  assert.equal(duplicate.deduplicated, true);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].message, "Bearer [REDACTED]");
});

test("continues when the error log directory cannot be written", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "now-playing-errors-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const blocker = path.join(directory, "not-a-directory");
  await fs.writeFile(blocker, "block");
  const service = registerNowPlayingRoutes(express(), {
    dataDirectory: path.join(blocker, "logs"),
    port: 3001,
  });

  const result = await service.recordError({
    source: "panel",
    code: "TEST_STORAGE_FAILURE",
    message: "Disk unavailable",
  });

  assert.equal(result.persisted, false);
});

test("accepts authenticated extension error reports and stores them", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "now-playing-errors-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = express();
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  const service = registerNowPlayingRoutes(app, { dataDirectory: directory, port });
  const extensionOrigin = "chrome-extension://mkaebfpefenejokdhdkafjloaikmecfd";
  const tokenResponse = await fetch(`http://127.0.0.1:${port}/api/now-playing/extension-token`, {
    headers: { Origin: extensionOrigin },
  });
  const { token } = await tokenResponse.json();
  const response = await fetch(`http://127.0.0.1:${port}/api/now-playing/errors`, {
    method: "POST",
    headers: {
      Origin: extensionOrigin,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "ERROR_REPORT",
      errors: [{ source: "extension", code: "TEST_REPORT", message: "Synthetic failure" }],
    }),
  });
  const result = await response.json();

  assert.equal(response.status, 202);
  assert.equal(result.accepted, 1);
  assert.equal(result.persisted, true);
  const entries = JSON.parse(await fs.readFile(path.join(directory, "error-log.json"), "utf8"));
  assert.equal(entries[0].code, "TEST_REPORT");
});

test("saves a validated overlay alignment setting", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "now-playing-settings-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = express();
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  registerNowPlayingRoutes(app, { dataDirectory: directory, port });
  const response = await fetch(`http://127.0.0.1:${port}/api/now-playing/settings`, {
    method: "PUT",
    headers: {
      Origin: `http://localhost:${port}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ alignment: "left" }),
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.settings.alignment, "left");
  assert.equal(result.settings.cardWidth, 480);
  const saved = JSON.parse(await fs.readFile(path.join(directory, "settings.json"), "utf8"));
  assert.equal(saved.alignment, "left");
});

test("rejects unsupported overlay alignment values", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "now-playing-settings-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = express();
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  registerNowPlayingRoutes(app, { dataDirectory: directory, port });
  const response = await fetch(`http://127.0.0.1:${port}/api/now-playing/settings`, {
    method: "PUT",
    headers: {
      Origin: `http://localhost:${port}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ alignment: "top" }),
  });

  assert.equal(response.status, 400);
});

test("accepts buffering state and playback rate from the extension", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "now-playing-playback-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = express();
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  registerNowPlayingRoutes(app, { dataDirectory: directory, port });
  const extensionOrigin = "chrome-extension://mkaebfpefenejokdhdkafjloaikmecfd";
  const tokenResponse = await fetch(`http://127.0.0.1:${port}/api/now-playing/extension-token`, {
    headers: { Origin: extensionOrigin },
  });
  const { token } = await tokenResponse.json();
  const response = await fetch(`http://127.0.0.1:${port}/api/now-playing/events`, {
    method: "POST",
    headers: {
      Origin: extensionOrigin,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "NOW_PLAYING_UPDATE",
      data: {
        status: "buffering",
        currentTime: 12,
        duration: 100,
        playbackRate: 0.75,
        url: "https://www.youtube.com/watch?v=6JEdJWwcIyk",
      },
    }),
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.accepted, true);
  const stateResponse = await fetch(`http://127.0.0.1:${port}/api/now-playing/status`);
  const state = await stateResponse.json();
  assert.equal(state.state.status, "buffering");
  assert.equal(state.state.playbackRate, 0.75);
});
