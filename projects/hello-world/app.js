const root = document.documentElement;
const themeButton = document.querySelector("#theme-toggle");
const accentButton = document.querySelector("#accent-toggle");
const accentStatus = document.querySelector("#accent-status");
const nameInput = document.querySelector("#visitor-name");
const helloButton = document.querySelector("#hello-button");
const greeting = document.querySelector("#greeting");
const themeColor = document.querySelector('meta[name="theme-color"]');

const palettes = [
  { name: "violeta", color: "#bf55ff", rgb: "191, 85, 255" },
  { name: "menta", color: "#50f2de", rgb: "80, 242, 222" },
  { name: "rosa", color: "#ff69b4", rgb: "255, 105, 180" },
  { name: "azul", color: "#7c9cff", rgb: "124, 156, 255" },
];
let paletteIndex = 0;

function sayHello() {
  const name = nameInput.value.trim();
  greeting.textContent = "Hola, " + (name || "mundo") + ".";
}

helloButton.addEventListener("click", sayHello);
nameInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") sayHello();
});

themeButton.addEventListener("click", () => {
  const nextTheme = root.dataset.theme === "dark" ? "light" : "dark";
  root.dataset.theme = nextTheme;
  themeButton.textContent = nextTheme === "dark" ? "☼" : "☾";
  themeButton.setAttribute("aria-label", "Cambiar a tema " + (nextTheme === "dark" ? "claro" : "oscuro"));
  themeColor.setAttribute("content", nextTheme === "dark" ? "#090712" : "#f5f1fb");
});

accentButton.addEventListener("click", () => {
  paletteIndex = (paletteIndex + 1) % palettes.length;
  const palette = palettes[paletteIndex];
  root.style.setProperty("--accent", palette.color);
  root.style.setProperty("--accent-rgb", palette.rgb);
  root.style.setProperty("--accent-soft", "rgba(" + palette.rgb + ", .15)");
  accentStatus.textContent = "Acento activo: " + palette.name;
});