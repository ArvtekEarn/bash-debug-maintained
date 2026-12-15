# Bash Debug (Maintained)

Debug bash scripts in VS Code: breakpoints (conditional too), step in / over / out, pause, watch, hover, Debug
Console, and a **Variables panel that shows your script's variables**. `bashdb` is included: nothing to install
except bash 4+.

Maintained fork of [Bash Debug](https://github.com/rogalmic/vscode-bash-debug) by Michał Rogaliński (1.4M installs,
last release June 2020). It is a drop-in replacement: same `"type": "bashdb"` and the same `launch.json` settings,
so your existing configurations keep working.

## What this fork fixes

| Problem in the original | Issue | Here |
|---|---|---|
| Variables panel shows only `$PWD` and `$?`; every variable has to be typed into Watch | [#168](https://github.com/rogalmic/vscode-bash-debug/issues/168) | **Script** group: every variable your script set or changed (function locals included), arrays expandable; **Arguments** (`$1`, `$2` …); **Environment** group for the rest |
| Hovering `${ARR[$@]}` (or typing it in Watch) kills the debugged script: `arithmetic syntax error` | [#203](https://github.com/rogalmic/vscode-bash-debug/issues/203) | Fixed in the bundled bashdb, on bash 5.0 – 5.3 |
| "Cannot find module 'npm-which'", nothing happens on F5 | [#198](https://github.com/rogalmic/vscode-bash-debug/issues/198), [#197](https://github.com/rogalmic/vscode-bash-debug/issues/197) | No runtime dependencies at all: one bundled file |
| Can't change a variable while paused | [#201](https://github.com/rogalmic/vscode-bash-debug/issues/201) | *Set Value* in the Variables panel (scalars and array elements) |
| Script variables named `key`, `result`, `args`, `found` … showed the debugger's own values | — | bashdb internals renamed, your values shown |
| "Error: pkill not found" in slim Docker / dev containers | — | Falls back to `/proc` when `pkill` is missing |
| Always stops on the first line ("Currently debugger stops at first command") | — | `"stopOnEntry": false` runs straight to your first breakpoint |
| Refuses bash 6 / checks only `4.*` and `5.*` | [#116](https://github.com/rogalmic/vscode-bash-debug/issues/116) | Any bash ≥ 4 |
| F5 without a `launch.json` only creates one | — | Debugs the open `.sh` file directly |

## Usage

1. Open a `.sh` file and press **F5** — or **Run → Add Configuration… → Bash Debug** to create a `launch.json`.
2. Set breakpoints in the gutter, then use the debug toolbar.

```json
{
    "type": "bashdb",
    "request": "launch",
    "name": "Bash-Debug",
    "program": "${file}",
    "args": [],
    "stopOnEntry": false
}
```

### Settings (launch.json)

| Setting | Default | |
|---|---|---|
| `program` | `${file}` | script to debug |
| `args` / `argsString` | `[]` / `""` | arguments |
| `cwd` | workspace folder | working directory |
| `env` | `{}` | extra environment variables |
| `stopOnEntry` | `true` | stop on the first line |
| `variablesScope` | `script` | `script`: Script / Arguments / Environment groups; `all`: one flat list; `none`: only `$PWD` and `$?` (original) |
| `terminalKind` | `debugConsole` | `integrated` or `external` for scripts that read stdin |
| `pathBash` | `bash` | bash to use (macOS: install bash 5 with Homebrew and set this) |
| `pathBashdb`, `pathBashdbLib` | bundled | use another bashdb |
| `pathCat`, `pathMkfifo`, `pathPkill` | from PATH | |
| `showDebugOutput`, `trace` | `true`, `false` | debugging the debugger |

### Windows
Runs through WSL, like the original: install [WSL](https://learn.microsoft.com/windows/wsl/install); `pathBash` is a
path inside WSL.

### Moving from the original
Install this one and disable **Bash Debug** (rogalmic): both register the `bashdb` debugger. Your `launch.json` needs no
change. The `${command:SelectScriptName}` and `${command:AskForScriptName}` variables still work.

## Known limits
* `$0` shows the path to bashdb (bashdb limitation).
* `BASH_REMATCH` is overwritten while stepping.
* Locals of a function are shown in the Script group (bash cannot tell them apart from globals while paused).

## Support

Free and open source, and it stays free. If it saves you time, you can [chip in what you like](https://arvtek.gumroad.com/l/support) (pay what you want): it pays for the fixes and for testing each new VS Code release.

## Credits and licence
Fork of [rogalmic/vscode-bash-debug](https://github.com/rogalmic/vscode-bash-debug) (MIT, © Microsoft Corporation,
Michał Rogaliński). Bundled [bashdb](https://github.com/Trepan-Debuggers/bashdb) by Rocky Bernstein is GPL-2.0-or-later
(`bashdb_dir/COPYING`); our changes to it are under the same licence. The extension code is MIT.

Issues: https://github.com/ArvtekEarn/bash-debug-maintained/issues

---

Built with AI coding agents; every release is reviewed and approved by the maintainer.
