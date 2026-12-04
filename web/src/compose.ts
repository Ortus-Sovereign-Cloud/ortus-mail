// Compose (board MailCompose): a dialog over the inbox. Recipients (To, Cc,
// and Bcc behind its link) as chips with suggestions, the subject, text
// with a few formats (bold, italic, a bulleted list, links: HTML with a
// plain-text part), files and Drive links, a label and the policy's answer
// before sending, drafts saved as one writes, send now (with time to
// undo) or later.
import { ApiError, LitElement, LocalizeController, call, controls, css, customElement, html, nothing, state, svg } from "ortus-kit";
import { t } from "./i18n.js";
import { jmap, type Email, type EmailAddress } from "./jmap.js";
import { backToInbox, calendarInstalled, driveInstalled, toast } from "./events.js";
import { fromHtml, fromText, formatted, linkFrom, toHtml, toText } from "./richtext.js";

const ICON_CLOSE = svg`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
const ICON_CALENDAR = svg`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`;
const ICON_LIST = svg`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></svg>`;
const ICON_LINK = svg`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>`;
const ICON_FOLDER = svg`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>`;

/** Undo send: how long a sent message waits before it goes. */
export const UNDO_SECONDS = 10;

interface Person {
  name: string | null;
  email: string;
  here?: boolean;
}

type Field = "to" | "cc" | "bcc";

interface Attachment {
  blobId: string | null;
  name: string;
  size: number;
  type: string;
  failed?: boolean;
}

/** A Drive file sent as a view link. */
interface DriveLink {
  id: string | null;
  name: string;
  url: string;
  mime: string;
}

interface DriveItem {
  id: string;
  name: string;
  kind: string;
  mime: string | null;
}

interface Identity {
  id: string;
  email: string;
  name: string;
  ortusSigned?: boolean;
}

type Problem = { ok: true } | { ok: false; problem: "needs_reason" | "policy" | "bad_recipient" | "not_your_address"; address?: string; label?: string };

const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/** A Drive view link, as a line of the text: "name: address". */
const DRIVE_LINE = /^(.+): (https?:\/\/\S+\/drive\/public\/s\/\S+)$/;

function tone(text: string): string {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `tone${h % 6}`;
}

/** How long a meeting offered by "Times that work" is. */
const SLOT_MINUTES = 30;

/**
 * A few times to offer from everyone's free half hours: working hours
 * (08:00 to 18:00 here), at most two a day, two hours apart.
 */
export function pickSlots(times: number[], count: number): number[] {
  const out: number[] = [];
  for (const time of times) {
    const d = new Date(time);
    const minutes = d.getHours() * 60 + d.getMinutes();
    if (d.getDay() === 0 || d.getDay() === 6 || minutes < 8 * 60 || minutes + SLOT_MINUTES > 18 * 60) continue;
    const day = new Date(d).setHours(0, 0, 0, 0);
    const same = out.filter((o) => new Date(o).setHours(0, 0, 0, 0) === day);
    if (same.length >= 2 || same.some((o) => Math.abs(o - time) < 2 * 3_600_000)) continue;
    out.push(time);
    if (out.length === count) break;
  }
  return out;
}

/** The next morning at 08:00, local time. */
export function tomorrowMorning(now = new Date()): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d;
}

function utc(d: Date): string {
  return d.toISOString().replace(/\.\d+Z$/, "Z");
}

/** A local time as a datetime-local field writes it. */
function localField(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The kind shown on a file's card: PDF, a sheet, a document, else its ending. */
function fileKind(name: string, mime: string, words: { sheet: string; doc: string; file: string }): { text: string; tone: string } {
  const ext = name.includes(".") ? name.split(".").pop()!.toUpperCase().slice(0, 4) : "";
  const type = mime.toLowerCase();
  if (ext === "PDF" || type === "application/pdf") return { text: "PDF", tone: "pdf" };
  if (["XLSX", "XLS", "ODS", "CSV"].includes(ext) || type.includes("spreadsheet") || type.includes("sheet")) return { text: words.sheet, tone: "sheet" };
  if (["DOCX", "DOC", "ODT", "MD", "TXT"].includes(ext) || type.includes("document") || type.startsWith("text/")) return { text: words.doc, tone: "" };
  return { text: ext || words.file, tone: "" };
}

@customElement("ortus-mail-compose")
export class OrtusMailCompose extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: block;
      }
      .sr {
        position: absolute;
        inline-size: 1px;
        block-size: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* Board MailCompose: a sheet of glass over the inbox. */
      dialog.compose {
        box-sizing: border-box;
        inline-size: min(760px, calc(100vw - 32px));
        max-inline-size: none;
        max-block-size: calc(100dvh - 80px);
        margin-block: 60px auto;
        margin-inline: auto;
        padding: 0;
        border-radius: 20px;
        border: 1px solid var(--ortus-glass-line);
        background: var(--ortus-glass-strong);
        backdrop-filter: blur(24px);
        box-shadow: var(--ortus-glass-shadow), 0 30px 80px rgba(0, 0, 0, 0.55);
        color: var(--ortus-text);
        font-family: var(--ortus-font);
        overflow-y: auto;
      }
      dialog.compose[open] {
        animation: rise calc(160ms * var(--ortus-motion, 1)) ease-out;
      }
      @keyframes rise {
        from {
          opacity: 0;
          translate: 0 8px;
        }
      }
      dialog::backdrop {
        background: rgba(5, 6, 10, 0.5);
        backdrop-filter: blur(2px);
      }
      .head {
        display: flex;
        align-items: center;
        gap: 10px;
        padding-block: 14px;
        padding-inline: 18px;
        border-block-end: 1px solid var(--ortus-glass-line);
      }
      h1 {
        margin: 0;
        flex: 1;
        font-size: 16px;
        font-weight: 600;
      }
      .saved {
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .close {
        display: grid;
        place-items: center;
        inline-size: 40px;
        block-size: 40px;
        border-radius: 10px;
        border: 0;
        background: transparent;
        color: var(--ortus-text-2);
        cursor: pointer;
      }
      .close:hover {
        background: var(--ortus-hover);
      }
      .fields {
        padding-inline: 18px;
      }
      .row {
        position: relative;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        min-block-size: 52px;
        border-block-end: 1px solid var(--ortus-glass-line);
      }
      .row > label.row-label {
        flex: 0 0 40px;
        margin: 0;
        color: var(--ortus-text-3);
        font-size: 13px;
        font-weight: 400;
      }
      .recipients {
        position: relative;
        display: flex;
        flex: 1;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
        min-inline-size: 0;
        padding-block: 8px;
      }
      .person {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-inline-size: 100%;
        block-size: 30px;
        box-sizing: border-box;
        padding-inline: 10px 4px;
        border-radius: 15px;
        background: var(--ortus-surface-raised);
        font-size: 13px;
      }
      .person > span:first-child {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .person button {
        display: grid;
        place-items: center;
        inline-size: 24px;
        block-size: 24px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: transparent;
        color: var(--ortus-text-3);
        cursor: pointer;
        font-size: 15px;
      }
      .person button:hover {
        background: var(--ortus-hover);
        color: var(--ortus-text);
      }
      .outside-badge {
        padding-block: 0;
        padding-inline: 5px;
        border-radius: 4px;
        border: 1px solid color-mix(in srgb, var(--ortus-orange) 45%, transparent);
        color: var(--ortus-orange);
        font-size: 11px;
        font-weight: 600;
      }
      .tone0 { background: var(--ortus-orange); }
      .tone1 { background: #9aa3b5; }
      .tone2 { background: var(--ortus-accent); }
      .tone3 { background: var(--ortus-teal); }
      .tone4 { background: var(--ortus-lime); }
      .tone5 { background: #c9a7ff; }
      .mini {
        display: grid;
        place-items: center;
        inline-size: 32px;
        block-size: 32px;
        border-radius: 50%;
        font-size: 12px;
        font-weight: 600;
        color: var(--ortus-bg);
      }
      input.plain {
        block-size: 36px;
        padding: 0;
        border: 0;
        border-radius: 0;
        background: none;
        color: var(--ortus-text);
        font: inherit;
        font-size: 14px;
        min-inline-size: 0;
      }
      input.plain:focus,
      input.plain:focus-visible {
        outline: none;
      }
      /* The field, with its suggestions under where one types. */
      .entry {
        position: relative;
        display: flex;
        flex: 1;
        min-inline-size: 120px;
      }
      .recipients input {
        flex: 1;
        inline-size: auto;
        min-inline-size: 0;
      }
      #subject {
        flex: 1;
        block-size: 40px;
        font-size: 16px;
        font-weight: 600;
      }
      .link-button {
        block-size: 32px;
        padding-inline: 8px;
        border: 0;
        border-radius: 8px;
        background: none;
        color: var(--ortus-text-3);
        font: inherit;
        font-size: 13px;
        cursor: pointer;
      }
      .link-button:hover {
        color: var(--ortus-text);
        background: var(--ortus-hover);
      }
      [role="listbox"] {
        position: absolute;
        inset-block-start: 100%;
        inset-inline-start: 0;
        z-index: 4;
        box-sizing: border-box;
        inline-size: 320px;
        max-inline-size: 100%;
        margin: 0;
        padding: 6px;
        list-style: none;
        border-radius: 12px;
        border: 1px solid var(--ortus-line-strong);
        background: var(--ortus-surface-raised);
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
      }
      [role="option"] {
        display: grid;
        grid-template-columns: 32px minmax(0, 1fr);
        gap: 0 10px;
        align-items: center;
        padding: 8px;
        border-radius: 8px;
        cursor: pointer;
        font-size: 14px;
      }
      [role="option"] .mini {
        grid-row: span 2;
      }
      [role="option"] small {
        color: var(--ortus-text-3);
        font-size: 12px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      [role="option"][aria-selected="true"] {
        background: var(--ortus-accent-soft);
      }
      [role="option"][aria-selected="true"] small {
        color: var(--ortus-accent-text);
      }
      .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 2px;
        padding-block: 8px;
        padding-inline: 14px;
        border-block-end: 1px solid var(--ortus-glass-line);
      }
      .tool {
        display: inline-grid;
        place-items: center;
        min-inline-size: 36px;
        block-size: 36px;
        box-sizing: border-box;
        margin: 0;
        padding-inline: 10px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--ortus-text-2);
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
      }
      .tool.square {
        inline-size: 36px;
        padding: 0;
        font-size: 14px;
      }
      .tool:hover {
        background: var(--ortus-hover);
        color: var(--ortus-text);
      }
      .tool[aria-pressed="true"] {
        background: var(--ortus-accent-soft);
        color: var(--ortus-accent-text);
      }
      .tool:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .tool:focus-visible,
      .tool:focus-within {
        outline: 2px solid var(--ortus-accent);
        outline-offset: -2px;
      }
      .tool.bold {
        font-weight: 700;
      }
      .tool.italic {
        font-style: italic;
      }
      .divider {
        inline-size: 1px;
        block-size: 24px;
        margin-inline: 6px;
        background: var(--ortus-line-strong);
      }
      .toolbar .spacer {
        flex: 1;
      }
      .link-form {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        padding-block: 10px;
        padding-inline: 18px;
        border-block-end: 1px solid var(--ortus-glass-line);
      }
      .link-form label {
        margin: 0;
        font-size: 13px;
      }
      .link-form input {
        flex: 1;
        min-inline-size: 160px;
        block-size: 40px;
        background: var(--ortus-field);
      }
      .editor {
        box-sizing: border-box;
        min-block-size: 200px;
        padding-block: 16px;
        padding-inline: 18px;
        color: var(--ortus-text);
        font-size: 15px;
        line-height: 1.6;
        overflow-wrap: anywhere;
        white-space: pre-wrap;
        outline: none;
      }
      .editor:focus-visible {
        box-shadow: inset 0 0 0 2px var(--ortus-accent-soft);
      }
      .editor ul {
        margin-block: 4px;
        padding-inline-start: 22px;
      }
      .editor a {
        color: var(--ortus-accent);
      }
      .files {
        display: grid;
        gap: 8px;
        margin-block: 0 14px;
        margin-inline: 18px;
      }
      .file {
        display: flex;
        align-items: center;
        gap: 10px;
        min-inline-size: 0;
        padding-block: 8px;
        padding-inline: 12px 6px;
        border-radius: 12px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
        font-size: 14px;
      }
      .file.failed {
        border-color: var(--ortus-red);
      }
      .file .kind {
        flex: none;
        color: var(--ortus-accent);
        font-size: 12px;
        font-weight: 600;
      }
      .file .kind.pdf {
        color: var(--ortus-orange);
      }
      .file .kind.sheet {
        color: var(--ortus-teal);
      }
      .file .what {
        flex: 1;
        min-inline-size: 0;
        overflow-wrap: anywhere;
      }
      .file small {
        color: var(--ortus-text-3);
        font-size: 14px;
      }
      .file button {
        display: grid;
        place-items: center;
        inline-size: 32px;
        block-size: 32px;
        flex: none;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--ortus-text-3);
        cursor: pointer;
        font-size: 16px;
      }
      .file button:hover {
        background: var(--ortus-hover);
      }
      .warning {
        margin-block: 0 14px;
        margin-inline: 18px;
        padding-block: 14px;
        padding-inline: 16px;
        border-radius: 14px;
        border: 1px solid #5a4421;
        background: #241c10;
        font-size: 14px;
        line-height: 1.5;
      }
      .warning.stop {
        border-color: #5a2626;
        background: #241314;
      }
      .warning p {
        margin: 0;
      }
      .warning label {
        margin-block: 12px 6px;
      }
      .warning textarea {
        box-sizing: border-box;
        inline-size: 100%;
        min-block-size: 60px;
        padding-block: 10px;
        padding-inline: 12px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-input);
        background: var(--ortus-field);
        color: var(--ortus-text);
        font: inherit;
      }
      .times {
        margin-block: 0 14px;
        margin-inline: 18px;
        padding: 16px;
        border-radius: 16px;
        border: 1px solid var(--ortus-line-strong);
      }
      .times p {
        margin: 0;
        font-size: 13px;
        color: var(--ortus-text-2);
      }
      .times p strong {
        color: var(--ortus-accent);
      }
      .times ul {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 10px;
        margin-block: 12px;
        margin-inline: 0;
        padding: 0;
        list-style: none;
      }
      .times li {
        display: grid;
        gap: 4px;
        padding-block: 10px;
        padding-inline: 14px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-strong);
        background: var(--ortus-surface);
      }
      .times li small {
        font-size: 13px;
        color: var(--ortus-text-2);
      }
      .times li strong {
        font-size: 16px;
      }
      .quiet {
        color: var(--ortus-text-3);
        font-size: 13px;
        margin: 0;
      }
      .error {
        margin-block: 0 14px;
        margin-inline: 18px;
        color: var(--ortus-red);
        font-size: 14px;
      }
      .foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px;
        padding-block: 12px;
        padding-inline: 18px;
        border-block-start: 1px solid var(--ortus-glass-line);
      }
      .details {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 10px;
        min-inline-size: 0;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .details label {
        margin: 0;
        color: var(--ortus-text-3);
        font-size: 13px;
        font-weight: 400;
      }
      select {
        block-size: 36px;
        padding-inline-start: 10px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-input);
        background-color: var(--ortus-field);
        color: var(--ortus-text);
        font: inherit;
        font-size: 13px;
      }
      .from-row select {
        flex: 0 1 auto;
        min-inline-size: 0;
      }
      .from-row .row-label {
        flex: 0 0 40px;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .from-row .address {
        font-size: 14px;
        overflow-wrap: anywhere;
      }
      .from-row .how {
        margin-inline-start: auto;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .from-row .ok {
        color: var(--ortus-teal);
      }
      .foot .spacer {
        flex: 1;
      }
      .primary {
        block-size: 44px;
        padding-inline: 22px;
        border-radius: 10px;
        border: 0;
        background: var(--ortus-accent);
        color: var(--ortus-bg);
        font: inherit;
        font-weight: 600;
        font-size: 14px;
        cursor: pointer;
      }
      .secondary {
        block-size: 44px;
        padding-inline: 16px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-input);
        background: transparent;
        color: var(--ortus-text);
        font: inherit;
        font-weight: 500;
        font-size: 14px;
        cursor: pointer;
      }
      .primary:disabled,
      .secondary:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .later {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 10px;
        padding-block: 12px;
        padding-inline: 18px;
        border-block-start: 1px solid var(--ortus-glass-line);
      }
      .later .when {
        display: grid;
        gap: 4px;
        flex: 1 1 200px;
      }
      .later label {
        margin: 0;
      }
      .later input {
        background: var(--ortus-field);
      }
      .later .error {
        flex-basis: 100%;
        margin: 0;
      }
      /* The Drive picker: a dialog over Compose. */
      dialog.picker {
        box-sizing: border-box;
        inline-size: min(480px, calc(100vw - 32px));
        max-block-size: min(560px, calc(100dvh - 32px));
        padding: 20px;
        border-radius: 18px;
        border: 1px solid var(--ortus-glass-line);
        background: var(--ortus-surface-raised);
        color: var(--ortus-text);
        box-shadow: var(--ortus-glass-shadow);
      }
      .picker h2 {
        margin-block: 0 12px;
        margin-inline: 0;
        font-size: 16px;
      }
      .picker ul {
        display: grid;
        gap: 4px;
        margin-block: 0 14px;
        margin-inline: 0;
        padding: 0;
        list-style: none;
      }
      .picker li button {
        display: flex;
        align-items: center;
        gap: 10px;
        inline-size: 100%;
        min-block-size: 44px;
        padding-block: 8px;
        padding-inline: 12px;
        border: 0;
        border-radius: 10px;
        background: transparent;
        color: var(--ortus-text);
        font: inherit;
        font-size: 14px;
        text-align: start;
        cursor: pointer;
      }
      .picker li button:hover {
        background: var(--ortus-hover);
      }
      .picker .kind {
        flex: none;
        min-inline-size: 36px;
        color: var(--ortus-accent);
        font-size: 12px;
        font-weight: 600;
      }
      .picker .kind.pdf {
        color: var(--ortus-orange);
      }
      .picker .kind.sheet {
        color: var(--ortus-teal);
      }
      .picker .row-end {
        display: flex;
        justify-content: space-between;
        gap: 8px;
      }
      /* A phone: Compose fills the screen. */
      @media (max-width: 720px) {
        dialog.compose {
          inline-size: 100vw;
          max-inline-size: 100vw;
          block-size: 100dvh;
          max-block-size: 100dvh;
          margin: 0;
          border-radius: 0;
          border: 0;
        }
        .fields,
        .head,
        .foot {
          padding-inline: 16px;
        }
        .close,
        .tool,
        .link-button {
          min-inline-size: 44px;
          block-size: 44px;
        }
        .tool.square {
          inline-size: 44px;
        }
        .person {
          block-size: 44px;
          border-radius: 22px;
        }
        .person button,
        .file button {
          inline-size: 44px;
          block-size: 44px;
        }
        /* On a phone the list starts at the row's edge, inside the screen. */
        .entry {
          position: static;
        }
        [role="listbox"] {
          inline-size: min(320px, calc(100vw - 32px));
        }
        .editor {
          padding-inline: 16px;
        }
        .files,
        .warning,
        .times,
        .error {
          margin-inline: 16px;
        }
        .times ul {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        .foot .primary,
        .foot .secondary {
          flex: 1 1 auto;
        }
        .later {
          padding-inline: 16px;
        }
        select {
          block-size: 44px;
        }
      }
    `,
  ];

  private readonly localize = new LocalizeController(this);

  @state() private to: Person[] = [];
  @state() private cc: Person[] = [];
  @state() private bcc: Person[] = [];
  @state() private showBcc = false;
  /** What is being typed in each recipients field. */
  @state() private typing: Record<Field, string> = { to: "", cc: "", bcc: "" };
  /** The field the suggestions are for. */
  @state() private suggestFor: Field = "to";
  @state() private suggestions: Person[] = [];
  @state() private active = 0;
  @state() private subject = "";
  @state() private attachments: Attachment[] = [];
  @state() private links: DriveLink[] = [];
  @state() private identities: Identity[] = [];
  /** The person's addresses are known (none: they cannot send from here). */
  @state() private identitiesLoaded = false;
  @state() private from = "";
  @state() private labels: { id: string; name: string }[] = [];
  @state() private label = "";
  @state() private reason = "";
  @state() private problem: Problem = { ok: true };
  @state() private saved: "no" | "saving" | "saved" = "no";
  @state() private savedAt: number | null = null;
  @state() private busy = false;
  @state() private error = "";
  /** "Times that work": the times offered, or null when the card is closed. */
  @state() private slots: number[] | null = null;
  @state() private slotsBusy = false;
  @state() private calendarsFree = 1;
  @state() private noCalendar = false;
  @state() private hasDrive = false;
  /** The Drive picker: the folder shown, the way to it, and what is in it (null: loading). */
  @state() private drive: { path: { id: string; name: string }[]; items: DriveItem[] | null; error: string } | null = null;
  /** The formats where the caret is, for the toolbar. */
  @state() private formats = { bold: false, italic: false, list: false };
  @state() private linkOpen = false;
  @state() private linkText = "";
  @state() private laterOpen = false;
  @state() private laterAt = "";
  @state() private laterError = "";
  /** The text as plain text and, when it has a format, as HTML. */
  private text = "";
  private html: string | null = null;
  private draftId: string | null = null;
  private replyTo: Email | null = null;
  private saveTimer: number | undefined;
  private checkTimer: number | undefined;
  private suggestTimer: number | undefined;
  private changed = false;
  private closing = false;
  /** The selection in the text, kept while the toolbar has focus. */
  private range: Range | null = null;
  private opener: HTMLElement | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.start();
    void driveInstalled().then((on) => (this.hasDrive = on));
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearTimeout(this.saveTimer);
    window.clearTimeout(this.checkTimer);
    // Leaving with unsaved changes keeps them as a draft.
    if (this.changed && !this.busy) void this.save();
  }

  protected override firstUpdated(): void {
    const dialog = this.renderRoot.querySelector<HTMLDialogElement>("dialog.compose");
    if (dialog && !dialog.open) dialog.showModal();
    this.renderRoot.querySelector<HTMLElement>("#to")?.focus();
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    super.updated?.(changed);
    // The Drive picker opens as a modal over Compose; closed, focus goes back.
    const picker = this.renderRoot.querySelector<HTMLDialogElement>("dialog.picker");
    if (picker && !picker.open) {
      this.opener ??= (this.renderRoot as ShadowRoot).activeElement as HTMLElement | null;
      picker.showModal();
    }
    if (!picker && this.opener && changed.has("drive")) {
      this.opener.focus();
      this.opener = null;
    }
    if (changed.has("linkOpen") && this.linkOpen) this.renderRoot.querySelector<HTMLInputElement>("#link-address")?.focus();
    if (changed.has("laterOpen") && this.laterOpen) this.renderRoot.querySelector<HTMLElement>(".later button")?.focus();
  }

  private editor(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>("#text");
  }

  /** Puts `nodes` in the text box (a draft, a reply, another app's text). */
  private async fill(nodes: DocumentFragment): Promise<void> {
    await this.updateComplete;
    const editor = this.editor();
    if (!editor) return;
    editor.replaceChildren(nodes);
    this.read();
  }

  /** Takes the text and its HTML from the text box. */
  private read(): void {
    const editor = this.editor();
    if (!editor) return;
    this.text = toText(editor);
    this.html = formatted(editor) ? toHtml(editor) : null;
  }

  private async start(): Promise<void> {
    void calendarInstalled().then((on) => (this.noCalendar = !on));
    const p = new URLSearchParams(location.search);
    const [ids, labels] = await Promise.all([jmap([["Identity/get", {}, "i"]]), call<{ labels: { id: string; name: string }[] }>("GET", "/mail/labels").catch(() => ({ labels: [] }))]);
    this.identities = (ids.i!.list as Identity[]) ?? [];
    this.identitiesLoaded = true;
    this.from = this.identities[0]?.id ?? "";
    this.labels = labels.labels;
    const draft = p.get("draft");
    const reply = p.get("reply");
    const to = p.get("to");
    if (draft) await this.loadDraft(draft);
    else if (reply) await this.loadReply(reply);
    if (to && ADDRESS.test(to)) this.to = [{ name: null, email: to }];
    // Another app's "send by email": a subject and text to start from (a
    // reply carried over from the inbox brings its text).
    if (!draft) {
      const subject = p.get("subject");
      const text = p.get("text");
      if (subject && !reply) this.subject = subject.slice(0, 500);
      if (text) {
        await this.fill(fromText(text.slice(0, 10_000)));
        if (reply) this.edited();
      }
    }
    // With the recipients known, the text is where one writes.
    if (this.to.length) this.editor()?.focus();
    void this.check();
  }

  private async loadDraft(id: string): Promise<void> {
    const r = await jmap([["Email/get", { ids: [id], properties: ["to", "cc", "bcc", "subject", "ortusText", "htmlBody", "bodyValues", "attachments", "from", "inReplyTo", "references"], fetchHTMLBodyValues: true }, "d"]]);
    const draft = (r.d!.list as (Email & { bcc?: EmailAddress[] | null; inReplyTo?: string[] | null; htmlBody?: { partId: string; type: string }[]; bodyValues?: Record<string, { value: string }> })[])[0];
    if (!draft) return;
    this.draftId = id;
    const people = (list: EmailAddress[] | null | undefined) => (list ?? []).filter((a): a is EmailAddress & { email: string } => Boolean(a.email)).map((a) => ({ name: a.name, email: a.email }));
    this.to = people(draft.to);
    this.cc = people(draft.cc);
    this.bcc = people(draft.bcc);
    this.showBcc = this.bcc.length > 0;
    this.subject = draft.subject;
    // Drive links are the last lines of the text: they come back as cards.
    const lines = (draft.ortusText ?? "").replace(/\r\n?/g, "\n").replace(/\s+$/, "").split("\n");
    const links: DriveLink[] = [];
    while (lines.length && DRIVE_LINE.test(lines[lines.length - 1]!)) {
      const [, name, url] = DRIVE_LINE.exec(lines.pop()!)!;
      links.unshift({ id: null, name: name!, url: url!, mime: "" });
    }
    this.links = links;
    // An HTML part of its own (without one, JMAP names the text part).
    const htmlPart = draft.htmlBody?.find((p) => p.type?.toLowerCase() === "text/html")?.partId;
    const htmlValue = htmlPart ? draft.bodyValues?.[htmlPart]?.value : undefined;
    if (htmlValue) {
      const nodes = fromHtml(htmlValue);
      // The links' own lines go with them.
      const urls = new Set(links.map((l) => l.url));
      for (const div of Array.from(nodes.querySelectorAll("div"))) {
        const a = div.querySelector("a");
        if (a && urls.has(a.getAttribute("href") ?? "") && div.textContent?.trim() === a.textContent?.trim()) div.remove();
      }
      await this.fill(nodes);
    } else {
      await this.fill(fromText(lines.join("\n").replace(/\s+$/, "")));
    }
    // The draft's own attachments are reused as they are.
    this.attachments = (draft.attachments ?? []).map((a) => ({ blobId: a.blobId, name: a.name ?? "file", size: a.size, type: a.type }));
    const sender = draft.from?.[0]?.email;
    if (sender && this.identities.some((i) => i.id === sender)) this.from = sender;
    this.saved = "saved";
  }

  private async loadReply(id: string): Promise<void> {
    const r = await jmap([["Email/get", { ids: [id], properties: ["id", "from", "replyTo", "subject", "messageId", "references"] }, "e"]]);
    const original = (r.e!.list as Email[])[0];
    if (!original) return;
    this.replyTo = original;
    const to = original.replyTo?.length ? original.replyTo : (original.from ?? []);
    this.to = to.filter((a) => a.email).map((a) => ({ name: a.name, email: a.email! }));
    this.subject = /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`;
  }

  /** Something the person changed: save the draft soon and ask the policy. */
  private edited(): void {
    this.changed = true;
    this.saved = "no";
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.save(), 1500);
    window.clearTimeout(this.checkTimer);
    this.checkTimer = window.setTimeout(() => void this.check(), 300);
  }

  /** Everyone it goes to. */
  private everyone(): Person[] {
    return [...this.to, ...this.cc, ...this.bcc];
  }

  private list(field: Field): Person[] {
    return field === "to" ? this.to : field === "cc" ? this.cc : this.bcc;
  }

  private setList(field: Field, people: Person[]): void {
    if (field === "to") this.to = people;
    else if (field === "cc") this.cc = people;
    else this.bcc = people;
  }

  private body(): Record<string, unknown> {
    const identity = this.identities.find((i) => i.id === this.from);
    const drafts: Record<string, boolean> = {};
    const address = (p: Person) => ({ name: p.name, email: p.email });
    // Drive files go as view links, a line each at the end.
    let text = this.text;
    let html = this.html;
    if (this.links.length) {
      text = `${text.replace(/\s+$/, "")}\n\n${this.links.map((l) => `${l.name}: ${l.url}`).join("\n")}`;
      if (html !== null) {
        const box = document.createElement("div");
        for (const l of this.links) {
          const line = document.createElement("div");
          const a = document.createElement("a");
          a.setAttribute("href", l.url);
          a.textContent = l.name;
          line.append(a);
          box.append(line);
        }
        html = `${html}<div><br></div>${box.innerHTML}`;
      }
    }
    const email: Record<string, unknown> = {
      keywords: { $draft: true, $seen: true },
      from: identity ? [{ name: identity.name, email: identity.email }] : undefined,
      to: this.to.map(address),
      cc: this.cc.length ? this.cc.map(address) : undefined,
      bcc: this.bcc.length ? this.bcc.map(address) : undefined,
      subject: this.subject,
      textBody: [{ partId: "1", type: "text/plain" }],
      bodyValues: { "1": { value: text } },
      attachments: this.attachments.filter((a) => a.blobId).map((a) => ({ blobId: a.blobId, type: a.type, name: a.name })),
      mailboxIds: drafts,
    };
    if (html !== null) {
      // Formats go as HTML, with the plain text beside it.
      email.htmlBody = [{ partId: "2", type: "text/html" }];
      email.bodyValues = { "1": { value: text }, "2": { value: html } };
    }
    if (this.label) email["header:X-Ortus-Label:asText"] = this.label;
    if (this.replyTo) {
      email.inReplyTo = this.replyTo.messageId ?? null;
      email.references = [...(this.replyTo.references ?? []), ...(this.replyTo.messageId ?? [])];
    }
    return email;
  }

  /** Keeps what is written as a draft (a new one replaces the old). */
  private async save(): Promise<string | null> {
    window.clearTimeout(this.saveTimer);
    if (!this.changed && this.draftId) return this.draftId;
    this.saved = "saving";
    try {
      const boxes = await jmap([["Mailbox/get", { properties: ["role"] }, "b"]]);
      const drafts = (boxes.b!.list as { id: string; role: string | null }[]).find((b) => b.role === "drafts")?.id;
      if (!drafts) throw new Error("no drafts folder");
      const email = this.body();
      email.mailboxIds = { [drafts]: true };
      const old = this.draftId;
      const r = await jmap([["Email/set", { create: { d: email }, destroy: old ? [old] : [] }, "s"]]);
      const made = (r.s!.created as Record<string, { id: string }> | undefined)?.d;
      if (!made) throw new Error(JSON.stringify(r.s!.notCreated));
      this.draftId = made.id;
      this.changed = false;
      this.saved = "saved";
      this.savedAt = Date.now();
      return made.id;
    } catch (e) {
      console.warn("mail: draft not saved", e);
      this.saved = "no";
      return null;
    }
  }

  private async check(): Promise<void> {
    if (!this.everyone().length || !this.from) {
      this.problem = { ok: true };
      return;
    }
    try {
      this.problem = await call<Problem>("POST", "/mail/check", { from: this.from, to: this.everyone().map((p) => p.email), label: this.label || null, reason: this.reason || null });
    } catch {
      this.problem = { ok: true };
    }
  }

  private async suggest(field: Field): Promise<void> {
    const q = this.typing[field].trim();
    if (q.length < 2) {
      this.suggestions = [];
      return;
    }
    try {
      const r = await call<{ people: Person[] }>("GET", `/mail/people?q=${encodeURIComponent(q)}`);
      if (this.typing[field].trim() !== q) return;
      this.suggestFor = field;
      this.suggestions = r.people.filter((p) => !this.everyone().some((x) => x.email.toLowerCase() === p.email.toLowerCase()));
      this.active = 0;
    } catch {
      this.suggestions = [];
    }
  }

  private add(field: Field, person: Person): void {
    if (!this.everyone().some((p) => p.email.toLowerCase() === person.email.toLowerCase())) this.setList(field, [...this.list(field), person]);
    this.typing = { ...this.typing, [field]: "" };
    this.suggestions = [];
    this.edited();
  }

  private onKey(event: KeyboardEvent, field: Field): void {
    const typing = this.typing[field];
    const typed = typing.trim().replace(/[,;]$/, "");
    const shown = this.suggestFor === field ? this.suggestions : [];
    if (event.key === "ArrowDown" && shown.length) {
      event.preventDefault();
      this.active = (this.active + 1) % shown.length;
    } else if (event.key === "ArrowUp" && shown.length) {
      event.preventDefault();
      this.active = (this.active - 1 + shown.length) % shown.length;
    } else if (event.key === "Enter" || event.key === "," || event.key === ";" || event.key === "Tab") {
      const pick = shown[this.active];
      if (pick && typing.trim()) {
        event.preventDefault();
        this.add(field, pick);
      } else if (ADDRESS.test(typed)) {
        event.preventDefault();
        this.add(field, { name: null, email: typed });
      } else if (event.key !== "Tab" && typed) {
        event.preventDefault();
      }
    } else if (event.key === "Escape" && shown.length) {
      // The suggestions close, not Compose.
      event.preventDefault();
      event.stopPropagation();
      this.suggestions = [];
    } else if (event.key === "Backspace" && !typing && this.list(field).length) {
      this.setList(field, this.list(field).slice(0, -1));
      this.edited();
    }
  }

  private async attach(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    for (const file of Array.from(input.files ?? [])) {
      const entry: Attachment = { blobId: null, name: file.name, size: file.size, type: file.type || "application/octet-stream" };
      this.attachments = [...this.attachments, entry];
      try {
        const response = await fetch("/api/v1/mail/web/upload", { method: "POST", headers: { "X-Requested-With": "ortus", "Content-Type": "application/octet-stream" }, body: file });
        if (!response.ok) throw new Error(String(response.status));
        const uploaded = (await response.json()) as { blobId: string };
        this.attachments = this.attachments.map((a) => (a === entry ? { ...a, blobId: uploaded.blobId } : a));
      } catch {
        this.attachments = this.attachments.map((a) => (a === entry ? { ...a, failed: true } : a));
      }
      this.edited();
    }
    input.value = "";
  }

  /** Opens the Drive picker at a folder (none: one's own drive). */
  private async openDrive(folder: { id: string; name: string } | null, path: { id: string; name: string }[] = []): Promise<void> {
    const way = folder ? [...path, folder] : path;
    this.drive = { path: way, items: null, error: "" };
    const parent = way[way.length - 1]?.id;
    try {
      const r = await call<{ items: DriveItem[] }>("GET", `/drive/items${parent ? `?parent=${encodeURIComponent(parent)}` : ""}`);
      if (this.drive) this.drive = { ...this.drive, items: r.items };
    } catch (e) {
      if (this.drive) this.drive = { ...this.drive, items: [], error: e instanceof ApiError ? e.message : t(this.localize, "failed") };
    }
  }

  /** A Drive file as a view link: its link if it has one, else a new one. */
  private async pickDrive(item: DriveItem): Promise<void> {
    try {
      const path = `/drive/items/${encodeURIComponent(item.id)}`;
      const shares = await call<{ link: { url?: string | null } | null }>("GET", `${path}/shares`);
      let url = shares.link?.url ?? null;
      if (!url) {
        const made = await call<{ link: { url?: string | null } | null }>("POST", `${path}/link`, {});
        url = made.link?.url ?? null;
      }
      if (!url) throw new Error("no link");
      this.drive = null;
      if (!this.links.some((l) => l.url === url)) this.links = [...this.links, { id: item.id, name: item.name, url, mime: item.mime ?? "" }];
      this.edited();
    } catch (e) {
      const why = e instanceof ApiError ? ` ${e.message}` : "";
      if (this.drive) this.drive = { ...this.drive, error: `${t(this.localize, "driveLinkFailed", { name: item.name })}${why}` };
    }
  }

  private kindWords(): { sheet: string; doc: string; file: string } {
    return { sheet: t(this.localize, "kindSheet"), doc: t(this.localize, "kindDoc"), file: t(this.localize, "fileKind") };
  }

  private size(bytes: number): string {
    const lang = document.documentElement.lang || "en";
    const [value, unit] = bytes >= 1_000_000 ? [bytes / 1_000_000, "megabyte"] : [Math.max(1, Math.round(bytes / 1000)), "kilobyte"];
    return new Intl.NumberFormat(lang, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1 }).format(value);
  }

  /** No address of one's own here: nothing can be sent from this account. */
  private addressless(): boolean {
    return this.identitiesLoaded && !this.identities.length;
  }

  private blocked(): boolean {
    if (this.addressless()) return true;
    if (!this.everyone().length || this.busy || this.attachments.some((a) => !a.blobId)) return true;
    if (!this.problem.ok && this.problem.problem !== "needs_reason") return true;
    return !this.problem.ok && this.problem.problem === "needs_reason" && !this.reason.trim();
  }

  /** Closes Compose; what is written stays as a draft. */
  private async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.changed && !this.busy) await this.save();
    backToInbox();
  }

  /** Escape: an open list or panel closes first, then Compose (keeping the draft). */
  private onCancel(event: Event): void {
    event.preventDefault();
    if (this.suggestions.length) this.suggestions = [];
    else if (this.laterOpen) this.laterOpen = false;
    else if (this.linkOpen) this.linkOpen = false;
    else void this.close();
  }

  /** Sends at `when`, or now with a few seconds to undo. */
  private async send(when: Date | null): Promise<void> {
    if (this.blocked()) return;
    this.busy = true;
    this.error = "";
    this.laterOpen = false;
    try {
      this.read();
      if (this.slots?.length) {
        // The times go as a link anyone may pick from; once.
        const offer = await call<{ url: string }>("POST", "/calendar/polls", { summary: this.subject.trim() || t(this.localize, "meeting"), minutes: SLOT_MINUTES, times: this.slots, people: [...this.to, ...this.cc].map((p) => p.email) });
        const editor = this.editor();
        if (editor) {
          editor.append(fromText(["", t(this.localize, "pickLine", { url: offer.url }), ...this.slots.map((time) => `- ${this.slotText(time)}`)].join("\n")));
          this.read();
        }
        this.slots = null;
      }
      this.changed = true;
      const id = await this.save();
      if (!id) throw new Error("draft");
      const at = when ?? new Date(Date.now() + UNDO_SECONDS * 1000);
      const r = await jmap([["EmailSubmission/set", { create: { s: { identityId: this.from, emailId: id, ortusSendAt: utc(at), ortusReason: this.reason.trim() || undefined } } }, "x"]]);
      const made = (r.x!.created as Record<string, { id: string }> | undefined)?.s;
      if (!made) {
        const failed = (r.x!.notCreated as Record<string, { type: string; ortusAddress?: string; ortusNeedsReason?: boolean; ortusLimit?: string }>).s;
        this.error =
          failed?.type === "forbiddenToSend"
            ? t(this.localize, failed.ortusNeedsReason ? "needsReason" : "notAllowed", { address: failed.ortusAddress ?? "" })
            : failed?.type === "tooManyRecipients"
              ? t(this.localize, failed.ortusLimit === "per_day" ? "tooManyToday" : "tooManyRecipients")
              : t(this.localize, "messageFailed");
        void this.check();
        return;
      }
      this.changed = false;
      this.closing = true;
      // A reply answers its message: it leaves Needs you.
      if (this.replyTo) void jmap([["Email/set", { update: { [this.replyTo.id]: { "keywords/$answered": true } } }, "a"]]).catch(() => undefined);
      const count = this.everyone().length;
      if (when) toast({ text: t(this.localize, "scheduledFor", { time: this.when(when) }) });
      else toast({ text: t(this.localize, "sentTo", { count }), undo: { submission: made.id, draft: id }, seconds: UNDO_SECONDS });
      backToInbox();
    } catch (e) {
      this.error = e instanceof ApiError ? e.message : t(this.localize, "messageFailed");
    } finally {
      this.busy = false;
    }
  }

  /** Send later at the time picked. */
  private sendPicked(): void {
    const at = this.laterAt ? new Date(this.laterAt) : null;
    if (!at || Number.isNaN(at.getTime()) || at.getTime() <= Date.now() + 60_000) {
      this.laterError = t(this.localize, "timeInPast");
      return;
    }
    this.laterError = "";
    void this.send(at);
  }

  /** Opens or closes "Times that work": free times for everyone, this week. */
  private async toggleTimes(): Promise<void> {
    if (this.slots) {
      this.slots = null;
      return;
    }
    this.slotsBusy = true;
    this.error = "";
    try {
      const from = Math.ceil((Date.now() + 1) / 1_800_000) * 1_800_000;
      const to = from + 7 * 86_400_000;
      const people = [...this.to, ...this.cc].map((p) => p.email).join(",");
      const r = await call<{ times: number[]; people: { here: boolean }[] }>("GET", `/calendar/free?people=${encodeURIComponent(people)}&from=${from}&to=${to}&minutes=${SLOT_MINUTES}&limit=200`);
      this.slots = pickSlots(r.times, 4);
      this.calendarsFree = 1 + r.people.filter((p) => p.here).length;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 501)) this.noCalendar = true;
      else this.error = t(this.localize, "timesFailed");
    } finally {
      this.slotsBusy = false;
    }
  }

  private slotText(time: number): string {
    return new Intl.DateTimeFormat(document.documentElement.lang || "en", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(time));
  }

  private renderTimes() {
    if (!this.slots) return nothing;
    const lang = document.documentElement.lang || "en";
    return html`<section class="times" aria-labelledby="times-title">
      <p><strong id="times-title">${t(this.localize, "timesThatWork")}</strong> <span>· ${t(this.localize, "timesLead", { minutes: SLOT_MINUTES, count: this.calendarsFree })}</span></p>
      ${this.slots.length
        ? html`<ul>
            ${this.slots.map(
              (time) => html`<li>
                <small>${new Intl.DateTimeFormat(lang, { weekday: "short", day: "numeric" }).format(new Date(time))}</small>
                <strong>${new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(time))}</strong>
              </li>`,
            )}
          </ul>`
        : html`<p class="quiet">${t(this.localize, "noFreeTimes")}</p>`}
      <p class="quiet">${t(this.localize, "timesHint")}</p>
    </section>`;
  }

  private when(d: Date): string {
    return new Intl.DateTimeFormat(document.documentElement.lang || "en", { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(d);
  }

  /** The selection inside the text box (the shadow root's own, where there is one). */
  private selection(): Selection | null {
    const root = this.renderRoot as ShadowRoot & { getSelection?: () => Selection | null };
    return root.getSelection?.() ?? document.getSelection();
  }

  /** Notes the selection and the formats where it is. */
  private noteSelection(): void {
    const editor = this.editor();
    const selection = this.selection();
    if (!editor || !selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return;
    this.range = range.cloneRange();
    this.formats = { bold: document.queryCommandState("bold"), italic: document.queryCommandState("italic"), list: document.queryCommandState("insertUnorderedList") };
  }

  /** Back to the text, where the selection was. */
  private restore(): void {
    const editor = this.editor();
    if (!editor) return;
    // Still in the text (the toolbar keeps focus there): nothing to bring back.
    if ((this.renderRoot as ShadowRoot).activeElement === editor) return;
    editor.focus();
    const selection = this.selection();
    if (this.range && selection) {
      selection.removeAllRanges();
      selection.addRange(this.range);
    }
  }

  private format(command: "bold" | "italic" | "insertUnorderedList"): void {
    this.restore();
    document.execCommand(command);
    this.noteSelection();
    this.textChanged();
  }

  private addLink(): void {
    const href = linkFrom(this.linkText);
    if (!href) return;
    this.linkOpen = false;
    this.restore();
    const selection = this.selection();
    if (selection && !selection.isCollapsed) {
      document.execCommand("createLink", false, href);
    } else {
      const a = document.createElement("a");
      a.setAttribute("href", href);
      a.textContent = this.linkText.trim();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (range && this.editor()?.contains(range.commonAncestorContainer)) {
        range.insertNode(a);
        range.setStartAfter(a);
        range.collapse(true);
        // The caret goes on after the link.
        selection!.removeAllRanges();
        selection!.addRange(range);
      } else {
        this.editor()?.append(a);
      }
    }
    this.linkText = "";
    this.textChanged();
  }

  private textChanged(): void {
    this.read();
    this.edited();
  }

  /** The toolbar: arrows move along it. */
  private toolbarKeys(event: KeyboardEvent): void {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const bar = event.currentTarget as HTMLElement;
    const tools = [...bar.querySelectorAll<HTMLElement>("button.tool:not(:disabled), label.tool input")];
    const at = tools.indexOf(event.composedPath()[0] as HTMLElement);
    if (at < 0) return;
    const rtl = getComputedStyle(bar).direction === "rtl";
    const step = (event.key === "ArrowRight") !== rtl ? 1 : -1;
    event.preventDefault();
    tools[(at + step + tools.length) % tools.length]?.focus();
  }

  override render() {
    const identity = this.identities.find((i) => i.id === this.from);
    const allHere = this.everyone().length > 0 && this.everyone().every((p) => p.here);
    const tomorrow = tomorrowMorning();
    const lang = document.documentElement.lang || "en";
    const savedText =
      this.saved === "saved"
        ? this.savedAt
          ? t(this.localize, "draftSavedAt", { time: new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit" }).format(new Date(this.savedAt)) })
          : t(this.localize, "draftSaved")
        : this.saved === "saving"
          ? t(this.localize, "draftSaving")
          : "";
    const keepSelection = (e: Event) => e.preventDefault();
    return html`
      <dialog class="compose" aria-labelledby="compose-title" @cancel=${this.onCancel} @close=${() => void this.close()}>
        <form
          @submit=${(e: Event) => {
            e.preventDefault();
            void this.send(null);
          }}
        >
          <div class="head">
            <h1 id="compose-title">${t(this.localize, "newMessage")}</h1>
            <span class="saved" role="status">${savedText}</span>
            <button type="button" class="close" aria-label=${t(this.localize, "closeKeepDraft")} title=${t(this.localize, "closeKeepDraft")} @click=${() => this.close()}>${ICON_CLOSE}</button>
          </div>
          <div class="fields">
            ${this.fromRow(identity, allHere)}
            ${this.recipients("to")} ${this.recipients("cc")} ${this.showBcc ? this.recipients("bcc") : nothing}
            <div class="row">
              <label class="sr" for="subject">${t(this.localize, "subject")}</label>
              <input
                id="subject"
                class="plain"
                dir="auto"
                placeholder=${t(this.localize, "subject")}
                .value=${this.subject}
                @input=${(e: InputEvent) => {
                  this.subject = (e.target as HTMLInputElement).value;
                  this.edited();
                }}
              />
            </div>
          </div>
          <div class="toolbar" role="toolbar" aria-label=${t(this.localize, "formatting")} @keydown=${this.toolbarKeys}>
            <button type="button" class="tool square bold" aria-label=${t(this.localize, "bold")} title=${t(this.localize, "bold")} aria-pressed=${this.formats.bold ? "true" : "false"} @mousedown=${keepSelection} @click=${() => this.format("bold")}>B</button>
            <button type="button" class="tool square italic" aria-label=${t(this.localize, "italic")} title=${t(this.localize, "italic")} aria-pressed=${this.formats.italic ? "true" : "false"} @mousedown=${keepSelection} @click=${() => this.format("italic")}>I</button>
            <button type="button" class="tool square" aria-label=${t(this.localize, "bulletList")} title=${t(this.localize, "bulletList")} aria-pressed=${this.formats.list ? "true" : "false"} @mousedown=${keepSelection} @click=${() => this.format("insertUnorderedList")}>${ICON_LIST}</button>
            <button type="button" class="tool square" aria-label=${t(this.localize, "link")} title=${t(this.localize, "link")} aria-expanded=${this.linkOpen ? "true" : "false"} @mousedown=${keepSelection} @click=${() => {
              this.noteSelection();
              this.linkText = "";
              this.linkOpen = !this.linkOpen;
            }}>${ICON_LINK}</button>
            <span class="divider" aria-hidden="true"></span>
            ${this.hasDrive ? html`<button type="button" class="tool" @click=${() => this.openDrive(null)}>${t(this.localize, "attachFromDrive")}</button>` : nothing}
            <label class="tool">
              ${t(this.localize, "attachFile")}
              <input class="sr" type="file" multiple @change=${this.attach} />
            </label>
            <span class="spacer"></span>
            ${this.noCalendar
              ? nothing
              : html`<button type="button" class="tool square" aria-pressed=${this.slots ? "true" : "false"} aria-label=${t(this.localize, "timesThatWork")} title=${t(this.localize, "timesThatWork")} ?disabled=${!this.to.length || this.slotsBusy} @click=${this.toggleTimes}>${ICON_CALENDAR}</button>`}
          </div>
          ${this.linkOpen
            ? html`<div class="link-form" role="group" aria-label=${t(this.localize, "link")}>
                <label for="link-address">${t(this.localize, "linkAddress")}</label>
                <input
                  id="link-address"
                  type="url"
                  dir="ltr"
                  .value=${this.linkText}
                  @input=${(e: InputEvent) => (this.linkText = (e.target as HTMLInputElement).value)}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      this.addLink();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      this.linkOpen = false;
                      this.restore();
                    }
                  }}
                />
                <button type="button" class="secondary" @click=${() => (this.linkOpen = false)}>${t(this.localize, "cancel")}</button>
                <button type="button" class="primary" ?disabled=${!linkFrom(this.linkText)} @click=${() => this.addLink()}>${t(this.localize, "addLink")}</button>
              </div>`
            : nothing}
          <div
            id="text"
            class="editor"
            contenteditable="true"
            role="textbox"
            aria-multiline="true"
            aria-label=${t(this.localize, "message")}
            dir="auto"
            @input=${() => this.textChanged()}
            @keyup=${() => this.noteSelection()}
            @mouseup=${() => this.noteSelection()}
            @blur=${() => this.noteSelection()}
            @keydown=${(e: KeyboardEvent) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                this.noteSelection();
                this.linkOpen = true;
              }
            }}
            @paste=${(e: ClipboardEvent) => {
              // Pasted text comes in plain: no formats from elsewhere.
              e.preventDefault();
              document.execCommand("insertText", false, e.clipboardData?.getData("text/plain") ?? "");
            }}
          ></div>
          ${this.attachments.length || this.links.length
            ? html`<div class="files" role="group" aria-label=${t(this.localize, "attachments")}>
                ${this.links.map((l) => {
                  const kind = fileKind(l.name, l.mime, this.kindWords());
                  return html`<div class="file">
                    <span class="kind ${kind.tone}">${kind.text}</span>
                    <span class="what"><span dir="auto">${l.name}</span> <small>· ${t(this.localize, "driveLink")}</small></span>
                    <button
                      type="button"
                      aria-label=${t(this.localize, "removeAttachment", { name: l.name })}
                      @click=${() => {
                        this.links = this.links.filter((x) => x !== l);
                        this.edited();
                      }}
                    >
                      ×
                    </button>
                  </div>`;
                })}
                ${this.attachments.map((a) => {
                  const kind = fileKind(a.name, a.type, this.kindWords());
                  return html`<div class="file ${a.failed ? "failed" : ""}">
                    <span class="kind ${kind.tone}">${kind.text}</span>
                    <span class="what"><span dir="auto">${a.name}</span> <small>· ${a.failed ? t(this.localize, "uploadFailed") : a.blobId ? this.size(a.size) : t(this.localize, "uploading")}</small></span>
                    <button
                      type="button"
                      aria-label=${t(this.localize, "removeAttachment", { name: a.name })}
                      @click=${() => {
                        this.attachments = this.attachments.filter((x) => x !== a);
                        this.edited();
                      }}
                    >
                      ×
                    </button>
                  </div>`;
                })}
              </div>`
            : nothing}
          ${this.renderTimes()} ${this.warning()} ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
          ${this.addressless() ? html`<p class="error" role="status">${t(this.localize, "cannotSendNoAddress")}</p>` : nothing}
          <div class="foot">
            <div class="details">
              <label for="label">${t(this.localize, "label")}</label>
              <select
                id="label"
                @change=${(e: Event) => {
                  this.label = (e.target as HTMLSelectElement).value;
                  this.edited();
                }}
              >
                <option value="" ?selected=${!this.label}>${t(this.localize, "noLabel")}</option>
                ${this.labels.map((l) => html`<option value=${l.id} ?selected=${l.id === this.label}>${l.name}</option>`)}
              </select>
            </div>
            <span class="spacer"></span>
            <button type="button" class="secondary" aria-expanded=${this.laterOpen ? "true" : "false"} aria-controls="later" ?disabled=${this.blocked()} @click=${() => {
                this.laterAt = this.laterAt || localField(tomorrow);
                this.laterError = "";
                this.laterOpen = !this.laterOpen;
              }}>${t(this.localize, "sendLater")}</button>
            <button class="primary" type="submit" ?disabled=${this.blocked()}>${t(this.localize, "send")}</button>
          </div>
          ${this.laterOpen
                ? html`<div
                    class="later"
                    id="later"
                    role="group"
                    aria-label=${t(this.localize, "sendLater")}
                    @keydown=${(e: KeyboardEvent) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        this.laterOpen = false;
                      }
                    }}
                  >
                    <button type="button" class="secondary" ?disabled=${this.blocked()} @click=${() => this.send(tomorrow)}>${t(this.localize, "sendAt", { time: new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit" }).format(tomorrow) })}</button>
                    <span class="when">
                      <label for="later-at">${t(this.localize, "pickTime")}</label>
                      <input
                        id="later-at"
                        type="datetime-local"
                        min=${localField(new Date())}
                        .value=${this.laterAt}
                        @input=${(e: InputEvent) => (this.laterAt = (e.target as HTMLInputElement).value)}
                        @keydown=${(e: KeyboardEvent) => {
                          // Enter schedules; it does not send now.
                          if (e.key === "Enter") {
                            e.preventDefault();
                            this.sendPicked();
                          }
                        }}
                      />
                    </span>
                    ${this.laterError ? html`<p class="error" role="alert">${this.laterError}</p>` : nothing}
                    <button type="button" class="primary" ?disabled=${this.blocked() || !this.laterAt} @click=${() => this.sendPicked()}>${t(this.localize, "schedule")}</button>
                  </div>`
                : nothing}
        </form>
      </dialog>
      ${this.drive ? this.renderDrive(this.drive) : nothing}
    `;
  }

  /** Who it is from (a choice when one has several addresses), and how it goes. */
  private fromRow(identity: Identity | undefined, allHere: boolean) {
    if (!this.identitiesLoaded) return nothing;
    const how = identity
      ? html`<span class="how"><span class=${identity.ortusSigned ? "ok" : ""}>${identity.ortusSigned ? t(this.localize, "signed") : t(this.localize, "notSigned")}</span> · ${allHere ? t(this.localize, "staysInside") : t(this.localize, "tlsWhenOffered")}</span>`
      : html`<span class="how">${t(this.localize, "noIdentity")}</span>`;
    if (this.identities.length > 1) {
      return html`<div class="row from-row">
        <label class="row-label" for="from">${t(this.localize, "from")}</label>
        <select
          id="from"
          @change=${(e: Event) => {
            this.from = (e.target as HTMLSelectElement).value;
            this.edited();
          }}
        >
          ${this.identities.map((i) => html`<option value=${i.id} ?selected=${i.id === this.from}>${i.email}</option>`)}
        </select>
        ${how}
      </div>`;
    }
    return html`<div class="row from-row">
      <span class="row-label" aria-hidden="true">${t(this.localize, "from")}</span>
      <span class="address">${identity ? html`<span class="sr">${t(this.localize, "fromAddress", { address: identity.email })}</span><span aria-hidden="true">${identity.email}</span>` : nothing}</span>
      ${how}
    </div>`;
  }

  /** A recipients field: chips, the field, its suggestions. */
  private recipients(field: Field) {
    const people = this.list(field);
    const shown = this.suggestFor === field ? this.suggestions : [];
    return html`<div class="row">
      <label class="row-label" for=${field}>${t(this.localize, field)}</label>
      <div class="recipients">
        ${people.map(
          (p) => html`<span class="person" title=${p.email}>
            <span dir="auto">${p.name || p.email}</span>
            ${p.here === false ? html`<span class="outside-badge" title=${p.email.split("@")[1] ?? ""}>${t(this.localize, "outsideBadge")}</span>` : nothing}
            <button
              type="button"
              aria-label=${t(this.localize, "removeRecipient", { name: p.name || p.email })}
              @click=${() => {
                this.setList(
                  field,
                  people.filter((x) => x !== p),
                );
                this.edited();
              }}
            >
              ×
            </button>
          </span>`,
        )}
        <span class="entry">
        <input
          id=${field}
          class="plain"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded=${shown.length ? "true" : "false"}
          aria-controls="${field}-people"
          aria-activedescendant=${shown.length ? `${field}-person-${this.active}` : nothing}
          autocomplete="off"
          .value=${this.typing[field]}
          @input=${(e: InputEvent) => {
            this.typing = { ...this.typing, [field]: (e.target as HTMLInputElement).value };
            window.clearTimeout(this.suggestTimer);
            this.suggestTimer = window.setTimeout(() => void this.suggest(field), 150);
          }}
          @keydown=${(e: KeyboardEvent) => this.onKey(e, field)}
          @blur=${() => {
            const typed = this.typing[field].trim();
            if (ADDRESS.test(typed)) this.add(field, { name: null, email: typed });
            window.setTimeout(() => (this.suggestions = []), 150);
          }}
        />
        ${shown.length
          ? html`<ul id="${field}-people" role="listbox" aria-label=${t(this.localize, "suggestions")}>
              ${shown.map(
                (p, i) => html`<li
                  id="${field}-person-${i}"
                  role="option"
                  aria-selected=${i === this.active ? "true" : "false"}
                  @mousedown=${(e: Event) => {
                    e.preventDefault();
                    this.add(field, p);
                  }}
                >
                  <ortus-avatar class="mini ${tone(p.name || p.email)}" aria-hidden="true" .name=${p.name || p.email} .email=${p.email ?? ""}></ortus-avatar>
                  <span dir="auto">${p.name || p.email}</span>
                  <small dir="auto">${p.email} · ${p.here ? t(this.localize, "colleague") : t(this.localize, "outside")}</small>
                </li>`,
              )}
            </ul>`
          : nothing}
        </span>
      </div>
      ${field === "to" && !this.showBcc
        ? html`<button
            type="button"
            class="link-button"
            @click=${async () => {
              this.showBcc = true;
              await this.updateComplete;
              this.renderRoot.querySelector<HTMLInputElement>("#bcc")?.focus();
            }}
          >
            ${t(this.localize, "bcc")}
          </button>`
        : nothing}
    </div>`;
  }

  private renderDrive(drive: NonNullable<OrtusMailCompose["drive"]>) {
    const up = drive.path.length ? drive.path.slice(0, -1) : null;
    return html`<dialog class="picker" aria-labelledby="drive-title" @close=${() => (this.drive = null)}>
      <h2 id="drive-title">${t(this.localize, "attachFromDrive")}${drive.path.length ? html` · <span dir="auto">${drive.path[drive.path.length - 1]!.name}</span>` : nothing}</h2>
      ${drive.items === null
        ? html`<p class="quiet" role="status">${t(this.localize, "loading")}</p>`
        : drive.items.length
          ? html`<ul>
              ${drive.items.map((item) => {
                const folder = item.kind === "folder";
                const kind = fileKind(item.name, item.mime ?? "", this.kindWords());
                return html`<li>
                  <button type="button" @click=${() => (folder ? this.openDrive(item, drive.path) : this.pickDrive(item))}>
                    ${folder ? html`<span class="kind">${ICON_FOLDER}</span>` : html`<span class="kind ${kind.tone}">${kind.text}</span>`}
                    <span dir="auto">${item.name}</span>
                  </button>
                </li>`;
              })}
            </ul>`
          : html`<p class="quiet">${t(this.localize, "driveEmpty")}</p>`}
      ${drive.error ? html`<p class="error" role="alert">${drive.error}</p>` : nothing}
      <div class="row-end">
        ${up ? html`<button type="button" class="secondary" @click=${() => this.openDrive(null, up)}>${t(this.localize, "driveUp")}</button>` : html`<span></span>`}
        <button type="button" class="secondary" @click=${() => (this.drive = null)}>${t(this.localize, "cancel")}</button>
      </div>
    </dialog>`;
  }

  private warning() {
    const p = this.problem;
    if (p.ok) return nothing;
    const label = this.labels.find((l) => l.id === (p.label ?? this.label))?.name ?? p.label ?? this.label;
    if (p.problem === "needs_reason") {
      return html`<div class="warning" role="status">
        <p>${t(this.localize, "reasonNeeded", { label, address: p.address ?? "" })}</p>
        <label for="reason">${t(this.localize, "reason")}</label>
        <textarea
          id="reason"
          .value=${this.reason}
          @input=${(e: InputEvent) => {
            this.reason = (e.target as HTMLTextAreaElement).value;
          }}
        ></textarea>
      </div>`;
    }
    const text =
      p.problem === "policy"
        ? t(this.localize, "labelForbids", { label, address: p.address ?? "" })
        : p.problem === "bad_recipient"
          ? t(this.localize, "badAddress", { address: p.address ?? "" })
          : t(this.localize, "noIdentity");
    return html`<div class="warning stop" role="alert"><p>${text}</p></div>`;
  }
}
