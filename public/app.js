const projectGrid = document.querySelector("#project-grid");
const projectFilters = document.querySelector("#project-filters");
const emptyState = document.querySelector("#empty-state");
const loadError = document.querySelector("#load-error");
const projectCount = document.querySelector("#project-count");
const navCount = document.querySelector("#nav-count");
const heroPreview = document.querySelector("#hero-preview");
const heroCover = document.querySelector("#hero-cover");
const heroProjectName = document.querySelector("#hero-project-name");
const year = document.querySelector("#year");
const pageTransition = document.querySelector("#page-transition");
const currentPageNotice = document.querySelector("#current-page-notice");
const topNavLinks = [...document.querySelectorAll(".top-nav a[href^='#']")];

document.documentElement.classList.add("has-motion");
year.textContent = new Date().getFullYear();

let allProjects = [];
let activeCategory = "all";
let revealObserver;
let currentPageNoticeTimer;
const pageLoadReady = document.readyState === "complete"
  ? Promise.resolve()
  : new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));

function showCurrentPageNotice() {
  if (!currentPageNotice) return;
  window.clearTimeout(currentPageNoticeTimer);
  currentPageNotice.hidden = false;
  currentPageNotice.classList.remove("is-visible");
  void currentPageNotice.offsetWidth;
  currentPageNotice.classList.add("is-visible");
  currentPageNoticeTimer = window.setTimeout(hideCurrentPageNotice, 3000);
}

function hideCurrentPageNotice() {
  if (!currentPageNotice || currentPageNotice.hidden) return;
  window.clearTimeout(currentPageNoticeTimer);
  currentPageNotice.classList.remove("is-visible");
  window.setTimeout(() => { currentPageNotice.hidden = true; }, 260);
}

currentPageNotice?.addEventListener("click", hideCurrentPageNotice);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideCurrentPageNotice();
});

function startProjectTransition(project) {
  window.location.assign(project.url);
}

function makeTextElement(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function observeReveals(root = document) {
  const items = root.querySelectorAll("[data-reveal]:not(.is-visible)");
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) {
    items.forEach((item) => item.classList.add("is-visible"));
    return;
  }

  revealObserver ??= new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("is-visible");
      observer.unobserve(entry.target);
    }
  }, { threshold: 0.12, rootMargin: "0px 0px -28px 0px" });

  items.forEach((item) => revealObserver.observe(item));
}

function makeProjectCard(project, index) {
  const article = document.createElement("article");
  article.className = `project-card${index === 0 ? " is-featured" : ""}`;
  if (project.important) article.classList.add("is-important");
  article.dataset.reveal = "project";
  article.style.setProperty("--reveal-delay", `${Math.min(index * 80, 320)}ms`);

  article.addEventListener("pointermove", (event) => {
    const bounds = article.getBoundingClientRect();
    article.style.setProperty("--pointer-x", `${event.clientX - bounds.left}px`);
    article.style.setProperty("--pointer-y", `${event.clientY - bounds.top}px`);
  });
  article.classList.add("is-clickable-project", project.isLanding ? "is-current-project" : "has-transition");
  article.addEventListener("click", (event) => {
    event.preventDefault();
    if (project.isLanding) showCurrentPageNotice();
    else startProjectTransition(project);
  });

  const preview = document.createElement("a");
  preview.className = "project-preview";
  preview.href = project.url;
  preview.setAttribute("aria-label", `Abrir proyecto: ${project.title}`);
  preview.append(makeTextElement("span", "preview-label", `${String(index + 1).padStart(2, "0")} / ${project.category}`));

  if (project.cover) {
    const image = document.createElement("img");
    image.src = project.cover;
    image.alt = `Vista previa de ${project.title}`;
    image.loading = index === 0 ? "eager" : "lazy";
    image.decoding = "async";
    preview.append(image);
  } else {
    const fallback = makeTextElement("span", "preview-fallback", project.title);
    fallback.setAttribute("aria-hidden", "true");
    preview.append(fallback);
  }
  const previewAction = makeTextElement("span", "preview-action", project.important ? "✳" : "↗");
  previewAction.setAttribute("aria-hidden", "true");
  preview.append(previewAction);

  const info = document.createElement("div");
  info.className = "project-info";

  const top = document.createElement("div");
  top.className = "project-info-top";
  top.append(
    makeTextElement("span", "project-category", project.category),
    makeTextElement("span", "project-status", project.status),
  );
  if (project.important) top.append(makeTextElement("span", "project-important", "✦ IMPORTANTE"));

  const number = makeTextElement("span", "project-number", `PIEZA ${String(index + 1).padStart(2, "0")}`);
  const title = document.createElement("h3");
  title.className = "project-title";
  const titleLink = document.createElement("a");
  titleLink.href = project.url;
  titleLink.textContent = project.title;
  title.append(titleLink);
  const description = makeTextElement("p", "project-description", project.description);

  info.append(top, number, title, description);
  if (project.tags.length) {
    const tags = document.createElement("ul");
    tags.className = "project-tags";
    for (const tag of project.tags) tags.append(makeTextElement("li", "project-tag", tag));
    info.append(tags);
  }

  const footer = document.createElement("div");
  footer.className = "project-card-footer";
  const link = document.createElement("a");
  link.className = "project-link";
  link.href = project.url;
  link.append(document.createTextNode(project.isLanding ? "YA ESTÁS AQUÍ " : "VER PROYECTO "));
  link.append(makeTextElement("span", "", project.isLanding ? "✳" : "↗"));
  const footerNote = makeTextElement("span", "project-number", project.isLanding ? "YA ESTÁS AQUÍ" : "EXPLORAR");
  footer.append(link, footerNote);
  info.append(footer);

  article.append(preview, info);
  return article;
}

function renderFilters(projects) {
  const categories = [...new Set(projects.map((project) => project.category))]
    .sort((a, b) => a.localeCompare(b, "es"));
  const buttons = ["Todos", ...categories].map((label, index) => {
    const category = index === 0 ? "all" : label;
    const button = makeTextElement("button", "filter-button", label);
    button.type = "button";
    button.dataset.category = category;
    button.setAttribute("aria-pressed", String(activeCategory === category));
    button.addEventListener("click", () => {
      if (activeCategory === category) return;
      activeCategory = category;
      renderFilters(allProjects);
      renderProjectCards();
    });
    return button;
  });
  projectFilters.replaceChildren(...buttons);
}

function renderProjectCards() {
  const visibleProjects = activeCategory === "all"
    ? allProjects
    : allProjects.filter((project) => project.category === activeCategory);
  projectGrid.replaceChildren(...visibleProjects.map(makeProjectCard));
  emptyState.hidden = allProjects.length > 0;
  projectCount.textContent = `${String(visibleProjects.length).padStart(2, "0")} / ${String(allProjects.length).padStart(2, "0")} PROYECTOS`;
  observeReveals(projectGrid);
}

function updateHero(project) {
  heroProjectName.textContent = `${project.title.toLocaleUpperCase("es")} · ${project.category.toLocaleUpperCase("es")}`;
  heroPreview.href = "#projects";
  heroPreview.setAttribute("aria-label", `Proyecto aleatorio: ${project.title}. Ir a todos los proyectos`);
  if (!project.cover) {
    heroCover.replaceChildren(makeTextElement("span", "cover-fallback", project.title));
    return Promise.resolve();
  }

  const image = document.createElement("img");
  image.src = project.cover;
  image.alt = "";
  image.loading = "eager";
  heroCover.replaceChildren(image);
  return image.decode().catch(() => {});
}

async function loadProjects() {
  try {
    const response = await fetch("/api/projects", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    allProjects = await response.json();
    navCount.textContent = String(allProjects.length).padStart(2, "0");
    renderFilters(allProjects);
    renderProjectCards();
    if (allProjects.length) {
      const randomProject = allProjects[Math.floor(Math.random() * allProjects.length)];
      await updateHero(randomProject);
    }
  } catch (error) {
    console.error("Error al cargar proyectos:", error);
    projectCount.textContent = "NO DISPONIBLE";
    loadError.hidden = false;
  }
}

function observeActiveSection() {
  if (!("IntersectionObserver" in window)) return;
  const observer = new IntersectionObserver((entries) => {
    const section = entries
      .filter((entry) => entry.isIntersecting)
      .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
    if (!section) return;
    for (const link of topNavLinks) {
      if (link.hash === `#${section.target.id}`) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  }, { threshold: [0.25, 0.5, 0.75], rootMargin: "-20% 0px -35% 0px" });
  document.querySelectorAll("main section[id]").forEach((section) => observer.observe(section));
}

function setHeaderScrollMotion() {
  const header = document.querySelector(".site-header");
  let previousY = window.scrollY;
  let ticking = false;

  window.addEventListener("scroll", () => {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(() => {
      const currentY = window.scrollY;
      header.classList.toggle("is-scrolled", currentY > 16);
      if (currentY < 90) header.classList.remove("is-hidden");
      else if (currentY > previousY + 3) header.classList.add("is-hidden");
      else if (currentY < previousY - 3) header.classList.remove("is-hidden");
      previousY = currentY;
      ticking = false;
    });
  }, { passive: true });
}

observeReveals();
observeActiveSection();
setHeaderScrollMotion();
loadProjects().finally(() => pageLoadReady.then(() => {
  pageTransition?.classList.remove("is-loading", "is-boot");
  window.setTimeout(() => {
    pageTransition.hidden = true;
  }, 280);
}));
