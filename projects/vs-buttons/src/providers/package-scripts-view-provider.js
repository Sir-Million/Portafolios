const crypto = require("node:crypto");
const path = require("node:path");
const vscode = require("vscode");
const { SAFE_SCRIPT_NAME } = require("../core/parser");

class PackageScriptsViewProvider {
  constructor(extensionUri, findPackageFiles, getPackages, runScript) {
    this.extensionUri = extensionUri;
    this.findPackageFiles = findPackageFiles;
    this.getPackages = getPackages;
    this.runScript = runScript;
    this.view = undefined;
    this.messageListener = undefined;
  }

  resolveWebviewView(webviewView) {
    this.messageListener?.dispose();
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, "src", "webview"),
      ],
    };
    webviewView.webview.html = this.getHtml(webviewView.webview);
    this.messageListener = webviewView.webview.onDidReceiveMessage((message) => {
      this.handleMessage(message);
    });
    webviewView.onDidDispose(() => {
      this.messageListener?.dispose();
      this.messageListener = undefined;
      this.view = undefined;
    });

    void this.refresh();
  }

  async handleMessage(message) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      console.warn("Package Scripts Panel recibió un mensaje inválido.");
      return;
    }

    if (message.type === "refresh") {
      await this.refresh();
      return;
    }

    if (message.type === "run") {
      await this.handleRun(message);
      return;
    }

    console.warn("Package Scripts Panel recibió un tipo de mensaje desconocido.");
  }

  async refresh() {
    const view = this.view;
    if (!view) return;

    try {
      const packages = await this.getPackages();
      if (this.view === view) {
        view.webview.postMessage({ type: "packages", packages });
      }
    } catch (error) {
      console.error("No se pudo actualizar Package Scripts Panel:", error);
      if (this.view === view) {
        view.webview.postMessage({
          type: "error",
          message: "No se pudieron buscar los package.json del workspace.",
        });
      }
    }
  }

  async handleRun(message) {
    if (typeof message.packageUri !== "string" || typeof message.scriptName !== "string") {
      await vscode.window.showErrorMessage("La solicitud de ejecución no es válida.");
      return;
    }

    try {
      const packageUri = vscode.Uri.parse(message.packageUri);
      const workspaceFolder = vscode.workspace.getWorkspaceFolder(packageUri);
      if (
        path.basename(packageUri.fsPath).toLowerCase() !== "package.json" ||
        !workspaceFolder
      ) {
        throw new Error("El paquete ya no pertenece al workspace abierto.");
      }
      if (packageUri.scheme !== "file") {
        throw new Error("La ejecución de scripts solo está disponible en workspaces locales.");
      }

      const detectedFiles = await this.findPackageFiles();
      if (!detectedFiles.some((uri) => uri.toString() === packageUri.toString())) {
        throw new Error("No se encontró ese package.json dentro de los archivos detectados.");
      }

      const packages = await this.getPackages();
      const packageInfo = packages.find((item) => item.uri === packageUri.toString());
      if (!packageInfo || packageInfo.error) {
        throw new Error(packageInfo?.error || "No se pudo volver a leer el package.json.");
      }

      const script = packageInfo.scripts.find((item) => item.name === message.scriptName);
      if (!script) {
        throw new Error("El script ya no existe en el package.json actual.");
      }
      if (!script.canRun || !SAFE_SCRIPT_NAME.test(script.name)) {
        throw new Error("El nombre de este script contiene caracteres no compatibles con una ejecución segura.");
      }

      await this.runScript(packageInfo, script.name, workspaceFolder);
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error);
      await vscode.window.showErrorMessage(`No se pudo ejecutar el script: ${details}`);
    }
  }

  getHtml(webview) {
    const nonce = getNonce();
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "src", "webview", "webview.js"),
    );
    const stylesUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "src", "webview", "styles.css"),
    );

    return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}' ${webview.cspSource};">
  <link rel="stylesheet" href="${stylesUri}">
  <title>Package Scripts</title>
</head>
<body>
  <main>
    <p id="status" class="status" role="status">Buscando scripts...</p>
    <div id="packages" aria-live="polite"></div>
  </main>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function getNonce() {
  return crypto.randomBytes(16).toString("base64");
}

module.exports = { PackageScriptsViewProvider };
