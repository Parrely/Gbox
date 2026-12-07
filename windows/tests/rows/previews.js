// PreviewCheck.swift's checks of Built and WebPictures, ported. The Mac's checks run the stand-in engines and
// look on the disk; here the turns those engines produce are written out, and a list of files stands for the disk.
import { Built, WebPictures, PreviewTarget, Paths, resultPictures, tileColumns, parseAddress } from "../../ui/js/engineview/preview-logic.js";
import { check, group, same } from "./check.js";

const tool = (id, name, more = {}) => ({ id, kind: "tool", tool: { name, title: name, summary: "", input: "", result: null, isError: false,
  running: false, isMCP: false, path: null, removed: null, added: null, pictures: [], ...more } });
const said = (id, text) => ({ id, kind: "assistant", text });
const names = things => things.map(PreviewTarget.name);

function world(root, home, sep) {
  const join = (...parts) => parts.join(sep);
  const claude = { id: "11111111-AAAA-4000-8000-000000000001", name: "Preview Claude", colorHex: "4C8DFF", kind: "claude" };
  const codex = { id: "22222222-BBBB-4000-8000-000000000002", name: "Preview Codex", colorHex: "34D399", kind: "codex" };
  const disk = new Set();
  const things = (turn, box, folder, asked = "") => Built.work(turn, { box, folder, asked, places: Paths.places(box, root, home),
    exists: path => disk.has(Paths.key(path)) });
  const put = path => { disk.add(Paths.key(path)); return path; };
  return { join, claude, codex, put, things, boxFolder: box => join(root, "Boxes", box.id) };
}

function builtChecks(label, root, home, sep) {
  const { join, claude, codex, put, things, boxFolder } = world(root, home, sep);
  group(`Previews of what a conversation builds (${label})`);

  const project = join(root, "preview-project");
  put(join(project, "preview.html")); put(join(project, "chart.png"));
  const page = [said("a0", "I'll build the page and a chart for it."),
    tool("t1", "Write", { path: join(project, "preview.html"), result: "File created." }),
    tool("t2", "Bash", { result: "wrote chart.png" }),
    said("a1", "Built [the page](preview.html) with a chart saved as `chart.png`. It is also running at http://localhost:5173.")];
  const made = things(page, claude, project);
  check("a Claude box shows the page it wrote, the picture its reply names, and the local address it started",
        same(names(made), ["preview.html", "chart.png", "localhost:5173"])
        && PreviewTarget.isWeb(made[0]) && PreviewTarget.isPicture(made[1]) && PreviewTarget.isPage(made[2]), JSON.stringify(made));
  check("what it shows are real files in the folder it worked in",
        made.slice(0, 2).every(thing => thing.type === "file" && thing.path.startsWith(project + sep)));
  check("a turn that builds nothing shows no previews", things([said("a2", "hello")], claude, project).length === 0);

  const shotPath = put(join(boxFolder(claude), "tmp", "pictures", "toolu1-1.png"));
  const shot = [said("a3", "I'll capture the viewport."),
    tool("t3", "mcp__Roblox_Studio__screen_capture", { isMCP: true, title: "Roblox Studio · screen_capture", pictures: [shotPath], result: "Captured the viewport." }),
    said("a4", "Here is the viewport.")];
  const shown = things(shot, claude, null);
  check("a picture inside an MCP tool's result is shown under the reply",
        shown.length === 1 && PreviewTarget.isPicture(shown[0]) && shown[0].path === shotPath);

  const codexProject = join(root, "preview-codex-project");
  put(join(codexProject, "index.html"));
  const codexMade = things([tool("c1", "Write", { path: join(codexProject, "index.html") }),
    said("c2", "Built the page as `index.html`. It is served at http://127.0.0.1:8080/ too.")], codex, codexProject);
  check("a Codex box shows the page it wrote and the local address it serves",
        same(names(codexMade), ["index.html", "127.0.0.1:8080"]) && PreviewTarget.isWeb(codexMade[0]) && PreviewTarget.isPage(codexMade[1]),
        JSON.stringify(codexMade));

  // What a reply can and cannot bring up.
  const mine = put(join(boxFolder(claude), "chat", "mine.png"));
  const theirs = put(join(boxFolder(codex), "chat", "theirs.png"));
  const source = put(join(project, "main.swift"));
  const spaced = put(join(project, "my report.pdf"));
  const reply = `See \`${mine}\` and \`${theirs}\`, plus [the report](<${spaced}>), [line 3](preview.html:3) `
    + "and [the docs](https://example.com/a.png). Missing: `nowhere.png`.";
  const turn = [tool("t1", "Write", { path: source }), tool("t2", "Write", { path: join(project, "chart.png"), isError: true }), said("a1", reply)];
  const picked = things(turn, claude, project);
  check("a reply can bring up this box's files, by link, code or path, with or without spaces",
        same(names(picked.filter(thing => !PreviewTarget.isRemote(thing))), ["mine.png", "my report.pdf", "preview.html"]), JSON.stringify(picked));
  check("a picture on the web is only ever offered as a web picture, never opened as a page or file",
        same(picked.filter(PreviewTarget.isRemote), [{ type: "remote", url: "https://example.com/a.png", known: false }])
        && !picked.some(PreviewTarget.isPage));
  check("but never a file inside another box, a file that isn't there, or plain source code",
        !picked.some(thing => PreviewTarget.url(thing).includes(codex.id))
        && !names(picked).includes("nowhere.png") && !names(picked).includes("main.swift"));
  check("a write that failed is not offered as a preview", !names(picked).includes("chart.png"));
  const other = things(turn, codex, null);
  check("the same reply in the other box shows that box's file and not this one's",
        names(other).includes("theirs.png") && !names(other).includes("mine.png"));
  check("every file a turn might show is asked about at once, and nothing else is",
        same(Built.candidates(turn, { box: claude, folder: project, places: Paths.places(claude, root, home) }).map(path => path.slice(path.lastIndexOf(sep) + 1)),
             ["mine.png", "my report.pdf", "preview.html", "nowhere.png"]));
  const many = Array.from({ length: 12 }, (_, index) => put(join(project, `p${index}.png`)));
  check("no more than eight things are shown for one turn",
        things([said("m", many.map(path => "`" + path + "`").join(" "))], claude, project).length === 8);
  check("a picture already in the conversation is not shown a second time",
        things([{ id: "p", kind: "picture", picture: { path: many[0], caption: "", running: false, problem: null } },
                said("m", "`" + many[0] + "` `" + many[1] + "`")], claude, project).length === 1);
}

export function previewChecks() {
  builtChecks("paths as on a Mac", "/Users/me/Library/Application Support/GBox", "/Users/me", "/");
  builtChecks("paths as on Windows", "C:\\Users\\me\\AppData\\Roaming\\GBox", "C:\\Users\\me", "\\");

  group("Previews: what counts as what");
  check("only addresses on this computer count as pages to preview",
        same(Built.localPages("Try http://localhost:3000/app, http://127.0.0.1:8000. Not https://example.com or http://localhost.evil.com/x or http://localhost@evil.com/y"),
             ["http://localhost:3000/app", "http://127.0.0.1:8000"]));
  const file = PreviewTarget.file;
  check("pictures, pages and documents are told apart",
        PreviewTarget.isWeb(file("/a/b.svg")) && !PreviewTarget.isPicture(file("/a/b.svg")) && PreviewTarget.isPicture(file("/a/b.JPG"))
        && !PreviewTarget.isWeb(file("/a/b.pdf")) && Built.showable("/a/b.pdf") && !Built.showable("/a/b.swift")
        && PreviewTarget.isPicture(file("C:\\a\\b.PNG")) && Built.showable("C:\\a\\b.html"));
  check("a plain path in a reply is found, on either kind of computer, and a drive letter is not read twice",
        same(Built.mentions("Saved /Users/me/out/a.png and C:\\Users\\me\\out\\b.png, also C:/Users/me/c.pdf and ~/d.html."),
             ["/Users/me/out/a.png", "C:\\Users\\me\\out\\b.png", "C:/Users/me/c.pdf", "~/d.html"]), JSON.stringify(Built.mentions("Saved /Users/me/out/a.png and C:\\Users\\me\\out\\b.png, also C:/Users/me/c.pdf and ~/d.html.")));
  check("a target says what it is called and what stands for it",
        PreviewTarget.name(PreviewTarget.page("http://localhost:5173")) === "localhost:5173"
        && PreviewTarget.name(PreviewTarget.page("http://localhost:3000/app")) === "localhost:3000/app"
        && PreviewTarget.name(PreviewTarget.remote("https://img.example.com/a.png", false)) === "img.example.com"
        && PreviewTarget.symbol(PreviewTarget.page("http://localhost:1")) === "globe" && PreviewTarget.symbol(file("/a/b.html")) === "safari"
        && PreviewTarget.symbol(file("/a/b.svg")) === "photo" && PreviewTarget.symbol(file("/a/b.pdf")) === "doc"
        && PreviewTarget.kind(file("/a/b.html")) === "HTML text" && PreviewTarget.kind(PreviewTarget.remote("https://x.example.com/a.png", true)) === "Picture on the web");
  check("paths are tidied the same way on both kinds of computer",
        Paths.standardize("/a/b/../c/./d.png") === "/a/c/d.png" && Paths.standardize("C:\\a\\b\\..\\c\\d.png") === "C:\\a\\c\\d.png"
        && Paths.fromFileURL("file:///C:/Users/me/my%20page.html") === "C:\\Users\\me\\my page.html"
        && Paths.fromFileURL("file:///Users/me/a.png") === "/Users/me/a.png"
        && Paths.isInside("c:\\users\\ME\\Boxes\\x\\a.png", "C:\\Users\\me\\Boxes\\"));

  group("Pictures a reply links to on the web");
  const reply = "Here: ![the mark](https://img.example.com/a/mark.png) and [Open the logo (SVG)](https://cdn.example.com/logo?id=7),\n"
    + "plus [the docs](https://example.com/docs) and https://files.example.com/x/photo.JPG. Also [again](https://img.example.com/a/mark.png).";
  check("a reply's pictures are found: embedded ones, links that call themselves pictures, and picture files",
        same(WebPictures.links(reply), ["https://img.example.com/a/mark.png", "https://cdn.example.com/logo?id=7", "https://files.example.com/x/photo.JPG"]),
        JSON.stringify(WebPictures.links(reply)));
  const risky = "[a logo](http://plain.example.com/a.png) [image](https://localhost/a.png) [image](https://127.0.0.1/a.png)\n"
    + "[image](https://user:pw@host.example.com/a.png) [image](https://printer.local/a.png) [image](https://intranet/a.png)\n"
    + "[picture](file:///etc/hosts) [image](https://[::1]/a.png)";
  check("only a public https address is ever fetched: not this computer, the local network, or one carrying a sign-in",
        WebPictures.links(risky).length === 0, JSON.stringify(WebPictures.links(risky)));
  check("an address on this computer is refused before the core is ever asked",
        !WebPictures.allowed("https://localhost/a.png") && !WebPictures.allowed("https://10.0.0.7/a.png") && !WebPictures.allowed("https://nas.lan/a.png")
        && !WebPictures.allowed("https://a.example.com/" + "x".repeat(2000)) && !WebPictures.allowed("https://exa mple.com/a.png")
        && !WebPictures.allowed("ftp://files.example.com/a.png") && WebPictures.allowed("https://static.example.com/logos/BUF.svg"));

  const found = "https://static.www.nfl.com/league/api/clubs/logos/BUF.svg";
  const logo = [tool("w1", "WebSearch", { result: "Web search results:\n- Buffalo Bills logo: " + found }),
    said("w2", "Buffalo Bills logo, a blue charging buffalo with a red stripe\n\n[Open the Buffalo Bills logo from the NFL (SVG)](" + found + ")\n\n"
      + "There is also [a photo of the stadium](https://pictures.example.com/made-up/stadium.jpg).")];
  const box = { id: "33333333-CCCC-4000-8000-000000000003" };
  const where = Paths.places(box, "/Users/me/Library/Application Support/GBox", "/Users/me");
  const remote = Built.work(logo, { box, folder: null, asked: "find the bills logo", places: where, exists: () => false }).filter(PreviewTarget.isRemote);
  check("a picture the web search brought back loads by itself; one the reply came up with on its own waits to be asked",
        same(remote.map(thing => thing.url), [found, "https://pictures.example.com/made-up/stadium.jpg"]) && same(remote.map(thing => thing.known), [true, false]));
  const typed = Built.work(logo, { box, folder: null, asked: "what is https://pictures.example.com/made-up/stadium.jpg", places: where, exists: () => false });
  check("an address you typed yourself counts as known",
        typed.some(thing => same(thing, { type: "remote", url: "https://pictures.example.com/made-up/stadium.jpg", known: true })));
  check("each problem with a web picture has its own words",
        WebPictures.Problem.notAPicture === "That link isn't a picture." && WebPictures.Problem.tooBig === "That picture is too big to show here."
        && WebPictures.Problem.notAllowed === "That address can't be loaded from here." && WebPictures.Problem.unreachable === "Couldn't load the picture.");

  group("Pictures inside a tool's result, and the grid they sit in");
  const blocks = [{ type: "text", text: "Captured." }, { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
    { type: "image", mimeType: "image/jpeg", data: "/9j/4AAQ" }, { type: "image", source: { media_type: "image/webp" } }];
  check("each picture block gets a file name from the call's id, its place and its kind",
        same(resultPictures(blocks, "toolu_01/AB").map(one => [one.name, one.data !== null]),
             [["toolu_01AB-1.png", true], ["toolu_01AB-2.jpg", true], ["toolu_01AB-3.webp", false]]));
  check("a result that is plain text holds no pictures", resultPictures("done", "x").length === 0 && resultPictures(null, "x").length === 0);
  check("tiles fill the row in equal columns, never wider than the most",
        same(tileColumns(780, 2, { least: 190, most: 330, gap: 10 }).map(n => Math.round(n * 100) / 100), [3, 253.33])
        && same(tileColumns(780, 3, { least: 220, most: 320, gap: 8 }).map(n => Math.round(n * 100) / 100), [3, 254.67])
        && same(tileColumns(150, 2, { least: 190, most: 330, gap: 10 }), [1, 150]) && same(tileColumns(Infinity, 2, { least: 190, most: 330, gap: 10 }), [2, 330]));
  check("an address is read strictly", parseAddress("http://localhost:5173/a?b#c").port === 5173 && parseAddress("https://a b/") === null
        && parseAddress("https://example.com:x/") === null && parseAddress("notanaddress") === null);
}
