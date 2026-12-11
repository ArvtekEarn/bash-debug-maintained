// Replaces the `npm-which` runtime dependency of the original extension, which made it fail to activate
// ("Cannot find module 'npm-which'", upstream issues #197 and #198).
import * as fs from "fs";
import * as path from "path";

/** First executable called `name` on `pathEnv` (defaults to process.env.PATH), or undefined. */
export function findOnPath(name: string, pathEnv: string | undefined = process.env.PATH, isExecutable = defaultIsExecutable): string | undefined {
    if (!pathEnv) {
        return undefined;
    }
    for (const dir of pathEnv.split(path.delimiter)) {
        if (!dir) {
            continue;
        }
        const candidate = path.join(dir, name);
        if (isExecutable(candidate)) {
            return candidate;
        }
    }
    return undefined;
}

function defaultIsExecutable(p: string): boolean {
    try {
        fs.accessSync(p, fs.constants.X_OK);
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
}

/**
 * Which pkill to use when launch.json does not say. On macOS the Homebrew/MacPorts pkill in /usr/local/bin crashes
 * VS Code (upstream wiki), so /usr/bin/pkill is preferred there.
 */
export function defaultPkill(platform: NodeJS.Platform, found: string | undefined): string {
    if (platform === "darwin" && found === "/usr/local/bin/pkill") {
        return "/usr/bin/pkill";
    }
    return "pkill";
}
