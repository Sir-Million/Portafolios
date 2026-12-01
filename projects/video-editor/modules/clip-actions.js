export function splitClip(project, clipId, playhead, makeId) {
  for (const track of project.tracks) {
    const index = track.clips.findIndex((clip) => clip.id === clipId);
    if (index < 0) continue;

    const clip = track.clips[index];
    const splitOffset = playhead - clip.start;
    if (splitOffset <= 0.05 || splitOffset >= clip.outPoint - clip.inPoint - 0.05) return null;

    const splitPoint = clip.inPoint + splitOffset;
    const secondHalf = {
      ...structuredClone(clip),
      id: makeId(),
      start: playhead,
      inPoint: splitPoint,
    };
    clip.outPoint = splitPoint;
    track.clips.splice(index + 1, 0, secondHalf);
    return secondHalf.id;
  }
  return null;
}

export function copyClip(project, clipId) {
  for (const track of project.tracks) {
    const clip = track.clips.find((item) => item.id === clipId);
    if (clip) return { trackId: track.id, clip: structuredClone(clip) };
  }
  return null;
}

export function pasteClip(project, copiedClip, preferredTrackId, start, makeId) {
  if (!copiedClip) return null;
  const track = project.tracks.find((item) => item.id === preferredTrackId)
    || project.tracks.find((item) => item.id === copiedClip.trackId);
  if (!track) return null;

  const clip = {
    ...structuredClone(copiedClip.clip),
    id: makeId(),
    start: Math.max(0, Number(start) || 0),
  };
  track.clips.push(clip);
  return { track, clip };
}
