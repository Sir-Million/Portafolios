export const FILTER_DEFAULTS = Object.freeze({
  brightness: 100,
  contrast: 100,
  saturation: 100,
});

export function normalizeFilters(filters = {}) {
  return Object.fromEntries(
    Object.entries(FILTER_DEFAULTS).map(([name, fallback]) => {
      const value = Number(filters[name]);
      return [name, Number.isFinite(value) ? Math.min(200, Math.max(0, value)) : fallback];
    }),
  );
}

export function filterStyle(filters) {
  const { brightness, contrast, saturation } = normalizeFilters(filters);
  return `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
}

export function renderFilterControls(container, clip, onChange, onBeforeChange = () => null) {
  const heading = document.createElement("h3");
  heading.className = "filter-heading";
  heading.textContent = "Ajustes de imagen";
  container.append(heading);

  const values = normalizeFilters(clip.filters);
  for (const [name, labelText] of [
    ["brightness", "Brillo"],
    ["contrast", "Contraste"],
    ["saturation", "Saturación"],
  ]) {
    const label = document.createElement("label");
    label.className = "filter-control";
    const title = document.createElement("span");
    title.textContent = labelText;
    const value = document.createElement("output");
    value.textContent = `${values[name]}%`;
    const input = document.createElement("input");
    input.type = "range";
    input.min = "0";
    input.max = "200";
    input.step = "1";
    input.value = String(values[name]);
    input.setAttribute("aria-label", labelText);
    input.addEventListener("input", () => {
      const historyBefore = onBeforeChange(name);
      values[name] = Number(input.value);
      value.textContent = `${values[name]}%`;
      clip.filters = { ...values };
      onChange(labelText, historyBefore);
    });
    label.append(title, value, input);
    container.append(label);
  }
}
