// SelfCheck.engineChecks, for the port: reading Claude Code's messages, then a conversation with the stand-in.
import { deliver } from "../../ui/js/bridge.js";
import { Activity, Attachment, EngineAuth, EngineSession, EngineState, KnownMCP, ToolText, UsageLimit, hub, toolCall } from "../../ui/js/engine/index.js";
import { standIn } from "../../ui/js/dev/mock-engine.js";
import { check, checks, equal, group, last, settle, texts, tools, value, wait } from "./harness.js";

export const work = { id: "11111111-AAAA-4AAA-8AAA-000000000001", name: "Work", kind: "claude", colorHex: "4C8DFF", locked: false };
export const personal = { id: "22222222-BBBB-4BBB-8BBB-000000000002", name: "Personal", kind: "claude", colorHex: "F5A524", locked: false };

export function readingChecks() {
  group("Chat & Code: reading the engine");
  const reader = new EngineSession(work, "chat");
  settle();
  let signedOut = 0;
  reader.onSignedOut = () => { signedOut += 1; };
  const stream = event => reader.handle({ type: "stream_event", parent_tool_use_id: null, event });
  reader.handle({ type: "system", subtype: "init", session_id: "s-1", model: "claude-x",
                  permissionMode: "default", mcp_servers: [{ name: "Roblox_Studio", status: "connected" }] });
  check("the engine's MCP servers and model are picked up",
        equal(reader.servers, [{ name: "Roblox_Studio", status: "connected" }]) && reader.model === "claude-x"
        && reader.sessionID === "s-1");
  stream({ type: "message_start", message: { id: "m1" } });
  stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } });
  stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } });
  check("a reply streams in as it is written", equal(texts(reader), ["Hello"]));
  reader.handle({ type: "assistant", parent_tool_use_id: null,
                  message: { id: "m1", content: [{ type: "text", text: "Hello there" }] } });
  check("the finished reply replaces the streamed one, not doubles it", equal(texts(reader), ["Hello there"]));
  stream({ type: "content_block_start", index: 1,
           content_block: { type: "tool_use", id: "t1", name: "mcp__Roblox_Studio__run_code", input: {} } });
  stream({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"command\":" } });
  reader.handle({ type: "assistant", parent_tool_use_id: null,
                  message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "mcp__Roblox_Studio__run_code",
                                                   input: { command: "print(1)" } }] } });
  check("an MCP tool call shows once, named for its server",
        tools(reader).length === 1 && tools(reader)[0].isMCP && tools(reader)[0].title.includes("Roblox")
        && tools(reader)[0].running && tools(reader)[0].summary.includes("print(1)"));
  reader.handle({ type: "control_request", request_id: "ask-1",
                  request: { subtype: "can_use_tool", tool_name: "mcp__Roblox_Studio__run_code",
                             input: { command: "print(1)" }, tool_use_id: "t1" } });
  check("Claude asks before using a tool", reader.asks.length === 1 && reader.asks[0].detail === "print(1)");
  reader.handle({ type: "control_cancel_request", request_id: "ask-1" });
  check("a withdrawn request disappears", reader.asks.length === 0);
  reader.handle({ type: "user", parent_tool_use_id: null,
                  message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "1" }] }] } });
  check("the tool's result lands on its card", tools(reader)[0].result === "1" && !tools(reader)[0].running);
  reader.handle({ type: "assistant", parent_tool_use_id: "t1",
                  message: { id: "sub", content: [{ type: "text", text: "inner agent chatter" }] } });
  check("a sub-agent's inner messages stay out of the conversation", equal(texts(reader), ["Hello there"]));
  stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "All d" } });
  reader.handle({ type: "assistant", parent_tool_use_id: null,
                  message: { id: "another-id", content: [{ type: "text", text: "All done" }] } });
  check("a follow-up reply is never shown twice", equal(texts(reader), ["Hello there", "All done"]));
  reader.handle({ type: "assistant", parent_tool_use_id: null,
                  message: { id: "m3", content: [{ type: "tool_use", id: "t2", name: "Edit",
                                                   input: { file_path: "/p/a.swift", old_string: "let a = 1", new_string: "let a = 2" } }] } });
  check("a file edit carries its before and after for the diff",
        last(tools(reader))?.path === "/p/a.swift" && last(tools(reader))?.removed === "let a = 1"
        && last(tools(reader))?.added === "let a = 2");
  reader.handle({ type: "assistant", parent_tool_use_id: null,
                  message: { id: "m3", content: [{ type: "tool_use", id: "todo1", name: "TodoWrite",
                                                   input: { todos: [{ content: "Read it", activeForm: "Reading it", status: "completed" },
                                                                    { content: "Fix it", activeForm: "Fixing it", status: "in_progress" }] } }] } });
  check("Claude's task list becomes a checklist, not a tool call",
        equal(reader.steps.map(step => step.status), ["completed", "in_progress"]) && reader.steps[1].doing === "Fixing it"
        && tools(reader).length === 2);

  let made = 0;
  const call = (name, { path = null, added = null, removed = null, running = false } = {}) => {
    const title = ToolText.title(name);
    const tool = toolCall({ name, title: title.text, summary: "", input: "", running, isMCP: title.isMCP });
    tool.path = path; tool.added = added; tool.removed = removed;
    return { id: `sample-${made += 1}`, kind: "tool", tool };
  };
  const sample = [call("Read", { path: "/p/a.swift" }), call("Read", { path: "/p/b.swift" }),
                  call("Write", { path: "/p/c.swift", added: "1\n2\n3" }), call("Edit", { path: "/p/a.swift", added: "x\ny", removed: "x" }),
                  call("Bash"), call("mcp__Roblox_Studio__run_code")];
  const folded = Activity.summary(sample, false);
  check("a run of tool calls folds into one plain line",
        folded.text === `Read 2 files, created c.swift, edited a.swift, ran a command, used ${ToolText.title("mcp__Roblox_Studio__run_code").text}`
        && folded.added === 5 && folded.removed === 1);
  check("while it works the line says what is happening now",
        Activity.summary([call("Read", { path: "/p/a.swift" }), call("Edit", { path: "/p/Greeter.swift", running: true })], true).text
        === "Editing Greeter.swift…  ·  step 2");
  check("the same holds for a path written the Windows way",
        Activity.summary([call("Edit", { path: "C:\\p\\Greeter.swift", running: true })], true).text === "Editing Greeter.swift…"
        && Activity.summary([call("Read", { path: "C:\\p\\a.swift" })], false).text === "Read a.swift");
  const parsedLimits = UsageLimit.parse({ five_hour: { utilization: 55, resets_at: "2026-12-04T20:20:00Z" },
                                          seven_day: { utilization: 8, resets_at: "2026-12-11T15:00:00.000Z" },
                                          seven_day_opus: null,
                                          model_scoped: [{ display_name: "Fable", utilization: 15, resets_at: null }] });
  check("plan limits are read from the engine's answer",
        equal(parsedLimits.map(limit => limit.label), ["5-hour limit", "Weekly · all models", "Weekly · Fable"])
        && equal(parsedLimits.map(limit => limit.percent), [55, 8, 15]) && parsedLimits[0].resets === Date.UTC(2026, 11, 4, 20, 20, 0)
        && parsedLimits[1].resets === Date.UTC(2026, 11, 11, 15, 0, 0) && parsedLimits[2].resets === null);
  check("model ids read the way people say them",
        ToolText.modelName("claude-opus-5-5") === "Opus 5.5" && ToolText.modelName("claude-sonnet-5-5-20261001") === "Sonnet 5.5"
        && ToolText.modelName("claude-fable-5-2") === "Fable 5.2");
  reader.handle({ type: "result", subtype: "success", is_error: false, session_id: "s-1", result: "ok" });
  check("no sign-in alarm on a normal reply", signedOut === 0);
  reader.handle({ type: "result", subtype: "success", is_error: true, api_error: "no_credential",
                  session_id: "s-1", result: "Not logged in" });
  check("a missing sign-in is noticed", signedOut === 1);

  check("typed MCP commands split like a shell would",
        equal(KnownMCP.split("npx -y \"@scope/server name\" --root '/My Files'"), ["npx", "-y", "@scope/server name", "--root", "/My Files"]));
  check("only Claude's own pages count as a sign-in page",
        EngineAuth.isSignInPage("https://claude.com/cai/oauth/authorize?x=1")
        && !EngineAuth.isSignInPage("https://claude.com.evil.example/login")
        && !EngineAuth.isSignInPage("http://claude.ai/login")
        && !EngineAuth.isSignInPage("file:///etc/passwd"));
  reader.stop();
}

function json(path) {
  try { return JSON.parse(standIn.files.read(path)) ?? {}; } catch { return {}; }
}

export function runningChecks() {
  group("Chat & Code: a running engine (stand-in)");
  const files = standIn.files, join = standIn.join;
  standIn.addBox(work);
  standIn.addBox(personal);
  const lastRun = box => json(join(standIn.paths(box.id).claudeConfig, "fake-last-run.json"));
  const lastMessage = box => json(join(standIn.paths(box.id).claudeConfig, "fake-last-message.json"));
  const settings = box => json(join(standIn.paths(box.id).claudeConfig, ".claude.json")).mcpServers ?? {};

  const workAuth = hub.auth(work);
  const personalAuth = hub.auth(personal);
  workAuth.refresh(); personalAuth.refresh();
  check("a new box's engine starts signed out", wait(() => workAuth.state.kind === "signedOut" && personalAuth.state.kind === "signedOut"));

  let shownURL = null;
  let finished = null;
  workAuth.signIn({ show: url => { shownURL = url; standIn.visit(url); } }).then(ok => { finished = ok; });
  check("sign-in hands its page to the box instead of the computer's browser",
        wait(() => finished !== null, 15) && shownURL !== null && finished === true);
  check("signing one box in leaves the other signed out",
        wait(() => workAuth.isSignedIn) && (() => { personalAuth.refresh(); return wait(() => personalAuth.isSignedIn, 2) === false; })());
  check("the account is remembered for the box, and the store is told",
        wait(() => standIn.accounts.some(entry => entry.id === work.id && entry.name === "fake@example.com"))
        && value(EngineState.load(work)).signedIn === true && value(EngineState.load(work)).account === "fake@example.com"
        && workAuth.state.name === "fake@example.com");

  const chat = hub.session(work, "chat");
  chat.warmUp();
  check("the engine starts and lists its models", wait(() => chat.models.length === 5 && chat.effort === "medium" && chat.contextUsed !== null) && chat.live
        && equal(chat.modelMenu.map(choice => choice.name), ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5"]) && chat.currentModelName === "Opus 5.5");
  check("the box's own plan limits come from its engine",
        wait(() => chat.limits.length === 3) && chat.plan === "Max" && chat.limits[0].percent === 55);
  chat.chooseModel("fable");
  chat.chooseEffort("high");
  check("picking a model and effort takes effect in the engine",
        wait(() => chat.model === "claude-fable-5-2") && chat.currentModelName === "Fable 5.2"
        && !wait(() => chat.effort !== "high", 0.6)
        && chat.modelMenu.find(choice => chat.isCurrent(choice))?.name === "Fable 5.2");
  chat.chooseModel("opus");
  chat.send("hello");
  check("what is typed shows at once, before the engine has said anything",
        chat.busy && chat.items.length === 1 && chat.items[0].kind === "user" && chat.turnStarted !== null);
  check("a message gets a streamed reply",
        wait(() => !chat.busy && texts(chat).length > 0) && last(texts(chat))?.includes("fake engine") === true
        && texts(chat).length === 1);
  const run = lastRun(work);
  check("it ran with this box's settings, sign-in and temp folder only",
        run.config === standIn.paths(work.id).claudeConfig && run.code_tmpdir === standIn.paths(work.id).temp
        && Array.isArray(run.leaked) && run.leaked.length === 0);
  check("Chat runs in the box's own scratch folder",
        run.cwd === standIn.paths(work.id).chatHome && run.argv.includes("--append-system-prompt")
        && run.argv[run.argv.indexOf("--append-system-prompt") + 1] === EngineSession.chatPrompt);

  let added;
  hub.addMCP(work, "Roblox_Studio", ["/bin/echo", "hi"]).then(problem => { added = { problem }; });
  check("an MCP server is added to this box only",
        wait(() => added !== undefined) && added.problem === null
        && "Roblox_Studio" in settings(work) && Object.keys(settings(personal)).length === 0);
  check("the engine restarts and connects it, keeping the conversation",
        wait(() => chat.servers.some(server => server.name === "Roblox_Studio")) && texts(chat).length === 1);
  check("the restarted engine picks the conversation up where it was",
        last(standIn.starts).arguments.includes("--resume")
        && last(standIn.starts).arguments[last(standIn.starts).arguments.indexOf("--resume") + 1] === chat.sessionID);

  chat.send("please use a tool");
  check("an MCP tool call waits for your say-so", wait(() => chat.asks.length === 1) && chat.busy
        && last(tools(chat))?.running === true);
  if (chat.asks[0]) chat.allow(chat.asks[0]);
  check("Allow lets it run and the result comes back",
        wait(() => !chat.busy) && last(tools(chat))?.result?.includes("Part created") === true
        && last(texts(chat))?.includes("created the part") === true);
  chat.send("use a tool again");
  wait(() => chat.asks.length === 1);
  if (chat.asks[0]) chat.deny(chat.asks[0]);
  check("Deny stops it", wait(() => !chat.busy) && last(tools(chat))?.isError === true
        && last(texts(chat))?.includes("won't run") === true);

  check("the engine's slash commands are offered, internal ones left out",
        equal(chat.commandMatches("/").map(command => command.name), ["new", "compact", "context", "code-review", "init", "mcp", "model"])
        && equal(chat.commandMatches("/co").map(command => command.name), ["compact", "context", "code-review"])
        && chat.commandMatches("/compact now").length === 0 && chat.commandMatches("hello /co").length === 0
        && chat.commands.find(command => command.name === "code-review")?.detail === "Review the current changes for bugs");
  chat.send("/context");
  check("a slash command runs in the engine and its answer shows as a reply",
        wait(() => !chat.busy && last(texts(chat))?.includes("Context Usage") === true));

  // Scaling a large picture down is the core's work (bridge/engine.md, attachment.picture); what is checked
  // here is that what the core hands back becomes a picture attachment.
  const picture = value(Attachment.picture({ data: standIn.png(240, 120, [48, 176, 199]) }, "shot.png"));
  check("a picture becomes a picture attachment", picture !== null && Attachment.isImage(picture)
        && typeof picture.thumbnail === "string" && picture.mediaType === "image/png" && picture.path === null);
  const note = join(standIn.home, "notes for claude.txt");
  files.write(note, "remember the milk");
  const noteFile = value(Attachment.file(note));
  check("other files attach as files", !Attachment.isImage(noteFile) && noteFile.path === note && noteFile.name === "notes for claude.txt");
  chat.send("what is this?", [picture, noteFile]);
  const copied = join(standIn.paths(work.id).chatHome, "attachments", "notes for claude.txt");
  check("a picture reaches Claude as a picture, with the message",
        wait(() => !chat.busy) && lastMessage(work).images?.length === 1
        && last(texts(chat))?.includes("I can see 1 image(s)") === true
        && lastMessage(work).text?.includes("what is this?") === true
        && lastMessage(work).images[0].media_type === "image/png");
  check("an attached file is copied into the box's own chat folder and Claude is told where",
        files.isFile(copied) && files.read(copied) === "remember the milk" && lastMessage(work).text?.includes(copied) === true
        && lastMessage(work).text?.includes("Attached files:\n- " + copied) === true
        && !files.exists(join(standIn.paths(personal.id).chatHome, "attachments")));
  check("attachments show in the conversation above the message",
        chat.items.some(item => item.kind === "media" && equal(item.media.map(ref => ref.name), ["shot.png", "notes for claude.txt"]))
        && chat.items.findIndex(item => item.kind === "media") + 1 === chat.items.findIndex(item => item.kind === "user" && item.text === "what is this?"));
  let hits = null;
  chat.suggestFiles("notes").then(found => { hits = found; });
  check("typing @ asks the engine for matching files", wait(() => hits !== null) && equal(hits, [join("attachments", "notes for claude.txt")]));
  chat.send("/new");
  check("/new starts a fresh conversation", chat.items.length === 0 && chat.sessionID === null);

  chat.send("build it");
  check("a multi-step job shows a checklist and folds its tool calls",
        wait(() => !chat.busy, 12) && chat.steps.length === 3 && chat.steps.every(step => step.status === "completed")
        && !tools(chat).some(tool => ToolText.taskTools.has(tool.name))
        && last(texts(chat))?.includes("12 tests pass") === true && chat.lastTurnSeconds !== null);
  checks("its tool calls carry their files and changes", () => {
    const names = tools(chat).map(tool => tool.name);
    const edit = tools(chat).find(tool => tool.name === "Edit");
    return equal(names, ["Read", "Read", "Grep", "Edit", "Write", "Bash"]) && edit.added.includes("greetAll")
      && edit.path === join(standIn.paths(work.id).chatHome, "Sources", "App", "Greeter.swift")
      && tools(chat).every(tool => !tool.running)
      && Activity.summary(chat.items.filter(item => item.kind === "tool"), false).text
         === "Read 2 files, searched the code, edited Greeter.swift, created GreetAllTests.swift, ran a command";
  });

  const code = hub.session(work, "code");
  settle();
  check("Code asks for a folder before it starts", code.folder === null && !code.live);
  const project = join(standIn.home, "project");
  files.mkdir(project);
  code.setFolder(project);
  code.send("hello");
  check("Code runs in the folder you picked",
        wait(() => !code.busy && texts(code).length > 0)
        && lastRun(work).cwd === project && lastRun(work).argv?.includes("--append-system-prompt") === false);
  check("the folder is remembered for the box",
        wait(() => code.otherFolders.length === 0) && value(EngineState.load(work)).codeFolder === project
        && equal(value(EngineState.load(work)).recentFolders, [project]));

  const other = hub.session(personal, "chat");
  other.send("hello");
  check("the other box's engine is its own: not signed in, own folders",
        wait(() => !other.busy && lastRun(personal).config !== undefined) && texts(other).length === 0 && personalAuth.state.kind === "signedOut"
        && lastRun(personal).config === standIn.paths(personal.id).claudeConfig
        && lastRun(personal).code_tmpdir === standIn.paths(personal.id).temp);
  check("and it sees none of the first box's MCP servers", other.servers.length === 0);

  // BoxStore.lockAll: the core stops the box's engines and the store says the box is locked.
  standIn.setLocked(work.id, true);
  deliver("store", { boxes: [{ ...work, locked: true }, personal] });
  const fresh = hub.session(work, "chat");
  check("locking a box stops its engines and clears the conversation",
        !chat.live && chat.items.length === 0 && !code.live && fresh !== chat && fresh.items.length === 0);
  check("an open box's engine is left running", other.live);
  fresh.send("hello");
  check("a locked box's engine is not started: the core refuses, and what was typed is taken back",
        wait(() => fresh.failure !== null) && fresh.failure === "Couldn't start Claude Code: That box isn't open."
        && !fresh.live && !fresh.busy && fresh.items.length === 0);
  standIn.setLocked(work.id, false);
  deliver("store", { boxes: [work, personal] });
  hub.closeAll();
  check("closing everything stops every engine", wait(() => standIn.processes().length === 0) && !other.live);
}
