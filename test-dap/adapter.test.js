// End-to-end tests of the bundled debug adapter (dist/bashDebug.js) over the Debug Adapter Protocol,
// the same messages VS Code sends. Runs against `bash` and every path in $BASH_EXTRA (e.g. bash 5.3).
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { DebugClient } = require("@vscode/debugadapter-testsupport");

const ROOT = path.join(__dirname, "..");
const ADAPTER = path.join(ROOT, "dist", "bashDebug.js");
const LIB = process.env.BASHDB_LIB || path.join(ROOT, "bashdb_dir"); // BASHDB_LIB: run against another bashdb (e.g. the original)
const bashes = ["bash", ...(process.env.BASH_EXTRA || "").split(":").filter((b) => b && fs.existsSync(b))];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bashdbg-dap-"));

function script(name, lines) {
    const p = path.join(dir, name);
    fs.writeFileSync(p, lines.join("\n") + "\n");
    return p;
}

const MAIN = script("main.sh", [
    "#!/bin/bash",                         // 1
    "HELLO=world",                         // 2
    "COMPONENTS=(a b c)",                  // 3
    "declare -A cfg=([host]=localhost)",   // 4
    "greet() {",                           // 5
    "  local who=$1",                      // 6
    "  echo \"hi $who\"",                  // 7
    "}",                                   // 8
    "greet \"$HELLO\"",                    // 9
    "echo \"value=$HELLO arg=$1 c=${COMPONENTS[$@]:-none}\"", // 10
    "echo done",                           // 11
]);

function launchArgs(bash, extra = {}) {
    return {
        type: "bashdb", request: "launch", name: "test", program: MAIN, args: [], argsString: "",
        cwd: dir, env: {}, pathBash: bash, pathBashdb: path.join(LIB, "bashdb"), pathBashdbLib: LIB,
        pathCat: "cat", pathMkfifo: "mkfifo", pathPkill: "pkill", terminalKind: "debugConsole",
        showDebugOutput: false, trace: false, variablesScope: "script", stopOnEntry: true, ...extra,
    };
}

/** initialize + launch + breakpoints + configurationDone; resolves with the first stopped event. */
async function start(dc, args, breakpointLines = []) {
    const stopped = dc.waitForEvent("stopped", 20000);
    await dc.initializeRequest({ adapterID: "bashdb", linesStartAt1: true, columnsStartAt1: true, pathFormat: "path" });
    const launched = dc.launch(args);
    await dc.waitForEvent("initialized", 20000);
    if (breakpointLines.length) {
        await dc.setBreakpointsRequest({ source: { path: MAIN }, breakpoints: breakpointLines.map((line) => ({ line })) });
    }
    await dc.configurationDoneRequest();
    await launched;
    return stopped;
}

async function topLine(dc) {
    const st = await dc.stackTraceRequest({ threadId: 42 });
    return st.body.stackFrames[0].line;
}

async function variablesOf(dc, scopeName) {
    const frame = (await dc.stackTraceRequest({ threadId: 42 })).body.stackFrames[0];
    const scopes = (await dc.scopesRequest({ frameId: frame.id })).body.scopes;
    const scope = scopes.find((s) => s.name.startsWith(scopeName));
    if (!scope) {
        return { scopes, vars: undefined };
    }
    const vars = (await dc.variablesRequest({ variablesReference: scope.variablesReference })).body.variables;
    return { scopes, vars };
}

function collectOutput(dc) {
    const out = [];
    dc.on("output", (e) => out.push(e.body.output));
    return () => out.join("");
}

/** Plays VS Code's part of runInTerminal: runs the command and answers (DebugClient drops requests from the adapter). */
function answerRunInTerminal(dc, onArgs) {
    const dispatch = dc.dispatch.bind(dc);
    dc.dispatch = (body) => {
        const m = JSON.parse(body);
        if (m.type !== "request" || m.command !== "runInTerminal") {
            return dispatch(body);
        }
        onArgs(m.arguments);
        // Like VS Code, through a shell that stays the parent: on disconnect the adapter kills its parent's children.
        const child = spawn("bash", ["-c", '"$@"; exit $?', "terminal", ...m.arguments.args], { cwd: dir, stdio: "ignore" });
        const json = JSON.stringify({ type: "response", seq: 0, request_seq: m.seq, command: m.command, success: true, body: { processId: child.pid } });
        dc.outputStream.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
    };
}

const version = (bash) => spawnSync(bash, ["-c", "echo $BASH_VERSION"], { encoding: "utf8" }).stdout.trim();

for (const bash of bashes) {
    describe(`debug adapter on bash ${version(bash)}`, function () {
        this.timeout(30000);
        let dc;
        beforeEach(async () => {
            dc = new DebugClient("node", ADAPTER, "bashdb");
            await dc.start();
        });
        afterEach(async () => {
            await dc.stop().catch(() => undefined);
        });

        it("stops on entry, then at a breakpoint", async () => {
            const first = await start(dc, launchArgs(bash), [10]);
            assert.strictEqual(first.body.reason, "entry");
            assert.strictEqual(await topLine(dc), 2);
            const hit = dc.waitForEvent("stopped", 20000);
            await dc.continueRequest({ threadId: 42 });
            assert.strictEqual((await hit).body.reason, "breakpoint");
            assert.strictEqual(await topLine(dc), 10);
        });

        it("stopOnEntry: false runs straight to the first breakpoint", async () => {
            const first = await start(dc, launchArgs(bash, { stopOnEntry: false }), [10]);
            assert.strictEqual(first.body.reason, "breakpoint");
            assert.strictEqual(await topLine(dc), 10);
        });

        it("Variables panel shows the script's variables, arrays and arguments (#168)", async () => {
            await start(dc, launchArgs(bash, { args: ["first arg"] }), [10]);
            const hit = dc.waitForEvent("stopped", 20000);
            await dc.continueRequest({ threadId: 42 });
            await hit;
            const { scopes, vars } = await variablesOf(dc, "Script");
            assert.deepStrictEqual(scopes.map((s) => s.name), ["Script", "Arguments ($1, $2, …)", "Environment"]);
            const byName = Object.fromEntries(vars.map((v) => [v.name, v]));
            assert.strictEqual(byName.HELLO.value, "world");
            assert.strictEqual(byName.COMPONENTS.value, "(a b c)");
            assert.ok(byName.COMPONENTS.variablesReference > 0);
            assert.ok(byName.$PWD && byName["$?"], "keeps $PWD and $? from the original");
            assert.ok(!byName.PATH, "PATH belongs in Environment");
            const elems = (await dc.variablesRequest({ variablesReference: byName.cfg.variablesReference })).body.variables;
            assert.deepStrictEqual(elems.map((e) => [e.name, e.value]), [["[host]", "localhost"]]);
            const env = (await variablesOf(dc, "Environment")).vars;
            assert.ok(env.some((v) => v.name === "PATH"));
            const argsScope = (await variablesOf(dc, "Arguments")).vars;
            assert.deepStrictEqual(argsScope.map((v) => [v.name, v.value]), [["$1", "first arg"]]);
        });

        it("function locals appear while stopped inside the function", async () => {
            await start(dc, launchArgs(bash), [7]);
            const hit = dc.waitForEvent("stopped", 20000);
            await dc.continueRequest({ threadId: 42 });
            await hit;
            const { vars } = await variablesOf(dc, "Script");
            assert.strictEqual(vars.find((v) => v.name === "who").value, "world");
        });

        it("setVariable changes the running script's value (#201)", async () => {
            const output = collectOutput(dc);
            await start(dc, launchArgs(bash), [10]);
            let hit = dc.waitForEvent("stopped", 20000);
            await dc.continueRequest({ threadId: 42 });
            await hit;
            const { vars } = await variablesOf(dc, "Script");
            const ref = (await dc.scopesRequest({ frameId: 0 })).body.scopes[0].variablesReference;
            const r = await dc.setVariableRequest({ variablesReference: ref, name: "HELLO", value: "it's changed" });
            assert.strictEqual(r.body.value, "it's changed");
            assert.ok(vars.length > 0);
            const done = dc.waitForEvent("terminated", 20000);
            await dc.continueRequest({ threadId: 42 });
            await done;
            assert.match(output(), /value=it's changed/);
        });

        it("hovering ${COMPONENTS[$@]} does not kill the script (#203)", async () => {
            const output = collectOutput(dc);
            await start(dc, launchArgs(bash), [10]);
            const hit = dc.waitForEvent("stopped", 20000);
            await dc.continueRequest({ threadId: 42 });
            await hit;
            await dc.evaluateRequest({ expression: "COMPONENTS[$@]", context: "hover", frameId: 0 });
            const ev = await dc.evaluateRequest({ expression: "HELLO", context: "hover", frameId: 0 });
            assert.match(ev.body.result, /world/);
            const done = dc.waitForEvent("terminated", 20000);
            await dc.continueRequest({ threadId: 42 });
            await done;
            assert.match(output(), /done/);
            assert.doesNotMatch(output(), /terminated with code 1/);
        });

        it("variablesScope: none keeps the original panel ($PWD and $? only)", async () => {
            await start(dc, launchArgs(bash, { variablesScope: "none" }), []);
            const { scopes, vars } = await variablesOf(dc, "Local");
            assert.deepStrictEqual(scopes.map((s) => s.name), ["Local"]);
            assert.deepStrictEqual(vars.map((v) => v.name), ["$PWD", "$?"]);
        });

        for (const [consoleName, title] of [["foo", "foo"], [undefined, "Bash Debug Console"]]) {
            it(`consoleName ${consoleName}: asks for a terminal named "${title}" (#1)`, async () => {
                let asked;
                answerRunInTerminal(dc, (args) => { asked = args; });
                const first = await start(dc, launchArgs(bash, { terminalKind: "integrated", stopOnEntry: false, consoleName }), [10]);
                assert.strictEqual(first.body.reason, "breakpoint");
                assert.strictEqual(asked.kind, "integrated");
                assert.strictEqual(asked.title, title);
            });
        }

        it("consoleName without a terminal says why it does nothing (#1)", async () => {
            const output = collectOutput(dc);
            await start(dc, launchArgs(bash, { consoleName: "foo" }), []);
            assert.match(output(), /consoleName.*terminalKind/);
        });

        it("step into a function and out again", async () => {
            await start(dc, launchArgs(bash), [9]);
            let hit = dc.waitForEvent("stopped", 20000);
            await dc.continueRequest({ threadId: 42 });
            await hit;
            hit = dc.waitForEvent("stopped", 20000);
            await dc.stepInRequest({ threadId: 42 });
            assert.strictEqual((await hit).body.reason, "step");
            // bash reports the function's first line as its header (5) or first command (6)
            assert.ok([5, 6].includes(await topLine(dc)));
            hit = dc.waitForEvent("stopped", 20000);
            await dc.stepOutRequest({ threadId: 42 });
            await hit;
            assert.ok([9, 10].includes(await topLine(dc)));
        });
    });
}
