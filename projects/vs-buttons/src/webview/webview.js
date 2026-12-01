const vscode = acquireVsCodeApi();
const statusElement = document.getElementById("status");
const packagesElement = document.getElementById("packages");

function renderPackages(packages) {
  packagesElement.replaceChildren();
  statusElement.classList.remove("status-error");

  if (packages.length === 0) {
    statusElement.textContent = "No se encontraron package.json con scripts.";
    return;
  }

  statusElement.textContent = `${packages.length} paquete${packages.length === 1 ? "" : "s"}`;

  for (const packageInfo of packages) {
    const section = document.createElement("section");
    section.className = "package";

    const heading = document.createElement("h2");
    heading.textContent = packageInfo.packageName;
    section.append(heading);

    const location = document.createElement("p");
    location.className = "package-path";
    location.textContent = packageInfo.relativePath;
    section.append(location);

    if (packageInfo.error) {
      const error = document.createElement("p");
      error.className = "package-error";
      error.textContent = `No se pudo leer package.json: ${packageInfo.error}`;
      section.append(error);
    } else {
      const scripts = document.createElement("ul");
      scripts.className = "script-list";

      for (const script of packageInfo.scripts) {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.className = "script-button";
        button.type = "button";
        button.textContent = script.name;
        button.disabled = !script.canRun;
        button.dataset.packageUri = packageInfo.uri;
        button.dataset.scriptName = script.name;
        button.setAttribute(
          "aria-label",
          script.canRun
            ? `Ejecutar ${script.name} en ${packageInfo.relativePath}`
            : `${script.name} no se puede ejecutar: ${script.blockedReason}`,
        );

        const command = document.createElement("code");
        command.textContent = script.canRun
          ? `npm run ${script.name}`
          : script.blockedReason;

        item.append(button, command);
        scripts.append(item);
      }

      section.append(scripts);
    }

    packagesElement.append(section);
  }
}

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;

  const button = event.target.closest(".script-button");
  if (button) {
    vscode.postMessage({
      type: "run",
      packageUri: button.dataset.packageUri,
      scriptName: button.dataset.scriptName,
    });
  }
});

window.addEventListener("message", (event) => {
  const message = event.data;
  if (message?.type === "packages" && Array.isArray(message.packages)) {
    renderPackages(message.packages);
    return;
  }

  if (message?.type === "error") {
    statusElement.textContent = message.message;
    statusElement.classList.add("status-error");
    packagesElement.replaceChildren();
  }
});
