const vscode = require("vscode");

const EXCLUDED_FILES = "**/{node_modules,.git,.next,dist,build,out,coverage}/**";

async function findPackageFiles() {
  const files = await vscode.workspace.findFiles("**/package.json", EXCLUDED_FILES);
  const uniqueFiles = new Map(files.map((uri) => [uri.toString(), uri]));

  return [...uniqueFiles.values()].sort((first, second) =>
    first.fsPath.localeCompare(second.fsPath),
  );
}

module.exports = { findPackageFiles };
