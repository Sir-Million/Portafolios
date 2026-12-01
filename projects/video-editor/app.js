import { copyClip, pasteClip, splitClip } from "./modules/clip-actions.js";
import { filterStyle, renderFilterControls } from "./modules/clip-filters.js";
import { normalizeTracks } from "./modules/tracks.js";

const $ = (selector) => document.querySelector(selector);
const mediaInput = $("#media-input");
const mediaList = $("#media-list");
const mediaEmpty = $("#media-empty");
const assetCount = $("#asset-count");
const trackLabelList = $("#track-label-list");
const timelineCanvas = $("#timeline-canvas");
const timelineRuler = $("#timeline-ruler");
const timelineLanes = $("#timeline-lanes");
const timelineScroll = $("#timeline-scroll");
const playheadElement = $("#playhead");
const inspectorContent = $("#inspector-content");
const saveStatus = $("#save-status");
const saveButton = $("#save-project");
const newProjectButton = $("#new-project");
const editorApp = $("#editor-app");
const toast = $("#toast");
const sidebar = $("#editor-sidebar");
const openSidebarButton = $("#sidebar-open");
const closeSidebarButton = $("#sidebar-close");
const previewVideo = $("#preview-video");
const previewImage = $("#preview-image");
const previewTitle = $("#preview-title-overlay");
const monitorEmpty = $("#monitor-empty");
const timecode = $("#timecode");
const playButton = $("#play-button");
const zoomRange = $("#zoom-range");
const zoomLabel = $("#zoom-label");
const editControls = $("#edit-controls");
const undoActionButton = $("#undo-action");
const redoActionButton = $("#redo-action");
const historySummary = $("#history-summary");
const actionHistoryList = $("#action-history-list");
const actionHistoryDetails = $(".action-history");
const splitClipButton = $("#split-clip");
const copyClipButton = $("#copy-clip");
const pasteClipButton = $("#paste-clip");
const mediaContextMenu = $("#media-context-menu");
const mediaContextActions = $("#media-context-actions");
const clipContextActions = $("#clip-context-actions");
const mediaRenameForm = $("#media-rename-form");
const mediaRenameInput = $("#media-rename-input");
document.body.append(mediaContextMenu);
const localDraftKey = "active-project";
const mediaTypesByExtension = new Map([
  [".mp4", "video"], [".mov", "video"], [".webm", "video"], [".m4v", "video"], [".ogv", "video"],
  [".mp3", "audio"], [".wav", "audio"], [".aac", "audio"], [".m4a", "audio"], [".ogg", "audio"],
  [".png", "image"], [".jpg", "image"], [".jpeg", "image"], [".webp", "image"], [".gif", "image"],
]);

function makeId() {
  return crypto.randomUUID();
}

function createTrack(name = `Pista ${project.tracks.length + 1}`) {
  return { id: makeId(), type: "generic", name, clips: [] };
}

function createEmptyProject() {
  return {
    schemaVersion: 1,
    name: "Proyecto sin título",
    settings: { width: 1920, height: 1080, fps: 30 },
    assets: [],
    tracks: [
      { id: "track-1", type: "generic", name: "Pista 1", clips: [] },
      { id: "track-2", type: "generic", name: "Pista 2", clips: [] },
    ],
  };
}

let project = createEmptyProject();
let selectedClipId = null;
let playhead = 0;
let pixelsPerSecond = Number(zoomRange.value);
let isPlaying = false;
let playbackFrame = 0;
let previousFrameTime = 0;
let previousPreviewTime = -1;
let saveTimer = 0;
let toastTimer = 0;
let clipboardClip = null;
let draftDatabasePromise;
let savePromise;
let localDraftWritePromise;
let localDraftExists = false;
let contextAssetId = null;
let contextClipId = null;
let contextMenuX = 0;
let contextMenuY = 0;
let longPressTimer = 0;
let suppressMediaClickUntil = 0;
let actionHistory = [];
let historyIndex = 0;
let historyCoalesceKey = null;
let historyCoalesceTime = 0;
const audioPlayers = new Map();
const pendingMedia = new Map();
const pendingMediaDeletes = new Set();

function setSidebarOpen(isOpen) {
  sidebar.classList.toggle("is-open", isOpen);
  openSidebarButton.setAttribute("aria-expanded", String(isOpen));
  if (isOpen) closeSidebarButton.focus();
  else openSidebarButton.focus();
}

openSidebarButton.addEventListener("click", () => setSidebarOpen(true));
closeSidebarButton.addEventListener("click", () => setSidebarOpen(false));

function findAsset(id) {
  return project.assets.find((asset) => asset.id === id);
}

function findClip(id) {
  for (const track of project.tracks) {
    const clip = track.clips.find((item) => item.id === id);
    if (clip) return { track, clip };
  }
  return null;
}

function updateClipActions() {
  const selected = findClip(selectedClipId);
  const splitAvailable = Boolean(
    selected &&
    playhead > selected.clip.start + 0.05 &&
    playhead < selected.clip.start + clipDuration(selected.clip) - 0.05,
  );
  const copyAvailable = Boolean(selected);
  const pasteTrack = selected?.track
    || project.tracks.find((track) => track.id === clipboardClip?.trackId)
    || project.tracks[0];
  const pasteAvailable = Boolean(clipboardClip && pasteTrack);
  splitClipButton.hidden = !splitAvailable;
  copyClipButton.hidden = !copyAvailable;
  pasteClipButton.hidden = !pasteAvailable;
  editControls.hidden = !(splitAvailable || copyAvailable || pasteAvailable);
}

function clipDuration(clip) {
  return Math.max(0, clip.outPoint - clip.inPoint);
}

function findNearestAvailableStart(track, duration, desiredStart, excludedClipId = null) {
  const intervals = track.clips
    .filter((clip) => clip.id !== excludedClipId && clipDuration(clip) > 0)
    .map((clip) => ({ start: Math.max(0, clip.start), end: Math.max(0, clip.start) + clipDuration(clip) }))
    .sort((a, b) => a.start - b.start);
  const desired = Math.max(0, desiredStart);
  const candidates = [];
  let cursor = 0;

  for (const interval of intervals) {
    if (interval.start - cursor >= duration) {
      candidates.push(Math.max(cursor, Math.min(desired, interval.start - duration)));
    }
    cursor = Math.max(cursor, interval.end);
  }
  candidates.push(Math.max(cursor, desired));
  return candidates.reduce((nearest, candidate) => {
    const distance = Math.abs(candidate - desired);
    const nearestDistance = Math.abs(nearest - desired);
    return distance < nearestDistance || (distance === nearestDistance && candidate < nearest) ? candidate : nearest;
  }, candidates[0]);
}

function hasTimelineCollision(track, start, end, excludedClipId = null) {
  return track.clips.some((clip) => {
    if (clip.id === excludedClipId) return false;
    const clipEnd = clip.start + clipDuration(clip);
    return start < clipEnd - 0.0001 && end > clip.start + 0.0001;
  });
}

function storedMediaId(asset) {
  const match = String(asset.url || "").match(/\/api\/editor\/media\/([^/?#]+)$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function projectDuration() {
  const end = project.tracks.reduce((latest, track) => {
    return Math.max(latest, ...track.clips.map((clip) => clip.start + clipDuration(clip)));
  }, 0);
  return Math.max(60, end + 5);
}

function formatTime(seconds) {
  const safeTime = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(safeTime / 60);
  const wholeSeconds = Math.floor(safeTime % 60);
  const centiseconds = Math.floor((safeTime % 1) * 100);
  return `${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`;
}

function setSaveStatus(text, isError = false) {
  saveStatus.textContent = text;
  saveStatus.title = text;
  saveStatus.classList.toggle("is-error", isError);
}

function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, 3200);
}

function captureEditorState() {
  return {
    project: structuredClone(project),
    pendingMedia: [...pendingMedia.entries()],
    pendingMediaDeletes: [...pendingMediaDeletes],
    selectedClipId,
    clipboardClip: clipboardClip ? structuredClone(clipboardClip) : null,
    playhead,
  };
}

function historyFingerprint(state) {
  return JSON.stringify({
    project: state.project,
    pendingMedia: state.pendingMedia.map(([id, file]) => [id, file.name, file.size, file.lastModified]),
    pendingMediaDeletes: state.pendingMediaDeletes,
  });
}

function updateHistoryUI() {
  undoActionButton.disabled = historyIndex <= 0;
  redoActionButton.disabled = historyIndex >= actionHistory.length - 1;
  historySummary.textContent = `Historial · ${Math.max(0, actionHistory.length - 1)}`;
  actionHistoryList.replaceChildren();
  const firstVisible = Math.max(0, actionHistory.length - 12);
  actionHistory.slice(firstVisible).forEach((entry, offset) => {
    const index = firstVisible + offset;
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.className = "history-entry";
    button.type = "button";
    button.textContent = entry.label;
    button.setAttribute("aria-label", `Ir al estado después de: ${entry.label}`);
    button.dataset.historyIndex = String(index);
    if (index === historyIndex) button.setAttribute("aria-current", "step");
    button.addEventListener("click", () => goToHistory(index));
    item.append(button);
    actionHistoryList.append(item);
  });
  if (!actionHistory.length) {
    const empty = document.createElement("li");
    empty.textContent = "Sin acciones recientes.";
    actionHistoryList.append(empty);
  }
}

function resetActionHistory(label = "Proyecto abierto") {
  actionHistory = [{ label, state: captureEditorState() }];
  historyIndex = 0;
  historyCoalesceKey = null;
  historyCoalesceTime = 0;
  updateHistoryUI();
}

function commitHistory(label, beforeState, coalesceKey = null) {
  const afterState = captureEditorState();
  if (historyFingerprint(beforeState) === historyFingerprint(afterState)) return;
  const now = Date.now();
  if (
    coalesceKey &&
    historyCoalesceKey === coalesceKey &&
    now - historyCoalesceTime < 900 &&
    historyIndex === actionHistory.length - 1
  ) {
    actionHistory[historyIndex] = { label, state: afterState };
    historyCoalesceTime = now;
    updateHistoryUI();
    return;
  }
  actionHistory.splice(historyIndex + 1);
  actionHistory.push({ label, state: afterState });
  if (actionHistory.length > 60) actionHistory.shift();
  historyIndex = actionHistory.length - 1;
  historyCoalesceKey = coalesceKey;
  historyCoalesceTime = now;
  updateHistoryUI();
}

function reconcileUploadedMediaHistory(uploaded) {
  for (const { assetId, media } of uploaded) {
    for (const entry of actionHistory) {
      const asset = entry.state.project.assets.find((item) => item.id === assetId);
      entry.state.pendingMedia = entry.state.pendingMedia.filter(([id]) => id !== assetId);
      if (asset) {
        asset.url = media.url;
        if (media.size) asset.size = media.size;
        entry.state.pendingMediaDeletes = entry.state.pendingMediaDeletes.filter((id) => id !== media.id);
      } else if (!entry.state.pendingMediaDeletes.includes(media.id)) {
        entry.state.pendingMediaDeletes.push(media.id);
      }
    }
  }
  updateHistoryUI();
}

function restoreEditorState(state) {
  const previousSelection = selectedClipId;
  for (const asset of project.assets) {
    if (pendingMedia.has(asset.id) && asset.url.startsWith("blob:")) URL.revokeObjectURL(asset.url);
  }
  project = structuredClone(state.project);
  pendingMedia.clear();
  for (const [assetId, file] of state.pendingMedia) pendingMedia.set(assetId, file);
  pendingMediaDeletes.clear();
  for (const mediaId of state.pendingMediaDeletes) pendingMediaDeletes.add(mediaId);
  for (const asset of project.assets) {
    const file = pendingMedia.get(asset.id);
    if (file) asset.url = URL.createObjectURL(file);
  }
  selectedClipId = findClip(previousSelection)
    ? previousSelection
    : findClip(state.selectedClipId) ? state.selectedClipId : null;
  clipboardClip = state.clipboardClip ? structuredClone(state.clipboardClip) : null;
  playhead = Math.max(0, Math.min(projectDuration(), state.playhead));
  previewVideo.dataset.clipId = "";
  for (const player of audioPlayers.values()) {
    player.pause();
    player.removeAttribute("src");
    player.load();
  }
  audioPlayers.clear();
  renderAll();
  scheduleSave();
}

function undoAction() {
  if (historyIndex <= 0) return;
  const undone = actionHistory[historyIndex].label;
  historyIndex -= 1;
  historyCoalesceKey = null;
  restoreEditorState(actionHistory[historyIndex].state);
  updateHistoryUI();
  showToast(`Deshecho: ${undone}.`);
}

function redoAction() {
  if (historyIndex >= actionHistory.length - 1) return;
  historyIndex += 1;
  historyCoalesceKey = null;
  restoreEditorState(actionHistory[historyIndex].state);
  updateHistoryUI();
  showToast(`Rehecho: ${actionHistory[historyIndex].label}.`);
}

function goToHistory(index) {
  if (index < 0 || index >= actionHistory.length || index === historyIndex) return;
  const previousIndex = historyIndex;
  historyIndex = index;
  historyCoalesceKey = null;
  restoreEditorState(actionHistory[historyIndex].state);
  updateHistoryUI();
  actionHistoryList.querySelector(`[data-history-index="${index}"]`)?.focus();
  showToast(index < previousIndex ? "Se restauró un estado anterior del proyecto." : "Se restauró un estado posterior del proyecto.");
}

function getDraftDatabase() {
  if (!draftDatabasePromise) {
    draftDatabasePromise = new Promise((resolve, reject) => {
      const request = window.indexedDB.open("video-editor-local-drafts", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("drafts");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("No se pudo abrir el almacenamiento local."));
    });
  }
  return draftDatabasePromise;
}

function useDraftStore(mode, action) {
  return getDraftDatabase().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction("drafts", mode);
    let result;
    let request;
    try {
      request = action(transaction.objectStore("drafts"));
    } catch (error) {
      reject(error);
      return;
    }
    if (request) {
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(request.error || new Error("No se pudo acceder al borrador local."));
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error("No se pudo guardar el borrador local."));
    transaction.onabort = () => reject(transaction.error || new Error("Se canceló el guardado local."));
  }));
}

function readLocalDraft() {
  return useDraftStore("readonly", (store) => store.get(localDraftKey));
}

function writeLocalDraft() {
  const draft = {
    project: JSON.parse(JSON.stringify(project)),
    files: [...pendingMedia.entries()],
    deletedMedia: [...pendingMediaDeletes],
  };
  const write = useDraftStore("readwrite", (store) => store.put(draft, localDraftKey)).then(() => {
    localDraftExists = true;
  });
  localDraftWritePromise = write;
  write.then(
    () => { if (localDraftWritePromise === write) localDraftWritePromise = null; },
    () => { if (localDraftWritePromise === write) localDraftWritePromise = null; },
  );
  return write;
}

function clearLocalDraft() {
  return useDraftStore("readwrite", (store) => store.delete(localDraftKey)).then(() => {
    localDraftExists = false;
  });
}

function writeSavedDraftMarker() {
  return useDraftStore("readwrite", (store) => store.put({ committed: true }, localDraftKey)).then(() => {
    localDraftExists = true;
  });
}

function localDraftStatus() {
  if (pendingMedia.size && pendingMediaDeletes.size) {
    return `Borrador local · ${pendingMedia.size} medios · ${pendingMediaDeletes.size} bajas`;
  }
  if (pendingMedia.size) return `Borrador local · ${pendingMedia.size} sin subir`;
  return `Cambios locales · ${pendingMediaDeletes.size} eliminaciones`;
}

function scheduleSave() {
  setSaveStatus(pendingMedia.size || pendingMediaDeletes.size ? localDraftStatus() : "Cambios pendientes");
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    if (pendingMedia.size) {
      try {
        await writeLocalDraft();
        setSaveStatus(localDraftStatus());
      } catch (error) {
        console.error("No se pudo guardar el borrador local:", error);
        setSaveStatus("Error en borrador local", true);
        showToast("No se pudo guardar el borrador local. Los medios aún están disponibles en esta pestaña.");
      }
      return;
    }
    saveProject().catch((error) => {
      console.error("No se pudo guardar el proyecto:", error);
      setSaveStatus("Error al guardar", true);
      showToast("No se pudo guardar. Comprueba que el servidor local siga activo.");
      if (pendingMediaDeletes.size) {
        writeLocalDraft().catch((draftError) => {
          console.error("No se pudo conservar la lista de medios eliminados:", draftError);
          showToast("No se pudo guardar localmente la eliminación pendiente.");
        });
      }
    });
  }, 650);
}

function saveProject({ uploadPending = false } = {}) {
  if (savePromise) return savePromise;
  savePromise = persistProject(uploadPending).finally(() => {
    savePromise = null;
  });
  return savePromise;
}

async function persistProject(uploadPending) {
  window.clearTimeout(saveTimer);
  if (pendingMedia.size && !uploadPending) {
    await writeLocalDraft();
    setSaveStatus(localDraftStatus());
    return;
  }

  saveButton.disabled = true;
  newProjectButton.disabled = true;
  editorApp.inert = true;
  setSaveStatus("Guardando…");
  const uploaded = [];
  const changedAssets = [];
  let projectSaved = false;
  try {
    if (uploadPending && localDraftWritePromise) {
      try {
        await localDraftWritePromise;
      } catch (error) {
        console.error("No se pudo completar el borrador local antes de subir:", error);
      }
    }
    for (const [assetId, file] of pendingMedia) {
      setSaveStatus(`Subiendo medios · ${uploaded.length + 1}/${pendingMedia.size}`);
      const uploadUrl = new URL("/api/editor/media", window.location.origin);
      uploadUrl.searchParams.set("name", file.name);
      const uploadResponse = await fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
      const media = await uploadResponse.json();
      if (!uploadResponse.ok) throw new Error(media.error || `HTTP ${uploadResponse.status}`);
      if (typeof media.id !== "string") throw new Error("El servidor no devolvió el identificador del medio.");
      uploaded.push({ assetId, media });
      if (typeof media.url !== "string") throw new Error("El servidor no devolvió la ruta del medio.");
    }

    for (const { assetId, media } of uploaded) {
      const asset = findAsset(assetId);
      if (!asset) throw new Error(`No se encontró el medio importado «${media.name}».`);
      changedAssets.push({ asset, previousUrl: asset.url });
      asset.url = media.url;
    }

    setSaveStatus("Guardando proyecto…");
    const response = await fetch("/api/editor/project", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(project),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || `HTTP ${response.status}`);
    }
    projectSaved = true;

    for (const { assetId, media } of uploaded) {
      pendingMedia.delete(assetId);
      const previousUrl = changedAssets.find(({ asset }) => asset.id === assetId)?.previousUrl;
      if (previousUrl?.startsWith("blob:")) URL.revokeObjectURL(previousUrl);
      if (media.size) findAsset(assetId).size = media.size;
    }
    const failedDeletions = [];
    const deletedMediaIds = [];
    if (uploadPending) {
      for (const mediaId of [...pendingMediaDeletes]) {
        try {
          const deletionResponse = await fetch(`/api/editor/media/${encodeURIComponent(mediaId)}`, { method: "DELETE" });
          if (!deletionResponse.ok && deletionResponse.status !== 404) {
            throw new Error(`HTTP ${deletionResponse.status}`);
          }
          pendingMediaDeletes.delete(mediaId);
          deletedMediaIds.push(mediaId);
        } catch (error) {
          console.error(`No se pudo borrar el medio ${mediaId}:`, error);
          failedDeletions.push(mediaId);
        }
      }
    }
    reconcileUploadedMediaHistory(uploaded);
    if (deletedMediaIds.length) resetActionHistory("Proyecto guardado");
    renderAll();

    if (pendingMedia.size || pendingMediaDeletes.size) {
      try {
        await writeLocalDraft();
      } catch (error) {
        console.error("El proyecto se guardó, pero no se pudo actualizar el borrador local:", error);
      }
    } else if (localDraftExists) {
      try {
        await clearLocalDraft();
      } catch (error) {
        console.error("El proyecto se guardó, pero no se pudo limpiar el borrador local:", error);
        try {
          await writeSavedDraftMarker();
        } catch (markerError) {
          console.error("No se pudo marcar el borrador local como guardado:", markerError);
        }
      }
    }
    if (pendingMediaDeletes.size) {
      setSaveStatus(`Guardado · ${pendingMediaDeletes.size} eliminaciones pendientes`, true);
      showToast(`Se guardó el proyecto, pero no se pudieron borrar ${failedDeletions.length} archivos del almacenamiento.`);
    } else if (pendingMedia.size) {
      setSaveStatus(localDraftStatus(), true);
      showToast("El proyecto se guardó, pero aún hay medios pendientes de subir.");
    } else if (localDraftExists) {
      setSaveStatus("Guardado · borrador local pendiente", true);
      showToast("El proyecto se guardó, pero no se pudo limpiar su copia local.");
    } else {
      setSaveStatus(`Guardado ${new Date().toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })}`);
    }
  } catch (error) {
    if (projectSaved) {
      throw new Error(`El proyecto se guardó, pero no se pudo actualizar la vista: ${error.message}`);
    }
    for (const { asset, previousUrl } of changedAssets) asset.url = previousUrl;
    const cleanupErrors = [];
    for (const { media } of uploaded) {
      try {
        const cleanupResponse = await fetch(`/api/editor/media/${encodeURIComponent(media.id)}`, { method: "DELETE" });
        if (!cleanupResponse.ok) throw new Error(`HTTP ${cleanupResponse.status}`);
      } catch (cleanupError) {
        console.error(`No se pudo limpiar el medio ${media.id}:`, cleanupError);
        cleanupErrors.push(media.name || media.id);
      }
    }
    if (changedAssets.length) renderAll();
    if (cleanupErrors.length) {
      throw new Error(`${error.message} No se pudo limpiar del servidor: ${cleanupErrors.join(", ")}.`);
    }
    throw error;
  } finally {
    saveButton.disabled = false;
    newProjectButton.disabled = false;
    editorApp.inert = false;
  }
}

async function loadProject() {
  const response = await fetch("/api/editor/project", { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const loaded = await response.json();
  if (loaded.schemaVersion !== 1 || !Array.isArray(loaded.assets) || !Array.isArray(loaded.tracks)) {
    throw new Error("El archivo guardado no tiene un formato compatible.");
  }
  project = loaded;
  let hasLocalDraft = false;
  try {
    const localDraft = await readLocalDraft();
    if (localDraft) {
      localDraftExists = true;
      if (localDraft.committed === true) {
        try {
          await clearLocalDraft();
        } catch (error) {
          console.error("No se pudo limpiar el borrador local ya guardado:", error);
        }
      } else {
        if (
          !localDraft.project ||
          localDraft.project.schemaVersion !== 1 ||
          !Array.isArray(localDraft.project.assets) ||
          !Array.isArray(localDraft.project.tracks) ||
          !Array.isArray(localDraft.files) ||
          (localDraft.deletedMedia !== undefined && !Array.isArray(localDraft.deletedMedia))
        ) {
          throw new Error("El borrador local no tiene un formato compatible.");
        }
        const restoredFiles = new Map();
        for (const entry of localDraft.files) {
          if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || !(entry[1] instanceof File)) {
            throw new Error("El borrador local contiene un medio no válido.");
          }
          restoredFiles.set(entry[0], entry[1]);
        }
        if ([...restoredFiles.keys()].some((assetId) => !localDraft.project.assets.some((asset) => asset.id === assetId))) {
          throw new Error("El borrador local contiene medios que no pertenecen al proyecto.");
        }
        const deletedMedia = localDraft.deletedMedia || [];
        if (deletedMedia.some((mediaId) => typeof mediaId !== "string")) {
          throw new Error("El borrador local contiene eliminaciones no válidas.");
        }

        project = localDraft.project;
        pendingMedia.clear();
        pendingMediaDeletes.clear();
        for (const [assetId, file] of restoredFiles) {
          pendingMedia.set(assetId, file);
          const asset = findAsset(assetId);
          asset.url = URL.createObjectURL(file);
        }
        for (const mediaId of deletedMedia) pendingMediaDeletes.add(mediaId);
        hasLocalDraft = true;
      }
    }
  } catch (error) {
    console.error("No se pudo recuperar el borrador local:", error);
    pendingMedia.clear();
    pendingMediaDeletes.clear();
    project = loaded;
    showToast("No se pudo recuperar el borrador local; se abrirá la última versión guardada.");
    try {
      await clearLocalDraft();
    } catch (clearError) {
      console.error("No se pudo descartar el borrador local no válido:", clearError);
    }
  }
  project.settings ??= { width: 1920, height: 1080, fps: 30 };
  const normalized = normalizeTracks(project.tracks);
  project.tracks = normalized.tracks;
  selectedClipId = null;
  renderAll();
  resetActionHistory();
  setSaveStatus(hasLocalDraft ? localDraftStatus() : "Proyecto cargado");
  if (normalized.migrated || pendingMediaDeletes.size) scheduleSave();
}

function renderLibrary() {
  mediaList.replaceChildren();
  mediaEmpty.hidden = project.assets.length > 0;
  assetCount.textContent = `${project.assets.length} ${project.assets.length === 1 ? "elemento" : "elementos"}`;

  for (const asset of project.assets) {
    const entry = document.createElement("div");
    entry.className = "media-entry";
    const item = document.createElement("button");
    item.className = "media-item";
    item.type = "button";
    item.draggable = true;
    item.dataset.assetId = asset.id;
    item.setAttribute("aria-label", `${asset.name}, añadir a la línea de tiempo; clic derecho para más acciones`);
    item.setAttribute("aria-keyshortcuts", "ContextMenu Shift+F10");
    const thumbnail = document.createElement("span");
    thumbnail.className = "media-thumb";
    if (asset.type === "image") {
      const image = document.createElement("img");
      image.src = asset.url;
      image.alt = "";
      thumbnail.append(image);
    } else {
      thumbnail.textContent = asset.type === "video" ? "▶" : "♫";
    }

    const details = document.createElement("span");
    details.className = "media-name";
    details.textContent = asset.name;
    const meta = document.createElement("small");
    meta.className = "media-meta";
    const storageLabel = pendingMedia.has(asset.id) ? "LOCAL" : "GUARDADO";
    meta.textContent = `${storageLabel} · ${asset.type.toUpperCase()} · ${asset.duration ? formatTime(asset.duration) : "duración n/d"}`;
    details.append(meta);
    item.append(thumbnail, details);
    item.addEventListener("click", () => {
      if (Date.now() < suppressMediaClickUntil) return;
      addAssetToTimeline(asset.id);
    });
    item.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openMediaContextMenu(asset.id, event.clientX, event.clientY);
    });
    item.addEventListener("keydown", (event) => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault();
      const bounds = item.getBoundingClientRect();
      openMediaContextMenu(asset.id, bounds.right, bounds.bottom);
    });
    item.addEventListener("pointerdown", (event) => beginMediaLongPress(event, asset.id));
    item.addEventListener("pointerup", cancelMediaLongPress);
    item.addEventListener("pointercancel", cancelMediaLongPress);
    item.addEventListener("pointerleave", cancelMediaLongPress);
    item.addEventListener("dragstart", (event) => {
      event.dataTransfer.setData("text/plain", asset.id);
      event.dataTransfer.effectAllowed = "copy";
    });
    entry.append(item);
    mediaList.append(entry);
  }
}

function openMediaContextMenu(assetId, x, y) {
  contextAssetId = assetId;
  contextClipId = null;
  contextMenuX = x;
  contextMenuY = y;
  mediaContextActions.hidden = false;
  clipContextActions.hidden = true;
  mediaRenameForm.hidden = true;
  mediaContextMenu.hidden = false;
  positionMediaContextMenu();
  mediaContextActions.querySelector("[role='menuitem']").focus();
}

function openClipContextMenu(clipId, x, y) {
  const selected = findClip(clipId);
  if (!selected) return;
  selectedClipId = clipId;
  renderTimeline();
  renderInspector();
  contextAssetId = null;
  contextClipId = clipId;
  contextMenuX = x;
  contextMenuY = y;
  mediaContextActions.hidden = true;
  clipContextActions.hidden = false;
  clipContextActions.querySelector("[data-action='split-clip']").hidden = !(
    playhead > selected.clip.start + 0.05 &&
    playhead < selected.clip.start + clipDuration(selected.clip) - 0.05
  );
  mediaRenameForm.hidden = true;
  mediaContextMenu.hidden = false;
  positionMediaContextMenu();
  clipContextActions.querySelector("[role='menuitem']").focus();
}

function positionMediaContextMenu() {
  const left = Math.max(8, Math.min(contextMenuX, window.innerWidth - mediaContextMenu.offsetWidth - 8));
  const top = Math.max(8, Math.min(contextMenuY, window.innerHeight - mediaContextMenu.offsetHeight - 8));
  mediaContextMenu.style.left = `${left}px`;
  mediaContextMenu.style.top = `${top}px`;
}

function closeMediaContextMenu(restoreFocus = false) {
  mediaContextMenu.hidden = true;
  const assetId = contextAssetId;
  const clipId = contextClipId;
  contextAssetId = null;
  contextClipId = null;
  mediaContextActions.hidden = false;
  clipContextActions.hidden = true;
  mediaRenameForm.hidden = true;
  if (!restoreFocus) return;
  if (assetId) {
    const item = [...mediaList.querySelectorAll(".media-item")].find((candidate) => candidate.dataset.assetId === assetId);
    item?.focus();
  } else if (clipId) {
    const element = [...timelineLanes.querySelectorAll(".timeline-clip")].find((candidate) => candidate.dataset.clipId === clipId);
    element?.focus();
  }
}

function beginMediaLongPress(event, assetId) {
  if (event.pointerType !== "touch") return;
  window.clearTimeout(longPressTimer);
  const { clientX, clientY } = event;
  longPressTimer = window.setTimeout(() => {
    suppressMediaClickUntil = Date.now() + 900;
    openMediaContextMenu(assetId, clientX, clientY);
  }, 520);
}

function cancelMediaLongPress() {
  window.clearTimeout(longPressTimer);
}

function beginAssetRename(assetId) {
  const asset = findAsset(assetId);
  if (!asset) return;
  mediaContextActions.hidden = true;
  mediaRenameForm.hidden = false;
  mediaRenameInput.value = asset.name;
  positionMediaContextMenu();
  mediaRenameInput.focus();
  mediaRenameInput.select();
}

function renameAsset(assetId, name) {
  const asset = findAsset(assetId);
  if (!asset) return;
  const trimmedName = name.trim();
  if (!trimmedName) {
    showToast("El nombre no puede estar vacío.");
    return;
  }
  const historyBefore = captureEditorState();
  asset.name = trimmedName.slice(0, 180);
  renderAll();
  scheduleSave();
  commitHistory("Renombrar medio", historyBefore);
}

function removeAsset(assetId) {
  const asset = findAsset(assetId);
  if (!asset) return;
  const historyBefore = captureEditorState();
  const affectedClipCount = project.tracks.reduce(
    (count, track) => count + track.clips.filter((clip) => clip.assetId === assetId).length,
    0,
  );
  const localUrl = asset.url;
  const file = pendingMedia.get(assetId);
  if (file) {
    pendingMedia.delete(assetId);
    if (localUrl.startsWith("blob:")) URL.revokeObjectURL(localUrl);
  } else {
    const mediaId = storedMediaId(asset);
    if (mediaId) pendingMediaDeletes.add(mediaId);
  }
  if (clipboardClip?.clip.assetId === assetId) clipboardClip = null;
  project.assets = project.assets.filter((item) => item.id !== assetId);
  for (const track of project.tracks) {
    track.clips = track.clips.filter((clip) => clip.assetId !== assetId);
  }
  if (!findClip(selectedClipId)) selectedClipId = null;
  renderAll();
  scheduleSave();
  commitHistory("Eliminar medio", historyBefore);
  const clipMessage = affectedClipCount
    ? ` y ${affectedClipCount} ${affectedClipCount === 1 ? "clip" : "clips"} asociados`
    : "";
  showToast(`Se eliminó «${asset.name}»${clipMessage}.`);
}

mediaContextMenu.addEventListener("click", (event) => {
  const action = event.target.closest("[data-action]")?.dataset.action;
  const assetId = contextAssetId;
  const clipId = contextClipId;
  if (!action) return;
  if (action === "add") {
    if (!assetId) return;
    closeMediaContextMenu();
    addAssetToTimeline(assetId, findClip(selectedClipId)?.track.id, playhead);
  } else if (action === "rename") {
    if (!assetId) return;
    beginAssetRename(assetId);
  } else if (action === "cancel-rename") {
    closeMediaContextMenu(true);
  } else if (action === "delete") {
    if (!assetId) return;
    closeMediaContextMenu();
    removeAsset(assetId);
  } else if (action === "copy-clip" && clipId) {
    closeMediaContextMenu();
    selectedClipId = clipId;
    copySelectedClip();
  } else if (action === "split-clip" && clipId) {
    closeMediaContextMenu();
    selectedClipId = clipId;
    splitSelectedClip();
  } else if (action === "delete-clip" && clipId) {
    closeMediaContextMenu();
    selectedClipId = clipId;
    deleteSelectedClip();
  }
});

mediaRenameForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!mediaRenameInput.value.trim()) {
    showToast("El nombre no puede estar vacío.");
    mediaRenameInput.focus();
    return;
  }
  const assetId = contextAssetId;
  const name = mediaRenameInput.value;
  closeMediaContextMenu();
  renameAsset(assetId, name);
});

document.addEventListener("pointerdown", (event) => {
  if (!mediaContextMenu.hidden && !mediaContextMenu.contains(event.target)) {
    closeMediaContextMenu();
  }
});

function addAssetToTimeline(assetId, trackId, startAt) {
  const asset = findAsset(assetId);
  if (!asset) return;
  const historyBefore = captureEditorState();
  let track = project.tracks.find((item) => item.id === trackId);
  if (!track) track = project.tracks[0] || createTrack();
  if (!project.tracks.includes(track)) project.tracks.push(track);
  const duration = Math.max(0.5, asset.duration || 5);
  const defaultStart = track.clips.reduce((end, clip) => Math.max(end, clip.start + clipDuration(clip)), 0);
  const desiredStart = Math.max(0, Number.isFinite(startAt) ? startAt : defaultStart);
  const start = findNearestAvailableStart(track, duration, desiredStart);
  const clip = {
    id: makeId(),
    assetId: asset.id,
    start,
    inPoint: 0,
    outPoint: duration,
  };
  track.clips.push(clip);
  selectedClipId = clip.id;
  renderAll();
  scheduleSave();
  commitHistory("Añadir medio a la línea de tiempo", historyBefore);
  if (Math.abs(start - desiredStart) > 0.02) showToast("Había una colisión: el medio se colocó en el hueco libre más cercano.");
}

function addTitleClip(text) {
  const historyBefore = captureEditorState();
  let track = project.tracks[0];
  if (!track) {
    track = createTrack();
    project.tracks.push(track);
  }
  const start = track.clips.reduce((end, clip) => Math.max(end, clip.start + clipDuration(clip)), 0);
  const clip = { id: makeId(), assetId: null, text, start, inPoint: 0, outPoint: 5 };
  track.clips.push(clip);
  selectedClipId = clip.id;
  renderAll();
  scheduleSave();
  commitHistory("Añadir título", historyBefore);
}

function removeTrack(trackId) {
  const track = project.tracks.find((item) => item.id === trackId);
  if (!track) return;
  const historyBefore = captureEditorState();
  const clipCount = track.clips.length;
  project.tracks = project.tracks.filter((item) => item.id !== trackId);
  if (track.clips.some((clip) => clip.id === selectedClipId)) selectedClipId = null;
  renderAll();
  scheduleSave();
  commitHistory("Eliminar pista", historyBefore);
  const clipMessage = clipCount ? ` y sus ${clipCount} ${clipCount === 1 ? "clip" : "clips"}` : "";
  showToast(`Se eliminó «${track.name}»${clipMessage}. Los medios de la biblioteca se conservaron.`);
}

function moveTrack(trackId, targetIndex, focusDirection = null) {
  const sourceIndex = project.tracks.findIndex((track) => track.id === trackId);
  if (sourceIndex < 0 || targetIndex < 0 || targetIndex >= project.tracks.length || sourceIndex === targetIndex) return;
  const historyBefore = captureEditorState();
  const [track] = project.tracks.splice(sourceIndex, 1);
  project.tracks.splice(targetIndex, 0, track);
  renderAll();
  scheduleSave();
  commitHistory("Reordenar pistas", historyBefore);
  showToast(`Se movió «${track.name}» a la posición ${targetIndex + 1}.`);
  if (focusDirection) {
    [...trackLabelList.querySelectorAll(".track-order-button")].find((button) => (
      button.dataset.trackId === trackId && button.dataset.direction === focusDirection
    ))?.focus();
  }
}

function clearTrackDropPreview() {
  for (const row of [...trackLabelList.children, ...timelineLanes.children]) {
    row.classList.remove("is-reorder-target", "is-reorder-before", "is-reorder-after");
  }
}

function showTrackDropPreview(trackId, position) {
  clearTrackDropPreview();
  for (const row of [...trackLabelList.children, ...timelineLanes.children]) {
    if (row.dataset.trackId !== trackId) continue;
    row.classList.add("is-reorder-target", `is-reorder-${position}`);
  }
}

function getTrackDropPosition(element, clientY) {
  const bounds = element.getBoundingClientRect();
  return clientY < bounds.top + bounds.height / 2 ? "before" : "after";
}

function dropTrackOn(draggedTrackId, targetTrackId, position) {
  const sourceIndex = project.tracks.findIndex((track) => track.id === draggedTrackId);
  const targetIndex = project.tracks.findIndex((track) => track.id === targetTrackId);
  if (sourceIndex < 0 || targetIndex < 0) return;
  const insertionIndex = targetIndex + (position === "after" ? 1 : 0);
  moveTrack(draggedTrackId, insertionIndex > sourceIndex ? insertionIndex - 1 : insertionIndex);
}

function renderTrackLabels() {
  trackLabelList.replaceChildren();
  project.tracks.forEach((track, index) => {
    const label = document.createElement("div");
    label.className = "track-label";
    label.dataset.trackId = track.id;
    label.setAttribute("role", "group");
    label.setAttribute("aria-label", track.name);
    label.style.setProperty("--track-color", track.color || ["#9a82be", "#7396ad", "#b28c79", "#83a18b"][index % 4]);
    label.title = `${track.name} · acepta cualquier tipo de medio`;
    label.draggable = true;
    label.addEventListener("dragstart", (event) => {
      if (event.target.closest("button")) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.setData("application/x-editor-track", track.id);
      event.dataTransfer.effectAllowed = "move";
    });
    label.addEventListener("dragover", (event) => {
      if (!Array.from(event.dataTransfer.types).includes("application/x-editor-track")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      showTrackDropPreview(track.id, getTrackDropPosition(label, event.clientY));
    });
    label.addEventListener("dragleave", (event) => {
      if (!(event.relatedTarget instanceof Node) || !label.contains(event.relatedTarget)) clearTrackDropPreview();
    });
    label.addEventListener("drop", (event) => {
      const draggedTrackId = event.dataTransfer.getData("application/x-editor-track");
      if (!draggedTrackId) return;
      event.preventDefault();
      const position = getTrackDropPosition(label, event.clientY);
      clearTrackDropPreview();
      dropTrackOn(draggedTrackId, track.id, position);
    });
    label.addEventListener("dragend", clearTrackDropPreview);
    const dot = document.createElement("i");
    const name = document.createElement("span");
    name.className = "track-name";
    name.textContent = track.name.toLocaleUpperCase("es");
    name.title = track.name;
    const reorder = document.createElement("span");
    reorder.className = "track-reorder";
    const moveUp = document.createElement("button");
    moveUp.className = "track-order-button";
    moveUp.type = "button";
    moveUp.textContent = "↑";
    moveUp.title = "Subir pista";
    moveUp.setAttribute("aria-label", `Subir ${track.name}`);
    moveUp.dataset.trackId = track.id;
    moveUp.dataset.direction = "up";
    moveUp.disabled = index === 0;
    moveUp.addEventListener("click", () => moveTrack(track.id, index - 1, "up"));
    const moveDown = document.createElement("button");
    moveDown.className = "track-order-button";
    moveDown.type = "button";
    moveDown.textContent = "↓";
    moveDown.title = "Bajar pista";
    moveDown.setAttribute("aria-label", `Bajar ${track.name}`);
    moveDown.dataset.trackId = track.id;
    moveDown.dataset.direction = "down";
    moveDown.disabled = index === project.tracks.length - 1;
    moveDown.addEventListener("click", () => moveTrack(track.id, index + 1, "down"));
    reorder.append(moveUp, moveDown);
    const remove = document.createElement("button");
    remove.className = "remove-track";
    remove.type = "button";
    remove.setAttribute("aria-label", `Eliminar pista ${track.name}`);
    remove.title = "Eliminar pista";
    remove.textContent = "×";
    remove.addEventListener("click", () => removeTrack(track.id));
    label.append(dot, name, reorder, remove);
    trackLabelList.append(label);
  });
  syncTrackLabelsScroll();
}

function syncTrackLabelsScroll() {
  trackLabelList.style.transform = `translateY(${-timelineScroll.scrollTop}px)`;
}

function renderTimeline() {
  const duration = projectDuration();
  const width = Math.ceil(duration * pixelsPerSecond);
  timelineCanvas.style.width = `${width}px`;
  timelineCanvas.style.setProperty("--timeline-step", `${pixelsPerSecond * 5}px`);
  timelineRuler.replaceChildren();
  for (let second = 0; second <= duration; second += 5) {
    const tick = document.createElement("span");
    tick.className = "ruler-tick";
    tick.style.left = `${second * pixelsPerSecond}px`;
    tick.textContent = `${String(Math.floor(second / 60)).padStart(2, "0")}:${String(second % 60).padStart(2, "0")}`;
    timelineRuler.append(tick);
  }

  timelineLanes.replaceChildren();
  for (const track of project.tracks) {
    const lane = document.createElement("div");
    lane.className = "timeline-lane";
    lane.dataset.trackId = track.id;
    lane.addEventListener("dragover", (event) => {
      if (Array.from(event.dataTransfer.types).includes("application/x-editor-track")) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        showTrackDropPreview(track.id, getTrackDropPosition(lane, event.clientY));
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      lane.classList.add("is-drop-target");
    });
    lane.addEventListener("dragleave", (event) => {
      if (event.relatedTarget instanceof Node && lane.contains(event.relatedTarget)) return;
      lane.classList.remove("is-drop-target");
      clearTrackDropPreview();
    });
    lane.addEventListener("drop", (event) => {
      event.preventDefault();
      lane.classList.remove("is-drop-target");
      const draggedTrackId = event.dataTransfer.getData("application/x-editor-track");
      if (draggedTrackId) {
        const position = getTrackDropPosition(lane, event.clientY);
        clearTrackDropPreview();
        dropTrackOn(draggedTrackId, track.id, position);
        return;
      }
      const assetId = event.dataTransfer.getData("text/plain");
      const bounds = lane.getBoundingClientRect();
      addAssetToTimeline(assetId, track.id, Math.max(0, (event.clientX - bounds.left) / pixelsPerSecond));
    });
    lane.addEventListener("click", (event) => {
      if (event.target !== lane || !selectedClipId) return;
      deselectSelectedClip();
    });

    for (const clip of track.clips) {
      const asset = clip.assetId ? findAsset(clip.assetId) : null;
      const type = asset?.type || "title";
      const element = document.createElement("div");
      element.className = `timeline-clip type-${type}${clip.id === selectedClipId ? " is-selected" : ""}`;
      element.style.left = `${clip.start * pixelsPerSecond}px`;
      element.style.width = `${Math.max(1, clipDuration(clip) * pixelsPerSecond)}px`;
      element.dataset.clipId = clip.id;
      element.title = clip.text || asset?.name || "Clip";
      element.tabIndex = 0;
      element.setAttribute("role", "button");
      element.setAttribute("aria-label", `${clip.text || asset?.name || "Clip"} en ${track.name}`);
      element.setAttribute("aria-keyshortcuts", "Enter Space ContextMenu Shift+F10");
      const name = document.createElement("span");
      name.className = "clip-name";
      name.textContent = clip.text || asset?.name || "Medio";
      const leftHandle = document.createElement("span");
      leftHandle.className = "trim-handle left";
      leftHandle.setAttribute("aria-hidden", "true");
      const rightHandle = document.createElement("span");
      rightHandle.className = "trim-handle right";
      rightHandle.setAttribute("aria-hidden", "true");
      element.append(leftHandle, name, rightHandle);
      element.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        openClipContextMenu(clip.id, event.clientX, event.clientY);
      });
      element.addEventListener("pointerdown", (event) => beginClipDrag(event, track, clip, element));
      element.addEventListener("click", (event) => {
        event.stopPropagation();
        selectedClipId = clip.id;
        renderTimeline();
        renderInspector();
        focusTimelineClip(clip.id);
      });
      element.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          selectedClipId = clip.id;
          renderTimeline();
          renderInspector();
          focusTimelineClip(clip.id);
        } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault();
          const bounds = element.getBoundingClientRect();
          openClipContextMenu(clip.id, bounds.right, bounds.bottom);
        }
      });
      lane.append(element);
    }
    timelineLanes.append(lane);
  }
  syncTrackLabelsScroll();
  renderPlayhead();
}

function deselectSelectedClip() {
  if (!selectedClipId) return;
  selectedClipId = null;
  renderTimeline();
  renderInspector();
  updateClipActions();
}

function focusTimelineClip(clipId) {
  [...timelineLanes.querySelectorAll(".timeline-clip")]
    .find((candidate) => candidate.dataset.clipId === clipId)
    ?.focus({ preventScroll: true });
}

function beginClipDrag(event, track, clip, element) {
  if (event.button !== 0) return;
  element.focus({ preventScroll: true });
  event.preventDefault();
  const historyBefore = captureEditorState();
  selectedClipId = clip.id;
  renderInspector();
  updateClipActions();
  const dragSide = event.target.classList.contains("left")
    ? "left"
    : event.target.classList.contains("right")
      ? "right"
      : "move";
  const originX = event.clientX;
  const originStart = clip.start;
  const originIn = clip.inPoint;
  const originOut = clip.outPoint;
  const originDuration = clipDuration(clip);
  const clipBounds = element.getBoundingClientRect();
  const asset = clip.assetId ? findAsset(clip.assetId) : null;
  const clipType = asset?.type || "title";
  const clipLabel = clip.text || asset?.name || "Clip";
  const pointerType = event.pointerType;
  let targetTrack = track;
  let targetLane = element.closest(".timeline-lane");
  let dragGhost = null;
  let dropPlaceholder = null;
  let didMove = false;
  let wasShifted = false;
  let collisionAtRelease = false;
  let contextPressTimer = 0;
  let lastPointerX = event.clientX;
  let lastPointerY = event.clientY;

  function moveClip(moveEvent) {
    lastPointerX = moveEvent.clientX;
    lastPointerY = moveEvent.clientY;
    if (
      pointerType === "touch" &&
      Math.hypot(moveEvent.clientX - originX, moveEvent.clientY - event.clientY) > 8
    ) {
      window.clearTimeout(contextPressTimer);
    }
    const delta = (moveEvent.clientX - originX) / pixelsPerSecond;
    if (dragSide === "move") {
      const pointedLane = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest(".timeline-lane");
      const nextTrack = project.tracks.find((item) => item.id === pointedLane?.dataset.trackId);
      if (nextTrack && pointedLane !== targetLane) {
        targetLane?.classList.remove("is-drop-target");
        targetLane = pointedLane;
        targetTrack = nextTrack;
      }

      const desiredStart = Math.max(0, originStart + delta);
      const nextStart = findNearestAvailableStart(targetTrack, originDuration, desiredStart, clip.id);
      clip.start = nextStart;
      clip.inPoint = originIn;
      clip.outPoint = originOut;
      const shifted = Math.abs(clip.start - desiredStart) > 0.02;
      element.classList.toggle("is-shifted", shifted);
      wasShifted ||= shifted;
      if (!dragGhost) {
        element.classList.add("is-drag-source");
        dragGhost = document.createElement("div");
        dragGhost.className = `clip-drag-ghost type-${clipType}`;
        dragGhost.textContent = clipLabel;
        dragGhost.style.width = `${Math.max(1, originDuration * pixelsPerSecond)}px`;
        document.body.append(dragGhost);
        dropPlaceholder = document.createElement("div");
        dropPlaceholder.className = "clip-drop-placeholder";
        dropPlaceholder.hidden = true;
      }
      dragGhost.style.left = `${moveEvent.clientX - (originX - clipBounds.left)}px`;
      dragGhost.style.top = `${moveEvent.clientY - (event.clientY - clipBounds.top)}px`;
      if (pointedLane) {
        targetLane.classList.add("is-drop-target");
        if (dropPlaceholder.parentElement !== targetLane) targetLane.append(dropPlaceholder);
        dropPlaceholder.hidden = false;
        dropPlaceholder.style.left = `${clip.start * pixelsPerSecond}px`;
        dropPlaceholder.style.width = `${Math.max(1, clipDuration(clip) * pixelsPerSecond)}px`;
      } else {
        targetLane?.classList.remove("is-drop-target");
        if (dropPlaceholder) dropPlaceholder.hidden = true;
      }
    } else {
      let candidateStart = originStart;
      let candidateIn = originIn;
      let candidateOut = originOut;
      if (dragSide === "left") {
        const appliedDelta = Math.max(Math.max(-originStart, -originIn), Math.min(delta, originDuration - 0.2));
        candidateStart = originStart + appliedDelta;
        candidateIn = originIn + appliedDelta;
      } else {
        const asset = clip.assetId ? findAsset(clip.assetId) : null;
        const maximum = asset?.duration > 0 ? asset.duration : originOut + 300;
        candidateOut = Math.max(originIn + 0.2, Math.min(maximum, originOut + delta));
      }
      const candidateDuration = candidateOut - candidateIn;
      const collision = hasTimelineCollision(track, candidateStart, candidateStart + candidateDuration, clip.id);
      element.classList.toggle("is-collision", collision);
      collisionAtRelease = collision;
      if (collision) return;
      clip.start = candidateStart;
      clip.inPoint = candidateIn;
      clip.outPoint = candidateOut;
    }
    didMove ||= Math.abs(clip.start - originStart) > 0.001
      || Math.abs(clip.inPoint - originIn) > 0.001
      || Math.abs(clip.outPoint - originOut) > 0.001
      || targetTrack !== track;
    if (dragSide !== "move") {
      element.style.left = `${clip.start * pixelsPerSecond}px`;
      element.style.width = `${Math.max(1, clipDuration(clip) * pixelsPerSecond)}px`;
    }
  }

  function finishMove(endEvent) {
    if (endEvent.type === "pointerup") moveClip(endEvent);
    const releaseLane = endEvent.type === "pointerup"
      ? document.elementFromPoint(endEvent.clientX, endEvent.clientY)?.closest(".timeline-lane")
      : null;
    const cancelled = endEvent.type === "pointercancel" || (dragSide === "move" && !releaseLane);
    window.clearTimeout(contextPressTimer);
    window.removeEventListener("pointermove", moveClip);
    window.removeEventListener("pointerup", finishMove);
    window.removeEventListener("pointercancel", finishMove);
    if (cancelled) {
      clip.start = originStart;
      clip.inPoint = originIn;
      clip.outPoint = originOut;
      targetTrack = track;
    }
    targetLane?.classList.remove("is-drop-target");
    element.classList.remove("is-collision", "is-shifted");
    element.classList.remove("is-drag-source");
    dragGhost?.remove();
    dropPlaceholder?.remove();
    if (!cancelled && targetTrack !== track) {
      track.clips = track.clips.filter((item) => item.id !== clip.id);
      targetTrack.clips.push(clip);
    }
    renderTimeline();
    renderInspector();
    syncPreview(true);
    if (didMove && !cancelled) {
      scheduleSave();
      commitHistory(dragSide === "move" ? "Mover clip" : "Recortar clip", historyBefore);
    }
    if (!cancelled) {
      if (wasShifted) showToast("El clip se ajustó al hueco libre más cercano para evitar una colisión.");
      else if (collisionAtRelease) showToast("Ese recorte se superpondría con otro clip; se conservó el último ajuste válido.");
    }
  }

  if (pointerType === "touch") {
    contextPressTimer = window.setTimeout(() => {
      finishMove({ type: "pointercancel" });
      openClipContextMenu(clip.id, lastPointerX, lastPointerY);
    }, 520);
  }
  window.addEventListener("pointermove", moveClip);
  window.addEventListener("pointerup", finishMove, { once: true });
  window.addEventListener("pointercancel", finishMove, { once: true });
}

function makePropertyInput(labelText, value, onChange, min = 0, step = 0.1) {
  const label = document.createElement("label");
  label.className = "property-label";
  label.append(document.createTextNode(labelText));
  const input = document.createElement("input");
  input.type = "number";
  input.className = "property-input";
  input.min = String(min);
  input.step = String(step);
  input.value = String(Number(value.toFixed(2)));
  input.addEventListener("change", () => onChange(Number(input.value)));
  label.append(input);
  return label;
}

function renderInspector() {
  inspectorContent.replaceChildren();
  const selected = findClip(selectedClipId);
  if (!selected) {
    const empty = document.createElement("div");
    empty.className = "inspector-empty";
    const mark = document.createElement("span");
    mark.textContent = "⌖";
    const copy = document.createElement("p");
    copy.textContent = "Selecciona un clip para editar sus propiedades.";
    empty.append(mark, copy);
    inspectorContent.append(empty);
    return;
  }

  const { track, clip } = selected;
  const asset = clip.assetId ? findAsset(clip.assetId) : null;
  const summary = document.createElement("section");
  summary.className = "clip-summary";
  const kind = document.createElement("span");
  kind.className = `clip-kind type-${asset?.type || "title"}`;
  kind.textContent = asset?.type === "video" ? "▶" : asset?.type === "audio" ? "♫" : asset?.type === "image" ? "▧" : "T";
  kind.setAttribute("aria-hidden", "true");
  const summaryDetails = document.createElement("div");
  summaryDetails.className = "clip-summary-details";
  const title = document.createElement("strong");
  title.className = "clip-summary-title";
  title.textContent = clip.text || asset?.name || "Título";
  const metadata = document.createElement("span");
  metadata.className = "clip-summary-meta";
  metadata.textContent = `${track.name} · ${asset?.type?.toUpperCase() || "TÍTULO"}`;
  summaryDetails.append(title, metadata);
  summary.append(kind, summaryDetails);
  inspectorContent.append(summary);

  const timing = document.createElement("section");
  timing.className = "clip-time-section";
  const timingHeading = document.createElement("div");
  timingHeading.className = "clip-time-heading";
  const timingTitle = document.createElement("h3");
  timingTitle.textContent = "TIEMPO";
  const duration = document.createElement("span");
  duration.textContent = formatTime(clipDuration(clip));
  timingHeading.append(timingTitle, duration);
  const timeFields = document.createElement("div");
  timeFields.className = "clip-time-fields";
  timeFields.append(
    makePropertyInput("POSICIÓN · S", clip.start, (value) => {
      const desiredStart = Math.max(0, value || 0);
      const historyBefore = captureEditorState();
      clip.start = findNearestAvailableStart(track, clipDuration(clip), desiredStart, clip.id);
      renderTimeline();
      syncPreview(true);
      scheduleSave();
      commitHistory("Cambiar posición del clip", historyBefore);
      if (Math.abs(clip.start - desiredStart) > 0.02) {
        showToast("El clip se movió al hueco libre más cercano para evitar una colisión.");
      }
    }),
    makePropertyInput("ENTRADA · S", clip.inPoint, (value) => {
      const desiredIn = Math.max(0, Math.min(value || 0, clip.outPoint - 0.2));
      const nextClipStart = track.clips
        .filter((other) => other.id !== clip.id && other.start >= clip.start)
        .reduce((nearest, other) => Math.min(nearest, other.start), Number.POSITIVE_INFINITY);
      const availableDuration = nextClipStart - clip.start;
      if (Number.isFinite(nextClipStart) && availableDuration < 0.2) {
        showToast("No hay espacio suficiente antes del siguiente clip para cambiar la entrada.");
        return;
      }
      const minimumIn = Number.isFinite(nextClipStart)
        ? Math.max(0, clip.outPoint - availableDuration)
        : 0;
      const historyBefore = captureEditorState();
      clip.inPoint = Math.max(desiredIn, minimumIn);
      renderInspector();
      renderTimeline();
      scheduleSave();
      commitHistory("Cambiar entrada del clip", historyBefore);
      if (clip.inPoint > desiredIn + 0.001) showToast("La entrada se ajustó para no superponerse con el clip siguiente.");
    }),
    makePropertyInput("SALIDA · S", clip.outPoint, (value) => {
      const maximum = asset?.duration > 0 ? asset.duration : Math.max(0.2, value || 0);
      const desiredOut = Math.max(clip.inPoint + 0.2, Math.min(maximum, value || 0));
      const nextClipStart = track.clips
        .filter((other) => other.id !== clip.id && other.start >= clip.start)
        .reduce((nearest, other) => Math.min(nearest, other.start), Number.POSITIVE_INFINITY);
      const availableDuration = nextClipStart - clip.start;
      if (Number.isFinite(nextClipStart) && availableDuration < 0.2) {
        showToast("No hay espacio suficiente antes del siguiente clip para cambiar la salida.");
        return;
      }
      const maximumOut = Number.isFinite(nextClipStart) ? clip.inPoint + availableDuration : maximum;
      const historyBefore = captureEditorState();
      clip.outPoint = Math.min(desiredOut, maximumOut);
      renderInspector();
      renderTimeline();
      scheduleSave();
      commitHistory("Cambiar salida del clip", historyBefore);
      if (clip.outPoint < desiredOut) showToast("La duración se limitó para no superponerse con el clip siguiente.");
    }),
  );
  timing.append(timingHeading, timeFields);
  inspectorContent.append(timing);

  if (clip.text !== undefined) {
    const label = document.createElement("label");
    label.className = "property-label";
    label.append(document.createTextNode("TEXTO"));
    const textarea = document.createElement("textarea");
    textarea.value = clip.text || "";
    textarea.maxLength = 180;
    textarea.addEventListener("input", () => {
      const historyBefore = captureEditorState();
      clip.text = textarea.value;
      renderTimeline();
      syncPreview(true);
      scheduleSave();
      commitHistory("Editar título", historyBefore, `title-text:${clip.id}`);
    });
    label.append(textarea);
    inspectorContent.append(label);
  }

  if (asset?.type === "image" || asset?.type === "video") {
    const filters = document.createElement("section");
    filters.className = "filter-controls";
    renderFilterControls(
      filters,
      clip,
      (name, historyBefore) => {
        syncPreview(true);
        scheduleSave();
        commitHistory(`Ajustar ${name.toLowerCase()}`, historyBefore, `filter:${clip.id}:${name}`);
      },
      () => captureEditorState(),
    );
    inspectorContent.append(filters);
  }

  const remove = document.createElement("button");
  remove.className = "delete-clip";
  remove.type = "button";
  remove.textContent = "ELIMINAR CLIP";
  remove.addEventListener("click", () => deleteSelectedClip());
  inspectorContent.append(remove);
}

function renderPlayhead() {
  playheadElement.style.left = `${playhead * pixelsPerSecond}px`;
  timecode.textContent = formatTime(playhead);
  updateClipActions();
}

function isClipActive(clip, atTime) {
  return atTime >= clip.start && atTime < clip.start + clipDuration(clip);
}

function activeVisualClip(atTime) {
  for (const track of [...project.tracks].reverse()) {
    for (const clip of [...track.clips].reverse()) {
      const asset = clip.assetId ? findAsset(clip.assetId) : null;
      if (asset && (asset.type === "video" || asset.type === "image") && isClipActive(clip, atTime)) {
        return { clip, asset };
      }
    }
  }
  return null;
}

function activeTitleClip(atTime) {
  for (const track of [...project.tracks].reverse()) {
    const clip = [...track.clips].reverse().find((item) => item.text !== undefined && isClipActive(item, atTime));
    if (clip) return clip;
  }
  return null;
}

function syncPreview(force = false) {
  if (!force && Math.abs(playhead - previousPreviewTime) < 0.08) return;
  previousPreviewTime = playhead;
  const visual = activeVisualClip(playhead);
  const videoClip = visual?.asset.type === "video" ? visual.clip : null;
  const videoAsset = videoClip ? visual.asset : null;
  const imageClip = visual?.asset.type === "image" ? visual.clip : null;
  const imageAsset = imageClip ? visual.asset : null;
  const titleClip = activeTitleClip(playhead);

  previewVideo.classList.toggle("is-visible", Boolean(videoAsset));
  previewImage.classList.toggle("is-visible", Boolean(imageAsset));
  previewTitle.classList.toggle("is-visible", Boolean(titleClip));
  monitorEmpty.hidden = Boolean(videoAsset || imageAsset || titleClip);
  previewTitle.textContent = titleClip?.text || "";

  if (videoAsset) {
    const sourceTime = videoClip.inPoint + playhead - videoClip.start;
    if (previewVideo.dataset.clipId !== videoClip.id) {
      previewVideo.src = videoAsset.url;
      previewVideo.dataset.clipId = videoClip.id;
      previewVideo.load();
    }
    previewVideo.style.filter = filterStyle(videoClip.filters);
    if (previewVideo.readyState >= 1 && Math.abs(previewVideo.currentTime - sourceTime) > 0.45) {
      previewVideo.currentTime = Math.max(0, sourceTime);
    }
    if (isPlaying) previewVideo.play().catch((error) => console.warn("No se pudo reproducir la vista previa:", error));
    else previewVideo.pause();
  } else {
    previewVideo.pause();
    previewVideo.classList.remove("is-visible");
    previewVideo.dataset.clipId = "";
    previewVideo.style.filter = "";
  }

  if (imageAsset) {
    previewImage.src = imageAsset.url;
    previewImage.style.filter = filterStyle(imageClip.filters);
  } else {
    previewImage.removeAttribute("src");
    previewImage.style.filter = "";
  }

  const playingAudioIds = new Set();
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const asset = clip.assetId ? findAsset(clip.assetId) : null;
      if (asset?.type !== "audio") continue;
      let player = audioPlayers.get(clip.id);
      if (!player) {
        player = new Audio(asset.url);
        player.preload = "auto";
        player.volume = 0.8;
        audioPlayers.set(clip.id, player);
      }
      if (isClipActive(clip, playhead)) {
        playingAudioIds.add(clip.id);
        const sourceTime = clip.inPoint + playhead - clip.start;
        if (player.readyState >= 1 && Math.abs(player.currentTime - sourceTime) > 0.45) player.currentTime = sourceTime;
        if (isPlaying) player.play().catch((error) => console.warn("No se pudo reproducir el audio:", error));
        else player.pause();
      } else {
        player.pause();
      }
    }
  }
  for (const [clipId, player] of audioPlayers) {
    if (!playingAudioIds.has(clipId)) player.pause();
  }
}

function seek(time) {
  playhead = Math.max(0, Math.min(projectDuration(), Number(time) || 0));
  renderPlayhead();
  syncPreview(true);
}

function animatePlayback(now) {
  if (!isPlaying) return;
  const elapsed = Math.min(0.1, (now - previousFrameTime) / 1000);
  previousFrameTime = now;
  playhead = Math.min(projectDuration(), playhead + elapsed);
  renderPlayhead();
  syncPreview();
  if (playhead >= projectDuration()) {
    pausePlayback();
    return;
  }
  playbackFrame = window.requestAnimationFrame(animatePlayback);
}

function pausePlayback() {
  isPlaying = false;
  window.cancelAnimationFrame(playbackFrame);
  playButton.textContent = "▶";
  playButton.setAttribute("aria-label", "Reproducir");
  previewVideo.pause();
  for (const player of audioPlayers.values()) player.pause();
}

function togglePlayback() {
  if (isPlaying) {
    pausePlayback();
    return;
  }
  isPlaying = true;
  previousFrameTime = performance.now();
  playButton.textContent = "Ⅱ";
  playButton.setAttribute("aria-label", "Pausar");
  syncPreview(true);
  playbackFrame = window.requestAnimationFrame(animatePlayback);
}

function renderAll() {
  renderLibrary();
  renderTrackLabels();
  renderTimeline();
  renderInspector();
  const audioClipIds = new Set(
    project.tracks.flatMap((track) => track.clips
      .filter((clip) => findAsset(clip.assetId)?.type === "audio")
      .map((clip) => clip.id)),
  );
  for (const [clipId, player] of audioPlayers) {
    if (audioClipIds.has(clipId)) continue;
    player.pause();
    player.removeAttribute("src");
    player.load();
    audioPlayers.delete(clipId);
  }
  syncPreview(true);
}

function readMediaDuration(file, type) {
  if (type === "image") return Promise.resolve(5);
  return new Promise((resolve) => {
    const media = document.createElement(type === "audio" ? "audio" : "video");
    const objectUrl = URL.createObjectURL(file);
    const finish = (duration) => {
      URL.revokeObjectURL(objectUrl);
      media.removeAttribute("src");
      resolve(Number.isFinite(duration) && duration > 0 ? duration : 5);
    };
    const timeout = window.setTimeout(() => finish(5), 7000);
    media.preload = "metadata";
    media.onloadedmetadata = () => {
      window.clearTimeout(timeout);
      finish(media.duration);
    };
    media.onerror = () => {
      window.clearTimeout(timeout);
      finish(5);
    };
    media.src = objectUrl;
  });
}

async function importMedia(files) {
  let importedCount = 0;
  for (const file of files) {
    let localUrl;
    try {
      const extension = file.name.slice(file.name.lastIndexOf(".")).toLocaleLowerCase("en");
      const type = mediaTypesByExtension.get(extension);
      if (!type) throw new Error("Formato no compatible. Usa video, audio o imagen.");
      const duration = await readMediaDuration(file, type);
      localUrl = URL.createObjectURL(file);
      const id = makeId();
      const historyBefore = captureEditorState();
      project.assets.push({
        id,
        name: file.name.slice(0, 180),
        type,
        size: file.size,
        url: localUrl,
        duration,
      });
      pendingMedia.set(id, file);
      commitHistory("Importar medio", historyBefore);
      importedCount += 1;
    } catch (error) {
      if (localUrl) URL.revokeObjectURL(localUrl);
      console.error(`No se pudo importar ${file.name}:`, error);
      showToast(`${file.name}: ${error.message}`);
    }
  }
  if (importedCount) {
    renderAll();
    scheduleSave();
    showToast("Medios guardados localmente. Pulsa «Guardar y subir» para enviarlos al servidor.");
  }
}

function splitSelectedClip() {
  const historyBefore = captureEditorState();
  const secondId = splitClip(project, selectedClipId, playhead, makeId);
  if (!secondId) {
    showToast("Coloca el cabezal dentro del clip para dividirlo.");
    return;
  }
  selectedClipId = secondId;
  renderAll();
  scheduleSave();
  commitHistory("Dividir clip", historyBefore);
}

function copySelectedClip() {
  clipboardClip = copyClip(project, selectedClipId);
  updateClipActions();
  if (clipboardClip) showToast("Clip copiado.");
}

function pasteClipFromClipboard() {
  if (!clipboardClip) {
    showToast("Copia un clip antes de pegarlo.");
    return;
  }
  const targetTrack = findClip(selectedClipId)?.track
    || project.tracks.find((track) => track.id === clipboardClip.trackId)
    || project.tracks[0];
  if (!targetTrack) {
    showToast("Añade una pista antes de pegar el clip.");
    return;
  }
  const duration = clipDuration(clipboardClip.clip);
  const start = findNearestAvailableStart(targetTrack, duration, playhead);
  const historyBefore = captureEditorState();
  const pasted = pasteClip(project, clipboardClip, targetTrack.id, start, makeId);
  if (!pasted) {
    showToast("Añade una pista antes de pegar el clip.");
    return;
  }
  selectedClipId = pasted.clip.id;
  renderAll();
  scheduleSave();
  commitHistory("Pegar clip", historyBefore);
  if (Math.abs(start - playhead) > 0.02) showToast("Había una colisión: el clip se pegó en el hueco libre más cercano.");
}

function deleteSelectedClip() {
  const selected = findClip(selectedClipId);
  if (!selected) return;
  const historyBefore = captureEditorState();
  selected.track.clips = selected.track.clips.filter((clip) => clip.id !== selectedClipId);
  selectedClipId = null;
  renderAll();
  scheduleSave();
  commitHistory("Eliminar clip", historyBefore);
}

function moveSelectedClip(timeDelta = 0, trackDelta = 0) {
  const selected = findClip(selectedClipId);
  if (!selected) return;
  const currentTrackIndex = project.tracks.indexOf(selected.track);
  const targetTrackIndex = Math.max(0, Math.min(project.tracks.length - 1, currentTrackIndex + trackDelta));
  const targetTrack = project.tracks[targetTrackIndex];
  if (targetTrack === selected.track && timeDelta === 0) return;
  const desiredStart = Math.max(0, selected.clip.start + timeDelta);
  const start = findNearestAvailableStart(targetTrack, clipDuration(selected.clip), desiredStart, selected.clip.id);
  if (targetTrack === selected.track && Math.abs(start - selected.clip.start) < 0.001) {
    if (Math.abs(start - desiredStart) > 0.02) showToast("El clip se ajustaría sobre otro; se conservó su posición.");
    return;
  }
  const historyBefore = captureEditorState();
  if (targetTrack !== selected.track) {
    selected.track.clips = selected.track.clips.filter((clip) => clip.id !== selected.clip.id);
    targetTrack.clips.push(selected.clip);
  }
  selected.clip.start = start;
  renderAll();
  scheduleSave();
  commitHistory("Mover clip", historyBefore);
  if (Math.abs(start - desiredStart) > 0.02) showToast("El clip se ajustó al hueco libre más cercano.");
}

saveButton.addEventListener("click", () => {
  saveProject({ uploadPending: true }).catch((error) => {
    console.error("No se pudo guardar el proyecto:", error);
    setSaveStatus("Error al guardar", true);
    showToast(`No se pudo guardar el proyecto: ${error.message}`);
  });
});

newProjectButton.addEventListener("click", () => {
  if (!window.confirm("¿Crear un proyecto vacío? Se quitarán del proyecto todos los medios y clips actuales.")) return;
  const historyBefore = captureEditorState();
  pausePlayback();
  for (const asset of project.assets) {
    if (pendingMedia.has(asset.id)) continue;
    const mediaId = storedMediaId(asset);
    if (mediaId) pendingMediaDeletes.add(mediaId);
  }
  for (const assetId of pendingMedia.keys()) {
    const asset = findAsset(assetId);
    if (asset?.url.startsWith("blob:")) URL.revokeObjectURL(asset.url);
  }
  pendingMedia.clear();
  project = createEmptyProject();
  selectedClipId = null;
  clipboardClip = null;
  playhead = 0;
  renderAll();
  commitHistory("Crear proyecto vacío", historyBefore);
  window.clearTimeout(saveTimer);
  if (!localDraftExists) {
    scheduleSave();
    return;
  }
  clearLocalDraft().then(scheduleSave).catch((error) => {
    console.error("No se pudo descartar el borrador local:", error);
    setSaveStatus("Error al descartar borrador", true);
    showToast("No se pudo descartar el borrador local; pulsa Guardar para reemplazar el proyecto.");
  });
});

$("#add-track").addEventListener("click", () => {
  const historyBefore = captureEditorState();
  const track = createTrack();
  project.tracks.push(track);
  renderTrackLabels();
  renderTimeline();
  scheduleSave();
  commitHistory("Añadir pista", historyBefore);
  showToast(`Se añadió ${track.name}. Puedes colocar cualquier medio en esta pista.`);
});

mediaInput.addEventListener("change", () => {
  importMedia([...mediaInput.files]);
  mediaInput.value = "";
});

$("#title-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const titleInput = $("#title-text");
  const text = titleInput.value.trim();
  if (!text) return;
  addTitleClip(text);
  titleInput.value = "";
});

playButton.addEventListener("click", togglePlayback);
$("#stop-button").addEventListener("click", () => {
  pausePlayback();
});
$("#split-clip").addEventListener("click", splitSelectedClip);
$("#copy-clip").addEventListener("click", copySelectedClip);
$("#paste-clip").addEventListener("click", pasteClipFromClipboard);
undoActionButton.addEventListener("click", undoAction);
redoActionButton.addEventListener("click", redoAction);

function seekFromRuler(event) {
  seek((event.clientX - timelineRuler.getBoundingClientRect().left) / pixelsPerSecond);
}

timelineRuler.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  timelineRuler.setPointerCapture(event.pointerId);
  seekFromRuler(event);
});
timelineRuler.addEventListener("pointermove", (event) => {
  if (timelineRuler.hasPointerCapture(event.pointerId)) seekFromRuler(event);
});
timelineRuler.addEventListener("pointerup", (event) => {
  if (timelineRuler.hasPointerCapture(event.pointerId)) timelineRuler.releasePointerCapture(event.pointerId);
});
timelineRuler.addEventListener("pointercancel", (event) => {
  if (timelineRuler.hasPointerCapture(event.pointerId)) timelineRuler.releasePointerCapture(event.pointerId);
});
timelineRuler.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  event.stopPropagation();
  seek(playhead + (event.key === "ArrowLeft" ? -0.1 : 0.1));
});

zoomRange.addEventListener("input", () => {
  const centerTime = (timelineScroll.scrollLeft + timelineScroll.clientWidth / 2) / pixelsPerSecond;
  pixelsPerSecond = Number(zoomRange.value);
  zoomLabel.textContent = `${pixelsPerSecond} px/s`;
  renderTimeline();
  timelineScroll.scrollLeft = Math.max(0, centerTime * pixelsPerSecond - timelineScroll.clientWidth / 2);
});

$("#zoom-out").addEventListener("click", () => {
  zoomRange.value = String(Math.max(Number(zoomRange.min), Number(zoomRange.value) - 8));
  zoomRange.dispatchEvent(new Event("input"));
});
$("#zoom-in").addEventListener("click", () => {
  zoomRange.value = String(Math.min(Number(zoomRange.max), Number(zoomRange.value) + 8));
  zoomRange.dispatchEvent(new Event("input"));
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !mediaContextMenu.hidden) {
    closeMediaContextMenu(true);
    return;
  }
  if (event.key === "Escape" && actionHistoryDetails.open) {
    actionHistoryDetails.open = false;
    return;
  }
  if (event.key === "Escape" && sidebar.classList.contains("is-open")) {
    setSidebarOpen(false);
    return;
  }
  if (event.key === "Escape" && selectedClipId) {
    deselectSelectedClip();
    return;
  }
  if (saveButton.disabled) return;
  const activeElement = document.activeElement;
  const isUncommittedTextField = activeElement === mediaRenameInput || activeElement === $("#title-text");
  if (!isUncommittedTextField && (event.ctrlKey || event.metaKey) && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === "z") {
      event.preventDefault();
      if (event.shiftKey) redoAction();
      else undoAction();
      return;
    }
    if (key === "y" && !event.shiftKey) {
      event.preventDefault();
      redoAction();
      return;
    }
  }
  const inTextField = ["INPUT", "TEXTAREA"].includes(activeElement.tagName);
  const inInteractiveControl = activeElement.matches("button, a, summary, input, textarea, select, [role='button'], [role='slider']");
  if (event.code === "Space" && !inInteractiveControl) {
    event.preventDefault();
    togglePlayback();
  }
  if (inTextField || !mediaContextMenu.hidden) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
    event.preventDefault();
    copySelectedClip();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
    event.preventDefault();
    pasteClipFromClipboard();
  }
  if (!event.altKey && !event.ctrlKey && !event.metaKey && event.key === "ArrowLeft" && selectedClipId) {
    event.preventDefault();
    moveSelectedClip(-0.1);
  }
  if (!event.altKey && !event.ctrlKey && !event.metaKey && event.key === "ArrowRight" && selectedClipId) {
    event.preventDefault();
    moveSelectedClip(0.1);
  }
  if (event.altKey && event.key === "ArrowUp" && selectedClipId) {
    event.preventDefault();
    moveSelectedClip(0, -1);
  }
  if (event.altKey && event.key === "ArrowDown" && selectedClipId) {
    event.preventDefault();
    moveSelectedClip(0, 1);
  }
  if (event.key.toLowerCase() === "s" && !event.ctrlKey && !event.metaKey) splitSelectedClip();
  if (event.key === "Delete" || event.key === "Backspace") deleteSelectedClip();
});

timelineScroll.addEventListener("scroll", syncTrackLabelsScroll);
timelineScroll.addEventListener("click", (event) => {
  if (event.target === timelineScroll || event.target === timelineCanvas || event.target === timelineLanes) {
    deselectSelectedClip();
  }
});

loadProject().catch((error) => {
  console.error("No se pudo abrir el proyecto:", error);
  setSaveStatus("Error al cargar", true);
  showToast("No se pudo abrir el proyecto local.");
});
