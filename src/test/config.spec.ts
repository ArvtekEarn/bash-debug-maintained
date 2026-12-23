import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { resolveConfig, defaultLaunchConfig, terminalTitle, DebugConfiguration } from "../config";
import { findOnPath, defaultPkill } from "../which";

const base = (): DebugConfiguration => ({ type: "bashdb", name: "t", request: "launch", program: "/w/s.sh" });

describe("config - resolveConfig", () => {
    it("fills the original's defaults and the bundled bashdb", () => {
        const c = base();
        assert.strictEqual(resolveConfig(c, "/w", "linux", "/ext/dist", "/usr/bin"), undefined);
        assert.deepStrictEqual(c.args, []);
        assert.strictEqual(c.argsString, "");
        assert.strictEqual(c.cwd, "/w");
        assert.strictEqual(c.pathBash, "bash");
        assert.strictEqual(c.pathBashdb, path.join("/ext", "bashdb_dir", "bashdb"));
        assert.strictEqual(c.pathBashdbLib, path.join("/ext", "bashdb_dir"));
        assert.strictEqual(c.pathPkill, "pkill");
        assert.strictEqual(c.variablesScope, "script");
        assert.strictEqual(c.stopOnEntry, true);
    });
    it("keeps what launch.json sets", () => {
        const c = { ...base(), pathBash: "/opt/bash", cwd: "/x", variablesScope: "none", stopOnEntry: false };
        resolveConfig(c, "/w", "linux", "/ext/dist");
        assert.strictEqual(c.pathBash, "/opt/bash");
        assert.strictEqual(c.cwd, "/x");
        assert.strictEqual(c.variablesScope, "none");
        assert.strictEqual(c.stopOnEntry, false);
    });
    it("rejects deprecated keys and bad args like the original", () => {
        assert.match(resolveConfig({ ...base(), scriptPath: "x" }, "/w", "linux", "/e")!, /deprecated/);
        assert.match(resolveConfig({ ...base(), args: "a b" }, "/w", "linux", "/e")!, /array of strings/);
        const noProgram = base(); delete noProgram.program;
        assert.match(resolveConfig(noProgram, "/w", "linux", "/e")!, /program/);
    });
    it("without a workspace folder, runs in the script's directory", () => {
        const c = base();
        assert.strictEqual(resolveConfig(c, undefined, "linux", "/e"), undefined);
        assert.strictEqual(c.cwd, "/w");
    });
    it("uses WSL paths for the bundled bashdb on Windows", () => {
        const c = base();
        resolveConfig(c, "C:\\w", "win32", "C:\\ext\\dist");
        assert.ok(String(c.pathBashdb).startsWith("/mnt/c/"), c.pathBashdb);
    });
});

describe("config - consoleName (#1)", () => {
    it("names the terminal, with the old title as default", () => {
        assert.strictEqual(terminalTitle("foo"), "foo");
        assert.strictEqual(terminalTitle(undefined), "Bash Debug Console");
        assert.strictEqual(terminalTitle("  "), "Bash Debug Console");
    });
    it("is kept by resolveConfig, and refused when it is not a string", () => {
        const c = { ...base(), consoleName: "foo" };
        assert.strictEqual(resolveConfig(c, "/w", "linux", "/e"), undefined);
        assert.strictEqual(c.consoleName, "foo");
        assert.match(resolveConfig({ ...base(), consoleName: 5 }, "/w", "linux", "/e")!, /consoleName/);
    });
});

describe("config - defaultLaunchConfig (F5 without launch.json)", () => {
    it("debugs the active shell script", () => {
        assert.deepStrictEqual(defaultLaunchConfig("/w/a.sh", "shellscript"),
            { type: "bashdb", request: "launch", name: "Bash-Debug (current file)", program: "/w/a.sh" });
    });
    it("does nothing for other files", () => {
        assert.strictEqual(defaultLaunchConfig("/w/a.py", "python"), undefined);
        assert.strictEqual(defaultLaunchConfig(undefined, undefined), undefined);
    });
});

describe("which (replaces npm-which, #197 #198)", () => {
    it("finds an executable on PATH", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "which-"));
        const exe = path.join(dir, "mytool");
        fs.writeFileSync(exe, "#!/bin/sh\n");
        fs.chmodSync(exe, 0o755);
        fs.writeFileSync(path.join(dir, "notexec"), "");
        assert.strictEqual(findOnPath("mytool", `/nonexistent${path.delimiter}${dir}`), exe);
        assert.strictEqual(findOnPath("notexec", dir), undefined);
        assert.strictEqual(findOnPath("mytool", undefined), undefined);
    });
    it("prefers /usr/bin/pkill over Homebrew's on macOS", () => {
        assert.strictEqual(defaultPkill("darwin", "/usr/local/bin/pkill"), "/usr/bin/pkill");
        assert.strictEqual(defaultPkill("darwin", "/usr/bin/pkill"), "pkill");
        assert.strictEqual(defaultPkill("linux", "/usr/local/bin/pkill"), "pkill");
    });
    it("the bundle has no runtime dependencies (no npm-which to go missing)", () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"));
        assert.deepStrictEqual(pkg.dependencies, {});
    });
});
