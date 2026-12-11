// Runs the bundled bashdb on real scripts, with every bash found: `bash` on PATH plus $BASH_EXTRA
// (colon-separated paths, e.g. a bash 5.3 binary; CI sets it).
import * as assert from "assert";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { parseVsvars, toHex } from "../vars";

const LIB = path.join(__dirname, "..", "..", "bashdb_dir");
const bashes = ["bash", ...(process.env.BASH_EXTRA || "").split(":").filter(b => b && fs.existsSync(b))];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bashdb-spec-"));

function script(name: string, body: string): string {
    const p = path.join(dir, name);
    fs.writeFileSync(p, body);
    return p;
}

function run(bash: string, file: string, commands: string[], args: string[] = []): string {
    const r = spawnSync(bash, [path.join(LIB, "bashdb"), "-q", "--library", LIB, "--", file, ...args], {
        input: commands.join("\n") + "\nquit\n", encoding: "utf8", timeout: 20000, cwd: dir,
        env: { PATH: process.env.PATH, HOME: dir, LANG: "C.UTF-8" },
    });
    return (r.stdout || "") + (r.stderr || "");
}

const version = (bash: string) => spawnSync(bash, ["-c", "echo $BASH_VERSION"], { encoding: "utf8" }).stdout.trim();

const arr = script("arr.sh", '#!/bin/bash\nCOMPONENTS=(a b c)\nset -- 1\necho "${COMPONENTS[$@]}"\nv=$((1+1))\necho "end $v"\n');
const vars = script("vars.sh", [
    "#!/bin/bash",
    "key=mine; result=42; args=user; found=no",
    "declare -A map=([k1]=\"v 1\" [k2]=$'two\\nlines')",
    "list=(x 'y z')",
    "declare -i count=3",
    "f() {",
    "  local inner='in f'",
    "  echo \"$inner\"",
    "}",
    "f",
    "echo \"x=$key m=${map[k1]} new=${map[new key]}\"",
    "",
].join("\n"));

for (const bash of bashes) {
    describe(`bundled bashdb on bash ${version(bash)}`, () => {

        it("reads commands when stdin is a socket (VS Code server, Node): no /dev/stdin error", () => {
            // Node's spawnSync gives the child a socketpair as stdin, like VS Code's terminal-less launch.
            const out = run(bash, arr, ["next", "examine COMPONENTS[1]"]);
            assert.doesNotMatch(out, /No such device or address/);
            assert.match(out, /^b$/m);
        });

        it("hovering ${A[$@]} no longer ends the script (#203)", () => {
            const out = run(bash, arr, ["step", "step", "step", "examine COMPONENTS[$@]", "examine COMPONENTS[1]", "next", "examine v"]);
            assert.doesNotMatch(out, /terminated with code 1/);
            assert.doesNotMatch(out, /arithmetic syntax error/);
            assert.match(out, /^b$/m); // COMPONENTS[1]
            assert.match(out, /declare -- v="2"/);
        });

        it("examine still shows arrays, arithmetic and plain text", () => {
            const out = run(bash, arr, ["step", "examine COMPONENTS", "examine 2+3", "examine hello there"]);
            assert.match(out, /declare -a COMPONENTS=\(\[0\]="a" \[1\]="b" \[2\]="c"\)/);
            assert.match(out, /^5$/m);
            assert.match(out, /hello there/);
        });

        it("vsvars lists script variables, arrays and arguments", () => {
            const out = run(bash, vars, ["break 11", "continue", "vsvars"], ["arg one", "two"]);
            const snap = parseVsvars(out.split("\n"));
            assert.strictEqual(snap.vars.get("map")!.attrs, "A");
            assert.deepStrictEqual(new Map(snap.vars.get("map")!.elements), new Map([["k1", "v 1"], ["k2", "two\nlines"]]));
            assert.deepStrictEqual(snap.vars.get("list")!.elements, [["0", "x"], ["1", "y z"]]);
            assert.strictEqual(snap.vars.get("count")!.value, "3");
            assert.deepStrictEqual(snap.positional, ["arg one", "two"]);
            assert.ok(![...snap.vars.keys()].some(k => k.startsWith("_Dbg_")), "debugger internals leaked");
        });

        it("script variables named like bashdb's locals show the script's value", () => {
            const out = run(bash, vars, ["break 11", "continue", "vsvars", "examine key", "examine result"]);
            const snap = parseVsvars(out.split("\n"));
            assert.strictEqual(snap.vars.get("key")!.value, "mine");
            assert.strictEqual(snap.vars.get("result")!.value, "42");
            assert.strictEqual(snap.vars.get("args")!.value, "user");
            assert.strictEqual(snap.vars.get("found")!.value, "no");
            assert.match(out, /declare -- key="mine"/);
        });

        it("function locals are visible while stopped in the function", () => {
            const out = run(bash, vars, ["break 8", "continue", "vsvars"]);
            assert.strictEqual(parseVsvars(out.split("\n")).vars.get("inner")!.value, "in f");
        });

        it("vsset sets scalars and array elements; refuses read-only", () => {
            const out = run(bash, vars, ["break 11", "continue",
                `vsset key - ${toHex("it's \"new\"\\n")}`,
                `vsset map ${toHex("new key")} ${toHex("NEW")}`,
                `vsset BASHOPTS - ${toHex("x")}`,
                `vsset bad-name - 31`,
                "continue"]);
            assert.match(out, /x=it's "new"\\n m=v 1 new=NEW/);
            assert.match(out, /@@vsv\tERR\treadonly variable/);
            assert.match(out, /@@vsv\tERR\tinvalid name/);
        });

        it("breakpoints, step into functions and finish still work", () => {
            const out = run(bash, vars, ["break 10", "continue", "step", "step", "finish", "next"]);
            assert.match(out, /Breakpoint 1 hit/);
            assert.match(out, /vars\.sh:7\)/);
            assert.match(out, /in f/);
        });
    });
}
