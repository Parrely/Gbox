#!/usr/bin/python3
"""A stand-in for the Claude Code engine, for testing GBox without a Claude account.

It speaks the same streaming JSON protocol GBox uses (initialize, init, streamed text,
a tool call that asks permission, results) and mimics `auth` and `mcp` just enough.
Point GBox at it with GBOX_CLAUDE_BIN. It never talks to the network except its own
localhost sign-in callback.
"""
import http.server
import json
import os
import subprocess
import sys
import time
import uuid

CONFIG = os.environ.get("CLAUDE_CONFIG_DIR", "")
MARK = os.path.join(CONFIG, "fake-signed-in")
SETTINGS = os.path.join(CONFIG, ".claude.json")


def out(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def settings():
    try:
        return json.load(open(SETTINGS))
    except Exception:
        return {}


def auth(args):
    if args[:1] == ["status"]:
        ok = os.path.exists(MARK)
        print(json.dumps({"loggedIn": ok, "authMethod": "claude.ai" if ok else "none",
                          "email": "fake@example.com" if ok else None}))
        return 0
    if args[:1] == ["logout"]:
        if os.path.exists(MARK):
            os.remove(MARK)
        return 0
    if args[:1] == ["login"]:
        got = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path.startswith("/callback"):
                    got.append(self.path)
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(b"<html><body style='font-family:sans-serif;background:#111;color:#eee'>"
                                 b"<h2>Signed in (fake engine)</h2></body></html>")

            def log_message(self, *a):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        server.timeout = 0.5
        url = "http://localhost:%d/callback?code=fake&state=fake" % server.server_port
        print("Opening browser to sign in…", flush=True)
        subprocess.call([os.environ.get("BROWSER", "true"), url])
        deadline = time.time() + 120
        while not got and time.time() < deadline:
            server.handle_request()
        if not got:
            return 1
        open(MARK, "w").write("ok")
        return 0
    return 2


def mcp(args):
    data = settings()
    servers = data.setdefault("mcpServers", {})
    if args[:1] == ["add"]:
        rest = [a for a in args[1:]]
        if "--scope" in rest:
            i = rest.index("--scope")
            del rest[i:i + 2]
        name = rest[0]
        cmd = rest[rest.index("--") + 1:] if "--" in rest else rest[1:]
        servers[name] = {"type": "stdio", "command": cmd[0], "args": cmd[1:]}
    elif args[:1] == ["remove"]:
        rest = [a for a in args[1:]]
        if "--scope" in rest:
            i = rest.index("--scope")
            del rest[i:i + 2]
        servers.pop(rest[0], None)
    else:
        return 2
    json.dump(data, open(SETTINGS, "w"))
    return 0


def stream_text(mid, index, text, fresh=False):
    if fresh:
        out({"type": "stream_event", "parent_tool_use_id": None,
             "event": {"type": "message_start", "message": {"id": mid}}})
    out({"type": "stream_event", "parent_tool_use_id": None,
         "event": {"type": "content_block_start", "index": index, "content_block": {"type": "text", "text": ""}}})
    for i in range(0, len(text), 12):
        out({"type": "stream_event", "parent_tool_use_id": None,
             "event": {"type": "content_block_delta", "index": index,
                       "delta": {"type": "text_delta", "text": text[i:i + 12]}}})
        time.sleep(0.01)
    out({"type": "assistant", "parent_tool_use_id": None,
         "message": {"id": mid, "role": "assistant", "content": [{"type": "text", "text": text}]}})


def png(width, height, colour):
    """A small real PNG: a rounded bar of one colour on a clear background."""
    import struct, zlib
    rows = bytearray()
    for y in range(height):
        rows.append(0)
        for x in range(width):
            edge = min(x, y, width - 1 - x, height - 1 - y)
            shade = 0.75 + 0.25 * (1 - y / height)
            alpha = 255 if edge >= 6 else 0
            rows += bytes([int(colour[0] * shade), int(colour[1] * shade), int(colour[2] * shade), alpha])
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xffffffff)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(rows), 6)) + chunk(b"IEND", b""))


def engine(argv):
    session = argv[argv.index("--resume") + 1] if "--resume" in argv else str(uuid.uuid4())
    servers = [{"name": n, "status": "connected"} for n in settings().get("mcpServers", {})]
    json.dump({"argv": argv, "cwd": os.getcwd(), "config": CONFIG, "tmpdir": os.environ.get("TMPDIR"),
               "code_tmpdir": os.environ.get("CLAUDE_CODE_TMPDIR"),
               "leaked": sorted(k for k in os.environ if k.startswith("ANTHROPIC_") or k == "CLAUDE_CODE_OAUTH_TOKEN")},
              open(os.path.join(CONFIG, "fake-last-run.json"), "w"))
    started = False
    waiting = {}
    state = {"model": "claude-opus-5-5", "effort": argv[argv.index("--effort") + 1] if "--effort" in argv else "medium", "turns": 0}

    def tool(mid, name, tool_input, result, pause=0.5):
        tool_id = "toolu_" + uuid.uuid4().hex[:8]
        out({"type": "assistant", "parent_tool_use_id": None,
             "message": {"id": mid, "role": "assistant",
                         "content": [{"type": "tool_use", "id": tool_id, "name": name, "input": tool_input}]}})
        time.sleep(pause)
        out({"type": "user", "parent_tool_use_id": None,
             "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tool_id, "content": result}]}})

    def todos(mid, done):
        names = ["Read the greeter and its tests", "Add a name to the greeting", "Run the tests"]
        doing = ["Reading the greeter", "Adding a name to the greeting", "Running the tests"]
        tool(mid, "TodoWrite", {"todos": [
            {"content": n, "activeForm": d, "status": "completed" if i < done else ("in_progress" if i == done else "pending")}
            for i, (n, d) in enumerate(zip(names, doing))]}, "ok", pause=0.05)
    for line in sys.stdin:
        try:
            msg = json.loads(line)
        except Exception:
            continue
        kind = msg.get("type")
        if kind == "control_request":
            sub = msg["request"].get("subtype")
            body = {}
            if sub == "initialize":
                levels = ["low", "medium", "high", "xhigh", "max"]
                body = {"commands": [
                    {"name": "compact", "description": "Summarise the conversation to free up memory", "argumentHint": "<optional instructions>"},
                    {"name": "context", "description": "Show what is using this conversation's memory", "argumentHint": ""},
                    {"name": "code-review", "description": "Review the current changes for bugs (dynamic)", "argumentHint": "[low|medium|high]", "descriptionEnding": " (dynamic)"},
                    {"name": "init", "description": "Write a CLAUDE.md for this project", "argumentHint": ""},
                    {"name": "mcp", "description": "Manage MCP servers", "argumentHint": "[reconnect|enable|disable]"},
                    {"name": "model", "description": "Switch model", "argumentHint": "<model>"},
                    {"name": "heapdump", "description": "internal", "argumentHint": ""},
                    {"name": "__remote-workflow", "description": "internal", "argumentHint": ""}],
                    "models": [
                    {"value": "default", "resolvedModel": "claude-opus-5-5", "displayName": "Default (recommended)", "supportedEffortLevels": levels},
                    {"value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus", "supportedEffortLevels": levels},
                    {"value": "fable", "resolvedModel": "claude-fable-5-2", "displayName": "Fable", "supportedEffortLevels": levels},
                    {"value": "sonnet", "resolvedModel": "claude-sonnet-5-5", "displayName": "Sonnet", "supportedEffortLevels": levels},
                    {"value": "haiku", "resolvedModel": "claude-haiku-5-5", "displayName": "Haiku", "supportedEffortLevels": levels}]}
            elif sub == "mcp_status":
                body = {"mcpServers": servers}
            elif sub == "set_model":
                state["model"] = "claude-%s-5-%s" % (msg["request"]["model"], "2" if msg["request"]["model"] == "fable" else "5")
                body = {"model": state["model"]}
            elif sub == "apply_flag_settings":
                state["effort"] = msg["request"].get("settings", {}).get("effortLevel", state["effort"])
            elif sub == "get_settings":
                body = {"applied": {"model": state["model"], "effort": state["effort"]}}
            elif sub == "file_suggestions":
                query = msg["request"].get("query", "").lower()
                found = []
                for root, dirs, files in os.walk(os.getcwd()):
                    dirs[:] = [d for d in dirs if not d.startswith(".")]
                    for name in files:
                        rel = os.path.relpath(os.path.join(root, name), os.getcwd())
                        if query in rel.lower():
                            found.append({"path": rel})
                body = {"suggestions": sorted(found, key=lambda f: f["path"])[:20], "cwd": os.getcwd()}
            elif sub == "get_usage":
                soon = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3 * 3600))
                later = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3 * 86400))
                body = {"subscription_type": "max", "rate_limits_available": True, "behaviors": None,
                        "rate_limits": {"five_hour": {"utilization": 55, "resets_at": soon},
                                        "seven_day": {"utilization": 8, "resets_at": later},
                                        "model_scoped": [{"display_name": "Fable", "utilization": 15, "resets_at": later}]}}
            elif sub == "get_context_usage":
                body = {"totalTokens": 14000 + 90000 * state["turns"], "maxTokens": 1000000}
            elif sub == "set_permission_mode":
                body = {"mode": msg["request"].get("mode")}
            out({"type": "control_response",
                 "response": {"subtype": "success", "request_id": msg["request_id"], "response": body}})
            if sub == "interrupt":
                out({"type": "result", "subtype": "error_during_execution", "is_error": False,
                     "session_id": session, "result": ""})
        elif kind == "control_response":
            rid = msg["response"]["request_id"]
            if rid in waiting:
                tool_id, mid = waiting.pop(rid)
                answer = msg["response"].get("response", {})
                if answer.get("behavior") == "allow":
                    out({"type": "user", "parent_tool_use_id": None,
                         "message": {"role": "user", "content": [
                             {"type": "tool_result", "tool_use_id": tool_id, "content": [{"type": "text", "text": "Part created: Baseplate/TestPart"}]}]}})
                    stream_text(mid + "b", 0, "Done. The tool ran and **created the part**.", fresh=os.environ.get("FAKE_NO_START") is None)
                else:
                    out({"type": "user", "parent_tool_use_id": None,
                         "message": {"role": "user", "content": [
                             {"type": "tool_result", "tool_use_id": tool_id, "is_error": True, "content": "Denied by the user."}]}})
                    stream_text(mid + "b", 0, "Okay, I won't run that.")
                out({"type": "result", "subtype": "success", "is_error": False, "session_id": session, "result": "done"})
        elif kind == "user":
            if not os.path.exists(MARK):
                out({"type": "assistant", "parent_tool_use_id": None, "error": "authentication_failed",
                     "message": {"id": "x", "role": "assistant", "content": [{"type": "text", "text": "Not logged in · Please run /login"}]}})
                out({"type": "result", "subtype": "success", "is_error": True, "api_error": "no_credential",
                     "session_id": session, "result": "Not logged in · Please run /login"})
                continue
            if not started:
                started = True
                out({"type": "system", "subtype": "init", "session_id": session, "cwd": os.getcwd(),
                     "model": "claude-opus-5-5", "permissionMode": "default", "mcp_servers": servers})
            content = msg["message"]["content"]
            text = content if isinstance(content, str) else " ".join(b.get("text", "") for b in content)
            images = [] if isinstance(content, str) else [b for b in content if b.get("type") == "image"]
            json.dump({"text": text, "images": [{"media_type": b["source"]["media_type"], "bytes": len(b["source"]["data"]) * 3 // 4}
                                                 for b in images]},
                      open(os.path.join(CONFIG, "fake-last-message.json"), "w"))
            if text.startswith("/context"):
                out({"type": "assistant", "parent_tool_use_id": None,
                     "message": {"id": "synthetic", "model": "<synthetic>", "role": "assistant", "content": [{"type": "text", "text":
                         "## Context Usage\n\n**Tokens:** 14.1k / 1m (1%)\n\n| Category | Tokens |\n|---|---|\n| System prompt | 2k |\n| Free space | 952.9k |"}]}})
                out({"type": "result", "subtype": "success", "is_error": False, "session_id": session, "result": ""})
                continue
            mid = "msg_" + uuid.uuid4().hex[:8]
            out({"type": "stream_event", "parent_tool_use_id": None,
                 "event": {"type": "message_start", "message": {"id": mid}}})
            state["turns"] += 1
            if "page" in text.lower():
                stream_text(mid, 0, "I'll build the page and a chart for it.")
                root = os.getcwd()
                html = ("<!doctype html><html><body style='font:16px system-ui;background:#101014;color:#eee;padding:24px'>"
                        "<h1>Hello from the box</h1><img src='chart.png'></body></html>")
                open(os.path.join(root, "preview.html"), "w").write(html)
                open(os.path.join(root, "chart.png"), "wb").write(png(320, 160, (76, 141, 255)))
                tool(mid, "Write", {"file_path": root + "/preview.html", "content": html}, "File created.", 0.2)
                tool(mid, "Bash", {"command": "python3 chart.py", "description": "Draw the chart"}, "wrote chart.png", 0.2)
                stream_text(mid + "c", 0, "Built [the page](preview.html) with a chart saved as `chart.png`. "
                                          "It is also running at http://localhost:5173.", fresh=True)
                out({"type": "result", "subtype": "success", "is_error": False, "session_id": session, "result": "ok"})
            elif "logo" in text.lower():
                found = "https://static.www.nfl.com/league/api/clubs/logos/BUF.svg"
                tool(mid, "WebSearch", {"query": "Buffalo Bills logo"},
                     "Web search results:\n- Buffalo Bills logo: " + found, 0.2)
                stream_text(mid + "c", 0, "Buffalo Bills logo, a blue charging buffalo with a red stripe\n\n"
                                          "[Open the Buffalo Bills logo from the NFL (SVG)](" + found + ")\n\n"
                                          "There is also [a photo of the stadium](https://pictures.example.com/made-up/stadium.jpg).",
                            fresh=True)
                out({"type": "result", "subtype": "success", "is_error": False, "session_id": session, "result": "ok"})
            elif "screenshot" in text.lower():
                import base64
                stream_text(mid, 0, "I'll capture the viewport.")
                shot = base64.b64encode(png(300, 180, (245, 165, 36))).decode()
                tool(mid, "mcp__Roblox_Studio__screen_capture", {},
                     [{"type": "text", "text": "Captured the viewport."},
                      {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": shot}}], 0.2)
                stream_text(mid + "c", 0, "Here is the viewport.", fresh=True)
                out({"type": "result", "subtype": "success", "is_error": False, "session_id": session, "result": "ok"})
            elif "build" in text.lower():
                slow = 2.5 if "slow" in text.lower() else 0.3
                stream_text(mid, 0, "I'll add a name to the greeting and check the tests still pass.")
                todos(mid, 0)
                root = os.getcwd()
                tool(mid, "Read", {"file_path": root + "/Sources/App/Greeter.swift"}, "func greet() {\n    print(\"hello\")\n}", slow)
                tool(mid, "Read", {"file_path": root + "/Tests/GreeterTests.swift"}, "import XCTest", 0.3)
                tool(mid, "Grep", {"pattern": "greet\\(", "path": root}, "Sources/App/Greeter.swift:1", 0.3)
                todos(mid, 1)
                tool(mid, "Edit", {"file_path": root + "/Sources/App/Greeter.swift",
                                   "old_string": "func greet() {\n    print(\"hello\")\n}",
                                   "new_string": "func greet(_ name: String) {\n    print(\"hello, \\(name)\")\n}\n\nfunc greetAll(_ names: [String]) {\n    names.forEach(greet)\n}"}, "The file has been updated.", slow)
                tool(mid, "Write", {"file_path": root + "/Tests/GreetAllTests.swift",
                                    "content": "import XCTest\n\nfinal class GreetAllTests: XCTestCase {\n    func testGreetsEveryone() {\n        greetAll([\"a\", \"b\"])\n    }\n}"}, "File created.", 0.3)
                todos(mid, 2)
                tool(mid, "Bash", {"command": "swift test", "description": "Run the tests"}, "Executed 12 tests, with 0 failures", slow)
                todos(mid, 3)
                stream_text(mid + "c", 0, "Done. `greet` now takes a name, there's a new `greetAll`, and **all 12 tests pass**.", fresh=True)
                out({"type": "result", "subtype": "success", "is_error": False, "session_id": session, "result": "ok"})
            elif "tool" in text.lower() or "edit" in text.lower():
                edit = "edit" in text.lower()
                stream_text(mid, 0, "I'll update the file." if edit else "I'll use the Roblox Studio server for that.")
                tool_id = "toolu_" + uuid.uuid4().hex[:8]
                name = "Edit" if edit else "mcp__Roblox_Studio__run_code"
                tool_input = ({"file_path": os.path.join(os.getcwd(), "Sources/App/Greeter.swift"),
                               "old_string": "func greet() {\n    print(\"hello\")\n}",
                               "new_string": "func greet(_ name: String) {\n    print(\"hello, \\(name)\")\n}"}
                              if edit else {"command": "Instance.new('Part', workspace).Name = 'TestPart'"})
                out({"type": "stream_event", "parent_tool_use_id": None,
                     "event": {"type": "content_block_start", "index": 1,
                               "content_block": {"type": "tool_use", "id": tool_id, "name": name, "input": {}}}})
                out({"type": "assistant", "parent_tool_use_id": None,
                     "message": {"id": mid, "role": "assistant",
                                 "content": [{"type": "tool_use", "id": tool_id, "name": name, "input": tool_input}]}})
                rid = "ask_" + uuid.uuid4().hex[:8]
                waiting[rid] = (tool_id, mid)
                out({"type": "control_request", "request_id": rid,
                     "request": {"subtype": "can_use_tool", "tool_name": name, "input": tool_input,
                                 "tool_use_id": tool_id,
                                 "permission_suggestions": [{"type": "addRules", "rules": [{"toolName": name}],
                                                             "behavior": "allow", "destination": "userSettings"}]}})
            else:
                stream_text(mid, 0, "Hello from the **fake engine**.\n\n## What I can do\n\n- Stream text\n- Render `inline code`\n\n"
                                    "```lua\nprint('hello')\n```\n\n| Mode | Works |\n|---|---|\n| Chat | yes |\n| Code | yes |\n\nYou said: " + text
                                    + ("\n\nI can see %d image(s)." % len(images) if images else ""))
                out({"type": "result", "subtype": "success", "is_error": False, "session_id": session, "result": "ok"})
    return 0


def main():
    argv = sys.argv[1:]
    if argv[:1] == ["auth"]:
        return auth(argv[1:])
    if argv[:1] == ["mcp"]:
        return mcp(argv[1:])
    if "--version" in argv:
        print("0.0.0 (fake engine)")
        return 0
    return engine(argv)


if __name__ == "__main__":
    sys.exit(main())
