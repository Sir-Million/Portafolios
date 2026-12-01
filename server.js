const express = require("express");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const path = require("node:path");
const { registerNowPlayingRoutes } = require("./projects/now-playing-overlay/server");

const app = express();
const port = process.env.PORT || 3001;
const host = process.env.HOST || "127.0.0.1";
const publicDirectory = path.join(__dirname, "public");
const projectsDirectory = path.join(__dirname, "projects");
const editorDataDirectory = path.join(__dirname, "data", "video-editor");
const editorMediaDirectory = path.join(editorDataDirectory, "media");
const editorProjectPath = path.join(editorDataDirectory, "project.json");
const isDevelopment = process.env.NODE_ENV !== "production";

const defaultEditorProject = {
  schemaVersion: 1,
  name: "Proyecto sin título",
  settings: { width: 1920, height: 1080, fps: 30 },
  assets: [],
  tracks: [
    { id: "track-1", type: "generic", name: "Pista 1", clips: [] },
    { id: "track-2", type: "generic", name: "Pista 2", clips: [] },
  ],
};

if (isDevelopment) {
  app.get("/__dev/events", (request, response) => {
    response.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.flushHeaders();
    response.write("event: ready\ndata: ready\n\n");

    const heartbeat = setInterval(() => response.write(": keep-alive\n\n"), 20000);
    request.on("close", () => {
      clearInterval(heartbeat);
    });
  });

  app.get("/__dev/live.js", (_request, response) => {
    response.type("application/javascript").send(`
      (() => {
        if (!("EventSource" in window)) return;
        let disconnected = false;
        let reloading = false;
        const events = new EventSource("/__dev/events");
        events.addEventListener("ready", () => {
          if (disconnected && !reloading) {
            reloading = true;
            window.location.reload();
          }
        });
        events.addEventListener("error", () => { disconnected = true; });
      })();
    `);
  });

  // Inject the reload client into every HTML page, including future project folders.
  app.use((request, response, next) => {
    if (request.method !== "GET") return next();
    const originalWrite = response.write;
    const originalEnd = response.end;
    const chunks = [];
    const isHtml = () => String(response.getHeader("Content-Type") || "").includes("text/html");
    const toBuffer = (chunk, encoding) => Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8");

    response.write = function (chunk, encoding, callback) {
      if (!isHtml()) return originalWrite.call(this, chunk, encoding, callback);
      if (chunk !== undefined && chunk !== null) chunks.push(toBuffer(chunk, encoding));
      if (typeof encoding === "function") encoding();
      else if (typeof callback === "function") callback();
      return true;
    };

    response.end = function (chunk, encoding, callback) {
      if (!isHtml()) return originalEnd.call(this, chunk, encoding, callback);
      if (chunk !== undefined && chunk !== null) chunks.push(toBuffer(chunk, encoding));
      const html = Buffer.concat(chunks).toString("utf8");
      const withLiveReload = html.replace(/<\/body\s*>/i, '<script src="/__dev/live.js"></script></body>');
      response.removeHeader("Content-Length");
      response.removeHeader("ETag");
      const done = typeof encoding === "function" ? encoding : callback;
      return originalEnd.call(this, withLiveReload, done);
    };

    next();
  });
}

function titleFromSlug(slug) {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toLocaleUpperCase("es") + word.slice(1))
    .join(" ");
}

async function getProjects() {
  const entries = await fs.readdir(projectsDirectory, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory());

  const projects = await Promise.all(
    folders.map(async (folder) => {
      const slug = folder.name;
      const metadataPath = path.join(projectsDirectory, slug, "project.json");
      let metadata = {};

      try {
        const rawMetadata = await fs.readFile(metadataPath, "utf8");
        metadata = JSON.parse(rawMetadata.replace(/^\uFEFF/, ""));
      } catch (error) {
        if (error.code !== "ENOENT") {
          console.warn(`No se pudo leer ${metadataPath}:`, error.message);
        }
      }

      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) metadata = {};
      if (metadata.visible === false) return null;

      return {
        slug,
        title: typeof metadata.title === "string" && metadata.title.trim()
          ? metadata.title.trim()
          : titleFromSlug(slug),
        description: typeof metadata.description === "string" && metadata.description.trim()
          ? metadata.description.trim()
          : "Un proyecto en construcción. Pronto habrá más información.",
        category: typeof metadata.category === "string" && metadata.category.trim()
          ? metadata.category.trim()
          : "Proyecto web",
        status: typeof metadata.status === "string" && metadata.status.trim()
          ? metadata.status.trim()
          : "En desarrollo",
        important: metadata.important === true,
        isLanding: metadata.isLanding === true,
        tags: Array.isArray(metadata.tags)
          ? metadata.tags.filter((tag) => typeof tag === "string").slice(0, 4)
          : [],
        order: Number.isFinite(metadata.order) ? metadata.order : 999,
        cover: typeof metadata.cover === "string" && metadata.cover.startsWith("/")
          ? metadata.cover
          : null,
        url: `/projects/${encodeURIComponent(slug)}/`,
      };
    }),
  );

  return projects
    .filter(Boolean)
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, "es"));
}

app.get("/api/projects", async (_request, response, next) => {
  try {
    response.set("Cache-Control", "no-store");
    response.json(await getProjects());
  } catch (error) {
    next(error);
  }
});

app.get("/api/editor/project", async (_request, response, next) => {
  try {
    const rawProject = await fs.readFile(editorProjectPath, "utf8").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    response.set("Cache-Control", "no-store");
    response.json(rawProject ? JSON.parse(rawProject) : defaultEditorProject);
  } catch (error) {
    next(error);
  }
});

app.put("/api/editor/project", express.json({ limit: "5mb" }), async (request, response, next) => {
  const project = request.body;
  if (
    !project ||
    project.schemaVersion !== 1 ||
    !Array.isArray(project.assets) ||
    !Array.isArray(project.tracks)
  ) {
    return response.status(400).json({ error: "El formato del proyecto no es válido." });
  }

  try {
    await fs.mkdir(editorDataDirectory, { recursive: true });
    const temporaryPath = `${editorProjectPath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(project, null, 2), "utf8");
    await fs.rename(temporaryPath, editorProjectPath);
    response.json({ saved: true });
  } catch (error) {
    next(error);
  }
});

const mediaTypesByExtension = new Map([
  [".mp4", "video"], [".mov", "video"], [".webm", "video"], [".m4v", "video"], [".ogv", "video"],
  [".mp3", "audio"], [".wav", "audio"], [".aac", "audio"], [".m4a", "audio"], [".ogg", "audio"],
  [".png", "image"], [".jpg", "image"], [".jpeg", "image"], [".webp", "image"], [".gif", "image"],
]);

app.post(
  "/api/editor/media",
  express.raw({ type: "application/octet-stream", limit: "500mb" }),
  async (request, response, next) => {
    const originalName = String(request.query.name || "").replace(/\\/g, "/").split("/").pop();
    const extension = path.extname(originalName || "").toLocaleLowerCase("en");
    const type = mediaTypesByExtension.get(extension);
    if (!type) return response.status(415).json({ error: "Formato no compatible. Usa video, audio o imagen." });
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
      return response.status(400).json({ error: "El archivo está vacío o no se recibió correctamente." });
    }

    try {
      await fs.mkdir(editorMediaDirectory, { recursive: true });
      const id = `${crypto.randomUUID()}${extension}`;
      await fs.writeFile(path.join(editorMediaDirectory, id), request.body, { flag: "wx" });
      response.status(201).json({
        id,
        name: (originalName || "medio").slice(0, 180),
        type,
        size: request.body.length,
        url: `/api/editor/media/${encodeURIComponent(id)}`,
      });
    } catch (error) {
      next(error);
    }
  },
);

app.get("/api/editor/media/:fileName", (request, response, next) => {
  const fileName = request.params.fileName;
  if (!/^[a-f0-9-]{36}\.[a-z0-9]{1,8}$/i.test(fileName)) {
    return response.status(404).end();
  }
  response.sendFile(path.join(editorMediaDirectory, fileName), (error) => {
    if (error && !response.headersSent) next(error);
  });
});

app.delete("/api/editor/media/:fileName", async (request, response, next) => {
  const fileName = request.params.fileName;
  if (!/^[a-f0-9-]{36}\.[a-z0-9]{1,8}$/i.test(fileName)) {
    return response.status(404).end();
  }
  try {
    await fs.unlink(path.join(editorMediaDirectory, fileName));
    response.status(204).end();
  } catch (error) {
    if (error.code === "ENOENT") return response.status(404).end();
    next(error);
  }
});

const nowPlayingService = registerNowPlayingRoutes(app, {
  dataDirectory: path.join(__dirname, "data", "now-playing-overlay"),
  port,
});

app.get("/projects/now-playing-overlay/overlay", (_request, response, next) => {
  response.sendFile(path.join(projectsDirectory, "now-playing-overlay", "overlay.html"), (error) => {
    if (error && !response.headersSent) next(error);
  });
});

app.get("/LICENSE", async (_request, response, next) => {
  try {
    response.type("text/plain").send(await fs.readFile(path.join(__dirname, "LICENSE"), "utf8"));
  } catch (error) {
    next(error);
  }
});

app.use("/projects", express.static(projectsDirectory));
app.use(express.static(publicDirectory));

app.use((request, response, next) => {
  if (request.path.startsWith("/api/")) {
    return response.status(404).json({ error: "No se encontró el recurso solicitado." });
  }
  if (!request.accepts("html")) {
    return response.status(404).type("text").send("No se encontró el recurso solicitado.");
  }
  response.status(404).sendFile(path.join(publicDirectory, "404.html"), (error) => {
    if (error && !response.headersSent) next(error);
  });
});

app.use(async (error, _request, response, _next) => {
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600
    ? error.status
    : 500;
  await nowPlayingService.recordError({
    source: "server",
    code: `HTTP_${status}`,
    message: error.message || "Error no controlado en una solicitud.",
  });
  response.status(status).json({
    error: status >= 500 ? "No se pudo completar la solicitud." : error.message,
  });
});

const server = app.listen(port, host, () => {
  console.log(`Portafolio disponible en http://localhost:${port}`);
});

nowPlayingService.attach(server);

