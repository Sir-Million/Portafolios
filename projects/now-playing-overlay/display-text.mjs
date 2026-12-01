export function getDisplayChannelName(channel) {
  const normalized = typeof channel === "string" ? channel.trim().replace(/\s+/g, " ") : "";
  if (!normalized) return "Canal no disponible";

  const words = normalized.split(" ");
  const midpoint = words.length / 2;
  if (Number.isInteger(midpoint)) {
    const firstHalf = words.slice(0, midpoint).join(" ");
    const secondHalf = words.slice(midpoint).join(" ");
    if (firstHalf.toLowerCase() === secondHalf.toLowerCase()) return firstHalf;
  }
  return normalized;
}
