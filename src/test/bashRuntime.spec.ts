import { expect } from "./expect";
import { validatePath, validatePathResult, _validatePath } from "../bashRuntime";

describe("bashRuntime - validatePath", () => {

    it("returns proper error message when wrong cwd", () => {

        expect(validatePath("non-exist-directory", "bash", "type", "type", "type", "type"))
            .toContain("Error: cwd (non-exist-directory) does not exist.\n");
    });

    it("returns empty message if correct data ", () => {

        expect(validatePath("./", "bash", "type", "type", "type", "type"))
            .toEqual("");
    });
});

describe("bashRuntime - _validatePath", () => {

    it("returns success when all data correct", () => {

        expect(_validatePath("./", "bash", "type", "type", "type", "type"))
            .toEqual([validatePathResult.success, ""]);
    });

    it("returns notExistCwd when cwd incorrect", () => {

        expect(_validatePath("non-exist-directory", "bash", "type", "type", "type", "type"))
            .toEqual([validatePathResult.notExistCwd, ""]);
    });

    it("returns notFoundBash when bash path incorrect", () => {

        expect(_validatePath("./", "invalid-bash-path", "type", "type", "type", "type"))
            .toEqual([validatePathResult.notFoundBash, ""]);
    });

    it("returns notFoundBashdb when bashdb path incorrect", () => {

        const [rc, err] = _validatePath("./", "bash", "invalid-bashdb-path", "type", "type", "type");
        expect(rc).toEqual(validatePathResult.notFoundBashdb);
        // bash 5.1+ says "line 1", older bash "line 0" (upstream expected "line 0" only)
        expect(err).toMatch(/type: invalid-bashdb-path: not found/);
    });

    it("returns notFoundCat when cat path incorrect", () => {

        const [rc, err] = _validatePath("./", "bash", "type", "invalid-cat-path", "type", "type");
        expect(rc).toEqual(validatePathResult.notFoundCat);
        // bash 5.1+ says "line 1", older bash "line 0" (upstream expected "line 0" only)
        expect(err).toMatch(/type: invalid-cat-path: not found/);
    });

    it("returns notFoundMkfifo when mkfifo path incorrect", () => {

        const [rc, err] = _validatePath("./", "bash", "type", "type", "invalid-mkfifo-path", "type");
        expect(rc).toEqual(validatePathResult.notFoundMkfifo);
        // bash 5.1+ says "line 1", older bash "line 0" (upstream expected "line 0" only)
        expect(err).toMatch(/type: invalid-mkfifo-path: not found/);
    });

    it("returns notFoundPkill when pkill path incorrect", () => {

        const [rc, err] = _validatePath("./", "bash", "type", "type", "type", "invalid-pkill-path");
        expect(rc).toEqual(validatePathResult.notFoundPkill);
        // bash 5.1+ says "line 1", older bash "line 0" (upstream expected "line 0" only)
        expect(err).toMatch(/type: invalid-pkill-path: not found/);
    });

    it("returns notFoundBash when all data incorrect", () => {

        expect(_validatePath("invalid-path", "invalid-path", "invalid-path", "invalid-path", "invalid-path", "invalid-path"))
            .toEqual([validatePathResult.notFoundBash, ""]);
    });

    it("returns timeout when timeout", () => {

        expect(_validatePath("./", "bash", "", "", "", "", 1))
            .toEqual([validatePathResult.timeout, ""]);
    });
});