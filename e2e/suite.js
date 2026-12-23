// Runs inside a real VS Code (see run.js): starts the fixture's launch.json, stops at a breakpoint,
// reads the Variables panel data through the debug session, hovers ${COMPONENTS[$@]} (#203) and sets a variable.
const assert = require("assert");
const path = require("path");
const vscode = require("vscode");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred, ms = 20000, what = "condition") {
    for (let t = 0; t < ms; t += 100) {
        const v = pred();
        if (v) {
            return v;
        }
        await sleep(100);
    }
    throw new Error("timeout waiting for " + what);
}

exports.run = async function () {
    const ext = vscode.extensions.getExtension("arvtekearn.bash-debug-maintained");
    assert.ok(ext, "extension not found");
    const folder = vscode.workspace.workspaceFolders[0];
    const script = vscode.Uri.file(path.join(folder.uri.fsPath, "main.sh"));

    const events = [];
    const output = [];
    vscode.debug.registerDebugAdapterTrackerFactory("bashdb", {
        createDebugAdapterTracker: () => ({
            onDidSendMessage: (m) => {
                if (m.type === "event") {
                    events.push(m.event);
                    if (m.event === "output") {
                        output.push(m.body.output);
                    }
                }
            },
        }),
    });

    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(script, new vscode.Position(9, 0)))]);
    const results = [];
    const check = async (name, fn) => {
        try {
            await fn();
            results.push("PASS " + name);
        } catch (e) {
            results.push("FAIL " + name + ": " + e.message);
        }
    };

    let session;
    await check("launch.json from the original works (type bashdb) and stops at the breakpoint", async () => {
        assert.ok(await vscode.debug.startDebugging(folder, "Bash-Debug (simplest configuration)"));
        session = await waitFor(() => vscode.debug.activeDebugSession, 20000, "session");
        await waitFor(() => events.includes("stopped"), 20000, "stopped");
        const st = await session.customRequest("stackTrace", { threadId: 42 });
        assert.strictEqual(st.stackFrames[0].line, 10);
    });

    await check("Variables panel lists the script's variables (#168)", async () => {
        const scopes = (await session.customRequest("scopes", { frameId: 0 })).scopes;
        assert.deepStrictEqual(scopes.map((s) => s.name), ["Script", "Environment"]);
        const vars = (await session.customRequest("variables", { variablesReference: scopes[0].variablesReference })).variables;
        const names = vars.map((v) => v.name);
        for (const n of ["$PWD", "$?", "HELLO", "COMPONENTS", "cfg"]) {
            assert.ok(names.includes(n), n + " missing in " + names.join(","));
        }
        assert.strictEqual(vars.find((v) => v.name === "HELLO").value, "world");
    });

    await check("hover over ${COMPONENTS[$@]} keeps the script alive (#203)", async () => {
        await session.customRequest("evaluate", { expression: "COMPONENTS[$@]", context: "hover", frameId: 0 });
        const ev = await session.customRequest("evaluate", { expression: "HELLO", context: "hover", frameId: 0 });
        assert.match(ev.result, /world/);
    });

    await check("set a variable from the panel (#201), script prints it", async () => {
        const scopes = (await session.customRequest("scopes", { frameId: 0 })).scopes;
        await session.customRequest("setVariable", { variablesReference: scopes[0].variablesReference, name: "HELLO", value: "changed" });
        await session.customRequest("continue", { threadId: 42 });
        await waitFor(() => events.includes("terminated"), 20000, "terminated");
        assert.match(output.join(""), /value=changed/);
    });

    await check("consoleName names the integrated terminal (#1)", async () => {
        events.length = 0;
        assert.ok(await vscode.debug.startDebugging(folder, "Bash-Debug (named terminal)"));
        await waitFor(() => events.includes("stopped"), 20000, "stopped");
        const names = vscode.window.terminals.map((t) => t.name);
        assert.ok(names.includes("foo"), "terminals: " + names.join(", "));
        await vscode.debug.activeDebugSession.customRequest("continue", { threadId: 42 });
        await waitFor(() => events.includes("terminated"), 20000, "terminated");
    });

    console.log(results.join("\n"));
    if (results.some((r) => r.startsWith("FAIL"))) {
        throw new Error(results.filter((r) => r.startsWith("FAIL")).join("\n"));
    }
};
