// Secrets.swift: a box's secrets (API keys and the like that its own tools need), and the panel that lists them.
//
// The file itself is the core's (`secrets.env` in the box's own folder, readable by this account alone). The
// interface never holds a saved value: the core sends each name with its value already masked, and takes new
// ones. The checks here are the Swift's own, so a mistake is named before anything is sent; the core checks again.
import { html, hexCSS, useEffect, useState } from "../lib.js";
import { call } from "../bridge.js";
import { Icon, PrimaryButton, TextLink, Hairline } from "../components.js";
import { words } from "./words.js";

export const Secrets = {
  /** Names GBox sets itself for every box. A secret can't replace them: they are what keeps the box a box. */
  reserved: new Set(["CLAUDE_CONFIG_DIR", "CODEX_HOME", "TMPDIR", "TEMP", "TMP", "CLAUDE_CODE_TMPDIR", "GBOX_BOX",
                     "PATH", "HOME", "USERPROFILE", "CLAUDECODE", "CLAUDE_SECURESTORAGE_CONFIG_DIR"]),
  most: 200,
  longestValue: 16 * 1024,

  /** Why a name can't be used, or null when it can. */
  nameProblem(name) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || [...name].length > 128) {
      return "A name is letters, digits and underscores, and doesn't start with a digit.";
    }
    const upper = name.toUpperCase();
    if (Secrets.reserved.has(upper) || upper.startsWith("GBOX_")) return `${name} is set by GBox for every box and can't be replaced.`;
    return null;
  },

  valueProblem(value) {
    if (/[\n\r\u000B\u000C\u0085\u2028\u2029\0]/.test(value)) return "A value is a single line.";
    if (new TextEncoder().encode(value).length > Secrets.longestValue) return "That value is too long.";
    return null;
  },

  /**
   * Reads `.env` text: `NAME=value`, optional `export `, optional quotes round the value, `#` comments.
   * Returns what it could use and how many lines it had to leave out.
   */
  parse(text) {
    let found = [], skipped = 0;
    for (const raw of String(text).split(/[\n\r\u000B\u000C\u0085\u2028\u2029]+/)) {
      let line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith("export ")) line = line.slice(7).trim();
      const equals = line.indexOf("=");
      if (equals < 0) { skipped += 1; continue; }
      const name = line.slice(0, equals).trim();
      let value = line.slice(equals + 1).trim();
      const quoted = value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")));
      if (quoted) {
        value = value.slice(1, -1);
      } else {
        // An unquoted value ends where a trailing comment begins.
        const comment = value.indexOf(" #");
        if (comment >= 0) value = value.slice(0, comment).trim();
      }
      if (Secrets.nameProblem(name) != null || Secrets.valueProblem(value) != null) { skipped += 1; continue; }
      found = found.filter(entry => entry.name !== name);
      found.push({ name, value });
    }
    return { found, skipped };
  },

  /** A value as it is shown in a list: enough to recognise, never enough to use. */
  masked(value) {
    const letters = [...String(value)];
    // A short value shows nothing of itself, not even its length.
    return letters.length < 12 ? "•".repeat(8) : "•".repeat(8) + letters.slice(-4).join("");
  },

  /** Secrets.load(box), as the interface may see it: [{ name, masked }] in the order they were added. */
  async load(box) {
    try { return (await call("secrets.list", { id: box.id })) || []; } catch { return []; }
  },
};

/** The list of a box's secrets, with a way to add one, paste a .env, and remove. */
export function SecretsPanel({ box, onChange = () => {} }) {
  const [entries, setEntries] = useState([]);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [problem, setProblem] = useState(null);
  const [note, setNote] = useState(null);
  const tint = hexCSS(box.colorHex);

  useEffect(() => { let current = true; Secrets.load(box).then(list => { if (current) setEntries(list); }); return () => { current = false; }; }, [box.id]);

  /** Asks the core for a change, then shows the list as it now is. Returns what went wrong, or null. */
  const store = async (callName, args) => {
    let wrong = null;
    try {
      const answer = await call(callName, { id: box.id, ...args });
      wrong = answer?.problem ?? null;
    } catch (error) {
      wrong = String(error?.message || error);
    }
    setProblem(wrong);
    setEntries(await Secrets.load(box));
    onChange();
    return wrong;
  };

  const add = async () => {
    const clean = name.trim();
    if (!clean || !value) return;
    const wrong = Secrets.nameProblem(clean) ?? Secrets.valueProblem(value);
    if (wrong) { setProblem(wrong); return; }
    if ((await store("secrets.add", { entries: [{ name: clean, value }] })) == null) { setName(""); setValue(""); setNote(`${clean} added.`); }
  };

  const addPasted = async () => {
    const read = Secrets.parse(pasted);
    if (!read.found.length) { setProblem("No NAME=value lines found."); return; }
    if ((await store("secrets.add", { entries: read.found })) == null) {
      setPasted("");
      setNote(`${read.found.length} added` + (read.skipped > 0 ? `, ${read.skipped} line${read.skipped === 1 ? "" : "s"} left out.` : "."));
    }
  };

  const submit = event => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); add(); } };
  const cannotAdd = pasting ? pasted.trim() === "" : (name.trim() === "" || value === "");

  return html`<div class="secrets-panel" style=${{ "--tint": tint }}>
    <div class="secrets-title">Secrets in ${box.name}</div>
    <div class="secrets-about">API keys and the like, handed to this box's Chat, Code, desktop app and ${box.command}. Other boxes can't see them.</div>
    ${entries.length ? null : html`<div class="secrets-none">None yet.</div>`}
    <div class="secrets-list no-scrollbar">
      ${entries.map(entry => html`<div class="secrets-row" key=${entry.name}>
        <${Icon} name="key.fill" size=${12} style=${{ color: tint }} />
        <span class="secrets-name mono" data-help=${entry.name}>${entry.name}</span>
        <span class="secrets-value mono">${entry.masked}</span>
        <span class="secrets-space" />
        <${TextLink} color="var(--faint)" onClick=${() => store("secrets.remove", { name: entry.name })}>Remove<//>
      </div>`)}
    </div>
    <div class="secrets-rule"><${Hairline} /></div>
    <div class="secrets-head">
      <span class="secrets-label">${pasting ? "PASTE A .ENV" : "ADD ONE"}</span>
      <span class="secrets-space" />
      <${TextLink} onClick=${() => { setPasting(!pasting); setProblem(null); setNote(null); }}>${pasting ? "Add one instead" : "Paste a .env instead"}<//>
    </div>
    ${pasting ? html`
      <textarea class="secrets-paste surface edge mono" spellcheck=${false} autocomplete="off" aria-label="Paste a .env" value=${pasted}
        onInput=${event => setPasted(event.target.value)} />` : html`
      <input class="secrets-field surface edge mono" type="text" placeholder="Name, e.g. ROBLOX_OPEN_CLOUD_KEY" spellcheck=${false} autocomplete="off"
        autocorrect="off" autocapitalize="off" aria-label="Name" value=${name} onInput=${event => setName(event.target.value)} />
      <input class="secrets-field value surface edge" type="text" placeholder="Value" spellcheck=${false} autocomplete="off"
        autocorrect="off" autocapitalize="off" aria-label="Value" value=${value} onInput=${event => setValue(event.target.value)} onKeyDown=${submit} />`}
    <div class="secrets-foot">
      ${problem ? html`<span class="secrets-problem">${problem}</span>` : note ? html`<span class="secrets-note">${note}</span>` : null}
      <span class="secrets-space" />
      <${PrimaryButton} hex=${box.colorHex} compact disabled=${cannotAdd} onClick=${() => (pasting ? addPasted() : add())}>${pasting ? "Add all" : "Add"}<//>
    </div>
    <div class="secrets-kept">New conversations and newly opened apps pick up a change. Kept in this box's folder, which only your ${words.account} can read.</div>
  </div>`;
}
