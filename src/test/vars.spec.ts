import * as assert from "assert";
import { parseVsvars, unescapeValue, groupVars, displayValue, isAssignableName, shellQuote, toHex, VarSnapshot } from "../vars";

const T = "\t";
const line = (...f: string[]) => ["@@vsv", ...f].join(T);

describe("vars - unescapeValue", () => {
    it("decodes \\n \\t \\r and \\\\", () => {
        assert.strictEqual(unescapeValue("a\\nb\\tc\\rd\\\\n"), "a\nb\tc\rd\\n");
    });
    it("leaves other backslashes alone", () => {
        assert.strictEqual(unescapeValue("C:\\x"), "C:\\x");
    });
});

describe("vars - parseVsvars", () => {
    const snap = parseVsvars([
        "bashdb<3> something else",
        line("V", "x", "", "hello world"),
        line("V", "n", "i", "42"),
        line("V", "arr", "a", "2"),
        line("E", "arr", "0", "first"),
        line("E", "arr", "1", "two\\nlines"),
        line("V", "m", "A", "1"),
        line("E", "m", "k 1", "v"),
        line("V", "PATH", "x", "/usr/bin"),
        line("P", "1", "-", "arg one"),
        line("P", "2", "-", ""),
    ]);
    it("reads scalars with attributes", () => {
        assert.deepStrictEqual(snap.vars.get("x"), { name: "x", attrs: "", value: "hello world" });
        assert.strictEqual(snap.vars.get("n")!.attrs, "i");
    });
    it("reads indexed and associative arrays", () => {
        assert.deepStrictEqual(snap.vars.get("arr")!.elements, [["0", "first"], ["1", "two\nlines"]]);
        assert.deepStrictEqual(snap.vars.get("m")!.elements, [["k 1", "v"]]);
    });
    it("reads positional parameters", () => {
        assert.deepStrictEqual(snap.positional, ["arg one", ""]);
    });
    it("ignores lines that are not vsvars output", () => {
        assert.strictEqual(snap.vars.size, 5);
    });
    it("keeps a tab that was not escaped inside the value", () => {
        const s = parseVsvars([line("V", "t", "", "a" + T + "b")]);
        assert.strictEqual(s.vars.get("t")!.value, "a\tb");
    });
    it("handles CRLF line ends", () => {
        const s = parseVsvars([line("V", "w", "", "x") + "\r"]);
        assert.strictEqual(s.vars.get("w")!.value, "x");
    });
});

describe("vars - groupVars", () => {
    const mk = (entries: Array<[string, string, string]>): VarSnapshot => ({
        vars: new Map(entries.map(([n, a, v]) => [n, { name: n, attrs: a, value: v }])), positional: [],
    });
    const baseline = mk([["HOME", "x", "/home/me"], ["PATH", "x", "/bin"], ["BASH_VERSION", "", "5.2"]]);
    it("new and changed variables are the script's (#168)", () => {
        const now = mk([["HOME", "x", "/home/me"], ["PATH", "x", "/bin:/opt"], ["HELLO", "", "world"], ["BASH_VERSION", "", "5.2"]]);
        const g = groupVars(now, baseline);
        assert.deepStrictEqual(g.script.map(v => v.name), ["HELLO", "PATH"]);
        assert.deepStrictEqual(g.environment.map(v => v.name), ["BASH_VERSION", "HOME"]);
    });
    it("without a baseline, lower-case non-exported names are the script's", () => {
        const g = groupVars(mk([["count", "i", "1"], ["HOME", "x", "/"], ["CONFIG", "", "a"], ["e", "x", "1"]]));
        assert.deepStrictEqual(g.script.map(v => v.name), ["count"]);
    });
    it("bash's own changing variables never count as script variables", () => {
        const g = groupVars(mk([["BASH_REMATCH", "a", "0"], ["PPID", "r", "9"]]), mk([]));
        assert.strictEqual(g.script.length, 0);
    });
});

describe("vars - displayValue", () => {
    it("shows indexed arrays like bash", () => {
        assert.strictEqual(displayValue({ name: "a", attrs: "a", value: "2", elements: [["0", "x"], ["1", "y z"]] }), '(x "y z")');
    });
    it("shows associative arrays with keys", () => {
        assert.strictEqual(displayValue({ name: "m", attrs: "A", value: "1", elements: [["k", "v"]] }), "([k]=v)");
    });
    it("marks long arrays as truncated", () => {
        const elements: Array<[string, string]> = Array.from({ length: 30 }, (_, i) => [String(i), "v"]);
        assert.ok(displayValue({ name: "a", attrs: "a", value: "30", elements }).endsWith(" …)"));
    });
    it("shows scalars as is", () => {
        assert.strictEqual(displayValue({ name: "s", attrs: "", value: "a b" }), "a b");
    });
});

describe("vars - helpers", () => {
    it("only plain names are assignable", () => {
        assert.ok(isAssignableName("my_var2"));
        assert.ok(!isAssignableName("$1"));
        assert.ok(!isAssignableName("a[1]"));
        assert.ok(!isAssignableName("2x"));
    });
    it("shellQuote survives single quotes", () => {
        assert.strictEqual(shellQuote("it's"), "'it'\\''s'");
    });
    it("toHex encodes UTF-8", () => {
        assert.strictEqual(toHex("é a"), "c3a92061");
    });
});
