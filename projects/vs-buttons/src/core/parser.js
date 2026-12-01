const path = require("node:path");
const vscode = require("vscode");

const SAFE_SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

async function readPackage(uri) {
  const packagePath = path.dirname(uri.fsPath);
  const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
  const relativeDirectory = workspaceFolder
    ? path.relative(workspaceFolder.uri.fsPath, packagePath) || "."
    : packagePath;
  const relativePath = workspaceFolder && vscode.workspace.workspaceFolders.length > 1
    ? path.join(workspaceFolder.name, relativeDirectory)
    : relativeDirectory;
  const result = {
    uri: uri.toString(),
    packagePath,
    relativePath: relativePath.split(path.sep).join("/"),
    packageName: "Paquete sin nombre",
    scripts: [],
    error: null,
  };

  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    const content = Buffer.from(bytes).toString("utf8").replace(/^\uFEFF/, "");
    const data = JSON.parse(content);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("El contenido debe ser un objeto JSON.");
    }

    if (typeof data.name === "string" && data.name.trim()) {
      result.packageName = data.name.trim();
    }

    if (data.scripts && typeof data.scripts === "object" && !Array.isArray(data.scripts)) {
      result.scripts = Object.entries(data.scripts)
        .filter(([name, command]) => name.length > 0 && typeof command === "string")
        .map(([name, command]) => ({
          name,
          command,
          canRun: uri.scheme === "file" && SAFE_SCRIPT_NAME.test(name),
          blockedReason: !SAFE_SCRIPT_NAME.test(name)
            ? "El nombre contiene caracteres no compatibles con una ejecución segura."
            : uri.scheme !== "file"
              ? "La ejecución desde workspaces remotos no está incluida en esta versión."
              : null,
        }));
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }

  return result;
}

module.exports = { readPackage, SAFE_SCRIPT_NAME };
