// UsagePanel (EngineView.swift, "Usage"): the plan limits of the account this box is signed in to, and how
// full this conversation is. Shown in a popover from the ring in the message box.
import { html, cls, useObservable } from "../lib.js";
import { Hairline } from "../components.js";
import { resetText } from "../engine/index.js";
import { tintStyle } from "./frame-parts.js";

export function UsagePanel({ box, session }) {
  useObservable(session);
  const limits = session.limits || [];
  const used = session.contextUsed;
  return html`<div class="ef-usage" style=${tintStyle(box)}>
    <div class="ef-usage-head">
      <span class="ef-usage-title">${"Plan usage limits" + (session.plan ? ` · ${session.plan}` : "")}</span>
      <span class="ef-usage-box">${box.name}</span>
    </div>
    ${limits.length === 0 ? html`<div class="ef-usage-none">This account's plan limits aren't available yet. They show after the first message.</div>` : null}
    ${limits.map(limit => html`<${Bar} key=${limit.label} label=${limit.label} note=${resetText(limit)} percent=${limit.percent} warn=${limit.percent > 85} />`)}
    ${used != null ? html`<${Hairline} /><${Bar} label="This conversation's memory" note="" percent=${used * 100} warn=${used > 0.85} />` : null}
  </div>`;
}

function Bar({ label, note, percent, warn }) {
  return html`<div class="ef-usage-bar">
    <div class="ef-usage-row">
      <span class="ef-usage-label">${label}</span>
      <span class="ef-usage-note">${note}</span>
      <span class="ef-usage-note ef-usage-percent">${Math.round(percent)}%</span>
    </div>
    <div class="ef-usage-track"><div class=${cls("ef-usage-fill", { warn })} style=${{ width: `max(4px, ${percent}%)` }} /></div>
  </div>`;
}
