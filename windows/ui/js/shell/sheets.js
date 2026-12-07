// Sheets.swift: PIN entry, the unlock sheet, the box editor and the first sign-in guard.
import { html, cls, hexCSS, rgba, shade, inkOn, legible, useState, useEffect, useLayoutEffect, useRef } from "../lib.js";
import { call } from "../bridge.js";
import { store } from "../store.js";
import { Icon, BoxAvatar, SuiteMark, PrimaryButton, OutlineButton, TextLink, Hairline, palette, glyphs, suiteInfo } from "../components.js";
import { words, shellWords } from "./words.js";
import { PIN, cleanLetters, firstCharacters } from "./format.js";
import { Sheet, Toggle } from "./ui.js";

// MARK: PIN entry

/**
 * PINField(pin:placeholder:tint:autofocus:onSubmit:). `tint` is a hex ("4C8DFF").
 * The digits are shown as dots; nothing but ASCII digits gets in, twelve at most.
 */
export function PINField({ pin, onPin, placeholder = "PIN", tint = "4C8DFF", autofocus = true, onSubmit, width, fieldRef }) {
  const own = useRef(null);
  const input = fieldRef || own;
  useEffect(() => {
    if (!autofocus) return undefined;
    const timer = setTimeout(() => input.current?.focus({ preventScroll: true }), 0);
    return () => clearTimeout(timer);
  }, []);
  const typed = event => {
    const digits = event.target.value.replace(/[^0-9]/g, "").slice(0, 12);
    if (digits !== event.target.value) event.target.value = digits;
    onPin(digits);
  };
  const keyDown = event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault(); event.stopPropagation();
    if (onSubmit) onSubmit();
  };
  return html`<input ref=${input} class="pin-field" type="text" inputmode="numeric" autocomplete="off" autocorrect="off" autocapitalize="off"
    spellcheck=${false} aria-label=${placeholder} placeholder=${placeholder} value=${pin} maxlength="12"
    style=${{ "--tint": hexCSS(tint), "--tint-glow": rgba(tint, 0.28), "--tint-edge": rgba(tint, 0.8), ...(width ? { width: width + "px" } : {}) }}
    onInput=${typed} onKeyDown=${keyDown} />`;
}

/** The line under a PIN field: a wrong-PIN note, or the cool-down after too many tries. */
export function PINStatus({ wrong, wrongText }) {
  const until = store.state.lockoutUntil;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!until || until <= Date.now()) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  if (until && until > now) {
    return html`<div class="pin-status warn">Too many tries. Try again in ${Math.max(1, Math.ceil((until - now) / 1000))} s</div>`;
  }
  if (wrong) return html`<div class="pin-status wrong">${wrongText}</div>`;
  return html`<div class="pin-status" />`;
}

/** Shake: seven points left and right, twice, in 0.35 s, each time `attempts` goes up. */
export function useShake(attempts) {
  const node = useRef(null);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) { first.current = false; return; }
    const element = node.current;
    if (!element || !element.animate) return;
    const frames = [];
    for (let step = 0; step <= 28; step++) {
      const t = step / 28;
      frames.push({ transform: `translateX(${(7 * Math.sin(t * Math.PI * 4)).toFixed(2)}px)`, offset: t });
    }
    element.animate(frames, { duration: 350, easing: "linear" });
  }, [attempts]);
  return node;
}

/** "Use Touch ID", with the system's fingerprint glyph. On Windows: "Use Windows Hello". */
export function TouchIDButton({ tint, action }) {
  return html`<${TextLink} color=${tint} class="touch-id" onClick=${action}>
    <${Icon} name=${words.biometricIcon} size=${17} /><span>Use ${words.biometric}</span>
  <//>`;
}

// MARK: Unlock by PIN

/** Unlocks whichever box a PIN belongs to. This is the only way to a hidden box. */
export function UnlockSheet({ leaving }) {
  const [pin, setPin] = useState("");
  const [wrong, setWrong] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [noTouchMatch, setNoTouchMatch] = useState(false);
  const shake = useShake(attempts);
  const dismiss = () => store.set({ showUnlock: false });
  const onPin = value => { setPin(value); setWrong(false); setNoTouchMatch(false); };
  const submit = async () => {
    if (pin.length < 4) return;
    if (await store.do("unlockAny", { pin })) {
      dismiss();
    } else {
      setPin("");
      setWrong(true);
      setAttempts(count => count + 1);
    }
  };
  const touch = async () => {
    const outcome = await store.do("unlockAnyWithTouchID");
    if (outcome === "unlocked") dismiss();
    else if (outcome === "nothing") setNoTouchMatch(true);
  };
  const touchID = store.state.touchIDAvailable;
  return html`<${Sheet} width=${340} class="unlock-sheet" label="Unlock a box" leaving=${leaving} onCancel=${dismiss}>
    <div class="sheet-glyph surface edge" style=${{ "--fill": 0.06 }}><${Icon} name="lock.fill" size=${21} /></div>
    <div class="sheet-title centered">Unlock a box</div>
    <div class="unlock-note">${touchID ? `Enter a box's PIN, or use ${words.biometric}.` : "Enter a box's PIN to unlock it."}</div>
    <div ref=${shake} class="unlock-field"><${PINField} pin=${pin} onPin=${onPin} onSubmit=${submit} width=${200} /></div>
    <div class="unlock-status"><${PINStatus} wrong=${wrong || noTouchMatch}
      wrongText=${noTouchMatch ? `No locked box opens with ${words.biometric}` : "No locked box uses that PIN"} /></div>
    <div class="unlock-buttons">
      <${OutlineButton} onClick=${dismiss}>Cancel<//>
      <${PrimaryButton} hex="35E0A1" disabled=${pin.length < 4} onClick=${submit}>Unlock<//>
    </div>
    ${touchID ? html`<div class="unlock-touch"><${TouchIDButton} tint="var(--mint)" action=${touch} /></div>` : null}
  <//>`;
}

// MARK: Create / edit

/** BoxEditorSheet(mode:). `mode` is {mode:"new"} or {mode:"edit", box}. */
export function BoxEditorSheet({ mode, leaving }) {
  const editing = mode.mode === "edit" ? mode.box : null;
  const hadPIN = editing ? editing.hasPIN : false;
  const editingSymbol = editing && editing.glyph && editing.glyph.startsWith("sf:") ? editing.glyph.slice(3) || null : null;

  const [name, setName] = useState(editing ? editing.name : "");
  const [suite, setSuite] = useState("claude");
  const [colorHex, setColorHex] = useState(() => {
    if (editing) return editing.colorHex;
    // Start on a color no other box uses, so boxes are easy to tell apart.
    const used = new Set(store.visibleBoxes.map(box => box.colorHex));
    return (palette.find(swatch => !used.has(swatch.hex)) || palette[0]).hex;
  });
  const [symbol, setSymbol] = useState(editingSymbol);
  const [letters, setLetters] = useState(editing && !editingSymbol && editing.glyph ? cleanLetters(editing.glyph) : "");
  const [requirePIN, setRequirePIN] = useState(hadPIN);
  const [pin, setPin] = useState("");
  const [hideWhenLocked, setHideWhenLocked] = useState(editing ? editing.isHidden : false);
  const [useTouchID, setUseTouchID] = useState(editing ? editing.usesTouchID : false);
  const [previewCommand, setPreviewCommand] = useState(editing ? editing.command : "");
  const [formRoom, setFormRoom] = useState(() => Math.max(260, window.innerHeight - 250));
  const nameField = useRef(null);

  const cleanName = name.trim();
  const glyph = symbol ? "sf:" + symbol : (cleanLetters(letters) || null);
  const preview = { name: cleanName || "?", colorHex, glyph };
  const initial = firstCharacters(preview.name.trim(), 1).toUpperCase();
  const customColour = !palette.some(swatch => swatch.hex === colorHex);
  const pinOK = !requirePIN || (hadPIN && pin === "") || PIN.isValid(pin);
  const canSave = cleanName !== "" && pinOK;
  const tint = hexCSS(colorHex);

  useEffect(() => {
    const timer = setTimeout(() => { nameField.current?.focus({ preventScroll: true }); if (editing) nameField.current?.select(); }, 0);
    // Room for the form in this window; past it the form scrolls.
    const resized = () => setFormRoom(Math.max(260, window.innerHeight - 250));
    window.addEventListener("resize", resized);
    return () => { clearTimeout(timer); window.removeEventListener("resize", resized); };
  }, []);

  // The command this name would get. Only the core knows every name that is taken (a hidden box's included).
  useEffect(() => {
    if (!cleanName) return undefined;
    let current = true;
    call("store.previewCommand", { name: cleanName, id: editing ? editing.id : null })
      .then(command => { if (current && command) setPreviewCommand(command); })
      .catch(() => {});
    return () => { current = false; };
  }, [cleanName]);

  const dismiss = () => store.set({ editor: null });
  const commit = () => {
    if (!canSave) return;
    if (editing) {
      const change = requirePIN ? (pin === "" ? { keep: true } : { set: pin }) : (hadPIN ? { remove: true } : { keep: true });
      store.do("update", { id: editing.id, name: cleanName, colorHex, pin: change,
                           hidden: requirePIN && hideWhenLocked, touchID: requirePIN && useTouchID, glyph });
    } else {
      store.do("addBox", { name: cleanName, colorHex, suite, pin: requirePIN ? pin : null,
                           hidden: requirePIN && hideWhenLocked, touchID: requirePIN && useTouchID, glyph });
    }
    dismiss();
  };
  const submitOnReturn = event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault(); event.stopPropagation();
    commit();
  };

  const swatch = ({ hex, name: title }) => {
    const chosen = colorHex === hex;
    return html`<button type="button" key=${hex} class=${cls("swatch-cell", { chosen })} data-help=${title} aria-label=${title} aria-pressed=${chosen ? "true" : "false"}
        onClick=${() => setColorHex(hex)}>
      <span class="swatch" style=${{ background: `linear-gradient(to bottom, ${shade(hex, 0.18)}, ${hexCSS(hex)} 50%, ${shade(hex, -0.2)})`, "--glow": rgba(hex, 0.6) }} />
    </button>`;
  };

  /** Any colour at all, from the system's colour picker (ColourPanel on the Mac). One that is too dark is lifted. */
  const customSwatch = html`<label class=${cls("swatch-cell custom", { chosen: customColour })} data-help="Pick any colour" aria-label="Custom colour">
    <span class="swatch">
      <span class="swatch-core" style=${{ background: customColour ? tint : "#1C1C1F" }}>
        ${customColour ? null : html`<${Icon} name="plus" size=${9} />`}
      </span>
    </span>
    <input type="color" tabindex="-1" value=${"#" + colorHex.toLowerCase()} onInput=${event => setColorHex(legible(event.target.value))} />
  </label>`;

  /** Your own one or two characters for the tile; empty means the name's first letter. */
  const lettersCell = html`<div class="glyph-slot">
    <input class=${cls("letters-cell", { chosen: symbol === null })} type="text" value=${letters} placeholder=${initial} spellcheck=${false}
      autocomplete="off" aria-label="Tile letters" data-help="Type one or two letters, or an emoji. Empty uses the name's first letter."
      style=${{ "--tint-edge": rgba(colorHex, 0.85) }}
      onInput=${event => {
        const typed = event.target.value, clean = firstCharacters(typed, 2);
        if (clean !== typed) event.target.value = clean;
        setLetters(clean);
        if (typed !== "") setSymbol(null);
      }}
      onFocus=${() => setSymbol(null)} onKeyDown=${submitOnReturn} />
  </div>`;

  const glyphCell = ({ symbol: option, name: title }) => {
    const chosen = symbol === option;
    return html`<div class="glyph-slot" key=${option}>
      <button type="button" class=${cls("glyph-cell", { chosen })} data-help=${title} aria-label=${title + " icon"} aria-pressed=${chosen ? "true" : "false"}
          style=${chosen ? { background: tint, color: inkOn(colorHex) } : null}
          onClick=${() => setSymbol(chosen ? null : option)}>
        <${Icon} name=${option} size=${15} />
      </button>
    </div>`;
  };

  /** One of the two AI suites a new box can run. */
  const suiteCard = option => {
    const chosen = suite === option, info = suiteInfo[option];
    return html`<button type="button" class=${cls("suite-card", { chosen })} aria-label=${info.name + " box"} aria-pressed=${chosen ? "true" : "false"}
        style=${{ "--tint-edge": rgba(colorHex, 0.7), "--tint-glow": rgba(colorHex, 0.16) }} onClick=${() => setSuite(option)}>
      <span class="suite-card-head">
        <${SuiteMark} suite=${option} size=${24} dimmed=${!chosen} />
        <span class="suite-card-name">${info.name}</span>
        <span class="suite-card-check" style=${{ color: chosen ? tint : null }}><${Icon} name=${chosen ? "checkmark.circle.fill" : "circle"} size=${16} /></span>
      </span>
      <span class="suite-card-pitch">${info.pitch}</span>
    </button>`;
  };

  const optionText = (title, detail) => html`<div class="option-text">
    <div class="option-title">${title}</div>
    <div class="option-detail">${detail}</div>
  </div>`;

  return html`<${Sheet} width=${440} class="editor-sheet" label=${editing ? "Edit box" : "New box"} leaving=${leaving} onCancel=${dismiss} onDefault=${commit}>
    <div class="sheet-head">
      <${BoxAvatar} box=${preview} size=${46} />
      <div class="sheet-head-text">
        <div class="sheet-title">${editing ? "Edit box" : "New box"}</div>
        <div class="sheet-subtitle">${editing ? "Renaming keeps the box's sign-in and data." : `A separate ${suiteInfo[suite].name} with its own sign-in and data.`}</div>
      </div>
    </div>

    <div class="editor-form" style=${{ maxHeight: formRoom + "px" }}>
      ${editing ? null : html`
        <div class="eyebrow field-label">Runs</div>
        <div class="suite-cards">${suiteCard("claude")}${suiteCard("codex")}</div>`}

      <div class="eyebrow field-label">Name</div>
      <input ref=${nameField} class="name-field" type="text" placeholder="Work, Personal, Client…" value=${name} spellcheck=${false} autocomplete="off"
        aria-label="Name" style=${{ "--tint-edge": rgba(colorHex, 0.8), "--tint-glow": rgba(colorHex, 0.28) }}
        onInput=${event => setName(event.target.value)} onKeyDown=${submitOnReturn} />
      <div class="command-line">${cleanName === "" ? " " : html`<span class="command-label">Terminal command: </span><span class="command-name mono">${previewCommand}</span>`}</div>

      <div class="eyebrow field-label">Color</div>
      <div class="swatch-grid">${palette.map(swatch)}${customSwatch}</div>

      <div class="eyebrow field-label">Icon</div>
      <div class="glyph-grid">${lettersCell}${glyphs.map(glyphCell)}</div>

      <div class="eyebrow field-label">Privacy</div>
      <div class="privacy surface edge">
        <${Toggle} isOn=${requirePIN} onChange=${setRequirePIN} tint=${tint} label="Require a PIN">
          ${optionText("Require a PIN", "Asked for whenever you open or switch to this box.")}
        <//>
        ${requirePIN ? html`<div class="reveal"><div class="reveal-inner">
          <div class="privacy-pin">
            <${PINField} pin=${pin} onPin=${setPin} placeholder=${hadPIN ? "New PIN (optional)" : "4 to 12 digits"} tint=${colorHex}
              autofocus=${false} onSubmit=${commit} width=${210} />
          </div>
          ${store.state.touchIDAvailable || useTouchID ? html`
            <div class="privacy-rule"><${Hairline} /></div>
            <${Toggle} isOn=${useTouchID} onChange=${setUseTouchID} tint=${tint} label=${"Unlock with " + words.biometric}>
              ${optionText("Unlock with " + words.biometric, shellWords.biometricDetail)}
            <//>` : null}
          <div class="privacy-rule"><${Hairline} /></div>
          <${Toggle} isOn=${hideWhenLocked} onChange=${setHideWhenLocked} tint=${tint} label="Hide this box when locked">
            ${optionText("Hide this box when locked", `It vanishes from GBox, ${shellWords.menuBar} and ${words.terminal} until it's unlocked under “Unlock a box”.`)}
          <//>
        </div></div>` : null}
      </div>
    </div>

    <div class="sheet-foot">
      <span class="grow" />
      <${OutlineButton} onClick=${dismiss}>Cancel<//>
      <${PrimaryButton} hex=${colorHex} disabled=${!canSave} onClick=${commit}>${editing ? "Save" : "Create box"}<//>
    </div>
  <//>`;
}

// MARK: First sign-in guard

/**
 * Shown before a box's first sign-in when another Claude is running, so the
 * sign-in link from the browser can only land in the box being signed in.
 */
export function SignInGuardSheet({ box, leaving }) {
  const [others, setOthers] = useState([]);
  const state = store.state;
  useEffect(() => {
    let current = true;
    call("store.othersRunning", { id: box.id }).then(names => { if (current) setOthers(names || []); }).catch(() => {});
    return () => { current = false; };
  }, [box.id, state.running, state.foreign]);
  const dismiss = () => store.set({ signInGuard: null });
  const closeOthersAndOpen = () => { dismiss(); store.do("closeOthersAndOpen", { id: box.id }); };
  return html`<${Sheet} width=${470} class="guard-sheet" label=${`Sign in to ${box.name} on its own`} leaving=${leaving} onCancel=${dismiss} onDefault=${closeOthersAndOpen}>
    <div class="sheet-head guard-head">
      <${BoxAvatar} box=${box} size=${46} />
      <div class="sheet-head-text">
        <div class="sheet-title">Sign in to ${box.name} on its own</div>
        <div class="sheet-subtitle">The safest way to keep accounts apart.</div>
      </div>
    </div>
    <div class="guard-why">Claude finishes sign-in by sending a link from your browser back to the app. With more than one Claude open, ${shellWords.system} may hand that link to the wrong one. Closing the others first makes sure this account lands in ${box.name} and nowhere else.</div>
    <div class="guard-open">
      <div class="guard-open-label">OPEN RIGHT NOW</div>
      ${others.map((name, index) => html`<div class="guard-open-row" key=${index}><span class="dot ok" /><span>${name}</span></div>`)}
    </div>
    <div class="guard-after">Reopen them as soon as you're signed in. This only matters for a box's first sign-in.</div>
    <div class="sheet-foot">
      <${TextLink} onClick=${() => { dismiss(); store.do("launch", { id: box.id }); }}>Open anyway<//>
      <span class="grow" />
      <${OutlineButton} onClick=${dismiss}>Cancel<//>
      <${PrimaryButton} hex=${box.colorHex} onClick=${closeOthersAndOpen}>Close others & open<//>
    </div>
  <//>`;
}
