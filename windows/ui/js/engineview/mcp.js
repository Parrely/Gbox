// MCPPanel (EngineView.swift, "MCP"): the MCP servers this box's Chat and Code can use, with one-click setup
// for ones found on this computer. Shown in a popover from the message box's MCP chip and from the Overview.
import { html, useEffect, useRef, useState, useObservable } from "../lib.js";
import { Icon, Hairline, Spinner, PrimaryButton, OutlineButton, TextLink } from "../components.js";
import { words } from "../platform.js";
import { call } from "../bridge.js";
import { hub, KnownMCP } from "../engine/index.js";
import { tintStyle } from "./frame-parts.js";

/** KnownMCP.available, whether the model keeps it as a list or works it out when asked. */
function knownServers() {
  try {
    const value = KnownMCP.available;
    return Promise.resolve(typeof value === "function" ? value.call(KnownMCP) : value).then(list => list || [], () => []);
  } catch {
    return Promise.resolve([]);
  }
}

function color(status) {
  switch (status) {
    case "connected": return "var(--ok)";
    case "failed": return "var(--danger)";
    case "needs-auth": return "var(--warn)";
    default: return "var(--faint)";
  }
}

function label(status) {
  switch (status) {
    case "connected": return "Connected";
    case "failed": return "Couldn't start";
    case "needs-auth": return "Needs sign-in";
    case "pending": return "Starting…";
    case "disabled": return "Off";
    default: return "Saved";
  }
}

export function MCPPanel({ box, session }) {
  useObservable(session);
  const [saved, setSaved] = useState([]);
  const [known, setKnown] = useState([]);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState(null);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  /** The names saved in this box's own engine settings, sorted. */
  const reload = () => {
    call("frame.savedMCP", { box: box.id }).then(names => { if (here.current) setSaved(names || []); }, () => {});
  };
  useEffect(() => {
    reload();
    knownServers().then(list => { if (here.current) setKnown(list); });
  }, [box.id]);

  const rows = (session?.servers || []).map(server => ({ name: server.name, status: server.status }));
  for (const one of saved) if (!rows.some(row => row.name === one)) rows.push({ name: one, status: "saved" });

  const add = (serverName, serverCommand) => {
    setWorking(true);
    setProblem(null);
    Promise.resolve(hub.addMCP(box, serverName, serverCommand)).then(error => error || null, error => String(error?.message || error)).then(error => {
      if (!here.current) return;
      setWorking(false);
      setProblem(error);
      if (error == null) { setName(""); setCommand(""); }
      reload();
    });
  };
  const remove = serverName => {
    setWorking(true);
    Promise.resolve(hub.removeMCP(box, serverName)).catch(() => {}).then(() => {
      if (!here.current) return;
      setWorking(false);
      reload();
    });
  };

  const suggestions = known.filter(suggestion => !rows.some(row => row.name === suggestion.name));
  const typedName = name.trim();
  const typedCommand = KnownMCP.split(command);
  const cannotAdd = working || !typedName || typedCommand.length === 0;

  return html`<div class="ef-mcp" style=${tintStyle(box)}>
    <div class="ef-mcp-title">MCP servers in ${box.name}</div>
    <div class="ef-mcp-note">Used by Chat and Code in this box only. Other boxes can't see them.</div>

    ${rows.length === 0 ? html`<div class="ef-mcp-none">None set up yet.</div>` : null}
    ${rows.map(row => html`<div class="ef-mcp-row" key=${row.name}>
      <span class="ef-mcp-dot" style=${{ background: color(row.status) }} />
      <span class="ef-mcp-name">${row.name.replaceAll("_", " ")}</span>
      <span class="ef-mcp-status">${label(row.status)}</span>
      <span class="ef-grow" />
      ${saved.includes(row.name) ? html`<${TextLink} color="var(--faint)" onClick=${() => remove(row.name)}>Remove<//>` : null}
    </div>`)}

    ${suggestions.length ? html`
      <div class="ef-mcp-line ten"><${Hairline} /></div>
      <div class="ef-mcp-eyebrow">FOUND ON ${words.thisComputer.toUpperCase()}</div>
      ${suggestions.map(suggestion => html`<div class="ef-mcp-found" key=${suggestion.name}>
        <${Icon} name="puzzlepiece.extension.fill" size=${13} class="ef-mcp-found-icon" />
        <span class="ef-mcp-name">${suggestion.label}</span>
        <span class="ef-grow" />
        <${OutlineButton} compact onClick=${() => add(suggestion.name, suggestion.command)}>Add to ${box.name}<//>
      </div>`)}` : null}

    <div class="ef-mcp-line twelve"><${Hairline} /></div>
    <div class="ef-mcp-eyebrow">ADD ANOTHER</div>
    <label class="ef-mcp-field edge first">
      <input type="text" placeholder="Name" aria-label="Name" spellcheck=${false} autocomplete="off"
        value=${name} onInput=${event => setName(event.target.value)} />
    </label>
    <label class="ef-mcp-field edge">
      <input type="text" placeholder="Command that starts it, e.g. npx -y some-mcp" aria-label="Command that starts it" spellcheck=${false} autocomplete="off"
        value=${command} onInput=${event => setCommand(event.target.value)} />
    </label>
    <div class="ef-mcp-foot">
      ${problem ? html`<span class="ef-mcp-problem selectable">${problem}</span>` : null}
      <span class="ef-grow" />
      ${working ? html`<${Spinner} />` : null}
      <${PrimaryButton} hex=${box.colorHex} compact disabled=${cannotAdd} onClick=${() => add(typedName, typedCommand)}>Add<//>
    </div>
  </div>`;
}
