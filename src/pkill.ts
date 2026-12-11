// pkill is used to stop and pause the debugged script. Minimal Linux images (Debian/Ubuntu "slim" dev containers,
// many CI images) ship without procps, so when the default `pkill` is missing we signal children through /proc.

/** Shell command sending `signal` to the children of `parentPid` (optionally only those whose command line contains `pattern`). */
export function pkillCommand(pathPkill: string, signal: string, parentPid: string | number, pattern: string | undefined, useProcFallback: boolean): string {
    if (!useProcFallback) {
        return `${pathPkill} -${signal} -P "${parentPid}"${pattern ? ` -f ${pattern}` : ""}`;
    }
    return `__bd_pkill() { local s=$1 pp=$2 pat=$3 p line cmd; ` +
        `for p in /proc/[0-9]*; do ` +
        `read -r line < "$p/stat" 2>/dev/null || continue; ` +
        `line=\${line##*) }; set -- $line; [[ $2 == "$pp" ]] || continue; ` +
        `if [[ -n $pat ]]; then cmd=$(< "$p/cmdline") 2>/dev/null; [[ $cmd == *"$pat"* ]] || continue; fi; ` +
        `kill -$s "\${p#/proc/}" 2>/dev/null; done; return 0; }; ` +
        `__bd_pkill ${signal} "${parentPid}" "${pattern ?? ""}"`;
}
