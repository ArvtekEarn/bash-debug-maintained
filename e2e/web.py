"""End-to-end in a real VS Code (web server build + Chromium via Playwright), for machines without GTK.
Setup: see e2e/README.md. Usage: WS=/path/to/copy/of/e2e/fixture PORT=8124 python3 e2e/web.py
Opens main.sh, sets a breakpoint on line 10 with F9, starts the fixture's launch.json with F5 (stopOnEntry false),
reads the Variables panel, then continues and reads the Debug Console. Prints PASS/FAIL per check, exits 1 on a FAIL."""
import os
import sys
import time

from playwright.sync_api import sync_playwright

WS = os.environ.get("WS", "/tmp/vsserver/ws")
PORT = os.environ.get("PORT", "8124")
SHOT = os.environ.get("SHOT", os.path.join(os.path.dirname(WS), "bash-debug-e2e.png"))
results = []


def check(name, ok, detail=""):
    results.append(("PASS " if ok else "FAIL ") + name + ("" if ok else f": {detail[:400]}"))


with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
    pg = b.new_page(viewport={"width": 1500, "height": 950})
    pg.goto(f"http://127.0.0.1:{PORT}/?folder={WS}")
    pg.wait_for_selector(".monaco-workbench", timeout=60000)
    time.sleep(8)
    # Restricted Mode blocks debugging: banner "Manage" -> Trust -> close the trust editor
    for _ in range(3):
        if "Restricted Mode is intended" not in pg.inner_text("body"):
            break
        pg.get_by_text("Manage", exact=True).first.click(); time.sleep(3)
        pg.get_by_role("button", name="Trust", exact=True).first.click(); time.sleep(3)
    while pg.locator(".monaco-modal-editor-block").count():
        pg.keyboard.press("Escape"); time.sleep(1)
        if pg.locator(".monaco-modal-editor-block").count():
            pg.keyboard.press("Control+F4"); time.sleep(1)
            break
    # open main.sh, breakpoint on line 10
    pg.keyboard.press("Control+p"); time.sleep(1)
    pg.keyboard.type("main.sh"); time.sleep(1); pg.keyboard.press("Enter"); time.sleep(3)
    pg.click(".monaco-editor .view-lines"); time.sleep(0.5)
    pg.keyboard.press("Control+g"); time.sleep(0.5)
    pg.keyboard.type("10"); pg.keyboard.press("Enter"); time.sleep(0.5)
    pg.keyboard.press("F9"); time.sleep(1)
    # start debugging (launch.json of the fixture)
    pg.keyboard.press("F5")
    stopped = False
    for _ in range(60):
        time.sleep(0.5)
        if pg.locator(".debug-toolbar").count() and "Script" in pg.inner_text(".debug-pane, .debug-viewlet, body"):
            stopped = True
            break
    time.sleep(3)
    body = pg.inner_text("body")
    check("debug session starts and the Variables panel has a Script group", stopped and "Script" in body, body[-1500:])
    # expand Script if VS Code left it collapsed, then look for the script's variables
    script_row = pg.locator(".monaco-list-row", has_text="Script").first
    if script_row.count() and script_row.get_attribute("aria-expanded") == "false":
        script_row.click(); time.sleep(2)
    check("no error printed at debug start (/dev/stdin)", "No such device" not in pg.inner_text("body"), "")
    try:
        rows = pg.locator(".debug-view-content .monaco-list-row, .monaco-list-row")
        texts = rows.all_inner_texts()
    except Exception as e:  # noqa: BLE001
        texts = [str(e)]
    joined = "\n".join(texts)
    check("Variables panel shows HELLO = world (#168)", "HELLO" in joined and "world" in joined, joined)
    check("Variables panel shows COMPONENTS array", "COMPONENTS" in joined and "(a b c)" in joined, joined)
    check("Variables panel shows the Environment group", "Environment" in joined, joined)
    pg.screenshot(path=SHOT)
    # continue to the end and read the Debug Console
    pg.keyboard.press("F5"); time.sleep(4)
    pg.keyboard.press("Control+Shift+y"); time.sleep(2)
    console_text = pg.inner_text("body")
    check("script runs to the end (Debug Console shows value=world and done)", "value=world" in console_text and "done" in console_text, console_text[-1500:])
    # second configuration: terminalKind integrated + consoleName "foo" (#1); the name is read from the terminal panel
    pg.keyboard.press("Control+p"); time.sleep(1)
    pg.keyboard.type("debug Bash-Debug (named terminal)"); time.sleep(2); pg.keyboard.press("Enter")
    # one terminal: its name is in the panel title; several: in the tabs list
    tabs = pg.locator(".single-terminal-tab, .terminal-tabs-entry")
    names = []
    for _ in range(40):
        time.sleep(0.5)
        names = [t.strip() for t in tabs.all_inner_texts() if t.strip()]
        if names and pg.locator(".debug-toolbar").count():
            break
    time.sleep(3)
    names = [t.strip() for t in tabs.all_inner_texts() if t.strip()]
    pg.screenshot(path=SHOT.replace(".png", "-terminal.png"))
    check("consoleName: the integrated terminal is named foo (#1)", any(n.split("\n")[0].strip() == "foo" for n in names), f"terminal names: {names}")
    pg.keyboard.press("F5"); time.sleep(2)
    b.close()

print("\n".join(results))
print("screenshot:", SHOT)
sys.exit(1 if any(r.startswith("FAIL") for r in results) else 0)
