import {
    Logger, logger,
    DebugSession, LoggingDebugSession,
    InitializedEvent, TerminatedEvent, StoppedEvent, OutputEvent,
    Thread, StackFrame, Scope, Source, Breakpoint
} from '@vscode/debugadapter';
import { DebugProtocol } from '@vscode/debugprotocol';
import { BashVar, VarSnapshot, parseVsvars, groupVars, displayValue, isAssignableName, VSV_TAG, unescapeValue, toHex } from './vars';
import { ChildProcess } from 'child_process';
import { basename, normalize, join, isAbsolute } from 'path';
import * as fs from 'fs';
import { validatePath } from './bashRuntime';
import { getWSLPath, reverseWSLPath, escapeCharactersInBashdbArg, getWSLLauncherPath } from './handlePath';
import { EventSource } from './eventSource';
import { spawnBashScript, spawnBashScriptSync } from './spawnBash';
import { pkillCommand } from './pkill';
import { terminalTitle } from './config';
import { quote } from 'shell-quote'

export interface LaunchRequestArguments extends DebugProtocol.LaunchRequestArguments {

    // Non-optional arguments are guaranteed to be defined in extension.ts: resolveDebugConfiguration().
    argsString: string;
    args: string[];
    env: object;
    cwd: string;
    cwdEffective: string;
    program: string;
    programEffective: string;
    pathBash: string;
    pathBashdb: string;
    pathBashdbLib: string;
    pathCat: string;
    pathMkfifo: string;
    pathPkill: string;
    terminalKind?: 'integrated' | 'external' | 'debugConsole';
    /** name of the terminal the script runs in (terminalKind integrated or external) */
    consoleName?: string;
    showDebugOutput?: boolean;
    /** enable logging the Debug Adapter Protocol */
    trace?: boolean;
    /** what the Variables panel shows: script (default), all, none (original behaviour) */
    variablesScope?: 'script' | 'all' | 'none';
    /** stop on the first line (default true, like the original) */
    stopOnEntry?: boolean;
}

/** variablesReference numbers for the fixed groups; arrays get ARRAY_BASE + index. */
const REF_SCRIPT = 1, REF_ARGS = 2, REF_ENV = 3, REF_STATUS = 4, ARRAY_BASE = 1000;

export class BashDebugSession extends LoggingDebugSession {

    private static THREAD_ID = 42;
    private static END_MARKER = "############################################################";

    private launchArgs: LaunchRequestArguments;

    private proxyProcess: ChildProcess;

    private currentBreakpointIds = new Map<string, Array<number>>();
    private proxyData = new Map<string, string>();

    private fullDebugOutput = [""];
    private fullDebugOutputIndex = 0;

    private debuggerExecutableBusy = false;
    private debuggerExecutableClosing = false;

    private outputEventSource = new EventSource();

    private debuggerProcessParentId = -1;

    /** Set once VS Code sent configurationDone: until then the entry stop is held back. */
    private configurationDone = false;
    private entryStopPending = false;
    /** Variables as they were on the first line: what changed since is "the script's". */
    private baseline: VarSnapshot | undefined;
    /** Variables of the current stop (cleared on continue/step). */
    private snapshot: Promise<VarSnapshot> | undefined;
    private arrayRefs: BashVar[] = [];
    /** Reason reported with the next stop: entry, then breakpoint after continue, step after next/step/finish. */
    private stopReason = "entry";
    private usePkillFallback = false;

    private pkill(signal: string, parentPid: string | number, pattern?: string): string {
        return pkillCommand(this.launchArgs.pathPkill, signal, parentPid, pattern, this.usePkillFallback);
    }

    public constructor() {
        super("bash-debug.txt");
        this.setDebuggerLinesStartAt1(true);
        this.setDebuggerColumnsStartAt1(true);
    }

    protected initializeRequest(response: DebugProtocol.InitializeResponse, _args: DebugProtocol.InitializeRequestArguments): void {

        response.body = response.body || {};

        response.body.supportsConditionalBreakpoints = true;
        response.body.supportsConfigurationDoneRequest = true;
        response.body.supportsEvaluateForHovers = true;
        response.body.supportsStepBack = false;
        response.body.supportsSetVariable = true;
        this.sendResponse(response);
    }

    protected disconnectRequest(response: DebugProtocol.DisconnectResponse, _args: DebugProtocol.DisconnectArguments): void {

        this.releaseDebugger();

        spawnBashScript(`${this.pkill("KILL", this.debuggerProcessParentId)}; ${this.pkill("TERM", this.proxyData["PROXYID"])}`,
            this.launchArgs.pathBash,
            data => this.sendEvent(new OutputEvent(`${data}`, 'console')));

        this.proxyProcess.on("exit", () => {
            this.debuggerExecutableClosing = true;
            this.sendResponse(response);
        });
    }

    protected async launchRequest(response: DebugProtocol.LaunchResponse, args: LaunchRequestArguments): Promise<void> {

        this.launchArgs = args;

        logger.setup(args.trace ? Logger.LogLevel.Verbose : Logger.LogLevel.Stop, false);

        if (process.platform === "win32") {
            args.cwdEffective = `${getWSLPath(args.cwd)}`;
            args.programEffective = `${getWSLPath(args.program)}`;
        }
        else {
            args.cwdEffective = args.cwd;
            args.programEffective = args.program;
        }

        const errorMessage = validatePath(
            args.cwdEffective, args.pathBash, args.pathBashdb, args.pathCat, args.pathMkfifo, args.pathPkill);

        if (errorMessage !== "") {
            response.success = false;
            response.message = errorMessage;
            this.sendResponse(response);
            return;
        }

        // No pkill (slim containers): signal through /proc instead of refusing to start.
        this.usePkillFallback = args.pathPkill === "pkill" && process.platform !== "win32" &&
            spawnBashScriptSync(`type pkill`, args.pathBash, 5000).status !== 0;

        const fifo_path = "/tmp/vscode-bash-debug-fifo-" + (Math.floor(Math.random() * 10000) + 10000);

        // http://tldp.org/LDP/abs/html/io-redirection.html
        this.proxyProcess = spawnBashScript(
            `function cleanup()
		{
			exit_code=$?
			trap '' ERR SIGINT SIGTERM EXIT
			exec 4>&-
			rm "${fifo_path}_in"
			rm "${fifo_path}"
			exit $exit_code
		}
		echo "::PROXYID::$$" >&2
		trap 'cleanup' ERR SIGINT SIGTERM EXIT
		mkfifo "${fifo_path}"
		mkfifo "${fifo_path}_in"

		"${args.pathCat}" "${fifo_path}" &
		exec 4>"${fifo_path}"
		"${args.pathCat}" >"${fifo_path}_in"`
                .replace("\r", ""),
            this.launchArgs.pathBash,
            (data, category) => {
                if (args.showDebugOutput || category === "console") {
                    this.sendEvent(new OutputEvent(`${data}`, category));
                }
            });

        this.proxyProcess.stdin?.write(`examine Debug environment: bash_ver=$BASH_VERSION, bashdb_ver=$_Dbg_release, program=$0, args=$*\nprint "$PPID"\nhandle INT stop\nprint '${BashDebugSession.END_MARKER}'\n`);

        const envVars = Object.keys(this.launchArgs.env)
            .map(e => `export ${e}='${this.launchArgs.env[e]}';`)
            .reduce((prev, next) => prev + next, ``);

        const command = this.joinCommands(
            `${envVars}cd "${args.cwdEffective}"`,
            `while [[ ! -p "${fifo_path}" ]]; do sleep 0.25; done`,
            `"${args.pathBash}" "${args.pathBashdb}" --quiet --tty "${fifo_path}" --tty_in "${fifo_path}_in" --library "${args.pathBashdbLib}" -- "${args.programEffective}" ${quote(args.args)} ${args.argsString}`);

        if (this.launchArgs.terminalKind === "debugConsole" || this.launchArgs.terminalKind === undefined) {
            if (this.launchArgs.consoleName) {
                this.sendEvent(new OutputEvent("`consoleName` has no effect in the Debug Console: set `terminalKind` to `integrated` in launch.json.\n", 'console'));
            }
            spawnBashScript(
                command,
                this.launchArgs.pathBash,
                (data, category) => this.sendEvent(new OutputEvent(`${data}`, category)));
        }
        else {
            const currentShell = (process.platform === "win32") ? getWSLLauncherPath(true) : args.pathBash;
            const optionalBashPathArgument = (currentShell !== args.pathBash) ? args.pathBash : "";
            const termArgs: DebugProtocol.RunInTerminalRequestArguments = {
                kind: this.launchArgs.terminalKind,
                title: terminalTitle(this.launchArgs.consoleName),
                cwd: ".",
                args: [currentShell, optionalBashPathArgument, `-c`, command].filter(arg => arg !== ""),
            };

            this.runInTerminalRequest(termArgs, 10000, (response) => {
                if (!response.success) {
                    this.sendEvent(new OutputEvent(`${JSON.stringify(response)}`, 'console'));
                }
            });
        }

        await this.onDebuggerAvailable();

        this.processDebugTerminalOutput();
        this.launchRequestFinalize(response, args);
    }

    private joinCommands(...cmd: string[]): string {
        return cmd.join(`; `);
    }

    private async launchRequestFinalize(response: DebugProtocol.LaunchResponse, _args: LaunchRequestArguments): Promise<void> {

        while (await this.onNextDebuggerOutput()) {
            for (let i = 0; i < this.fullDebugOutput.length; i++) {
                if (this.fullDebugOutput[i] === BashDebugSession.END_MARKER) {

                    this.debuggerProcessParentId = parseInt(this.fullDebugOutput[i - 1]);
                    BashDebugSession.END_MARKER = `${this.debuggerProcessParentId}${BashDebugSession.END_MARKER}`;
                    this.sendResponse(response);
                    this.sendEvent(new OutputEvent(`Sending InitializedEvent`, 'telemetry'));
                    this.releaseDebugger();
                    this.sendEvent(new InitializedEvent());

                    return;
                }
            }
        }
    }

    protected async setBreakPointsRequest(response: DebugProtocol.SetBreakpointsResponse, args: DebugProtocol.SetBreakpointsArguments): Promise<void> {

        await this.onDebuggerAvailable();

        if (!args.source.path) {
            this.sendEvent(new OutputEvent("Error: setBreakPointsRequest(): args.source.path is undefined.", 'console'));
            return;
        }

        let sourcePath = (process.platform === "win32") ? getWSLPath(args.source.path) : args.source.path;

        if (sourcePath !== undefined) {
            sourcePath = escapeCharactersInBashdbArg(sourcePath);
        }

        let setBreakpointsCommand = ``;

        if (this.currentBreakpointIds[args.source.path] === undefined) {
            this.currentBreakpointIds[args.source.path] = [];
            setBreakpointsCommand += `load ${sourcePath}\n`;
        }

        setBreakpointsCommand += (this.currentBreakpointIds[args.source.path].length > 0)
            ? `print 'delete <${this.currentBreakpointIds[args.source.path].join(" ")}>'\ndelete ${this.currentBreakpointIds[args.source.path].join(" ")}\nyes\n`
            : ``;

        if (args.breakpoints) {
            args.breakpoints.forEach((b) => { setBreakpointsCommand += `print 'break <${sourcePath}:${b.line} ${b.condition ? b.condition : ""}> '\nbreak ${sourcePath}:${b.line} ${b.condition ? escapeCharactersInBashdbArg(b.condition) : ""}\n`; });
        }

        if (this.launchArgs.showDebugOutput) {
            setBreakpointsCommand += `info files\ninfo breakpoints\n`;
        }

        const currentLine = this.fullDebugOutput.length;
        this.proxyProcess.stdin?.write(`${setBreakpointsCommand}print '${BashDebugSession.END_MARKER}'\n`);
        this.setBreakPointsRequestFinalize(response, args, currentLine);
    }

    private async setBreakPointsRequestFinalize(response: DebugProtocol.SetBreakpointsResponse, args: DebugProtocol.SetBreakpointsArguments, currentOutputLength: number): Promise<void> {

        if (!args.source.path) {
            this.sendEvent(new OutputEvent("Error: setBreakPointsRequestFinalize(): args.source.path is undefined.", 'console'));
            return;
        }

        while (await this.onNextDebuggerOutput()) {
            if (this.promptReached(currentOutputLength)) {
                this.currentBreakpointIds[args.source.path] = [];
                const breakpoints = new Array<DebugProtocol.Breakpoint>();

                for (let i = currentOutputLength; i < this.fullDebugOutput.length - 2; i++) {

                    if (this.fullDebugOutput[i - 1].indexOf("break <") === 0 && this.fullDebugOutput[i - 1].indexOf("> ") > 0) {

                        const lineNodes = this.fullDebugOutput[i].split(" ");
                        const bp = <DebugProtocol.Breakpoint>new Breakpoint(true, this.convertDebuggerLineToClient(parseInt(lineNodes[lineNodes.length - 1].replace(".", ""))));
                        bp.id = parseInt(lineNodes[1]);
                        breakpoints.push(bp);
                        this.currentBreakpointIds[args.source.path].push(bp.id);
                    }
                }

                response.body = { breakpoints: breakpoints };
                this.releaseDebugger();
                this.sendResponse(response);
                return;
            }
        }
    }

    protected async threadsRequest(response: DebugProtocol.ThreadsResponse): Promise<void> {

        response.body = { threads: [new Thread(BashDebugSession.THREAD_ID, "Bash thread")] };
        this.sendResponse(response);
    }

    protected async stackTraceRequest(response: DebugProtocol.StackTraceResponse, args: DebugProtocol.StackTraceArguments): Promise<void> {

        await this.onDebuggerAvailable();

        const currentLine = this.fullDebugOutput.length;
        this.proxyProcess.stdin?.write(`print backtrace\nbacktrace\nprint '${BashDebugSession.END_MARKER}'\n`);
        this.stackTraceRequestFinalize(response, args, currentLine);
    }

    private async stackTraceRequestFinalize(response: DebugProtocol.StackTraceResponse, args: DebugProtocol.StackTraceArguments, currentOutputLength: number): Promise<void> {

        while (await this.onNextDebuggerOutput()) {
            if (this.promptReached(currentOutputLength)) {
                const lastStackLineIndex = this.fullDebugOutput.length - 3;

                let frames = new Array<StackFrame>();
                for (let i = currentOutputLength; i <= lastStackLineIndex; i++) {
                    const lineContent = this.fullDebugOutput[i];
                    const frameIndex = parseInt(lineContent.substr(2, 2));
                    const frameText = lineContent;
                    let frameSourcePath = lineContent.substr(lineContent.lastIndexOf("`") + 1, lineContent.lastIndexOf("'") - lineContent.lastIndexOf("`") - 1);
                    const frameLine = parseInt(lineContent.substr(lineContent.lastIndexOf(" ")));

                    if ((process.platform === "win32")) {

                        frameSourcePath = reverseWSLPath(frameSourcePath);
                    }

                    frameSourcePath = isAbsolute(frameSourcePath) ? frameSourcePath : normalize(join(this.launchArgs.cwd, frameSourcePath));

                    frames.push(new StackFrame(
                        frameIndex,
                        frameText,
                        fs.existsSync(frameSourcePath) ? new Source(basename(frameSourcePath), this.convertDebuggerPathToClient(frameSourcePath), undefined, undefined, 'bash-adapter-data') : undefined,
                        this.convertDebuggerLineToClient(frameLine)
                    ));
                }

                if (frames.length > 0) {
                    this.sendEvent(new OutputEvent(`Execution breaks at '${frames[0].name}'\n`, 'telemetry'));
                }

                const totalFrames = this.fullDebugOutput.length - currentOutputLength - 1;

                const startFrame = typeof args.startFrame === 'number' ? args.startFrame : 0;
                const maxLevels = typeof args.levels === 'number' ? args.levels : 100;
                frames = frames.slice(startFrame, Math.min(startFrame + maxLevels, frames.length));

                response.body = { stackFrames: frames, totalFrames: totalFrames };
                this.releaseDebugger();
                this.sendResponse(response);
                return;
            }
        }
    }

    protected async scopesRequest(response: DebugProtocol.ScopesResponse, _args: DebugProtocol.ScopesArguments): Promise<void> {

        if (this.launchArgs.variablesScope === 'none') {
            // Original behaviour: only $PWD and $?
            response.body = { scopes: [new Scope("Local", REF_STATUS, false)] };
            this.sendResponse(response);
            return;
        }
        const snap = await this.getSnapshot();
        const scopes = [new Scope(this.launchArgs.variablesScope === 'all' ? "Variables" : "Script", REF_SCRIPT, false)];
        if (snap.positional.length > 0) {
            scopes.push(new Scope("Arguments ($1, $2, …)", REF_ARGS, false));
        }
        if (this.launchArgs.variablesScope !== 'all') {
            scopes.push(new Scope("Environment", REF_ENV, true));
        }
        response.body = { scopes: scopes };
        this.sendResponse(response);
    }

    /** Variables of the current stop, fetched once with the bundled `vsvars` command. */
    private getSnapshot(): Promise<VarSnapshot> {
        if (!this.snapshot) {
            this.snapshot = this.exec(`vsvars`).then(lines => parseVsvars(lines));
            this.arrayRefs = [];
        }
        return this.snapshot;
    }

    private toVariable(v: BashVar): DebugProtocol.Variable {
        let ref = 0;
        if (v.elements) {
            this.arrayRefs.push(v);
            ref = ARRAY_BASE + this.arrayRefs.length - 1;
        }
        return {
            name: v.name,
            type: v.elements ? (v.attrs.includes("A") ? "associative array" : "array") : (v.attrs.includes("i") ? "integer" : "string"),
            value: displayValue(v),
            variablesReference: ref,
            evaluateName: v.name,
        };
    }

    protected async variablesRequest(response: DebugProtocol.VariablesResponse, args: DebugProtocol.VariablesArguments): Promise<void> {

        const ref = args.variablesReference;
        if (ref === REF_STATUS) {
            response.body = { variables: await this.statusVariables() };
            this.sendResponse(response);
            return;
        }
        const snap = await this.getSnapshot();
        let variables: DebugProtocol.Variable[] = [];
        if (ref === REF_SCRIPT || ref === REF_ENV) {
            const all = this.launchArgs.variablesScope === 'all';
            const groups = groupVars(snap, this.baseline);
            const list = all ? [...groups.script, ...groups.environment].sort((x, y) => x.name.localeCompare(y.name))
                : (ref === REF_SCRIPT ? groups.script : groups.environment);
            variables = list.map(v => this.toVariable(v));
            if (ref === REF_SCRIPT) {
                variables = [...await this.statusVariables(), ...variables];
            }
        } else if (ref === REF_ARGS) {
            variables = snap.positional.map((val, i) => ({ name: `$${i + 1}`, value: val ?? "", variablesReference: 0, evaluateName: `$${i + 1}` }));
        } else if (ref >= ARRAY_BASE && this.arrayRefs[ref - ARRAY_BASE]) {
            const v = this.arrayRefs[ref - ARRAY_BASE];
            variables = (v.elements || []).map(([k, val]) => ({
                name: `[${k}]`, value: val, variablesReference: 0, evaluateName: `${v.name}[${k}]`,
            }));
        }
        const start = typeof args.start === 'number' ? args.start : 0;
        const count = typeof args.count === 'number' && args.count > 0 ? args.count : variables.length;
        response.body = { variables: variables.slice(start, start + count) };
        this.sendResponse(response);
    }

    /** $PWD and $? (exit code of the last command), as the original extension showed them. */
    private async statusVariables(): Promise<DebugProtocol.Variable[]> {
        const lines = await this.exec(`print 'examine <$PWD> '\nexamine $PWD\nprint 'examine <$?> '\nexamine $? \\\# from '$_Dbg_last_bash_command'`);
        const out: DebugProtocol.Variable[] = [];
        for (let i = 1; i < lines.length; i++) {
            if (lines[i - 1].indexOf("examine <") === 0 && lines[i - 1].indexOf("> ") > 0) {
                out.push({ name: lines[i - 1].replace("examine <", "").replace("> ", ""), type: "string", value: lines[i], variablesReference: 0 });
            }
        }
        return out;
    }

    protected async setVariableRequest(response: DebugProtocol.SetVariableResponse, args: DebugProtocol.SetVariableArguments): Promise<void> {

        let name = args.name;
        let key = "-";
        if (args.variablesReference >= ARRAY_BASE) {
            const arr = this.arrayRefs[args.variablesReference - ARRAY_BASE];
            key = toHex(name.replace(/^\[/, "").replace(/\]$/, ""));
            name = arr ? arr.name : "";
        }
        if (!isAssignableName(name)) {
            response.success = false;
            response.message = `${args.name} cannot be set from the Variables panel.`;
            this.sendResponse(response);
            return;
        }
        const lines = await this.exec(`vsset ${name} ${key} ${toHex(args.value)}`);
        const result = lines.find(l => l.startsWith(VSV_TAG + "\t"));
        this.snapshot = undefined;
        if (result && result.split("\t")[1] === "OK") {
            response.body = { value: args.value };
        } else {
            response.success = false;
            response.message = `Could not set ${args.name}: ${result ? unescapeValue(result.split("\t").slice(2).join("\t")) : "no answer from bashdb"}`;
        }
        this.sendResponse(response);
    }

    protected async configurationDoneRequest(response: DebugProtocol.ConfigurationDoneResponse, _args: DebugProtocol.ConfigurationDoneArguments): Promise<void> {

        // Variables on the first line are the baseline for the "Script" group.
        if (this.launchArgs.variablesScope !== 'none') {
            this.baseline = parseVsvars(await this.exec(`vsvars 0`));
            this.snapshot = undefined;
        }
        this.configurationDone = true;
        this.sendResponse(response);
        if (this.launchArgs.stopOnEntry === false) {
            this.entryStopPending = false;
            await this.onDebuggerAvailable();
            const currentLine = this.fullDebugOutput.length;
            this.proxyProcess.stdin?.write(`print continue\ncontinue\nprint '${BashDebugSession.END_MARKER}'\n`);
            this.stopReason = "breakpoint";
            this.continueRequestFinalize(undefined as unknown as DebugProtocol.ContinueResponse, {} as DebugProtocol.ContinueArguments, currentLine);
        } else if (this.entryStopPending) {
            this.entryStopPending = false;
            this.sendEvent(new StoppedEvent("entry", BashDebugSession.THREAD_ID));
        }
    }

    /** Runs bashdb commands and returns their output lines (prompt and end marker removed). */
    private async exec(commands: string): Promise<string[]> {
        await this.onDebuggerAvailable();
        const currentLine = this.fullDebugOutput.length;
        this.proxyProcess.stdin?.write(`${commands}\nprint '${BashDebugSession.END_MARKER}'\n`);
        while (await this.onNextDebuggerOutput()) {
            if (this.promptReached(currentLine)) {
                // The first output line is appended to the prompt line that was incomplete when the
                // command was written (index currentLine - 1), so start there.
                const lines = this.fullDebugOutput.slice(Math.max(0, currentLine - 1), this.fullDebugOutput.length - 2);
                this.releaseDebugger();
                return lines;
            }
        }
        this.releaseDebugger();
        return [];
    }

    private onStopped(reason: string): void {
        this.snapshot = undefined;
        if (!this.configurationDone) {
            this.entryStopPending = true;
            return;
        }
        this.sendEvent(new OutputEvent(`Sending StoppedEvent`, 'telemetry'));
        this.sendEvent(new StoppedEvent(reason, BashDebugSession.THREAD_ID));
    }

    protected async continueRequest(response: DebugProtocol.ContinueResponse, args: DebugProtocol.ContinueArguments): Promise<void> {

        await this.onDebuggerAvailable();

        const currentLine = this.fullDebugOutput.length;
        this.stopReason = "breakpoint";
        this.proxyProcess.stdin?.write(`print continue\ncontinue\nprint '${BashDebugSession.END_MARKER}'\n`);

        this.continueRequestFinalize(response, args, currentLine);

        // NOTE: do not wait for step to finish
        this.sendResponse(response);
    }

    private async continueRequestFinalize(_response: DebugProtocol.ContinueResponse, _args: DebugProtocol.ContinueArguments, currentOutputLength: number): Promise<void> {

        while (await this.onNextDebuggerOutput()) {
            if (this.promptReached(currentOutputLength)) {
                this.releaseDebugger();
                return;
            }
        }
    }

    // bashdb doesn't support reverse execution
    // protected reverseContinueRequest(response: DebugProtocol.ReverseContinueResponse, args: DebugProtocol.ReverseContinueArguments) : void {
    // }

    protected async nextRequest(response: DebugProtocol.NextResponse, args: DebugProtocol.NextArguments): Promise<void> {

        await this.onDebuggerAvailable();

        const currentLine = this.fullDebugOutput.length;
        this.stopReason = "step";
        this.proxyProcess.stdin?.write(`print next\nnext\nprint '${BashDebugSession.END_MARKER}'\n`);

        this.nextRequestFinalize(response, args, currentLine);

        // NOTE: do not wait for step to finish
        this.sendResponse(response);
    }

    private async nextRequestFinalize(_response: DebugProtocol.NextResponse, _args: DebugProtocol.NextArguments, currentOutputLength: number): Promise<void> {

        while (await this.onNextDebuggerOutput()) {

            if (this.promptReached(currentOutputLength)) {
                this.releaseDebugger();
                return;
            }
        }
    }

    protected async stepInRequest(response: DebugProtocol.StepInResponse, args: DebugProtocol.StepInArguments): Promise<void> {

        await this.onDebuggerAvailable();

        const currentLine = this.fullDebugOutput.length;
        this.stopReason = "step";
        this.proxyProcess.stdin?.write(`print step\nstep\nprint '${BashDebugSession.END_MARKER}'\n`);

        this.stepInRequestFinalize(response, args, currentLine);

        // NOTE: do not wait for step to finish
        this.sendResponse(response);
    }

    private async stepInRequestFinalize(_response: DebugProtocol.StepInResponse, _args: DebugProtocol.StepInArguments, currentOutputLength: number): Promise<void> {

        while (await this.onNextDebuggerOutput()) {

            if (this.promptReached(currentOutputLength)) {
                this.releaseDebugger();
                return;
            }
        }
    }

    protected async stepOutRequest(response: DebugProtocol.StepOutResponse, args: DebugProtocol.StepOutArguments): Promise<void> {

        await this.onDebuggerAvailable();

        const currentLine = this.fullDebugOutput.length;
        this.stopReason = "step";
        this.proxyProcess.stdin?.write(`print finish\nfinish\nprint '${BashDebugSession.END_MARKER}'\n`);

        this.stepOutRequestFinalize(response, args, currentLine);

        // NOTE: do not wait for step to finish
        this.sendResponse(response);
    }

    private async stepOutRequestFinalize(_response: DebugProtocol.StepOutResponse, _args: DebugProtocol.StepOutArguments, currentOutputLength: number): Promise<void> {

        while (await this.onNextDebuggerOutput()) {

            if (this.promptReached(currentOutputLength)) {
                this.releaseDebugger();
                return;
            }
        }
    }

    // bashdb doesn't support reverse execution
    // protected stepBackRequest(response: DebugProtocol.StepBackResponse, args: DebugProtocol.StepBackArguments): void {
    // }

    protected async evaluateRequest(response: DebugProtocol.EvaluateResponse, args: DebugProtocol.EvaluateArguments): Promise<void> {

        await this.onDebuggerAvailable();

        const currentLine = this.fullDebugOutput.length;
        let expression = (args.context === "hover") ? `${args.expression.replace(/['"]+/g, "")}` : `${args.expression}`;
        expression = escapeCharactersInBashdbArg(expression);
        this.proxyProcess.stdin?.write(`print 'examine <${expression}>'\nexamine ${expression}\nprint '${BashDebugSession.END_MARKER}'\n`);
        this.evaluateRequestFinalize(response, args, currentLine);
    }

    private async evaluateRequestFinalize(response: DebugProtocol.EvaluateResponse, _args: DebugProtocol.EvaluateArguments, currentOutputLength: number): Promise<void> {

        while (await this.onNextDebuggerOutput()) {

            if (this.promptReached(currentOutputLength)) {
                response.body = { result: `'${this.fullDebugOutput[currentOutputLength]}'`, variablesReference: 0 };

                this.releaseDebugger();
                this.sendResponse(response);
                return;
            }
        }
    }

    protected async pauseRequest(response: DebugProtocol.PauseResponse, args: DebugProtocol.PauseArguments): Promise<void> {
        if (args.threadId === BashDebugSession.THREAD_ID) {
            spawnBashScript(this.pkill("INT", this.debuggerProcessParentId, "bashdb"),
                this.launchArgs.pathBash,
                data => this.sendEvent(new OutputEvent(`${data}`, 'console')))
                .on("exit", () => this.sendResponse(response));
            return;
        }

        response.success = false;
        this.sendResponse(response);
    }

    private removePrompt(line: string): string {
        if (line.indexOf("bashdb<") === 0) {
            return line.substr(line.indexOf("> ") + 2);
        }

        return line;
    }

    private promptReached(currentOutputLength: number): boolean {
        return this.fullDebugOutput.length > currentOutputLength && this.fullDebugOutput[this.fullDebugOutput.length - 2] === BashDebugSession.END_MARKER;
    }

    private processDebugTerminalOutput(): void {

        this.proxyProcess.stdio[2]?.on('data', (data) => {
            const list = data.toString().split("\n");
            list.forEach(l => {
                const nodes = l.split("::");
                if (nodes.length === 3) {
                    this.proxyData[nodes[1]] = nodes[2];
                }
            });
        });

        this.outputEventSource.schedule(() => {
            for (; this.fullDebugOutputIndex < this.fullDebugOutput.length - 1; this.fullDebugOutputIndex++) {
                const line = this.fullDebugOutput[this.fullDebugOutputIndex];

                if (line.indexOf("(") === 0 && line.indexOf("):") === line.length - 2) {
                    this.onStopped(this.stopReason);
                }
                else if (line.indexOf("Program received signal ") === 0) {
                    this.onStopped("pause");
                }
                else if (line.indexOf("Debugged program terminated") === 0) {
                    this.proxyProcess.stdin?.write(`\nq\n`);
                    this.sendEvent(new OutputEvent(`Sending TerminatedEvent`, 'telemetry'));
                    this.sendEvent(new TerminatedEvent());
                }
            }
        });

        this.proxyProcess.stdio[1]?.on('data', (data) => {

            const list = data.toString().split("\n", -1);
            const fullLine = `${this.fullDebugOutput.pop()}${list.shift()}`;
            this.fullDebugOutput.push(this.removePrompt(fullLine));
            list.forEach(l => this.fullDebugOutput.push(this.removePrompt(l)));
            this.outputEventSource.setEvent();
        });
    }

    private async onDebuggerAvailable(): Promise<void> {

        while (this.debuggerExecutableBusy) {
            await this.outputEventSource.onEvent();
        }

        this.debuggerExecutableBusy = true;
    }

    private async onNextDebuggerOutput(): Promise<boolean> {

        await this.outputEventSource.onEvent();

        return !this.debuggerExecutableClosing;
    }

    private async releaseDebugger(): Promise<void> {

        this.debuggerExecutableBusy = false;
        this.outputEventSource.setEvent();
    }
}

DebugSession.run(BashDebugSession);
