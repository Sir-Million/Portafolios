const LEGACY_DEFAULT_NAMES = Object.freeze({
  video: "video",
  image: "imagenes",
  title: "titulos",
  audio: "audio",
});

function normalizeName(name) {
  return String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("es");
}

export function normalizeTracks(tracks) {
  let migrated = false;
  const normalized = tracks.map((track, index) => {
    const source = track && typeof track === "object" ? track : {};
    const id = source.id || `track-${index + 1}`;
    const legacyDefaultName = LEGACY_DEFAULT_NAMES[source.type] === normalizeName(source.name);
    const name = legacyDefaultName || !source.name ? `Pista ${index + 1}` : source.name;
    const clips = Array.isArray(source.clips) ? source.clips : [];

    if (
      id !== source.id ||
      source.type !== "generic" ||
      name !== source.name ||
      clips !== source.clips
    ) migrated = true;

    return { ...source, id, type: "generic", name, clips };
  });
  return { tracks: normalized, migrated };
}
