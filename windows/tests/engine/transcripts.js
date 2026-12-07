// The parts of SelfCheck.importChecks and PreviewCheck that are about the engine model: saved conversations
// (Transcripts), reopening them, and the files a conversation leaves behind. Importing itself is not the
// engine's; here its outcome (conversation files in the box, and the box's list of imports) is set up by hand.
import { EngineSession, EngineState, Transcripts } from "../../ui/js/engine/index.js";
import { standIn } from "../../ui/js/dev/mock-engine.js";
import { check, checks, group, last, settle, texts, tools, value, wait } from "./harness.js";

const homeBox = { id: "66666666-FFFF-4FFF-8FFF-000000000006", name: "Home", kind: "claude", colorHex: "9353D3", locked: false };
const workBox = { id: "77777777-ABAB-4ABA-8ABA-000000000007", name: "Office", kind: "claude", colorHex: "4C8DFF", locked: false };
const codexBox = { id: "88888888-CDCD-4CDC-8CDC-000000000008", name: "Bench", kind: "codex", colorHex: "35E0A1", locked: false };

export function transcriptChecks() {
  group("Saved conversations");
  const files = standIn.files, join = standIn.join;
  for (const box of [homeBox, workBox, codexBox]) standIn.addBox(box);
  let stamp = 1_790_000_000_000;

  // Claude Code writes the folder as a plain field on every line.
  const line = (type, text, cwd) => JSON.stringify({ cwd, type, message: type === "user"
    ? { role: "user", content: text } : { role: "assistant", content: [{ type: "text", text }] } });
  const session = (box, id, folder, lines, { project = "p-" + id.slice(0, 4) } = {}) => {
    let text = line("user", "hello from the old app", folder) + "\n";
    const filler = "x".repeat(240);
    for (let index = 0; index < lines; index += 1) {
      text += line("assistant", `step ${index} in ${folder}/main.lua ${filler}`, folder) + "\n";
    }
    text += line("user", "the very last message", folder) + "\n";
    const file = join(standIn.paths(box.id).claudeConfig, "projects", project, id + ".jsonl");
    files.write(file, text, stamp += 60_000);
    return file;
  };

  const firstID = "11111111-1111-4111-8111-111111111111", sharedID = "22222222-2222-4222-8222-222222222222";
  const workID = "33333333-3333-4333-8333-333333333333", looseID = "44444444-4444-4444-8444-444444444444";
  const plainID = "99999999-9999-4999-8999-999999999999";
  const folder = join(standIn.paths(homeBox.id).root, "imported", "space-tycoon");
  const workFolder = join(standIn.paths(workBox.id).root, "imported", "numbers");
  const looseFolder = join(standIn.paths(workBox.id).root, "imported", "loose notes");
  for (const made of [folder, workFolder, looseFolder]) files.mkdir(made);

  const openCode = new EngineSession(homeBox, "code");
  settle();
  const startedEmpty = openCode.folder === null && openCode.recents.length === 0;

  // What an import leaves in a box: the conversation files, its record, and the folder among the recent ones.
  const target = session(homeBox, firstID, folder, 30_000, { project: "p-space" });
  const sharedFile = session(homeBox, sharedID, folder, 40, { project: "p-space" });
  standIn.setImports(homeBox.id, [
    { session: firstID, title: "Space Tycoon: ships!", folder }, { session: sharedID, title: "Balance pass", folder }]);
  value(EngineState.update(homeBox, state => EngineState.remember(state, folder)));

  const listed = value(Transcripts.recent(homeBox, folder));
  check("it shows up under its Claude title",
        listed.length === 2 && listed.find(entry => entry.id === firstID)?.title === "Space Tycoon: ships!"
        && listed[0].id === sharedID && listed.every(entry => entry.imported && entry.folder === folder));
  check("the folder is offered in that box's Code tab", value(EngineState.load(homeBox)).recentFolders?.includes(folder) === true);
  openCode.importsChanged();
  check("a Code tab that was already open lists the imports without a folder being picked",
        startedEmpty && wait(() => openCode.recents.length === 2) && openCode.folder === folder
        && openCode.recents.every(entry => entry.imported && entry.folder === folder));
  check("imports keep their place in time",
        openCode.recents.find(entry => entry.id === firstID)?.date === files.date(target));

  session(workBox, workID, workFolder, 12);
  session(workBox, looseID, looseFolder, 10);
  // One that was never imported: it is listed under its own first message.
  session(workBox, plainID, standIn.project, 3);
  // And a chat, which Code must not list.
  session(workBox, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", standIn.paths(workBox.id).chatHome, 2, { project: "p-chat" });
  // One whose folder is gone.
  session(workBox, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", join(standIn.home, "long", "gone"), 2);
  standIn.setImports(workBox.id, [
    { session: workID, title: "Quarterly numbers", folder: workFolder }, { session: looseID, title: "Loose notes", folder: looseFolder }]);
  value(hubless(workBox));
  const everything = value(Transcripts.recent(workBox, null));
  const chats = standIn.paths(workBox.id).chatHome;
  check("Code lists a box's sessions from every folder, and none of its chats",
        [workID, looseID, plainID].every(id => everything.some(entry => entry.id === id))
        && everything.find(entry => entry.id === workID)?.folder === workFolder
        && everything.find(entry => entry.id === looseID)?.folder === looseFolder
        && !everything.some(entry => entry.folder === chats) && everything.length === 3);
  check("a session that was not imported is listed under its first message",
        everything.find(entry => entry.id === plainID)?.title === "hello from the old app"
        && everything.find(entry => entry.id === plainID)?.imported === false
        && everything.find(entry => entry.id === plainID)?.folder === standIn.project);
  check("Chat lists only the box's chats",
        value(Transcripts.recent(workBox, chats)).length === 1 && value(Transcripts.recent(workBox, chats))[0].folder === chats);
  check("that list never shows another box's sessions",
        !everything.some(entry => [firstID, sharedID].includes(entry.id))
        && !value(Transcripts.recent(homeBox, null)).some(entry => [workID, looseID].includes(entry.id)));
  check("newest first, and no more than asked for",
        everything.every((entry, index) => index === 0 || everything[index - 1].date >= entry.date)
        && value(Transcripts.recent(workBox, null, 2)).length === 2);

  const workCode = new EngineSession(workBox, "code");
  settle();
  const pick = everything.find(entry => entry.id === looseID), other = everything.find(entry => entry.id === workID);
  checks("opening a session moves the Code tab to that session's folder", () => {
    workCode.resume(other);
    workCode.resume(pick);
    return workCode.folder === looseFolder && workCode.sessionID === looseID && workCode.title === pick.title
      && wait(() => value(EngineState.load(workBox)).codeFolder === looseFolder)
      && wait(() => workCode.items.length === 12 && workCode.items[0].kind === "user");
  });
  check("the engine is started on that conversation, in that folder",
        wait(() => workCode.live && last(standIn.starts).box === workBox.id) && last(standIn.starts).directory === looseFolder
        && last(standIn.starts).arguments[last(standIn.starts).arguments.indexOf("--resume") + 1] === looseID
        && workCode.otherFolders.includes(workFolder) && !workCode.otherFolders.includes(looseFolder));
  workCode.reopen(workID, other.folder ?? "");
  check("an import can be opened straight from the import sheet",
        wait(() => workCode.folder === workFolder && workCode.sessionID === workID));
  workCode.reopen("no-such-session", standIn.project);
  check("and when the session can't be found, its folder is opened instead",
        wait(() => workCode.folder === standIn.project && workCode.sessionID === null) && workCode.items.length === 0);
  workCode.reset();

  const recent = value(Transcripts.items(homeBox, target, 200_000));
  check("a very long conversation opens at its most recent part",
        recent[0]?.kind === "notice" && last(recent)?.kind === "user" && last(recent)?.text === "the very last message" && recent.length > 100);
  const whole = value(Transcripts.items(homeBox, sharedFile));
  check("a short one is shown whole", whole[0]?.kind === "user" && whole[0]?.text === "hello from the old app" && whole.length === 42);
  check("a conversation file outside the box's own is refused",
        value(Transcripts.items(homeBox, join(standIn.paths(workBox.id).claudeConfig, "projects", "p-3333", workID + ".jsonl"))).length === 0
        && value(Transcripts.items(homeBox, join(standIn.project, "README.md"))).length === 0);

  // A conversation with tool calls, a picture in a result, and what should be left out.
  const shot = standIn.png(40, 20, [245, 165, 36]);
  const rich = [
    { cwd: standIn.project, type: "user", message: { role: "user", content: "<command-name>/model</command-name>" } },
    { cwd: standIn.project, type: "user", message: { role: "user", content: "take a look" } },
    { type: "assistant", message: { role: "assistant", content: [
      { type: "thinking", thinking: "Let me look." }, { type: "text", text: "Looking." },
      { type: "tool_use", id: "toolu_1", name: "mcp__Roblox_Studio__screen_capture", input: {} },
      { type: "tool_use", id: "toolu_2", name: "TodoWrite", input: { todos: [] } }] } },
    { type: "user", message: { role: "user", content: [
      { type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "Captured." },
        { type: "image", source: { type: "base64", media_type: "image/png", data: shot } }] }] } },
    { type: "assistant", isSidechain: true, message: { role: "assistant", content: [{ type: "text", text: "inner agent chatter" }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Here it is." }] } },
  ].map(entry => JSON.stringify(entry)).join("\n") + "\n";
  const richFile = join(standIn.paths(workBox.id).claudeConfig, "projects", "p-rich", "cccccccc-cccc-4ccc-8ccc-cccccccccccc.jsonl");
  files.write(richFile, rich, stamp += 60_000);
  checks("a saved conversation comes back with its tool calls, results and pictures", () => {
    const items = value(Transcripts.items(workBox, richFile, 24_000_000, true));
    const tool = items.find(item => item.kind === "tool")?.tool;
    return items.filter(item => item.kind === "user").map(item => item.text).join("|") === "take a look"
      && items.filter(item => item.kind === "assistant").map(item => item.text).join("|") === "Looking.|Here it is."
      && items.filter(item => item.kind === "tool").length === 1 && tool.isMCP && tool.result === "Captured.\n[image]" && !tool.running
      && tool.pictures.length === 1 && tool.pictures[0] === join(standIn.paths(workBox.id).temp, "pictures", "toolu_1-1.png")
      && files.base64(tool.pictures[0]) === shot;
  });
  checks("and is listed under the first thing that was really said", () =>
    value(Transcripts.recent(workBox, standIn.project)).find(entry => entry.file === richFile)?.title === "take a look");

  group("What a conversation leaves behind (stand-in)");
  standIn.setSignedIn(workBox.id, true);
  standIn.setSignedIn(codexBox.id, true);
  const project = join(standIn.home, "preview-project");
  files.mkdir(project);
  const code = new EngineSession(workBox, "code");
  code.setFolder(project);
  code.send("make a page");
  check("a Claude box writes the page and its chart into the folder it works in",
        wait(() => !code.busy && last(texts(code))?.includes("Built") === true, 15)
        && files.isFile(join(project, "preview.html")) && files.isFile(join(project, "chart.png"))
        && tools(code).map(tool => tool.name).join(",") === "Write,Bash"
        && tools(code)[0].path === join(project, "preview.html") && tools(code)[0].added?.includes("Hello from the box") === true
        && last(texts(code)).includes("http://localhost:5173"));
  code.send("hello");
  check("a turn that builds nothing adds no tool calls",
        wait(() => !code.busy && last(texts(code))?.includes("You said: hello") === true, 15) && tools(code).length === 2);
  code.stop();

  const chat = new EngineSession(workBox, "chat");
  chat.send("take a screenshot");
  wait(() => !chat.busy && last(texts(chat))?.includes("viewport") === true, 15);
  checks("a picture inside an MCP tool's result is kept in the box's own temp space", () => {
    const made = last(tools(chat));
    return made?.isMCP === true && wait(() => last(tools(chat)).pictures.length === 1)
      && last(tools(chat)).pictures[0].startsWith(join(standIn.paths(workBox.id).temp, "pictures") + standIn.sep)
      && files.base64(last(tools(chat)).pictures[0])?.startsWith("iVBORw0KGgo") === true && last(tools(chat)).result === "Captured the viewport.\n[image]";
  });
  chat.send("find the bills logo");
  check("a web search's result stays on its card, for the reply's links to be checked against",
        wait(() => !chat.busy && last(texts(chat))?.includes("Buffalo") === true, 15)
        && last(tools(chat))?.name === "WebSearch" && last(tools(chat))?.result?.includes("https://static.www.nfl.com/league/api/clubs/logos/BUF.svg") === true
        && last(texts(chat)).includes("https://pictures.example.com/made-up/stadium.jpg"));
  chat.stop();

  const codexProject = join(standIn.home, "preview-codex-project");
  files.mkdir(codexProject);
  const codexCode = new EngineSession(codexBox, "code");
  codexCode.setFolder(codexProject);
  codexCode.send("make a page");
  check("a Codex box writes its page into the folder it works in",
        wait(() => !codexCode.busy && last(texts(codexCode))?.includes("Built the page") === true, 15)
        && files.isFile(join(codexProject, "index.html")) && tools(codexCode).length === 1 && tools(codexCode)[0].name === "Write"
        && tools(codexCode)[0].path === join(codexProject, "index.html") && last(texts(codexCode)).includes("http://127.0.0.1:8080/"));
  codexCode.stop();
  check("nothing is left running", wait(() => standIn.processes().length === 0));
}

/** Importer.run also puts the folders among the box's recent ones. */
function hubless(box) {
  return EngineState.update(box, state => {
    for (const path of (standIn.files.children(standIn.join(standIn.paths(box.id).root, "imported")))) EngineState.remember(state, path);
    state.codeFolder = null;
  });
}
