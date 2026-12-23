// Launch configuration defaults, free of the vscode API so they can be unit tested.
import * as path from 'path';
import { getWSLPath } from './handlePath';
import { findOnPath, defaultPkill } from './which';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DebugConfiguration = { type: string; name: string; request: string; [key: string]: any };

export const defaultTerminalTitle = "Bash Debug Console";

/** Name of the terminal the script runs in: `consoleName` from launch.json, or the default when missing or blank. */
export function terminalTitle(consoleName: string | undefined): string {
    return consoleName?.trim() || defaultTerminalTitle;
}

/** launch.json without a configuration (F5 on a .sh file): debug the active file. */
export function defaultLaunchConfig(activeFile: string | undefined, languageId: string | undefined): DebugConfiguration | undefined {
    if (!activeFile || (languageId !== undefined && languageId !== "shellscript")) {
        return undefined;
    }
    return { type: "bashdb", request: "launch", name: "Bash-Debug (current file)", program: activeFile };
}

/**
 * Fills defaults into a launch configuration. Returns an error message, or undefined when the configuration is usable.
 */
export function resolveConfig(config: DebugConfiguration, folderPath: string | undefined, platform: NodeJS.Platform, extensionDir: string, pathEnv = process.env.PATH): string | undefined {
    if (!config.type || !config.name) {
        return "Please set `type` and `name` in launch.json.";
    }
    if (!config.request) {
        return "Please set `request` attribute to `launch`.";
    }

    // Deprecated arguments of very old versions of the original extension
    if (config.bashDbPath) { return "`bashDbPath` is deprecated. Use `pathBashdb` instead."; }
    if (config.bashPath) { return "`bashPath` is deprecated. Use `pathBash` instead."; }
    if (config.commandLineArguments) { return "`commandLineArguments` is deprecated. Use `args` instead."; }
    if (config.scriptPath) { return "`scriptPath` is deprecated. Use `program` instead."; }

    if (!config.program) {
        return "Please specify `program` in launch.json.";
    }

    if (!config.args) {
        config.args = [];
    } else if (!Array.isArray(config.args)) {
        return "Please specify `args` as array of strings in launch.json.";
    }
    if (config.consoleName !== undefined && typeof config.consoleName !== "string") {
        return "Please specify `consoleName` as a string in launch.json.";
    }
    if (!config.argsString) { config.argsString = ""; }
    if (!config.env) { config.env = {}; }
    if (!config.cwd) {
        if (!folderPath) {
            // Single file opened without a folder: run where the script is.
            const p = String(config.program);
            const slash = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
            if (slash <= 0) {
                return "Unable to determine workspace folder.";
            }
            config.cwd = p.substring(0, slash);
        } else {
            config.cwd = folderPath;
        }
    }
    if (!config.pathBash) { config.pathBash = "bash"; }

    const P = platform === "win32" ? path.win32 : path.posix;
    const bundled = P.normalize(P.join(extensionDir, "..", "bashdb_dir"));
    if (!config.pathBashdb) {
        config.pathBashdb = (platform === "win32") ? getWSLPath(P.join(bundled, "bashdb")) : P.join(bundled, "bashdb");
    }
    if (!config.pathBashdbLib) {
        config.pathBashdbLib = (platform === "win32") ? getWSLPath(bundled) : bundled;
    }
    if (!config.pathCat) { config.pathCat = "cat"; }
    if (!config.pathMkfifo) { config.pathMkfifo = "mkfifo"; }
    if (!config.pathPkill) {
        config.pathPkill = defaultPkill(platform, platform === "darwin" ? findOnPath("pkill", pathEnv) : undefined);
    }
    if (config.variablesScope === undefined) { config.variablesScope = "script"; }
    if (config.stopOnEntry === undefined) { config.stopOnEntry = true; }
    return undefined;
}
