// End-to-end: launches a real VS Code (headless under xvfb in CI) with the bundled extension.
const path = require("path");
const { runTests } = require("@vscode/test-electron");
(async () => {
    try {
        await runTests({
            version: process.env.VSCODE_VERSION || "stable",
            extensionDevelopmentPath: path.resolve(__dirname, ".."),
            extensionTestsPath: path.resolve(__dirname, "suite.js"),
            launchArgs: [path.resolve(__dirname, "fixture"), "--disable-extensions", "--disable-gpu", "--no-sandbox", "--disable-workspace-trust"],
        });
    } catch (e) {
        console.error("e2e failed", e);
        process.exit(1);
    }
})();
