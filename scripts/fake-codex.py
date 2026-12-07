#!/usr/bin/python3
"""A stand-in for Codex's app server, for testing GBox's Codex boxes without a ChatGPT account.

It speaks the same JSON-RPC lines GBox uses with the real `codex app-server` (initialize, account,
models, threads, turns, items, approval requests) and mimics `codex mcp add/remove` just enough.
Point GBox at it with GBOX_CODEX_BIN. It never talks to the network except its own localhost
sign-in callback, and keeps everything inside CODEX_HOME.
"""
import http.server
import base64
import json
import os
import sys
import threading
import time
import uuid

HOME = os.environ.get("CODEX_HOME", "")
MARK = os.path.join(HOME, "fake-signed-in")
CONFIG = os.path.join(HOME, "config.toml")
THREADS = os.path.join(HOME, "fake-threads")
EFFORTS = ["low", "medium", "high", "xhigh"]
lock = threading.Lock()


def out(obj):
    with lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()


def note(method, params):
    out({"method": method, "params": params})


def signed_in():
    return os.path.exists(MARK)


def strip_overrides(argv):
    """Drops `-c key=value` pairs, wherever they are."""
    rest, i = [], 0
    while i < len(argv):
        if argv[i] == "-c":
            i += 2
            continue
        rest.append(argv[i])
        i += 1
    return rest


# ---- MCP servers, kept in config.toml the way Codex keeps them

def mcp_names():
    names = []
    try:
        for line in open(CONFIG):
            line = line.strip()
            if line.startswith("[mcp_servers.") and line.endswith("]"):
                name = line[len("[mcp_servers."):-1].strip('"')
                if "." not in name and name not in names:
                    names.append(name)
    except OSError:
        pass
    return names


def mcp(args):
    try:
        text = open(CONFIG).read()
    except OSError:
        text = ""
    if args[:1] == ["add"]:
        name = args[1]
        cmd = args[args.index("--") + 1:] if "--" in args else args[2:]
        if not text.endswith("\n") and text:
            text += "\n"
        text += "\n[mcp_servers.%s]\ncommand = %s\nargs = %s\n" % (name, json.dumps(cmd[0]), json.dumps(cmd[1:]))
    elif args[:1] == ["remove"]:
        kept, skipping = [], False
        for line in text.split("\n"):
            if line.strip().startswith("["):
                skipping = line.strip() in ("[mcp_servers.%s]" % args[1], '[mcp_servers."%s"]' % args[1])
            if not skipping:
                kept.append(line)
        text = "\n".join(kept)
    else:
        return 2
    open(CONFIG, "w").write(text)
    return 0


# ---- Saved conversations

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


def thread_file(tid):
    return os.path.join(THREADS, tid + ".json")


def load_thread(tid):
    try:
        return json.load(open(thread_file(tid)))
    except Exception:
        return None


def save_thread(thread):
    os.makedirs(THREADS, exist_ok=True)
    os.makedirs(os.path.join(HOME, "sessions"), exist_ok=True)   # where the real Codex keeps its history
    thread["updatedAt"] = int(time.time())
    json.dump(thread, open(thread_file(thread["id"]), "w"))


def new_thread(cwd):
    tid = str(uuid.uuid4())
    now = int(time.time())
    return {"id": tid, "sessionId": tid, "preview": "", "ephemeral": False, "parentThreadId": None, "name": None,
            "createdAt": now, "updatedAt": now, "cwd": cwd, "path": thread_file(tid), "modelProvider": "openai",
            "model": "gpt-6.2-sol", "status": {"type": "idle"}, "turns": []}


class Server:
    def __init__(self, argv):
        self.argv = argv
        self.thread = None
        self.turn = None          # the turn in progress
        self.items = []           # its finished items
        self.pending = None       # (request id, what to do with the answer)
        self.login = None
        self.requests = 0

    # -- turns

    def start_item(self, item):
        note("item/started", {"item": item, "threadId": self.thread["id"], "turnId": self.turn})

    def finish_item(self, item):
        note("item/completed", {"item": item, "threadId": self.thread["id"], "turnId": self.turn})
        self.items.append(item)

    def say(self, text):
        item = {"type": "agentMessage", "id": "msg_" + uuid.uuid4().hex[:8], "text": ""}
        self.start_item(item)
        for i in range(0, len(text), 12):
            note("item/agentMessage/delta", {"threadId": self.thread["id"], "turnId": self.turn, "itemId": item["id"], "delta": text[i:i + 12]})
            time.sleep(0.01)
        item["text"] = text
        self.finish_item(item)

    def think(self, text):
        item = {"type": "reasoning", "id": "rs_" + uuid.uuid4().hex[:8], "summary": [], "content": []}
        self.start_item(item)
        note("item/reasoning/summaryTextDelta", {"threadId": self.thread["id"], "turnId": self.turn, "itemId": item["id"], "delta": text, "summaryIndex": 0})
        item["summary"] = [text]
        self.finish_item(item)

    def command(self, command, output, pause=0.2, code=0):
        item = {"type": "commandExecution", "id": "cmd_" + uuid.uuid4().hex[:8], "command": command, "cwd": self.thread["cwd"],
                "status": "inProgress", "aggregatedOutput": None, "exitCode": None, "durationMs": None, "commandActions": []}
        self.start_item(item)
        time.sleep(pause)
        note("item/commandExecution/outputDelta", {"threadId": self.thread["id"], "turnId": self.turn, "itemId": item["id"], "delta": output})
        item.update({"status": "completed" if code == 0 else "failed", "aggregatedOutput": output, "exitCode": code, "durationMs": 120})
        self.finish_item(item)

    def greeter_change(self):
        root = self.thread["cwd"]
        return [{"path": root + "/Sources/App/Greeter.swift", "kind": {"type": "update", "move_path": None},
                 "diff": "@@ -1,3 +1,3 @@\n-func greet() {\n-    print(\"hello\")\n+func greet(_ name: String) {\n+    print(\"hello, \\(name)\")\n }\n"}]

    def plan(self, done):
        names = ["Read the greeter and its tests", "Add a name to the greeting", "Run the tests"]
        note("turn/plan/updated", {"threadId": self.thread["id"], "turnId": self.turn, "explanation": None, "plan": [
            {"step": n, "status": "completed" if i < done else ("inProgress" if i == done else "pending")} for i, n in enumerate(names)]})

    def end_turn(self, status="completed", error=None):
        tid, turn = self.thread["id"], self.turn
        if status != "failed" or self.items:
            self.thread["turns"].append({"id": turn, "items": self.items, "status": status, "error": error})
            save_thread(self.thread)
        note("thread/tokenUsage/updated", {"threadId": tid, "turnId": turn, "tokenUsage": {
            "total": {"totalTokens": 9000 * len(self.thread["turns"])}, "last": {"totalTokens": 12000 + 30000 * len(self.thread["turns"])},
            "modelContextWindow": 400000}})
        self.turn, self.items, self.pending = None, [], None
        note("turn/completed", {"threadId": tid, "turn": {"id": turn, "items": [], "status": status, "error": error}})

    def ask(self, method, params, then):
        self.requests += 1
        rid = "ask-%d" % self.requests
        self.pending = (rid, then)
        params.update({"threadId": self.thread["id"], "turnId": self.turn})
        out({"id": rid, "method": method, "params": params})

    def run_turn(self, params, turn_id):
        thread = self.thread
        self.turn = turn_id
        self.items = []
        text = " ".join(part.get("text", "") for part in params["input"] if part.get("type") == "text")
        images = [part for part in params["input"] if part.get("type") == "localImage"]
        json.dump({"text": text, "images": [{"path": i["path"], "exists": os.path.exists(i["path"])} for i in images],
                   "approvalPolicy": params.get("approvalPolicy"), "sandbox": (params.get("sandboxPolicy") or {}).get("type"),
                   "model": params.get("model"), "effort": params.get("effort")},
                  open(os.path.join(HOME, "fake-last-message.json"), "w"))
        note("turn/started", {"threadId": thread["id"], "turn": {"id": self.turn, "items": [], "status": "inProgress", "error": None}})
        user = {"type": "userMessage", "id": "u_" + uuid.uuid4().hex[:8], "clientId": None, "content": params["input"]}
        self.start_item(user)
        self.finish_item(user)
        if not thread["preview"]:
            thread["preview"] = text
        if not signed_in():
            problem = {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": 401}},
                       "additionalDetails": "unexpected status 401 Unauthorized"}
            note("error", {"error": problem, "willRetry": True, "threadId": thread["id"], "turnId": self.turn})
            final = {"message": "unexpected status 401 Unauthorized", "codexErrorInfo": {"httpConnectionFailed": {"httpStatusCode": 401}}}
            note("error", {"error": final, "willRetry": False, "threadId": thread["id"], "turnId": self.turn})
            self.items = []
            self.end_turn("failed", final)
            return
        low = text.lower()
        if "picture" in low:
            self.say("I'll make two buttons.")
            folder = os.path.join(HOME, "generated_images", thread["id"])
            os.makedirs(folder, exist_ok=True)
            for index, colour in enumerate([(124, 92, 255), (52, 211, 153)]):
                item = {"type": "imageGeneration", "id": "exec-" + uuid.uuid4().hex[:10], "status": "inProgress",
                        "revisedPrompt": None, "result": "", "transparentBackground": True, "failure": None,
                        "savedPath": None, "generationId": None, "inputImages": []}
                self.start_item(item)
                time.sleep(0.2)
                data = png(360, 120, colour)
                item.update({"status": "completed", "revisedPrompt": "A wide game menu button, colour %d." % (index + 1),
                             "result": base64.b64encode(data).decode()})
                # The first is saved to disk, as real Codex does; the second only travels in the message.
                if index == 0:
                    path = os.path.join(folder, "button-%d.png" % (index + 1))
                    open(path, "wb").write(data)
                    item["savedPath"] = path
                self.finish_item(item)
            self.say("Made **two buttons** as separate pictures.")
            self.end_turn()
        elif "page" in low:
            path = os.path.join(thread.get("cwd") or os.getcwd(), "index.html")
            body = "<!doctype html><body style='font:16px system-ui;padding:24px'><h1>Hello from Codex</h1></body>\n"
            open(path, "w").write(body)
            item = {"type": "fileChange", "id": "fc_" + uuid.uuid4().hex[:8], "status": "inProgress",
                    "changes": [{"path": path, "kind": {"type": "add"}, "diff": body}]}
            self.start_item(item)
            time.sleep(0.2)
            item["status"] = "completed"
            self.finish_item(item)
            self.say("Built the page as `index.html`. It is served at http://127.0.0.1:8080/ too.")
            self.end_turn()
        elif "build" in low:
            self.think("Looking at how the greeting is built.")
            self.plan(0)
            self.command("cat Sources/App/Greeter.swift", "func greet() {\n    print(\"hello\")\n}\n")
            self.plan(1)
            change = {"type": "fileChange", "id": "fc_" + uuid.uuid4().hex[:8], "status": "inProgress", "changes": self.greeter_change() + [
                {"path": thread["cwd"] + "/Tests/GreetAllTests.swift", "kind": {"type": "add"},
                 "diff": "import XCTest\n\nfinal class GreetAllTests: XCTestCase {}\n"}]}
            self.start_item(change)
            change["status"] = "completed"
            self.finish_item(change)
            self.plan(2)
            self.command("swift test", "Executed 12 tests, with 0 failures\n", pause=0.3)
            self.plan(3)
            self.say("Done. `greet` now takes a name, and **all 12 tests pass**.")
            self.end_turn()
        elif "run" in low:
            item = {"type": "commandExecution", "id": "cmd_" + uuid.uuid4().hex[:8], "command": "rm -rf build", "cwd": thread["cwd"],
                    "status": "inProgress", "aggregatedOutput": None, "exitCode": None, "durationMs": None, "commandActions": []}
            self.start_item(item)

            def answered(result):
                if result.get("decision") in ("accept", "acceptForSession"):
                    item.update({"status": "completed", "aggregatedOutput": "removed build\n", "exitCode": 0})
                    self.finish_item(item)
                    self.say("Done. The command ran and **removed the build folder**.")
                else:
                    item.update({"status": "declined"})
                    self.finish_item(item)
                    self.say("Okay, I won't run that.")
                self.end_turn()
            self.ask("item/commandExecution/requestApproval", {"itemId": item["id"], "command": "rm -rf build", "cwd": thread["cwd"],
                                                                "reason": "This removes files outside what the sandbox allows."}, answered)
        elif "edit" in low:
            change = {"type": "fileChange", "id": "fc_" + uuid.uuid4().hex[:8], "status": "inProgress", "changes": self.greeter_change()}
            self.start_item(change)

            def answered(result):
                ok = result.get("decision") in ("accept", "acceptForSession")
                change["status"] = "completed" if ok else "declined"
                self.finish_item(change)
                self.say("Done. The greeting takes a name now." if ok else "Okay, I left the file alone.")
                self.end_turn()
            self.ask("item/fileChange/requestApproval", {"itemId": change["id"], "reason": None, "grantRoot": None}, answered)
        elif "ask" in low:
            def answered(result):
                picked = ((result.get("answers") or {}).get("flavour") or {}).get("answers") or ["nothing"]
                self.say("You picked: %s." % ", ".join(picked))
                self.end_turn()
            self.ask("item/tool/requestUserInput", {"itemId": "q_1", "isBlocking": True, "autoResolutionMs": None, "questions": [
                {"id": "flavour", "header": "Flavour", "question": "Which flavour should I use?", "isOther": False, "isSecret": False,
                 "options": [{"label": "Vanilla", "description": "The plain one"}, {"label": "Mint", "description": "The fresh one"}]}]},
                answered)
        elif "mcp" in low:
            item = {"type": "mcpToolCall", "id": "mcp_" + uuid.uuid4().hex[:8], "server": "Roblox_Studio", "tool": "run_code",
                    "status": "inProgress", "arguments": {"command": "Instance.new('Part', workspace).Name = 'TestPart'"},
                    "result": None, "error": None}
            self.start_item(item)
            time.sleep(0.2)
            item.update({"status": "completed", "result": {"content": [{"type": "text", "text": "Part created: Baseplate/TestPart"}],
                                                           "structuredContent": None, "_meta": None}})
            self.finish_item(item)
            self.say("Done. The tool ran and **created the part**.")
            self.end_turn()
        elif "slow" in low:
            self.think("This will take a while.")
            self.pending = (None, None)      # runs until it is interrupted
        else:
            self.say("Hello from the **fake Codex**.\n\n## What I can do\n\n- Stream text\n- Render `inline code`\n\n"
                     "```lua\nprint('hello')\n```\n\n| Mode | Works |\n|---|---|\n| Chat | yes |\n| Code | yes |\n\nYou said: " + text
                     + ("\n\nI can see %d image(s)." % len(images) if images else ""))
            self.end_turn()

    # -- sign-in

    def start_login(self):
        login_id = str(uuid.uuid4())
        server_self = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(b"<html><body style='font-family:sans-serif;background:#111;color:#eee'>"
                                 b"<h2>Signed in (fake Codex)</h2></body></html>")
                if self.path.startswith("/auth/callback") and server_self.login:
                    open(MARK, "w").write("fake-codex@example.com")
                    server_self.login = None
                    note("account/login/completed", {"loginId": login_id, "success": True, "error": None})

            def log_message(self, *a):
                pass

        httpd = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        self.login = (login_id, httpd)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        return {"type": "chatgpt", "loginId": login_id,
                "authUrl": "http://localhost:%d/auth/callback?code=fake&state=fake" % httpd.server_port}

    # -- requests

    def handle(self, msg):
        method, params, rid = msg.get("method"), msg.get("params") or {}, msg.get("id")
        if method is None:
            # An answer to something this server asked.
            if self.pending and self.pending[0] == rid:
                then = self.pending[1]
                self.pending = None
                then(msg.get("result") or {})
            return
        if rid is None:
            return   # a notification, such as "initialized"

        def ok(result):
            out({"id": rid, "result": result})

        def fail(message):
            out({"id": rid, "error": {"code": -32600, "message": message}})

        if method == "initialize":
            json.dump({"argv": self.argv, "cwd": os.getcwd(), "home": HOME, "tmpdir": os.environ.get("TMPDIR"),
                       "claude_config": os.environ.get("CLAUDE_CONFIG_DIR"),
                       "leaked": sorted(k for k in os.environ if k.startswith(("OPENAI_", "ANTHROPIC_"))
                                        or (k.startswith("CODEX_") and k != "CODEX_HOME"))},
                      open(os.path.join(HOME, "fake-last-run.json"), "w"))
            ok({"userAgent": "gbox/0.0.0 (fake)", "codexHome": HOME, "platformFamily": "unix", "platformOs": "macos"})
        elif method == "account/read":
            account = {"type": "chatgpt", "email": open(MARK).read().strip() or "fake-codex@example.com", "planType": "pro",
                       "workspaceName": None} if signed_in() else None
            ok({"account": account, "userId": None, "requiresOpenaiAuth": True})
        elif method == "account/login/start":
            ok(self.start_login())
        elif method == "account/login/cancel":
            if self.login:
                self.login[1].shutdown()
                self.login = None
            ok({})
        elif method == "account/logout":
            if signed_in():
                os.remove(MARK)
            ok({})
        elif method == "account/rateLimits/read":
            if not signed_in():
                return fail("codex account authentication required to read rate limits")
            now = int(time.time())
            ok({"rateLimits": {"primary": {"usedPercent": 42, "windowDurationMins": 300, "resetsAt": now + 3 * 3600},
                               "secondary": {"usedPercent": 9, "windowDurationMins": 10080, "resetsAt": now + 3 * 86400},
                               "planType": "pro"}})
        elif method == "model/list":
            def model(mid, name, default=False, hidden=False):
                return {"id": mid, "model": mid, "displayName": name, "description": name + " (fake)", "hidden": hidden,
                        "supportedReasoningEfforts": [{"reasoningEffort": e, "description": ""} for e in EFFORTS],
                        "defaultReasoningEffort": "medium", "isDefault": default}
            ok({"data": [model("gpt-6.2-sol", "GPT-6.2 Sol", default=True), model("gpt-6.2-mini", "GPT-6.2 Mini"),
                         model("gpt-internal", "Internal", hidden=True)], "nextCursor": None})
        elif method == "mcpServerStatus/list":
            ok({"data": [{"name": n, "runtimeStatus": "connected", "tools": {}, "authStatus": "unsupported"} for n in mcp_names()],
                "nextCursor": None})
        elif method in ("thread/start", "thread/resume"):
            if method == "thread/resume":
                thread = load_thread(params.get("threadId", ""))
                if thread is None:
                    return fail("no rollout found for thread id %s" % params.get("threadId"))
            else:
                thread = new_thread(params.get("cwd") or os.getcwd())
            self.thread = thread
            json.dump({"method": method, "cwd": params.get("cwd"), "approvalPolicy": params.get("approvalPolicy"),
                       "sandbox": params.get("sandbox"), "model": params.get("model"),
                       "developerInstructions": params.get("developerInstructions")},
                      open(os.path.join(HOME, "fake-last-thread.json"), "w"))
            ok({"thread": thread, "model": params.get("model") or thread["model"], "modelProvider": "openai",
                "approvalPolicy": params.get("approvalPolicy") or "on-request", "sandbox": {"type": "workspaceWrite"},
                "reasoningEffort": "medium"})
            note("thread/started", {"thread": dict(thread, turns=[])})
            for name in mcp_names():
                note("mcpServer/startupStatus/updated", {"name": name, "status": "ready", "error": None})
        elif method == "thread/list":
            found = []
            for name in os.listdir(THREADS) if os.path.isdir(THREADS) else []:
                thread = load_thread(name[:-5])
                if thread and (not params.get("cwd") or thread["cwd"] == params["cwd"]):
                    found.append(dict(thread, turns=[]))
            found.sort(key=lambda t: t["updatedAt"], reverse=True)
            ok({"data": found[:params.get("limit") or 50], "nextCursor": None})
        elif method == "turn/start":
            if self.thread is None or self.thread["id"] != params.get("threadId"):
                return fail("thread not found: %s" % params.get("threadId"))
            # Answer first, the way the real server does, then run the turn.
            placeholder = str(uuid.uuid4())
            ok({"turn": {"id": placeholder, "items": [], "status": "inProgress", "error": None}})
            self.run_turn(params, placeholder)
        elif method == "turn/steer":
            ok({"turnId": self.turn})
        elif method == "turn/interrupt":
            ok({})
            if self.turn:
                self.end_turn("interrupted")
        elif method == "thread/compact/start":
            ok({})
            self.turn = str(uuid.uuid4())
            note("turn/started", {"threadId": self.thread["id"], "turn": {"id": self.turn, "items": [], "status": "inProgress"}})
            item = {"type": "contextCompaction", "id": "cc_" + uuid.uuid4().hex[:8]}
            self.start_item(item)
            self.finish_item(item)
            self.end_turn()
        elif method == "fuzzyFileSearch":
            query, found = params.get("query", "").lower(), []
            for root in params.get("roots") or []:
                for folder, dirs, files in os.walk(root):
                    dirs[:] = [d for d in dirs if not d.startswith(".")]
                    for name in files:
                        rel = os.path.relpath(os.path.join(folder, name), root)
                        if query in rel.lower():
                            found.append({"root": root, "path": rel, "file_name": name, "score": 100, "indices": None})
            ok({"files": sorted(found, key=lambda f: f["path"])[:20]})
        else:
            fail("Invalid request: unknown variant `%s`" % method)


def main():
    argv = strip_overrides(sys.argv[1:])
    if argv[:1] == ["mcp"]:
        return mcp(argv[1:])
    if argv[:2] == ["login", "status"]:
        print("Logged in using ChatGPT" if signed_in() else "Not logged in")
        return 0
    if "--version" in argv:
        print("codex-cli 0.0.0 (fake)")
        return 0
    if argv[:1] != ["app-server"]:
        return 2
    os.makedirs(HOME, exist_ok=True)
    server = Server(sys.argv[1:])
    for line in sys.stdin:
        try:
            msg = json.loads(line)
        except Exception:
            continue
        server.handle(msg)
    return 0


if __name__ == "__main__":
    sys.exit(main())
