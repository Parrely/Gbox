// The box's web tab: the views at the bottom of ChatEngine.swift (ChatView, ChatNavButtons, IconButtonStyle),
// and the interface's side of ChatController and ChatSessions.
//
// On the Mac, ChatController owns a WKWebView. Here the page itself is a native web view owned by the core
// (js/webview.js): it keeps its data in the box's own folder, decides what may be opened in it, and reports how
// it is doing. This ChatController is the mirror of that report, with the same names the Swift publishes.
import { html, cls, rgba, Observable, useObservable } from "../lib.js";
import { call, on, inApp } from "../bridge.js";
import { store } from "../store.js";
import { WebViewHost } from "../webview.js";
import { Icon, PrimaryButton, suiteInfo } from "../components.js";
import { standIn } from "./standin.js";

export class ChatController extends Observable {
  progress = 0;
  isLoading = false;
  canGoBack = false;
  canGoForward = false;
  /** @type {string|null} */ failure = null;
  /** The page's own background ("rgb(r, g, b)"), so GBox's chrome can blend into it. */
  /** @type {string|null} */ pageColor = null;
  /** When the page has a sidebar, its colour and width, so the strip continues both columns. */
  /** @type {string|null} */ pageSideColor = null;
  pageSplit = 0;
  pageIsLight = false;
  /** The address the page is on, as the core last reported it. */
  /** @type {string|null} */ url = null;

  constructor(boxID, suite = "claude") {
    super();
    this.boxID = boxID;
    this.suite = suite;
  }

  /** The id of the box's web view (js/webview.js). */
  get id() { return "web:" + this.boxID; }
  get home() { return this.suite === "codex" ? "https://chatgpt.com/" : "https://claude.ai/"; }
  get newChat() { return this.suite === "codex" ? "https://chatgpt.com/?model=auto" : "https://claude.ai/new"; }
  /** Where the suite's connector settings live. */
  get connectors() { return this.suite === "codex" ? "https://chatgpt.com/#settings/Connectors" : "https://claude.ai/settings/connectors"; }
  /** ChatState: what is known about this box's sign-in on the site. Kept by the core, which reads the cookies. */
  get state() { return store.state.chatStates[this.boxID] || null; }

  goHome() { this.#load(this.home); }
  startNewChat() { this.#load(this.newChat); }
  open(url) { this.#load(url); }
  reload() {
    this.failure = null;
    this.emit();
    // The core loads home instead when the view has no page yet (ChatController.reload).
    this.#ask("webview.reload");
  }
  goBack() { this.#ask("webview.back"); }
  goForward() { this.#ask("webview.forward"); }

  #load(url) {
    this.failure = null;
    this.emit();
    this.#ask("webview.navigate", { url });
  }
  #ask(name, args = {}) {
    call(name, { id: this.id, ...args }).catch(error => console.warn(name, error));
  }

  /** A `webview.state` report from the core. */
  apply(state) {
    this.url = state.url ?? this.url;
    this.isLoading = !!state.loading;
    this.progress = typeof state.progress === "number" ? state.progress : (state.loading ? Math.max(this.progress, 0.1) : 1);
    this.canGoBack = !!state.canGoBack;
    this.canGoForward = !!state.canGoForward;
    this.failure = state.failure || null;
    this.emit();
  }

  /**
   * ChatController.applyChrome(side:main:split:). The colours along the top edge of the page, sampled by the
   * core (ChromeProbe): three numbers per side and where the two meet.
   */
  applyChrome(side, main, split) {
    if (!Array.isArray(side) || !Array.isArray(main) || side.length !== 3 || main.length !== 3) return;
    const color = c => `rgb(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])})`;
    const luminance = (0.2126 * main[0] + 0.7152 * main[1] + 0.0722 * main[2]) / 255;
    const hasSide = split > 1 && (side[0] !== main[0] || side[1] !== main[1] || side[2] !== main[2]);
    this.pageColor = color(main);
    this.pageSideColor = hasSide ? color(side) : null;
    this.pageSplit = hasSide ? split : 0;
    this.pageIsLight = luminance > 0.6;
    this.emit();
  }
}

/** Keeps one controller per box, so switching boxes keeps each page where it was. */
export class ChatSessions {
  /** @type {Map<string, ChatController>} */
  #controllers = new Map();

  constructor() {
    on("webview.state", state => this.#find(state?.id)?.apply(state));
    on("webview.chrome", sample => this.#find(sample?.id)?.applyChrome(sample.side, sample.main, sample.split));
    // A box that is deleted or locked keeps no live page: the core closes it, and its mirror goes with it.
    store.subscribe(() => {
      for (const id of [...this.#controllers.keys()]) {
        const box = store.box(id);
        if (!box || box.locked) this.#controllers.delete(id);
      }
    });
  }
  #find(id) { return typeof id === "string" && id.startsWith("web:") ? this.#controllers.get(id.slice(4)) : undefined; }

  /** ChatSessions.controller(for:). Making one starts the box's page loading, shown or not. */
  controller(box) {
    const existing = this.#controllers.get(box.id);
    if (existing) return existing;
    const controller = new ChatController(box.id, box.kind);
    this.#controllers.set(box.id, controller);
    call("chat.controller", { id: box.id })
      .then(state => { if (state && this.#controllers.get(box.id) === controller) controller.apply(state); })
      .catch(error => console.warn("chat.controller", error));
    return controller;
  }
  live(id) { return this.#controllers.get(id) || null; }
}

export const chat = new ChatSessions();

/** Ink: text and fill colours for chrome that sits on a dark or a light page, as CSS variables. */
export function inkStyle(light) {
  return light
    ? { "--ink-primary": "#1B1D21", "--ink-secondary": "#5A6170", "--ink-faint": "#9AA1AD", "--ink-fill": "0, 0, 0" }
    : { "--ink-primary": "var(--text)", "--ink-secondary": "var(--dim)", "--ink-faint": "var(--faint)", "--ink-fill": "255, 255, 255" };
}

/**
 * ChatView(controller:box:quiet:). `quiet` is set while another banner already explains the sign-in on screen.
 * `shown` is false while another tab is in front: the page stays alive (the core keeps it), only out of sight.
 */
export function ChatView({ controller, box, quiet = false, shown = true }) {
  useObservable(controller);
  const state = controller.state;
  const address = standIn()?.webPage ? standIn().webPage(controller) : controller.home;
  // The native view sits above anything drawn here, so it steps aside for the "couldn't reach" screen.
  const mounted = !controller.failure && (inApp ? shown : true);
  return html`<div class="chat-view" style=${{ "--tint": "#" + box.colorHex, ...inkStyle(controller.pageIsLight), ...(shown ? {} : { display: "none" }) }}>
    ${state && state.signedIn === false && !quiet ? html`<div class="chat-banner" style=${{ background: rgba(box.colorHex, 0.13) }}>
      <${Icon} name="lock.shield.fill" size=${14} style=${{ color: "#" + box.colorHex }} />
      <span class="strong">Sign in to ${box.kind === "codex" ? "ChatGPT" : "Claude"} for ${box.name}.</span>
      <span class="soft">This sign-in stays inside this box.</span>
    </div>` : null}
    <div class="chat-page">
      ${mounted ? html`<${WebViewHost} id=${controller.id} box=${box.id} kind="web" url=${address} class="chat-web" />` : null}
      ${controller.failure ? html`<div class="chat-failure">
        <${Icon} name="wifi.exclamationmark" size=${32} style=${{ color: "var(--faint)" }} />
        <div class="chat-failure-title">Couldn't reach ${suiteInfo[box.kind].webName}</div>
        <div class="chat-failure-detail selectable">${controller.failure}</div>
        <${PrimaryButton} hex=${box.colorHex} class="chat-failure-retry" onClick=${() => controller.reload()}>Try again<//>
      </div>` : null}
      <div class=${cls("chat-progress", { on: controller.isLoading })}>
        <div class="chat-progress-bar" style=${{ width: Math.max(0.06, controller.progress) * 100 + "%" }} />
      </div>
    </div>
  </div>`;
}

/** Back, forward, reload and new chat for the box's toolbar. */
export function ChatNavButtons({ controller }) {
  useObservable(controller);
  const icon = (symbol, help, action, disabled = false) => html`<button type="button" class="icon-button nav" data-help=${help} aria-label=${help}
      disabled=${disabled} onClick=${action}><${Icon} name=${symbol} size=${14} /></button>`;
  return html`<div class="chat-nav">
    ${icon("chevron.left", "Back", () => controller.goBack(), !controller.canGoBack)}
    ${icon("chevron.right", "Forward", () => controller.goForward(), !controller.canGoForward)}
    ${icon("arrow.clockwise", "Reload", () => controller.reload())}
    ${icon("square.and.pencil", "New chat", () => controller.startNewChat())}
  </div>`;
}
