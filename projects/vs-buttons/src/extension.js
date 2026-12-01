const vscode = require("vscode");
const { findPackageFiles } = require("./core/scanner");
const { readPackage } = require("./core/parser");
const { runScript } = require("./core/runner");
const { PackageScriptsViewProvider } = require("./providers/package-scripts-view-provider");

function activate(context) {
  const getPackages = async () => {
    const files = await findPackageFiles();
    const packages = await Promise.all(files.map(readPackage));
    return packages.filter((packageInfo) => packageInfo.error || packageInfo.scripts.length > 0);
  };

  const provider = new PackageScriptsViewProvider(
    context.extensionUri,
    findPackageFiles,
    getPackages,
    runScript,
  );
  const watcher = vscode.workspace.createFileSystemWatcher("**/package.json");
  let refreshTimer;

  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      void provider.refresh();
    }, 150);
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("packageScriptsPanel.view", provider),
    vscode.commands.registerCommand("packageScriptsPanel.refresh", () => provider.refresh()),
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
    new vscode.Disposable(() => clearTimeout(refreshTimer)),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
