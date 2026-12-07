// Checks the Mac app has no need of: the places where this port differs because the engine is the core's and
// every question to it is answered a moment later. And the wording helpers, against what Foundation prints.
import { deliver } from "../../ui/js/bridge.js";
import { platform, words } from "../../ui/js/platform.js";
import { Activity, EngineAuth, EngineSession, KnownMCP, ToolText, UsageLimit, hub } from "../../ui/js/engine/index.js";
import { isoDate, lines, trim } from "../../ui/js/engine/text.js";
import { standIn } from "../../ui/js/dev/mock-engine.js";
import { check, checks, equal, group, last, settle, texts, time, tools, value, wait } from "./harness.js";

const box = { id: "ABABABAB-1212-4121-8121-000000000009", name: "Port", kind: "claude", colorHex: "4C8DFF", locked: false };
const codex = { id: "CDCDCDCD-3434-4343-8343-00000000000A", name: "Port C", kind: "codex", colorHex: "35E0A1", locked: false };

export function wordingChecks() {
  group("Wording, as Foundation writes it");
  check("a tool's input is laid out the way the Mac app lays it out",
        ToolText.pretty({ b: 1, a: "x", list: [], nested: { z: true, y: null } })
        === "{\n  \"a\" : \"x\",\n  \"b\" : 1,\n  \"list\" : [\n\n  ],\n  \"nested\" : {\n    \"y\" : null,\n    \"z\" : true\n  }\n}"
        && ToolText.pretty({}) === "{\n\n}");
  check("keys sort the way Foundation sorts them, and numbers print the way it prints them",
        ToolText.pretty({ file10: 0.1, file2: 3, File2: 1e21 }, true) === "{\"file2\":3,\"File2\":1e+21,\"file10\":0.10000000000000001}");
  check("a long line is cut to one line with an ellipsis",
        ToolText.oneLine("a\nb   c", 160) === "a b   c" && ToolText.oneLine("x".repeat(200), 10) === "x".repeat(10) + "…");
  check("tool names read plainly, MCP tools under their server",
        equal(ToolText.title("mcp__Roblox_Studio__run_code"), { text: "Roblox Studio · run_code", isMCP: true })
        && ToolText.title("Bash").isMCP === false && ToolText.summary("Bash", { command: "ls -la" }) === "ls -la");
  check("dates are read the way ISO8601DateFormatter reads them",
        isoDate("2026-12-04T20:20:00Z") === Date.UTC(2026, 11, 4, 20, 20) && isoDate("2026-12-04T20:20:00.250Z") === Date.UTC(2026, 11, 4, 20, 20, 0, 250)
        && isoDate("2026-12-04T20:20:00+01:00") === Date.UTC(2026, 11, 4, 19, 20) && isoDate("2026-12-04 20:20") === null && isoDate("soon") === null);
  check("a limit says when it resets, by the day",
        UsageLimit.resetText({ label: "x", percent: 1, resets: null }) === ""
        && /^Resets at \d{1,2}:\d\d [AP]M$/.test(UsageLimit.resetText({ label: "x", percent: 1, resets: time() + 60_000 * 5 }).replace(" ", " "))
           === (new Date(time()).getDate() === new Date(time() + 60_000 * 5).getDate())
        && /^Resets [A-Za-z]{3} \d{1,2}:\d\d [AP]M$/.test(UsageLimit.resetText({ label: "x", percent: 1, resets: time() + 3 * 86_400_000 })));
  check("a limit over the top reads as full, and one without a number is left out",
        equal(UsageLimit.parse({ five_hour: { utilization: 140 }, seven_day: { utilization: "many" }, seven_day_opus: { utilization_precise: 12.5, utilization: 12 } })
          .map(limit => [limit.label, limit.percent]), [["5-hour limit", 100], ["Weekly · Opus", 12.5]]));
  check("lines and blanks are told apart as Swift tells them",
        equal(lines("a\r\nb\n\nc d"), ["a", "b", "c", "d"]) && trim("  x \n\u0085") === "x");
  check("an address two readers could take differently is never a sign-in page",
        !EngineAuth.isSignInPage("https://evil.example\\@claude.ai/login") && !EngineAuth.isSignInPage("HTTPS://claude.ai/login")
        && !EngineAuth.isSignInPage("https://claude.ai./login") && !EngineAuth.isSignInPage("https://claude.ai%2Eevil.example/")
        && !EngineAuth.isSignInPage("https://claude.ai@evil.example/") && !EngineAuth.isSignInPage(" https://claude.ai/")
        && !EngineAuth.isSignInPage("https://xclaude.ai/") && EngineAuth.isSignInPage("https://user@Platform.Claude.com:443/oauth")
        && EngineAuth.isSignInPage("https://anthropic.com"));
  check("the pretend sign-in page is let through only while the stand-in is loaded",
        EngineAuth.isSignInPage("http://localhost:49999/callback?code=fake") && !EngineAuth.isSignInPage("http://localhost.evil.example/callback")
        && (() => { EngineAuth.selfTest = false; const refused = !EngineAuth.isSignInPage("http://localhost:49999/callback"); EngineAuth.selfTest = true; return refused; })());
  check("what the computer is called follows the platform",
        words.thisComputer === (platform === "macos" ? "this Mac" : "this PC"));
}

export function portChecks() {
  group("The engine across the bridge");
  standIn.addBox(box);
  standIn.addBox(codex);
  standIn.setSignedIn(box.id, true);
  standIn.setSignedIn(codex.id, true);

  standIn.noEngine = true;
  const none = new EngineSession(box, "chat");
  none.send("hello");
  check("with no engine installed, what was typed is taken back and the reason shown",
        wait(() => none.failure !== null) && none.failure === `Claude Code isn't installed on ${words.thisComputer} yet.`
        && none.items.length === 0 && !none.busy && !none.live && none.turnStarted === null);
  const noneCodex = new EngineSession(codex, "chat");
  noneCodex.send("hello");
  check("the same for a Codex box",
        wait(() => noneCodex.failure !== null) && noneCodex.failure === `Codex isn't installed on ${words.thisComputer} yet.`
        && noneCodex.items.length === 0 && !noneCodex.busy && !noneCodex.live);
  const noAuth = new EngineAuth(box);
  check("and the box's sign-in says there is no engine", wait(() => noAuth.state.kind === "noEngine") && !noAuth.isSignedIn);
  let settled = false;
  noAuth.signIn({ show: () => {} }).then(() => { settled = true; });
  check("a sign-in that cannot start says nothing, as on the Mac", !wait(() => settled, 3) && noAuth.state.kind === "noEngine");
  standIn.noEngine = false;
  none.send("hello");
  check("once it is installed, the same conversation just works",
        wait(() => !none.busy && texts(none).length === 1) && none.failure === null && none.items[0].kind === "user");

  none.send("first");
  none.send("second");
  none.send("third");
  check("messages sent one after another reach the engine in that order, even while it is busy",
        equal(none.items.filter(item => item.kind === "user").map(item => item.text), ["hello", "first", "second", "third"])
        && wait(() => texts(none).length === 4 && last(texts(none)).endsWith("You said: third") && !none.busy)
        && equal(texts(none).map(text => text.split("You said: ")[1]), ["hello", "first", "second", "third"]));

  const note = standIn.join(standIn.home, "order.txt");
  standIn.files.write(note, "x");
  none.send("with a file", [{ id: "a", name: "order.txt", path: note, imageData: null, mediaType: null, thumbnail: null }]);
  none.send("right after");
  check("a message that waits for its file to be copied still goes before the one typed after it",
        wait(() => texts(none).length === 6 && last(texts(none)).endsWith("You said: right after") && !none.busy)
        && equal(none.items.filter(item => item.kind === "user").map(item => item.text).slice(-2), ["with a file", "right after"])
        && texts(none)[4].includes("with a file") && texts(none)[5].includes("right after"));

  none.send("please use a tool");
  wait(() => none.asks.length === 1);
  standIn.crash(box.id, 1, "warming up\nfatal: the engine fell over\n");
  check("an engine that dies mid-turn says why, and lets go of what it was doing",
        wait(() => !none.live) && none.failure === "fatal: the engine fell over" && !none.busy && none.asks.length === 0
        && tools(none).every(tool => !tool.running) && none.turnStarted === null);
  none.send("hello again");
  check("sending again starts it afresh on the same conversation",
        wait(() => !none.busy && last(texts(none))?.includes("hello again") === true) && none.failure === null
        && last(standIn.starts).arguments.includes("--resume"));

  let found = null;
  none.suggestFiles("anything").then(paths => { found = paths; });
  none.stop();
  check("a file search the engine will never answer is answered with nothing", wait(() => found !== null) && found.length === 0
        && equal(value(new EngineSession(box, "chat").suggestFiles("x")), []));

  const quick = new EngineSession(box, "chat");
  quick.send("build it slowly");
  wait(() => tools(quick).some(tool => tool.running));
  check("while it works, the activity line follows the tool that is running",
        Activity.summary(quick.items.filter(item => item.kind !== "user"), true).text.startsWith("Reading Greeter.swift…"));
  quick.interrupt();
  quick.reset();
  check("a conversation that is cleared mid-turn stays cleared", !wait(() => quick.items.length > 0 || quick.busy, 6) && !quick.live
        && quick.steps.length === 0 && quick.sessionID === null);

  const modes = new EngineSession(box, "code");
  modes.setFolder(standIn.project);
  modes.choosePermissionMode("acceptEdits");
  check("the permission mode you pick reaches the engine, at start or while it runs",
        wait(() => modes.live && last(standIn.starts).directory === standIn.project) && modes.permissionMode === "acceptEdits"
        && (() => { modes.restart(); return wait(() => last(standIn.starts).arguments.includes("--permission-mode")); })()
        && last(standIn.starts).arguments[last(standIn.starts).arguments.indexOf("--permission-mode") + 1] === "acceptEdits"
        && (() => { modes.choosePermissionMode("plan"); return wait(() => modes.permissionMode === "plan"); })());
  let hits = null;
  modes.suggestFiles("greet").then(paths => { hits = paths; });
  check("Code's file search looks in the folder it works in, skipping hidden folders",
        wait(() => hits !== null) && equal(hits, [standIn.join("Sources", "App", "Greeter.swift"), standIn.join("Tests", "GreeterTests.swift")]));
  modes.handle({ type: "system", subtype: "compact_boundary" });
  modes.handle({ type: "control_request", request_id: "x-1", request: { subtype: "something_else" } });
  modes.handle({ type: "control_request", request_id: "q-1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: {
    questions: [{ question: "Which one?", header: "Pick", multiSelect: true, options: [{ label: "A", description: "first" }, { label: "B" }] }] } } });
  check("a summarised conversation says so, and a question shows its choices",
        last(modes.items)?.kind === "notice" && last(modes.items).text === "Earlier messages were summarised to make room."
        && modes.asks.length === 1 && modes.asks[0].questions[0].text === "Which one?" && modes.asks[0].questions[0].multi === true
        && equal(modes.asks[0].questions[0].options, [{ label: "A", detail: "first" }, { label: "B", detail: "" }]));
  modes.stop();

  group("Sign-in across the bridge");
  const fresh = { id: "EFEFEFEF-5656-4565-8565-00000000000B", name: "Fresh", kind: "claude", colorHex: "F5A524", locked: false };
  standIn.addBox(fresh);
  const auth = hub.auth(fresh);
  wait(() => auth.state.kind === "signedOut");
  let shown = [], done = null;
  auth.signIn({ show: url => shown.push(url) }).then(ok => { done = ok; });
  check("while the sign-in page is open the box reads as signing in",
        wait(() => shown.length === 1) && auth.state.kind === "signingIn" && done === null);
  let second = "unsettled";
  auth.signIn({ show: url => shown.push(url) }).then(ok => { second = ok; });
  auth.refresh();
  check("a second sign-in while one is open does nothing", !wait(() => second !== "unsettled" || shown.length > 1, 2) && auth.state.kind === "signingIn");
  auth.cancelSignIn();
  check("cancelling leaves the box signed out, and the page no longer signs anything in",
        auth.state.kind === "signedOut" && !standIn.visit(shown[0]) && !wait(() => done !== null, 2) && !standIn.isSignedIn(fresh.id));
  auth.signIn({ show: url => { shown.push(url); standIn.visit(url); } }).then(ok => { done = ok; });
  check("signing in again works, and the store hears whose account it is",
        wait(() => done === true) && wait(() => auth.isSignedIn && auth.state.name === "fake@example.com")
        && standIn.accounts.filter(entry => entry.id === fresh.id).length === 1);
  const told = [];
  hub.onAccount = (id, name) => told.push([id, name]);
  auth.refresh();
  check("checking again when nothing changed tells nobody", !wait(() => told.length > 0, 2)
        && standIn.accounts.filter(entry => entry.id === fresh.id).length === 1);
  const session = hub.session(fresh, "chat");
  standIn.setSignedIn(fresh.id, false);
  session.send("hello");
  check("an engine that turns out to be signed out marks the box signed out",
        wait(() => auth.state.kind === "signedOut") && wait(() => !session.busy) && texts(session).length === 0
        && session.items.some(item => item.kind === "notice" && item.isError));
  let out = false;
  standIn.setSignedIn(fresh.id, true);
  value(auth.refresh());
  auth.signOut().then(() => { out = true; });
  check("signing out is remembered", wait(() => out) && auth.state.kind === "signedOut" && !standIn.isSignedIn(fresh.id)
        && told.length === 1 && told[0][0] === fresh.id);
  hub.onAccount = null;
  deliver("store", { boxes: [] });
  check("a box the store no longer names has its engines closed",
        !session.live && session.items.length === 0 && hub.session(fresh, "chat") !== session);
  hub.close(fresh.id);

  group("MCP servers");
  checks("servers this computer already has are offered", () => {
    const offered = value(KnownMCP.available());
    standIn.robloxStudioMCP = null;
    const without = value(KnownMCP.available());
    return offered.length === 1 && offered[0].name === "Roblox_Studio" && offered[0].label === "Roblox Studio"
      && offered[0].command.length === 1 && offered[0].command[0].includes("StudioMCP") && without.length === 0;
  });
  checks("adding needs a command, and removing takes the server away again", () => {
    const mcp = hub.session(box, "chat");
    mcp.warmUp();
    const empty = value(hub.addMCP(box, "x", []));
    const added = value(hub.addMCP(box, "docs", KnownMCP.split("npx -y \"@docs/server\"")));
    const there = wait(() => mcp.servers.some(server => server.name === "docs"));
    value(hub.removeMCP(box, "docs"));
    const gone = wait(() => !mcp.servers.some(server => server.name === "docs"));
    hub.close(box.id);
    return empty === "Enter the command that starts the server." && added === null && there && gone;
  });
  settle();
  check("nothing is left running", wait(() => standIn.processes().length === 0));
}
