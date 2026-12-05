#!/usr/bin/env python3
"""Drive a real Nod agent turn through the public API, as the web app does.

Proves the relay end to end: the task needs a workspace command (python3), a
workspace file write, and a browser visit. Prints the assistant's replies.

Usage: e2e.py <base-url> <auth-token-file> [--connect <anthropic-key-env-var>]
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

base, tokfile = sys.argv[1].rstrip("/"), sys.argv[2]
token = open(tokfile).read().strip()


def call(method, path, body=None):
    req = urllib.request.Request(base + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=60).read() or b"null")
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{method} {path} -> {e.code} {e.read().decode()[:400]}")


if "--connect" in sys.argv:
    key = os.environ[sys.argv[sys.argv.index("--connect") + 1]]
    call("POST", "/api/models/keys", {"provider": "anthropic", "key": key})
view = call("GET", "/api/models")
conn = next(c for c in view["connections"] if c["provider"] == "anthropic")
call("PUT", "/api/models/selection", {"connectionId": conn["id"], "modelId": "claude-haiku-5-5", "effort": "low"})

# 0.9.2 had the browser tool only inside tasks; 0.9.7 and later give it back to chat (#1482). A task exercises both paths.
task = ("Use your task tool to start a task now, no need to ask me first. In that task: 1) in your Linux workspace run "
        "python3 -c 'import platform; print(6*7, platform.system())', save its output to answer.txt and show me the "
        "file contents. 2) Use the browser tool to open https://example.com and tell me the exact text of the link on the "
        "rendered page.")
before = {m["id"] for m in call("GET", "/api/messages")["messages"]}  # judge only this run's replies
sent = call("POST", "/api/messages", {"text": task})
print("sent", json.dumps(sent)[:200])
seen = set(before)
deadline = time.time() + 420
while time.time() < deadline:
    time.sleep(10)
    msgs = call("GET", "/api/messages")
    items = msgs.get("messages", msgs) if isinstance(msgs, dict) else msgs
    for m in items:
        if m.get("role") == "assistant" and m["id"] not in seen and (m.get("text") or m.get("content")):
            seen.add(m["id"])
            print("\nASSISTANT:", (m.get("text") or json.dumps(m.get("content")))[:1500])
    text = json.dumps([m for m in items if m["id"] not in before])
    browser = (call("GET", "/api/browser") or {}).get("currentBrowser") or {}
    # "Learn more" is only in the rendered page, and a succeeded browser session proves the relay was used.
    if "42 Linux" in text and "Learn more" in text and browser.get("status") == "succeeded":
        print("\nE2E PASS: workspace (42 Linux) and browser (rendered link, session succeeded) both answered")
        sys.exit(0)
print("\nE2E INCOMPLETE")
sys.exit(1)
