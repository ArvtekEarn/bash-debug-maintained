// Parses the output of the bundled bashdb command `vsvars` (bashdb_dir/command/vscode.sh)
// and sorts variables into the groups shown in the Variables panel.

export const VSV_TAG = "@@vsv";

export interface BashVar {
    name: string;
    /** bash attributes, e.g. "a" (indexed array), "A" (associative), "x" (exported), "i" (integer), "r" (read-only) */
    attrs: string;
    /** scalar value, or element count for arrays */
    value: string;
    /** array elements in bash order (key -> value), undefined for scalars */
    elements?: Array<[string, string]>;
}

export interface VarSnapshot {
    vars: Map<string, BashVar>;
    /** positional parameters of the debugged script ($1, $2, ...) */
    positional: string[];
}

/** Undo the one-line escaping done by _Dbg_vsv_esc: \\ \n \t \r. */
export function unescapeValue(s: string): string {
    return s.replace(/\\([\\ntr])/g, (_m, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : "\\"));
}

export function isArray(v: BashVar): boolean {
    return /[aA]/.test(v.attrs);
}

export function parseVsvars(lines: string[]): VarSnapshot {
    const vars = new Map<string, BashVar>();
    const positional: string[] = [];
    for (const raw of lines) {
        const line = raw.replace(/\r$/, "");
        if (!line.startsWith(VSV_TAG + "\t")) {
            continue;
        }
        const f = line.split("\t");
        if (f.length < 5) {
            continue;
        }
        const kind = f[1];
        const value = f.slice(4).join("\t"); // tabs inside values are escaped, but be lenient
        if (kind === "V") {
            const v: BashVar = { name: f[2], attrs: f[3], value: unescapeValue(value) };
            if (isArray(v)) {
                v.elements = [];
            }
            vars.set(v.name, v);
        } else if (kind === "E") {
            const v = vars.get(f[2]);
            if (v && v.elements) {
                v.elements.push([unescapeValue(f[3]), unescapeValue(value)]);
            }
        } else if (kind === "P") {
            positional[parseInt(f[2], 10) - 1] = unescapeValue(value);
        }
    }
    return { vars, positional };
}

/** Text shown for a variable in the panel: scalars as is, arrays like bash prints them. */
export function displayValue(v: BashVar): string {
    if (!v.elements) {
        return v.value;
    }
    const shown = v.elements.slice(0, 20).map(([k, val]) => (v.attrs.includes("A") ? `[${k}]=${quoteForDisplay(val)}` : quoteForDisplay(val)));
    const more = parseInt(v.value, 10) > shown.length ? " …" : "";
    return `(${shown.join(" ")}${more})`;
}

function quoteForDisplay(s: string): string {
    return /^[\w./:@%+,=-]+$/.test(s) ? s : JSON.stringify(s);
}

/** Bash's own variables, never "script" variables even if they change. */
const SHELL_VARS = new Set([
    "BASH", "BASHOPTS", "BASH_ALIASES", "BASH_ARGV0", "BASH_CMDS", "BASH_LOADABLES_PATH", "BASH_REMATCH", "BASH_SUBSHELL",
    "BASH_VERSINFO", "BASH_VERSION", "BASH_MONOSECONDS", "BASH_TRAPSIG", "COMPREPLY", "DIRSTACK", "EUID", "GROUPS", "HISTCMD",
    "HISTFILESIZE", "HISTSIZE", "HOSTNAME", "HOSTTYPE", "MACHTYPE", "OPTERR", "OSTYPE", "PPID", "SHELLOPTS", "SHLVL", "UID",
]);

export interface Grouped {
    /** set or changed by the script since it started (includes function locals in scope) */
    script: BashVar[];
    /** everything else: environment and shell variables */
    environment: BashVar[];
}

/**
 * Split a snapshot into "script" and "environment" variables.
 * `baseline` is the snapshot taken when the script stopped on its first line: anything new or changed since then is
 * the script's. Without a baseline, exported and well-known shell variables count as environment.
 */
export function groupVars(now: VarSnapshot, baseline?: VarSnapshot): Grouped {
    const script: BashVar[] = [];
    const environment: BashVar[] = [];
    for (const v of now.vars.values()) {
        let isScript: boolean;
        if (SHELL_VARS.has(v.name) && v.name !== "OPTIND") {
            isScript = false;
        } else if (baseline) {
            const before = baseline.vars.get(v.name);
            isScript = before === undefined || !sameVar(before, v);
        } else {
            isScript = !v.attrs.includes("x") && !/^[A-Z][A-Z0-9_]*$/.test(v.name);
        }
        (isScript ? script : environment).push(v);
    }
    const byName = (a: BashVar, b: BashVar) => a.name.localeCompare(b.name);
    return { script: script.sort(byName), environment: environment.sort(byName) };
}

function sameVar(a: BashVar, b: BashVar): boolean {
    if (a.attrs !== b.attrs || a.value !== b.value) {
        return false;
    }
    return JSON.stringify(a.elements ?? null) === JSON.stringify(b.elements ?? null);
}

/** Only plain names can be set from the Variables panel. */
export function isAssignableName(name: string): boolean {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
}

/** Single-quote a value for bash: abc'd -> 'abc'\''d' */
export function shellQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Hex of the UTF-8 bytes, for the vsset command (the bashdb command reader mangles quotes and backslashes). */
export function toHex(s: string): string {
    return Buffer.from(s, "utf8").toString("hex");
}

