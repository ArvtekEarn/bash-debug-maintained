// Minimal jasmine-style expect() over node:assert, so the upstream specs run under mocha unchanged.
import * as assert from "assert";

export function expect<T>(actual: T) {
    return {
        toEqual: (expected: T) => assert.deepStrictEqual(actual, expected),
        toContain: (part: string) => assert.ok(String(actual).includes(part), `${JSON.stringify(actual)} does not contain ${JSON.stringify(part)}`),
        toMatch: (re: RegExp) => assert.match(String(actual), re),
    };
}
