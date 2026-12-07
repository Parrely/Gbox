// CodexCheck.codexChecks, for the port: everything about a Codex box that is the interface's to get right.
// (What the core guarantees, such as the environment a Codex process inherits, is checked where the core is.)
import { deliver } from "../../ui/js/bridge.js";
import { Attachment, CodexItems, CodexModes, CodexRuntime, EngineAuth, EngineSession, EngineState, hub } from "../../ui/js/engine/index.js";
import { standIn } from "../../ui/js/dev/mock-engine.js";
import { check, checks, equal, group, last, pictures, settle, texts, tools, value, wait } from "./harness.js";

export const lab = { id: "33333333-CCCC-4CCC-8CCC-000000000003", name: "Lab", kind: "codex", colorHex: "35E0A1", locked: false };
export const side = { id: "44444444-DDDD-4DDD-8DDD-000000000004", name: "Side", kind: "codex", colorHex: "F31260", locked: false };
export const claude = { id: "55555555-EEEE-4EEE-8EEE-000000000005", name: "Claude", kind: "claude", colorHex: "4C8DFF", locked: false };

function json(path) {
  try { return JSON.parse(standIn.files.read(path)) ?? {}; } catch { return {}; }
}

export function codexReadingChecks() {
  group("Codex boxes: made, stored and sealed");
  const files = standIn.files, join = standIn.join;
  for (const box of [lab, side, claude]) standIn.addBox(box);
  const home = standIn.paths(lab.id).codexHome;
  const sideAuth = hub.auth(side), labAuth = hub.auth(lab), claudeAuth = hub.auth(claude);
  wait(() => labAuth.state.kind === "signedOut" && sideAuth.state.kind === "signedOut" && claudeAuth.state.kind === "signedOut");

  check("Codex in the box is told to keep sign-ins in the box's files, not the shared credential store",
        value(CodexRuntime.storesPinned(lab)) && !value(CodexRuntime.storesPinned(claude)));
  const config = join(standIn.paths(side.id).codexHome, "config.toml");
  files.write(config, "model = \"gpt-6.2-sol\"\ncli_auth_credentials_store = \"keyring\"\n\n[mcp_servers.docs]\ncommand = \"npx\"\n\n[mcp_servers.docs.env]\nTOKEN = \"x\"\n\n[mcp_servers.\"my server\"]\nurl = \"https://example.com/mcp\"\n");
  value(CodexRuntime.pinStores(side));
  const pinned = files.read(config) ?? "";
  check("that setting is put right if it is changed, and the box's other settings are left alone",
        value(CodexRuntime.storesPinned(side)) && !pinned.includes("keyring") && pinned.includes("model = \"gpt-6.2-sol\"")
        && pinned.includes("[mcp_servers.docs.env]\nTOKEN = \"x\""));
  check("the box's MCP servers are read from its own Codex settings",
        equal(Object.keys(value(CodexRuntime.savedMCP(side))).sort(), ["docs", "my server"])
        && value(CodexRuntime.savedMCP(side)).docs?.includes("TOKEN") === true && Object.keys(value(CodexRuntime.savedMCP(lab))).length === 0);
  check("a setting inside a table is not mistaken for the box's own",
        !CodexRuntime.storesPinnedIn("[profiles.x]\ncli_auth_credentials_store = \"file\"\nmcp_oauth_credentials_store = \"file\"\n")
        && CodexRuntime.storesPinnedIn(CodexRuntime.pinnedText("[profiles.x]\ncli_auth_credentials_store = \"file\"\n"))
        && CodexRuntime.pinnedText("a = 1\n[t]\nb = 2").endsWith("a = 1\n[t]\nb = 2"));
  files.remove(config);
  value(CodexRuntime.pinStores(side));

  check("only OpenAI's own pages are opened for a Codex sign-in",
        EngineAuth.isSignInPage("https://auth.openai.com/oauth/authorize?x=1", "codex")
        && EngineAuth.isSignInPage("https://chatgpt.com/auth", "codex")
        && !EngineAuth.isSignInPage("https://auth.openai.com.evil.example/login", "codex")
        && !EngineAuth.isSignInPage("https://claude.ai/login", "codex")
        && !EngineAuth.isSignInPage("https://auth.openai.com/login", "claude")
        && !EngineAuth.isSignInPage("file:///etc/passwd", "codex"));

  group("Codex boxes: reading the engine");
  const command = { type: "commandExecution", id: "c1", command: "swift test", status: "completed", aggregatedOutput: "ok", exitCode: 1 };
  const change = { type: "fileChange", id: "f1", status: "inProgress", changes: [
    { path: "/p/a.swift", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-old line\n+new line\n context" },
    { path: "/p/b.swift", kind: { type: "add" }, diff: "brand new\nfile" }] };
  const rows = [...CodexItems.rows(command, true), ...CodexItems.rows(change, false)];
  const calls = rows.filter(row => row.kind === "tool").map(row => row.tool);
  check("a command and a file change read as the same rows a Claude box shows",
        calls.length === 3 && calls[0].name === "Bash" && calls[0].isError && !calls[0].running && calls[0].result === "ok"
        && calls[1].name === "Edit" && calls[1].removed === "old line" && calls[1].added === "new line" && calls[1].running
        && calls[2].name === "Write" && calls[2].added === "brand new\nfile" && calls[2].removed === null
        && equal(rows.map(row => row.id), ["c1", "f1#0", "f1#1"]));
  const mcpRow = CodexItems.rows({ type: "mcpToolCall", id: "m1", server: "Roblox_Studio", tool: "run_code", status: "completed",
                                   arguments: { command: "x" }, result: { content: [{ type: "text", text: "made" }] } }, true);
  check("an MCP tool call is shown under its server",
        mcpRow[0]?.kind === "tool" && mcpRow[0].tool.isMCP && mcpRow[0].tool.title === "Roblox Studio · run_code" && mcpRow[0].tool.result === "made");
  check("a thought that came to nothing leaves no row",
        CodexItems.rows({ type: "reasoning", id: "r1", summary: [], content: [] }, true).length === 0);
  const limits = CodexItems.limits({ primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_800_000_000 },
                                     secondary: { usedPercent: 130, windowDurationMins: 10_080, resetsAt: null } });
  check("Codex's plan limits read as 5-hour and weekly",
        equal(limits.map(limit => limit.label), ["5-hour limit", "Weekly limit"]) && limits[0].percent === 42 && limits[1].percent === 100
        && limits[0].resets === 1_800_000_000_000 && limits[1].resets === null
        && CodexItems.planName("self_serve_business_prolite") === "Self Serve Business Prolite"
        && CodexItems.planName("unknown") === null);
  check("a refused sign-in is told apart from other errors",
        CodexItems.saysSignedOut({ codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } } })
        && CodexItems.saysSignedOut({ codexErrorInfo: "unauthorized" })
        && !CodexItems.saysSignedOut({ codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } } })
        && !CodexItems.saysSignedOut({ codexErrorInfo: "usageLimitExceeded" }));
  check("the three Codex levels map to when it asks and what it may touch",
        CodexModes.approval(CodexModes.standard) === "on-request" && CodexModes.sandbox(CodexModes.standard) === "workspace-write"
        && CodexModes.sandbox(CodexModes.readOnly) === "read-only" && CodexModes.policy(CodexModes.readOnly).type === "readOnly"
        && CodexModes.approval(CodexModes.full) === "never" && CodexModes.policy(CodexModes.full).type === "dangerFullAccess"
        && new EngineSession(lab, "chat").permissionMode === CodexModes.standard
        && equal(new EngineSession(lab, "chat").modeChoices.map(choice => choice.name), ["Read only", "Auto", "Full access"])
        && new EngineSession(claude, "chat").modeChoices.length === 4);
  const workFolder = join(standIn.home, "codex-project");
  files.write(join(workFolder, "Sources", "App", "Greeter.swift"), "func greet() {\n    print(\"hello\")\n}\n");
  const chatHome = standIn.paths(lab.id).chatHome;
  const listing = { data: [
    { id: "t-chat", preview: "a chat", cwd: chatHome, updatedAt: 30, path: "/x" },
    { id: "t-code", preview: "a session", name: "Named session", cwd: workFolder, updatedAt: 20, path: "/y" },
    { id: "t-gone", preview: "old", cwd: join(standIn.home, "nonexistent", "folder"), updatedAt: 10, path: "/z" },
    { id: "t-agent", preview: "helper", cwd: workFolder, updatedAt: 40, parentThreadId: "t-code" },
    { id: "t-empty", preview: "", cwd: workFolder, updatedAt: 50 }] };
  checks("Chat lists the box's chats, Code its sessions, and helper agents' threads are left out", () =>
    equal(value(CodexItems.summariesFor(listing, lab, "chat")).map(entry => entry.id), ["t-chat"])
    && equal(value(CodexItems.summariesFor(listing, lab, "code")).map(entry => entry.id), ["t-code"])
    && value(CodexItems.summariesFor(listing, lab, "code"))[0]?.title === "Named session"
    && value(CodexItems.summariesFor(listing, lab, "code"))[0]?.folder === workFolder
    && value(CodexItems.summariesFor(listing, lab, "code"))[0]?.date === 20_000);

  group("Codex boxes: a running engine (stand-in)");
  labAuth.refresh(); sideAuth.refresh();
  check("a new Codex box starts signed out", wait(() => labAuth.state.kind === "signedOut" && sideAuth.state.kind === "signedOut"));
  let shownURL = null;
  let finished = null;
  let urlWhileOpen = null;
  labAuth.signIn({ show: url => { shownURL = url; urlWhileOpen = labAuth.signInURL; standIn.visit(url); } }).then(ok => { finished = ok; });
  check("Codex's sign-in page is handed to the box, and the box hears back when it is done",
        wait(() => finished !== null, 15) && shownURL !== null && finished === true && labAuth.signInURL === null
        && urlWhileOpen === shownURL);
  check("it is signed in as its own account, and the account is remembered for the box",
        wait(() => labAuth.state.kind === "signedIn" && labAuth.state.name === "fake-codex@example.com")
        && wait(() => standIn.accounts.some(entry => entry.id === lab.id && entry.name === "fake-codex@example.com"))
        && value(EngineState.load(lab)).signedIn === true && value(EngineState.load(lab)).account === "fake-codex@example.com");
  check("signing one Codex box in leaves the other Codex box, and the Claude boxes, as they were",
        (() => { sideAuth.refresh(); claudeAuth.refresh(); return !wait(() => sideAuth.isSignedIn || claudeAuth.isSignedIn, 2); })()
        && !files.exists(join(standIn.paths(side.id).codexHome, "fake-signed-in"))
        && !files.exists(join(standIn.paths(claude.id).codexHome, "fake-signed-in"))
        && !files.exists(join(standIn.paths(lab.id).claudeConfig, "fake-signed-in")));

  const chat = hub.session(lab, "chat");
  chat.warmUp();
  check("the engine starts and lists its models, leaving hidden ones out",
        wait(() => chat.models.length === 2 && chat.sessionID !== null && chat.effort === "medium") && chat.live
        && equal(chat.modelMenu.map(choice => choice.name), ["GPT-6.2 Sol", "GPT-6.2 Mini"]) && chat.currentModelName === "GPT-6.2 Sol"
        && equal(chat.effortLevels, ["low", "medium", "high", "xhigh"]));
  check("the box's own plan limits come from its engine",
        wait(() => chat.limits.length === 2) && chat.plan === "Pro" && chat.limits[0].percent === 42 && chat.limits[0].label === "5-hour limit");
  chat.send("hello");
  check("a message gets a streamed reply",
        wait(() => !chat.busy && texts(chat).length > 0) && last(texts(chat))?.includes("fake Codex") === true
        && texts(chat).length === 1 && chat.contextUsed !== null && chat.lastTurnSeconds !== null);
  const run = json(join(home, "fake-last-run.json"));
  check("it ran on this box's Codex home, started as Codex's app server with sign-ins kept in the box",
        run.home === home && run.tmpdir === standIn.paths(lab.id).temp && Array.isArray(run.leaked) && run.leaked.length === 0
        && run.argv?.[0] === "app-server" && run.argv?.includes("cli_auth_credentials_store=\"file\"") === true
        && run.argv?.includes("mcp_oauth_credentials_store=\"file\"") === true);
  const opened = json(join(home, "fake-last-thread.json"));
  check("Chat runs in the box's own scratch folder, as a chat",
        run.cwd === chatHome && opened.cwd === chatHome
        && opened.developerInstructions?.includes("Chat tab of GBox") === true
        && opened.approvalPolicy === "on-request" && opened.sandbox === "workspace-write");

  const lastMessage = () => json(join(home, "fake-last-message.json"));
  chat.chooseModel("gpt-6.2-mini");
  chat.chooseEffort("high");
  chat.choosePermissionMode(CodexModes.full);
  chat.send("hello again");
  check("the model, effort and access level you pick go with the next message",
        wait(() => !chat.busy && texts(chat).length === 2) && lastMessage().model === "gpt-6.2-mini"
        && lastMessage().effort === "high" && lastMessage().approvalPolicy === "never"
        && lastMessage().sandbox === "dangerFullAccess" && chat.currentModelName === "GPT-6.2 Mini"
        && chat.effort === "high");
  chat.choosePermissionMode(CodexModes.standard);

  let added;
  hub.addMCP(lab, "Roblox_Studio", ["/bin/echo", "hi"]).then(problem => { added = { problem }; });
  check("an MCP server is added to this box's Codex only",
        wait(() => added !== undefined) && added.problem === null && "Roblox_Studio" in value(CodexRuntime.savedMCP(lab))
        && Object.keys(value(CodexRuntime.savedMCP(side))).length === 0 && value(CodexRuntime.storesPinned(lab))
        && !files.exists(join(standIn.paths(claude.id).claudeConfig, ".claude.json")));
  check("the engine restarts and connects it, keeping the conversation",
        wait(() => chat.servers.some(server => server.name === "Roblox_Studio" && server.status === "connected")) && texts(chat).length === 2
        && lastMessage().text === "hello again");

  chat.send("please run it");
  check("a command outside the sandbox waits for your say-so",
        wait(() => chat.asks.length === 1) && chat.busy && last(tools(chat))?.running === true
        && chat.asks[0]?.headline === "Codex wants to run a command" && chat.asks[0]?.detail.includes("rm -rf build") === true);
  if (chat.asks[0]) chat.allow(chat.asks[0]);
  check("Allow lets it run and the result comes back",
        wait(() => !chat.busy) && last(tools(chat))?.result?.includes("removed build") === true && last(tools(chat))?.isError === false
        && last(texts(chat))?.includes("removed the build folder") === true && chat.asks.length === 0);
  chat.send("run it again");
  wait(() => chat.asks.length === 1);
  if (chat.asks[0]) chat.deny(chat.asks[0]);
  check("Deny stops it", wait(() => !chat.busy) && last(tools(chat))?.isError === true && last(texts(chat))?.includes("won't run") === true);
  chat.send("ask me");
  wait(() => chat.asks.length === 1);
  check("a question from Codex shows its choices",
        chat.asks[0]?.questions[0]?.text === "Which flavour should I use?"
        && equal(chat.asks[0]?.questions[0]?.options.map(option => option.label), ["Vanilla", "Mint"]));
  if (chat.asks[0]) chat.allow(chat.asks[0], { answers: { "Which flavour should I use?": "Mint" } });
  check("and your answer reaches it", wait(() => !chat.busy) && last(texts(chat)) === "You picked: Mint.");
  chat.send("use mcp");
  check("an MCP tool call runs and shows its result",
        wait(() => !chat.busy && last(texts(chat))?.includes("created the part") === true)
        && last(tools(chat))?.isMCP === true && last(tools(chat))?.result?.includes("Part created") === true);

  chat.send("make two picture buttons");
  check("pictures Codex makes show in the conversation, each from a file that exists",
        wait(() => !chat.busy && pictures(chat).length === 2 && pictures(chat).every(picture => picture.path !== null))
        && pictures(chat).every(picture => !picture.running && picture.problem === null && files.isFile(picture.path))
        && pictures(chat)[0]?.caption === "A wide game menu button, colour 1."
        && last(texts(chat))?.includes("two buttons") === true);
  check("a saved picture stays where Codex put it, and an unsaved one lands in the box's own temp space",
        pictures(chat)[0]?.path?.startsWith(join(home, "generated_images") + standIn.sep) === true
        && last(pictures(chat))?.path?.startsWith(join(standIn.paths(lab.id).temp, "pictures") + standIn.sep) === true
        && files.base64(last(pictures(chat)).path)?.startsWith("iVBORw0KGgo") === true);
  const limit = CodexItems.rows({ type: "imageGeneration", id: "g1", status: "failed",
                                  failure: { type: "usageLimitExceeded", limitId: "images" } }, true);
  const unsaved = CodexItems.rows({ type: "imageGeneration", id: "g2", status: "completed", fileId: "file_1" }, true);
  const making = CodexItems.rows({ type: "imageGeneration", id: "g3", status: "inProgress", result: "" }, false);
  checks("a picture that is still being made, hit a limit, or wasn't saved says so instead of vanishing", () => {
    const a = limit[0]?.picture, b = unsaved[0]?.picture, c = making[0]?.picture;
    if (limit[0]?.kind !== "picture" || unsaved[0]?.kind !== "picture" || making[0]?.kind !== "picture") return false;
    return a.problem?.includes("image limit") === true && b.problem !== null && b.path === null && c.running && c.problem === null;
  });

  const note = join(standIn.home, "notes for codex.txt");
  files.write(note, "remember the milk");
  chat.send("what is this?", [value(Attachment.picture({ data: standIn.png(60, 30, [255, 55, 95]) }, "shot.png")), value(Attachment.file(note))]);
  const copied = join(chatHome, "attachments", "notes for codex.txt");
  check("a picture reaches Codex as a picture kept in the box, and a file is copied into the box",
        wait(() => !chat.busy && last(texts(chat))?.includes("I can see 1 image(s)") === true)
        && (() => { const sent = lastMessage().images?.[0];
                    return sent?.exists === true && sent?.path?.startsWith(standIn.paths(lab.id).temp + standIn.sep) === true; })()
        && files.isFile(copied) && lastMessage().text?.includes(copied) === true);
  let hits = null;
  chat.suggestFiles("notes").then(found => { hits = found; });
  check("typing @ asks the engine for matching files", wait(() => hits !== null) && equal(hits, [join("attachments", "notes for codex.txt")]));

  chat.send("slow job");
  wait(() => chat.busy && chat.codex.turnID !== null);
  chat.interrupt();
  check("Stop interrupts the turn", wait(() => !chat.busy) && chat.live);
  check("/new and /compact are offered", equal(chat.commandMatches("/").map(command => command.name), ["new", "compact"]));
  const firstThread = chat.sessionID;
  chat.send("/new");
  check("/new starts a fresh conversation", chat.items.length === 0 && wait(() => chat.sessionID !== null && chat.sessionID !== firstThread));

  const code = hub.session(lab, "code");
  settle();
  check("Code asks for a folder before it starts", code.folder === null && !code.live);
  code.setFolder(workFolder);
  code.send("build it");
  check("a multi-step job shows Codex's plan as a checklist, its thinking, commands and edits",
        wait(() => !code.busy && last(texts(code))?.includes("12 tests pass") === true, 12)
        && code.steps.length === 3 && code.steps.every(step => step.status === "completed")
        && equal(tools(code).map(tool => tool.name), ["Bash", "Edit", "Write", "Bash"])
        && tools(code).find(tool => tool.name === "Edit")?.added?.includes("hello, \\(name)") === true
        && tools(code).every(tool => !tool.running)
        && code.items.some(item => item.kind === "thinking" && item.text.includes("greeting")));
  const codeThread = json(join(home, "fake-last-thread.json"));
  check("Code runs in the folder you picked, without the chat instructions",
        codeThread.cwd === workFolder && typeof codeThread.developerInstructions !== "string");
  code.send("edit the greeter");
  wait(() => code.asks.length === 1);
  check("a file change that needs approval shows what would change",
        code.asks[0]?.headline === "Codex wants to change a file"
        && code.asks[0]?.input.new_string?.includes("hello, \\(name)") === true);
  if (code.asks[0]) code.allow(code.asks[0], { always: true });
  check("and goes ahead once allowed", wait(() => !code.busy) && last(texts(code))?.includes("takes a name") === true);

  check("each tab lists its own past conversations, from this box only",
        wait(() => code.recents.length === 1 && chat.recents.length === 1) && code.recents[0]?.title === "build it"
        && code.recents[0]?.folder === workFolder && chat.recents[0]?.title === "hello"
        && code.recents[0]?.id === code.sessionID);
  const reopened = new EngineSession(lab, "chat");
  reopened.loadRecents();
  check("past conversations are listed before an engine is even started", wait(() => reopened.recents.length === 1, 15) && !reopened.live);
  if (reopened.recents[0]) reopened.resume(reopened.recents[0]);
  check("reopening one brings its pictures back too",
        wait(() => reopened.items.length > 0 && reopened.items.filter(item => item.kind === "picture" && item.picture.path !== null).length === 2)
        && reopened.items.filter(item => item.kind === "picture" && files.isFile(item.picture.path)).length === 2);
  check("reopening one brings its history back",
        wait(() => texts(reopened).length >= 6) && reopened.sessionID === firstThread && reopened.title === "hello"
        && reopened.items.some(item => item.kind === "user" && item.text === "hello again")
        && tools(reopened).some(tool => tool.isMCP && tool.result?.includes("Part created") === true));
  reopened.send("hello once more");
  check("and the conversation carries on", wait(() => !reopened.busy && last(texts(reopened))?.includes("hello once more") === true));
  reopened.stop();

  const other = hub.session(side, "chat");
  let toldOut = false;
  const before = other.onSignedOut;
  other.onSignedOut = () => { toldOut = true; before?.(); };
  other.send("hello");
  check("the other Codex box's engine is its own: not signed in, own home, no reply",
        wait(() => toldOut && !other.busy) && texts(other).length === 0 && wait(() => sideAuth.state.kind === "signedOut")
        && json(join(standIn.paths(side.id).codexHome, "fake-last-run.json")).home === standIn.paths(side.id).codexHome
        && !other.items.some(item => item.kind === "notice" && item.isError === true));
  check("and it sees none of the first box's MCP servers or conversations",
        other.servers.length === 0 && (() => { other.loadRecents(); return !wait(() => other.recents.length > 0, 1.5); })());

  // A box that turns up on a different account: the engine says who is signed in, and the store is told.
  files.write(join(standIn.paths(side.id).codexHome, "fake-signed-in"), "fake-codex@example.com");
  sideAuth.refresh();
  check("a second Codex box signing in to the same account is reported for that box",
        wait(() => sideAuth.isSignedIn) && wait(() => value(EngineState.load(side)).signedIn === true)
        && standIn.accounts.some(entry => entry.id === side.id && entry.name === "fake-codex@example.com"));
  files.write(join(home, "fake-signed-in"), "intruder@example.com");
  labAuth.refresh();
  check("a Codex box that turns up on a different account is reported",
        wait(() => labAuth.state.kind === "signedIn" && labAuth.state.name === "intruder@example.com")
        && standIn.accounts.some(entry => entry.id === lab.id && entry.name === "intruder@example.com"));
  files.write(join(home, "fake-signed-in"), "fake-codex@example.com");
  labAuth.refresh();
  wait(() => labAuth.state.kind === "signedIn" && labAuth.state.name === "fake-codex@example.com");

  standIn.setLocked(lab.id, true);
  deliver("store", { boxes: [{ ...lab, locked: true }, side, claude] });
  check("locking a Codex box stops its engines and clears the conversation",
        !chat.live && chat.items.length === 0 && !code.live && code.items.length === 0);
  standIn.setLocked(lab.id, false);
  deliver("store", { boxes: [lab, side, claude] });
  let out = false;
  hub.auth(lab).signOut(() => { out = true; });
  check("signing out removes the sign-in from this box, and only this box",
        wait(() => out) && !files.exists(join(home, "fake-signed-in"))
        && files.exists(join(standIn.paths(side.id).codexHome, "fake-signed-in")));
  check("nothing of Codex's ever landed outside the two Codex boxes",
        files.children(standIn.paths(claude.id).codexHome).length === 0
        && !files.exists(join(standIn.paths(lab.id).claudeConfig, "fake-last-run.json")));
  hub.closeAll();
  check("closing everything stops every engine", wait(() => standIn.processes().length === 0));
}
