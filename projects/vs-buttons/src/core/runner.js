const path = require("node:path");
const vscode = require("vscode");

async function runScript(packageInfo, scriptName, workspaceFolder) {
  const relativePackagePath = path.relative(workspaceFolder.uri.fsPath, packageInfo.packagePath)
    .split(path.sep)
    .join("/");
  const definition = { type: "npm", script: scriptName };
  if (relativePackagePath) {
    definition.path = relativePackagePath;
  }

  const task = new vscode.Task(
    definition,
    workspaceFolder,
    `${scriptName} (${path.basename(packageInfo.packagePath)})`,
    "npm",
  );

  task.presentationOptions = {
    reveal: vscode.TaskRevealKind.Always,
    panel: vscode.TaskPanelKind.Dedicated,
    clear: false,
  };

  return vscode.tasks.executeTask(task);
}

module.exports = { runScript };
