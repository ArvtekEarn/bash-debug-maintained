import * as vscode from 'vscode';
import { WorkspaceFolder, DebugConfiguration, ProviderResult, CancellationToken } from 'vscode';
import { expandPath } from './handlePath';
import { defaultLaunchConfig, resolveConfig } from './config';

export const originalExtensionId = "rogalmic.bash-debug";

export function activate(context: vscode.ExtensionContext): void {

    const rootPath = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

    context.subscriptions.push(vscode.commands.registerCommand('bashDebugMaintained.getProgramName', _config => {
        // Invoked if any property in client's launch.json has ${command:AskForScriptName} in its value.
        return vscode.window.showInputBox({
            placeHolder: "Type absolute path to bash script.",
            value: (process.platform === "win32") ? "{workspaceFolder}\\path\\to\\script.sh" : "{workspaceFolder}/path/to/script.sh"
        }).then(v => expandPath(v, rootPath()));
    }));

    context.subscriptions.push(vscode.commands.registerCommand('bashDebugMaintained.selectProgramName', _config => {
        // Invoked if any property in client's launch.json has ${command:SelectScriptName} in its value.
        return vscode.workspace.findFiles("**/*.{sh,bash}", "**/node_modules/**").then((uris) => {
            const list = uris.map(u => u.fsPath).sort();
            return vscode.window.showQuickPick(list).then(result => result ? expandPath(result, rootPath()) : undefined);
        });
    }));

    context.subscriptions.push(vscode.debug.registerDebugConfigurationProvider('bashdb', new BashConfigurationProvider()));

    void warnIfOriginalEnabled(context);
}

export function deactivate(): void {
    // nothing to do
}

/** Both extensions register the `bashdb` debugger: suggest disabling the original once. */
async function warnIfOriginalEnabled(context: vscode.ExtensionContext): Promise<void> {
    const key = "originalWarningShown";
    if (vscode.extensions.getExtension(originalExtensionId) === undefined || context.globalState.get(key)) {
        return;
    }
    await context.globalState.update(key, true);
    const open = "Show it";
    const choice = await vscode.window.showInformationMessage(
        "Bash Debug (Maintained) reads the same launch.json as the original Bash Debug, which is also enabled. Disable the original so VS Code uses this one.",
        open,
    );
    if (choice === open) {
        await vscode.commands.executeCommand("workbench.extensions.search", `@installed ${originalExtensionId}`);
    }
}

export class BashConfigurationProvider implements vscode.DebugConfigurationProvider {

    resolveDebugConfiguration(folder: WorkspaceFolder | undefined, config: DebugConfiguration, _token?: CancellationToken): ProviderResult<DebugConfiguration> {
        if (!config.type && !config.request && !config.name) {
            // No launch.json: debug the active shell script directly (the original only created launch.json).
            const editor = vscode.window.activeTextEditor;
            const fallback = defaultLaunchConfig(editor?.document.uri.fsPath, editor?.document.languageId);
            if (!fallback) {
                return undefined;
            }
            Object.assign(config, fallback);
        }
        const error = resolveConfig(config, folder?.uri.fsPath, process.platform, __dirname);
        if (error) {
            return vscode.window.showErrorMessage(error).then(_ => undefined);
        }
        return config;
    }
}
