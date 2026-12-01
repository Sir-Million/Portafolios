const projectLoader = document.querySelector("#page-transition");

function hideProjectLoader() {
  if (!projectLoader) return;
  projectLoader.classList.remove("is-loading", "is-boot");
  window.setTimeout(() => { projectLoader.hidden = true; }, 280);
}

if (document.readyState === "complete") hideProjectLoader();
else window.addEventListener("load", hideProjectLoader, { once: true });
