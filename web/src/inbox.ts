// The inbox (board MailInbox): folders (Needs you, More folders) and
// labels, the list with its Filter menu (and the catch-up card on top of
// Needs you), and the thread being read with Done, Snooze and More, its
// files as cards and a reply that opens out; with no mail open, the day's
// agenda.
import { ApiError, LitElement, LocalizeController, call, controls, css, customElement, html, me, nothing, repeat, state, svg, type Me } from "ortus-kit";
import { t } from "./i18n.js";
import { LIST_PROPERTIES, MethodError, READ_PROPERTIES, deliveryState, jmap, labelsOf, type Email, type EmailAddress, type Invite, type Mailbox } from "./jmap.js";
import type { MailKey } from "./locales/en.js";
import { calendarInstalled, driveInstalled, navigate, toast } from "./events.js";
import { closeOnLeave, focusFirstItem, menuKeys } from "./menu.js";

const ICON_SEARCH = svg`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
const ICON_BACK = svg`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>`;
const ICON_FILTER = svg`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>`;
const ICON_CHEVRON = svg`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;

interface Folder {
  role: string;
  key: MailKey;
  count: "unread" | "total" | "needs" | null;
}

/** The folders always shown; "needs" is Needs you (not a mailbox). */
const FOLDERS: Folder[] = [
  { role: "inbox", key: "inbox", count: "unread" },
  { role: "needs", key: "needsYou", count: "needs" },
  { role: "sent", key: "sent", count: null },
  { role: "drafts", key: "drafts", count: "total" },
  { role: "archive", key: "archive", count: null },
];

/** The folders under "More folders" (with the person's own). */
const MORE_FOLDERS: Folder[] = [
  { role: "today", key: "today", count: null },
  { role: "snoozed", key: "snoozed", count: "total" },
  { role: "scheduled", key: "scheduled", count: "total" },
  { role: "junk", key: "junk", count: "unread" },
  { role: "trash", key: "trash", count: null },
];

const TABS = [
  { id: "important", key: "tabImportant" },
  { id: "other", key: "tabOther" },
  { id: "feeds", key: "tabFeeds" },
] as const;

type Tab = (typeof TABS)[number]["id"];

/** Where the person is: folder (a role, "needs" or a mailbox id), label, filter, search, thread. */
interface Place {
  box: string;
  label: string | null;
  tab: Tab;
  q: string;
  thread: string | null;
}

function readPlace(): Place {
  const p = new URLSearchParams(location.search);
  const tab = p.get("tab");
  return {
    box: p.get("box") ?? "inbox",
    label: p.get("label"),
    tab: TABS.some((x) => x.id === tab) ? (tab as Tab) : "important",
    q: p.get("q") ?? "",
    thread: p.get("thread"),
  };
}


/** A stable colour for a name (one of six). */
function tone(text: string): string {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `tone${h % 6}`;
}

/** An event of the day, from the calendar app. */
interface AgendaItem {
  uid: string;
  summary: string;
  start: number;
  end: number;
  allDay: boolean;
  answer: string | null;
}

/** An invitation still waiting for the person's answer. */
function waiting(inv: Invite | null | undefined): boolean {
  return Boolean(inv && inv.method !== "REPLY" && inv.method !== "CANCEL" && !inv.cancelled && inv.inCalendar && inv.answer === "NEEDS-ACTION");
}

function who(a: EmailAddress | undefined | null): string {
  return a?.name || a?.email || "";
}

/** Snooze choices: later today, tomorrow morning, next Monday morning. */
function snoozeTimes(now = new Date()): { key: MailKey; at: Date }[] {
  const later = new Date(now);
  if (now.getHours() < 17) later.setHours(18, 0, 0, 0);
  else later.setTime(now.getTime() + 3 * 3_600_000);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  const week = new Date(now);
  week.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7));
  week.setHours(8, 0, 0, 0);
  return [
    { key: "laterToday", at: later },
    { key: "tomorrow", at: tomorrow },
    { key: "nextWeek", at: week },
  ];
}

function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

@customElement("ortus-mail-inbox")
export class OrtusMailInbox extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: block;
        box-sizing: border-box;
        block-size: 100%;
        min-block-size: 0;
      }
      .sr {
        position: absolute;
        inline-size: 1px;
        block-size: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* Board MailInbox: folders, the list and the reader side by side,
         parted by thin lines. */
      .columns {
        display: grid;
        grid-template-columns: 216px minmax(300px, 360px) minmax(0, 1fr);
        min-block-size: var(--ortus-screen, 100%);
        box-sizing: border-box;
        align-items: stretch;
      }
      nav.folders {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding-block: 20px;
        padding-inline: 12px;
        border-inline-end: 1px solid var(--ortus-line);
        box-sizing: border-box;
        min-inline-size: 0;
      }
      .new {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        block-size: 44px;
        padding-inline: 14px;
        margin-block-end: 14px;
        border-radius: 10px;
        background: var(--ortus-accent);
        color: var(--ortus-bg);
        font-weight: 600;
        font-size: 14px;
        text-decoration: none;
      }
      .folder {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-block-size: 40px;
        padding-block: 8px;
        padding-inline: 12px;
        box-sizing: border-box;
        border-radius: 8px;
        border: 0;
        background: none;
        color: var(--ortus-text-2);
        font: inherit;
        font-size: 14px;
        text-align: start;
        cursor: pointer;
        text-decoration: none;
        transition: background calc(120ms * var(--ortus-motion, 1));
      }
      .folder:hover {
        background: var(--ortus-hover);
      }
      .folder[aria-current="page"] {
        background: var(--ortus-current);
        color: var(--ortus-text);
      }
      .folder .count {
        color: var(--ortus-text-2);
        font-size: 13px;
      }
      .folder[aria-current="page"] .count {
        color: var(--ortus-text-2);
      }
      .folder.more-toggle {
        color: var(--ortus-text-3);
      }
      .folder.more-toggle svg {
        flex: none;
        transition: rotate calc(150ms * var(--ortus-motion, 1));
      }
      .folder.more-toggle[aria-expanded="true"] svg {
        rotate: 180deg;
      }
      .more-folders {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding-inline-start: 8px;
      }
      .more-folders[hidden] {
        display: none;
      }
      .labels-head {
        margin-block: 18px 6px;
        margin-inline: 12px;
        color: var(--ortus-text-3);
        font-size: 12px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.06em;
      }
      .dot {
        inline-size: 8px;
        block-size: 8px;
        border-radius: 50%;
        margin-inline-end: 10px;
        flex: none;
      }
      .folder .name {
        display: flex;
        align-items: center;
      }
      section.list {
        display: flex;
        flex-direction: column;
        min-inline-size: 0;
        border-inline-end: 1px solid var(--ortus-line);
      }
      .list-head {
        display: flex;
        align-items: center;
        gap: 10px;
        padding-block: 18px 12px;
        padding-inline: 18px;
      }
      .list-head h1 {
        margin: 0;
        flex: 1;
        min-inline-size: 0;
        font-size: 22px;
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .list-head .filtered {
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .search {
        display: flex;
        align-items: center;
        gap: 10px;
        box-sizing: border-box;
        block-size: 40px;
        margin-block: 0 12px;
        margin-inline: 18px;
        padding-inline: 12px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-strong);
        background: var(--ortus-field);
        color: var(--ortus-text-3);
      }
      .search input {
        flex: 1;
        min-inline-size: 0;
        border: 0;
        background: none;
        color: var(--ortus-text);
        font: inherit;
        font-size: 14px;
      }
      .search input:focus {
        outline: none;
      }
      .search:focus-within {
        border-color: var(--ortus-accent);
      }
      ul.items {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      ul.items > li + li .item {
        border-block-start: 1px solid var(--ortus-line);
      }
      .catchup {
        margin-block: 0 12px;
        margin-inline: 18px;
        padding-block: 14px;
        padding-inline: 16px;
        border-radius: 14px;
        border: 1px solid var(--ortus-line-strong);
        background: var(--ortus-surface);
      }
      .catchup .head {
        margin-block: 0 6px;
        margin-inline: 0;
        font-size: 13px;
        color: var(--ortus-text-3);
      }
      .catchup .head strong {
        color: var(--ortus-accent);
        font-weight: 600;
      }
      .catchup p {
        margin: 0;
        font-size: 14px;
        line-height: 1.5;
      }
      .wrap {
        position: relative;
      }
      .icon {
        display: grid;
        place-items: center;
        inline-size: 40px;
        block-size: 40px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-strong);
        background: transparent;
        color: var(--ortus-text-2);
        cursor: pointer;
        font: inherit;
        font-size: 16px;
      }
      .icon:hover,
      .text-button:hover {
        background: var(--ortus-hover);
      }
      .text-button {
        block-size: 40px;
        padding-inline: 14px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-strong);
        background: transparent;
        color: var(--ortus-text);
        font: inherit;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
      }
      .item {
        display: block;
        inline-size: 100%;
        box-sizing: border-box;
        padding-block: 14px;
        padding-inline: 18px;
        border: 0;
        border-inline-start: 3px solid transparent;
        background: none;
        color: var(--ortus-text-2);
        font: inherit;
        text-align: start;
        cursor: pointer;
      }
      .item:hover {
        background: var(--ortus-hover);
      }
      .item[aria-current="true"] {
        background: var(--ortus-accent-soft);
        border-inline-start-color: var(--ortus-accent);
      }
      .item .line {
        display: flex;
        align-items: baseline;
        gap: 8px;
        min-inline-size: 0;
      }
      .item .from {
        flex: 1;
        min-inline-size: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 14px;
      }
      .item .time {
        flex: none;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .item .subject {
        display: block;
        margin-block-start: 2px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 14px;
      }
      .item .snippet {
        flex: 1;
        min-inline-size: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .item.unread {
        color: var(--ortus-text);
      }
      .item.unread .from {
        font-weight: 600;
      }
      .item.unread .subject {
        font-weight: 500;
      }
      .outside-badge {
        display: inline-block;
        margin-inline-start: 4px;
        padding-block: 1px;
        padding-inline: 5px;
        border-radius: 4px;
        border: 1px solid color-mix(in srgb, var(--ortus-orange) 45%, transparent);
        color: var(--ortus-orange);
        font-size: 11px;
        font-weight: 600;
        vertical-align: 1px;
      }
      .tone0 { background: var(--ortus-orange); }
      .tone1 { background: #9aa3b5; }
      .tone2 { background: var(--ortus-accent); }
      .tone3 { background: var(--ortus-teal); }
      .tone4 { background: var(--ortus-lime); }
      .tone5 { background: #c9a7ff; }
      .avatar {
        display: grid;
        place-items: center;
        inline-size: 40px;
        block-size: 40px;
        border-radius: 50%;
        font-size: 14px;
        font-weight: 600;
        color: var(--ortus-bg);
        flex: none;
      }
      .chip {
        display: inline-block;
        flex: none;
        padding-block: 1px;
        padding-inline: 7px;
        border-radius: 6px;
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
      }
      .chip.failed { background: #3a1c22; color: var(--ortus-red); }
      .chip.trying { background: #3a2a1c; color: var(--ortus-orange); }
      .chip.tone0 { background: #3a2a1c; color: var(--ortus-orange); }
      .chip.tone1 { background: #252a35; color: var(--ortus-text-2); }
      .chip.tone2 { background: #232a4d; color: var(--ortus-accent); }
      .chip.tone3 { background: #163331; color: var(--ortus-teal); }
      .chip.tone4 { background: #2c3519; color: var(--ortus-lime); }
      .chip.tone5 { background: #30264a; color: #c9a7ff; }
      .chip.invite {
        background: color-mix(in srgb, var(--ortus-teal) 18%, transparent);
        color: var(--ortus-teal);
      }
      .dot.tone0 { background: var(--ortus-orange); }
      .dot.tone1 { background: #9aa3b5; }
      .dot.tone2 { background: var(--ortus-accent); }
      .dot.tone3 { background: var(--ortus-teal); }
      .dot.tone4 { background: var(--ortus-lime); }
      .dot.tone5 { background: #c9a7ff; }
      .delivery {
        margin-block-start: 16px;
        padding-block: 12px;
        padding-inline: 16px;
        border: 1px solid var(--ortus-line);
        border-radius: 12px;
        display: grid;
        gap: 8px;
        font-size: 14px;
      }
      .delivery p { margin: 0; display: flex; gap: 8px; }
      .delivery small { display: block; color: var(--ortus-text-3); }
      .delivery .sent span:first-child { color: var(--ortus-teal); }
      .delivery .bounced { color: var(--ortus-red); }
      .delivery .deferred span:first-child, .delivery .queued span:first-child { color: var(--ortus-orange); }
      .delivery .again { justify-self: start; }
      .reader {
        display: flex;
        flex-direction: column;
        gap: 16px;
        padding-block: 22px;
        padding-inline: 28px;
        min-inline-size: 0;
        box-sizing: border-box;
      }
      .reader .title {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
      }
      .reader h2 {
        margin: 0;
        flex: 1 1 300px;
        min-inline-size: 0;
        font-size: 22px;
        font-weight: 600;
        line-height: 1.25;
        overflow-wrap: anywhere;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .menu {
        position: absolute;
        inset-block-start: calc(100% + 6px);
        inset-inline-end: 0;
        z-index: 3;
        display: flex;
        flex-direction: column;
        min-inline-size: 240px;
        max-block-size: 70vh;
        overflow-y: auto;
        padding: 6px;
        border-radius: 12px;
        border: 1px solid var(--ortus-glass-line);
        background: var(--ortus-glass-strong);
        backdrop-filter: blur(16px);
        box-shadow: var(--ortus-glass-shadow);
      }
      .menu.start {
        inset-inline-end: auto;
        inset-inline-start: 0;
      }
      .menu button {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        min-block-size: 40px;
        padding-block: 8px;
        padding-inline: 12px;
        border: 0;
        border-radius: 8px;
        background: none;
        color: var(--ortus-text);
        font: inherit;
        font-size: 14px;
        text-align: start;
        cursor: pointer;
      }
      .menu button:hover,
      .menu button:focus-visible {
        background: var(--ortus-hover);
        outline: none;
      }
      .menu small,
      .menu .menu-head {
        color: var(--ortus-text-3);
      }
      .menu .menu-head {
        margin-block: 8px 2px;
        margin-inline: 12px;
        font-size: 12px;
        font-weight: 600;
      }
      .menu hr {
        inline-size: 100%;
        margin-block: 4px;
        border: 0;
        border-block-start: 1px solid var(--ortus-line-strong);
      }
      .menu [aria-checked="true"]::after {
        content: "✓";
        color: var(--ortus-accent);
      }
      .banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding-block: 12px;
        padding-inline: 16px;
        border-radius: 12px;
        background: #1c2240;
        font-size: 14px;
      }
      .banner.bad {
        background: #2a1617;
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        margin: 0;
        font-size: 13px;
        color: var(--ortus-text-3);
      }
      article {
        border-block-start: 1px solid var(--ortus-line);
        padding-block-start: 16px;
      }
      article:first-of-type {
        border-block-start: 0;
        padding-block-start: 0;
      }
      .sender {
        display: flex;
        gap: 12px;
        align-items: center;
        margin-block-end: 16px;
      }
      .sender > span {
        flex: 1;
        min-inline-size: 0;
      }
      .sender .name {
        font-weight: 600;
        font-size: 14px;
        overflow-wrap: anywhere;
      }
      .sender .address,
      .sender .to,
      .sender .time {
        color: var(--ortus-text-3);
        font-size: 13px;
        font-weight: 400;
      }
      .verified {
        color: var(--ortus-teal);
      }
      .body {
        margin: 0;
        max-inline-size: 680px;
        color: var(--ortus-text);
        font: inherit;
        font-size: 15px;
        line-height: 1.6;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .collapsed {
        cursor: pointer;
      }
      .collapsed .sender {
        margin-block-end: 0;
      }
      .collapsed .preview {
        color: var(--ortus-text-3);
        font-size: 14px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .files {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-block-start: 16px;
      }
      .file {
        display: flex;
        align-items: center;
        gap: 10px;
        min-block-size: 44px;
        box-sizing: border-box;
        max-inline-size: 100%;
        padding-block: 10px;
        padding-inline: 14px;
        border-radius: 12px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
        color: var(--ortus-text);
        text-decoration: none;
        font-size: 14px;
      }
      .file:hover {
        border-color: var(--ortus-line-strong);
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
      .file .file-name {
        min-inline-size: 0;
        overflow-wrap: anywhere;
      }
      .file small {
        flex: none;
        color: var(--ortus-text-3);
        font-size: 12px;
      }
      .reply {
        display: flex;
        gap: 10px;
        align-items: center;
        margin-block-start: auto;
        padding-block: 8px;
        padding-inline: 16px 8px;
        border-radius: 14px;
        border: 1px solid var(--ortus-line-strong);
        background: var(--ortus-surface);
      }
      .reply textarea {
        flex: 1;
        min-inline-size: 0;
        min-block-size: 24px;
        max-block-size: 320px;
        padding-block: 8px;
        border: 0;
        background: none;
        color: var(--ortus-text);
        font: inherit;
        font-size: 15px;
        line-height: 1.5;
        resize: none;
        field-sizing: content;
      }
      .reply textarea:focus {
        outline: none;
      }
      .reply:focus-within {
        border-color: var(--ortus-accent);
      }
      .reply.open {
        flex-direction: column;
        align-items: stretch;
        padding: 12px;
        padding-inline-start: 16px;
      }
      .reply.open textarea {
        min-block-size: 120px;
      }
      .reply .reply-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        justify-content: flex-end;
      }
      .send {
        block-size: 44px;
        padding-inline: 18px;
        border-radius: 10px;
        border: 0;
        background: var(--ortus-accent);
        color: var(--ortus-bg);
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
      }
      .send:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .note {
        margin: 0;
        font-size: 14px;
        color: var(--ortus-text-2);
      }
      .note.error {
        color: var(--ortus-red);
      }
      .agenda {
        max-inline-size: 520px;
      }
      .agenda .head {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        margin-block-end: 12px;
      }
      .agenda h2 {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
      }
      .agenda .date {
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .events {
        display: grid;
        gap: 10px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .event {
        display: grid;
        gap: 6px;
        padding: 16px;
        border-radius: 14px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
        color: var(--ortus-text);
        text-decoration: none;
      }
      .event.next {
        border-color: var(--ortus-line-strong);
        border-inline-start: 2px solid var(--ortus-accent);
        background: var(--ortus-current);
      }
      .event small {
        font-size: 13px;
        color: var(--ortus-text-3);
      }
      .event strong {
        font-size: 15px;
        font-weight: 600;
      }
      .invite {
        display: grid;
        gap: 16px;
        margin-block: 20px;
        padding: 20px;
        border-radius: 16px;
        border: 1px solid var(--ortus-line-strong);
      }
      .invite .when {
        display: flex;
        gap: 16px;
        align-items: center;
      }
      .invite .day {
        display: grid;
        place-items: center;
        inline-size: 52px;
        block-size: 52px;
        border-radius: 12px;
        background: var(--ortus-current);
      }
      .invite .day small {
        font-size: 12px;
        color: var(--ortus-accent);
        font-weight: 600;
      }
      .invite .day strong {
        font-size: 20px;
      }
      .invite p {
        margin-block: 4px 0;
        margin-inline: 0;
        font-size: 14px;
        color: var(--ortus-text-2);
      }
      .invite .free {
        color: var(--ortus-teal);
      }
      .invite .busy {
        color: var(--ortus-orange);
      }
      .invite .answers {
        display: flex;
        gap: 8px;
      }
      .invite-note {
        margin-block: 16px;
        color: var(--ortus-text-2);
        font-size: 14px;
      }
      .quiet {
        margin: 0;
        padding: 18px;
        border-radius: 14px;
        background: var(--ortus-surface);
        color: var(--ortus-text-3);
        font-size: 14px;
        line-height: 1.5;
      }
      .empty {
        margin-inline: 18px;
        padding-block: 40px;
        padding-inline: 24px;
        border-radius: 18px;
        border: 1px dashed var(--ortus-line-strong);
        text-align: center;
      }
      .empty h3 {
        margin-block: 0 6px;
        margin-inline: 0;
        font-size: 17px;
      }
      .empty p {
        margin: 0;
        color: var(--ortus-text-2);
        font-size: 14px;
      }
      .skeleton {
        block-size: 64px;
        margin-block: 0 4px;
        margin-inline: 18px;
        border-radius: 14px;
        background: var(--ortus-surface);
      }
      .back {
        display: none;
      }
      @media (max-width: 960px) {
        .columns {
          grid-template-columns: minmax(0, 1fr);
        }
        /* The folders are a strip that scrolls sideways above the list. */
        nav.folders {
          flex-direction: row;
          align-items: center;
          gap: 6px;
          padding-block: 12px;
          padding-inline: 16px;
          border-inline-end: 0;
          border-block-end: 1px solid var(--ortus-line);
          overflow-x: auto;
          scrollbar-width: none;
        }
        nav.folders > *,
        .more-folders > * {
          flex: none;
        }
        .more-folders {
          flex-direction: row;
          gap: 6px;
          padding-inline-start: 0;
        }
        .more-folders[hidden] {
          display: none;
        }
        nav.folders .new {
          margin-block-end: 0;
        }
        nav.folders .folder {
          block-size: 44px;
        }
        .labels-head {
          display: none;
        }
        section.list {
          border-inline-end: 0;
        }
      }
      /* A phone: the list, or the thread with a way back to it. */
      @media (max-width: 720px) {
        .columns.reading nav.folders,
        .columns.reading section.list,
        .columns:not(.reading) .reader {
          display: none;
        }
        .list-head {
          padding-inline: 16px;
        }
        .search {
          margin-inline: 16px;
          block-size: 44px;
        }
        .catchup,
        .empty,
        .skeleton {
          margin-inline: 16px;
        }
        .item {
          padding-inline: 16px;
        }
        .back {
          display: inline-flex;
          align-items: center;
          align-self: flex-start;
          gap: 6px;
          block-size: 44px;
          margin-block: -8px 0;
          margin-inline: -8px 0;
          padding-inline: 8px 12px;
          border: 0;
          border-radius: 10px;
          background: none;
          color: var(--ortus-text);
          font: inherit;
          font-size: 15px;
          cursor: pointer;
        }
        :host(:dir(rtl)) .back svg {
          scale: -1 1;
        }
        .reader {
          padding-block: 16px;
          padding-inline: 16px;
        }
        .reader h2 {
          font-size: 20px;
          flex: 1 1 100%;
        }
        .icon,
        .text-button,
        .send {
          min-inline-size: 44px;
          block-size: 44px;
        }
        .menu {
          min-inline-size: min(260px, calc(100vw - 32px));
        }
        .menu button {
          min-block-size: 44px;
        }
        .banner,
        .invite .answers {
          flex-wrap: wrap;
        }
        .sender .address {
          display: block;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .file {
          min-inline-size: 0;
        }
        .reply {
          padding-inline: 14px 6px;
          padding-block: 6px;
        }
      }
    `,
  ];

  private readonly localize = new LocalizeController(this);

  @state() private place: Place = readPlace();
  @state() private boxes: Mailbox[] = [];
  @state() private emails: Email[] | undefined;
  @state() private labels: string[] = [];
  @state() private catchUp: Email[] = [];
  /** Alerts since the previous visit, and when that was (the server's). */
  @state() private catchAlerts: { title: string; path: string }[] = [];
  @state() private catchSince: number | null = null;
  @state() private thread: Email[] | undefined;
  @state() private expanded = new Set<string>();
  @state() private failed = false;
  @state() private replyText = "";
  @state() private replyNote: { error: boolean; text: string } | null = null;
  @state() private sending = false;
  @state() private scheduled: { id: string; emailId: string; sendAt: string; ortusState: string; ortusError: string | null }[] = [];
  /** Which menu is open: the list's Filter, the thread's Snooze or More. */
  @state() private menu: "filter" | "snooze" | "more" | null = null;
  /** "More folders" opened or closed by hand (null: open when one of them is shown). */
  @state() private moreFolders: boolean | null = null;
  /** The reply opened out from its one line. */
  @state() private replyOpen = false;
  /** What is in Needs you (ids, newest first), and the installation's own mail domains. */
  @state() private needs: string[] = [];
  @state() private domains: string[] = [];

  private closeMenu = (): void => {
    this.menu = null;
  };

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    super.updated?.(changed);
    // A menu that just opened puts focus on its first item.
    if (changed.has("menu") && this.menu) focusFirstItem(this.renderRoot, `.${this.menu}-menu`);
  }

  /** Today's events, from the calendar (null: no calendar app). */
  @state() private agenda: AgendaItem[] | null = null;
  @state() private now = Date.now();
  /** For each invitation shown, what else is on at that time. */
  @state() private overlaps = new Map<string, string[]>();
  @state() private answering = "";
  @state() private hasDrive = false;
  private agendaTimer: number | undefined;
  private person: Me | undefined;
  private events: EventSource | undefined;
  private loads = 0;
  private reloadTimer: number | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("popstate", this.onPop);
    void this.start();
    void this.loadAgenda();
    void driveInstalled().then((on) => (this.hasDrive = on));
    this.agendaTimer = window.setInterval(() => {
      this.now = Date.now();
      void this.loadAgenda();
    }, 60_000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("popstate", this.onPop);
    window.clearInterval(this.agendaTimer);
    this.events?.close();
    this.events = undefined;
  }

  private readonly onPop = (): void => {
    // Compose opens over the inbox: the place behind it stays as it was.
    if (location.pathname !== "/mail") return;
    this.place = readPlace();
    void this.load(true);
  };

  private async start(): Promise<void> {
    this.person = await me().catch(() => undefined);
    await this.load();
    // Changes (new mail, another device) arrive as they happen.
    this.events = new EventSource("/api/v1/mail/web/events");
    let first = true;
    this.events.addEventListener("state", () => {
      if (first) {
        first = false;
        return;
      }
      window.clearTimeout(this.reloadTimer);
      this.reloadTimer = window.setTimeout(() => void this.load(true), 200);
    });
  }

  private go(change: Partial<Place>): void {
    this.place = { ...this.place, ...change };
    const p = new URLSearchParams();
    if (this.place.box !== "inbox") p.set("box", this.place.box);
    if (this.place.label) p.set("label", this.place.label);
    if (this.place.tab !== "important") p.set("tab", this.place.tab);
    if (this.place.q) p.set("q", this.place.q);
    if (this.place.thread) p.set("thread", this.place.thread);
    const query = p.toString();
    history.pushState(null, "", `/mail${query ? `?${query}` : ""}`);
    void this.load();
  }

  private boxId(role: string): string | undefined {
    return this.boxes.find((b) => b.role === role)?.id;
  }

  /** The filter for the list as the person has it now. */
  private filter(): Record<string, unknown> {
    const { box, label, tab, q } = this.place;
    const all: Record<string, unknown>[] = [];
    if (q) all.push({ text: q });
    if (label) {
      all.push({ hasKeyword: label });
    } else if (box === "today") {
      all.push({ inMailbox: this.boxId("inbox"), after: new Date(startOfToday()).toISOString().replace(/\.\d+Z$/, "Z") });
    } else if (box === "scheduled") {
      all.push({ inMailbox: this.boxId("drafts") });
    } else if (!q) {
      const id = this.boxes.find((b) => b.id === box || b.role === box)?.id;
      if (id) all.push({ inMailbox: id });
      if (box === "inbox") all.push({ ortusCategory: tab });
    }
    return all.length === 1 ? all[0]! : { operator: "AND", conditions: all };
  }

  private async load(quiet = false): Promise<void> {
    const ticket = ++this.loads;
    try {
      if (!quiet) this.failed = false;
      const [first, needs] = await Promise.all([
        jmap([
          ["Mailbox/get", {}, "b"],
          ["EmailSubmission/get", { ids: null }, "sub"],
          ["Email/query", { filter: { notKeyword: "$deleted" }, limit: 500 }, "k"],
          ["Email/get", { "#ids": { resultOf: "k", name: "Email/query", path: "/ids" }, properties: ["keywords"] }, "kw"],
        ]),
        call<{ ids: string[]; domains: string[] }>("GET", "/mail/needs-you").catch(() => ({ ids: [] as string[], domains: this.domains })),
      ]);
      if (ticket !== this.loads) return;
      this.needs = needs.ids;
      this.domains = needs.domains;
      this.boxes = (first.b!.list as Mailbox[]) ?? [];
      const seen = new Set<string>();
      for (const e of (first.kw!.list as Email[]) ?? []) for (const l of labelsOf(e)) seen.add(l);
      this.labels = [...seen].sort();
      this.scheduled = (first.sub!.list as OrtusMailInbox["scheduled"]) ?? [];
      const byId = !this.place.q && !this.place.label && (this.place.box === "scheduled" || this.place.box === "needs");
      let emails: Email[];
      if (byId) {
        // Scheduled and Needs you are lists of messages, not folders.
        // At most what one Email/get takes (500).
        const ids = (this.place.box === "needs" ? this.needs : this.scheduled.map((x) => x.emailId)).slice(0, 500);
        const got = ids.length ? await jmap([["Email/get", { ids, properties: LIST_PROPERTIES }, "s"]]) : { s: { list: [] } };
        if (ticket !== this.loads) return;
        emails = ((got.s!.list as Email[]) ?? []).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
      } else {
        const answers = await jmap([
          ["Email/query", { filter: this.filter(), sort: [{ property: "receivedAt", isAscending: false }], collapseThreads: true, limit: 100 }, "q"],
          ["Email/get", { "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: LIST_PROPERTIES }, "l"],
        ]);
        if (ticket !== this.loads) return;
        emails = (answers.l!.list as Email[]) ?? [];
      }
      this.emails = emails;
      // The catch-up card sits on top of Needs you, and tells what is in it.
      this.catchUp = this.place.box === "needs" && byId ? emails : this.catchUp;
      if (this.place.box === "needs" && this.catchSince === null) {
        void call<{ since: number; alerts: { title: string; path: string }[] }>("GET", "/mail/catch-up")
          .then((r) => {
            this.catchSince = r.since;
            this.catchAlerts = r.alerts;
          })
          .catch(() => undefined);
      }
      if (this.place.thread) await this.openThread(this.place.thread, ticket);
      else this.thread = undefined;
    } catch (e) {
      if (ticket === this.loads) this.failed = true;
      console.warn("mail: could not load", e);
    }
  }

  /** Today's events, for the agenda column. */
  private async loadAgenda(): Promise<void> {
    const from = startOfToday();
    if (!(await calendarInstalled())) {
      this.agenda = null;
      return;
    }
    try {
      const r = await call<{ events: AgendaItem[] }>("GET", `/calendar/events?from=${from}&to=${from + 86_400_000}`);
      this.agenda = r.events.filter((e) => e.answer !== "DECLINED").sort((a, b) => a.start - b.start);
    } catch {
      this.agenda = null;
    }
  }

  /** What else is on when each invitation in the thread is. */
  private async findOverlaps(messages: Email[]): Promise<void> {
    const found = new Map<string, string[]>();
    if (!(await calendarInstalled())) return;
    for (const m of messages) {
      const inv = m.ortusInvite;
      if (!inv?.start || !inv.end || inv.method === "REPLY" || inv.cancelled) continue;
      try {
        const r = await call<{ events: AgendaItem[] }>("GET", `/calendar/events?from=${inv.start}&to=${inv.end}`);
        found.set(m.id, r.events.filter((e) => e.uid !== inv.uid && e.answer !== "DECLINED").map((e) => e.summary));
      } catch {
        /* no calendar */
      }
    }
    this.overlaps = found;
  }

  private async saveToDrive(blobId: string, name: string, type: string): Promise<void> {
    try {
      await call("POST", "/mail/web/save-to-drive", { blobId, name, type });
      toast({ text: t(this.localize, "savedToDrive", { name }) });
    } catch (e) {
      toast({ text: e instanceof ApiError ? e.message : t(this.localize, "sendFailed") });
    }
  }

  private async answerInvite(m: Email, answer: string): Promise<void> {
    this.answering = m.id;
    this.replyNote = null;
    try {
      const done = await call<{ answer: string | null }>("POST", `/mail/messages/${encodeURIComponent(m.id)}/rsvp`, { answer });
      this.thread = this.thread?.map((x) => (x.id === m.id && x.ortusInvite ? { ...x, ortusInvite: { ...x.ortusInvite, answer: done.answer } } : x));
      void this.loadAgenda();
      void this.load(true);
    } catch (e) {
      this.replyNote = { error: true, text: e instanceof ApiError ? e.message : t(this.localize, "sendFailed") };
    } finally {
      this.answering = "";
    }
  }

  private async openThread(threadId: string, ticket: number): Promise<void> {
    const r = await jmap([
      ["Thread/get", { ids: [threadId] }, "t"],
      ["Email/get", { "#ids": { resultOf: "t", name: "Thread/get", path: "/list/*/emailIds" }, properties: READ_PROPERTIES, fetchTextBodyValues: false }, "e"],
    ]);
    if (ticket !== this.loads) return;
    const messages = ((r.e!.list as Email[]) ?? []).filter((m) => !m.keywords.$deleted);
    if (this.thread?.[0]?.threadId !== threadId) {
      // The newest and the unread are open; the rest folded.
      this.expanded = new Set(messages.filter((m, i) => i === messages.length - 1 || !m.keywords.$seen).map((m) => m.id));
      this.replyText = "";
      this.replyOpen = false;
      this.replyNote = null;
      this.menu = null;
    }
    this.thread = messages;
    void this.findOverlaps(messages);
    const unread = messages.filter((m) => !m.keywords.$seen);
    if (unread.length) {
      const update: Record<string, unknown> = {};
      for (const m of unread) update[m.id] = { "keywords/$seen": true };
      await jmap([["Email/set", { update }, "s"]]);
    }
  }

  private when(iso: string): string {
    const date = new Date(iso);
    const lang = document.documentElement.lang || "en";
    if (date.getTime() >= startOfToday()) return new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit" }).format(date);
    if (date.getTime() >= startOfToday() - 6 * 86_400_000) return new Intl.DateTimeFormat(lang, { weekday: "short" }).format(date);
    return new Intl.DateTimeFormat(lang, { day: "numeric", month: "short" }).format(date);
  }

  /** The time shown in the list: when it comes or goes, for Scheduled. */
  private timeFor(e: Email): string {
    const pending = this.scheduled.find((x) => x.emailId === e.id);
    return pending && this.place.box === "scheduled" ? this.when(pending.sendAt) : this.when(e.receivedAt);
  }

  private size(bytes: number): string {
    const lang = document.documentElement.lang || "en";
    const [value, unit] = bytes >= 1_000_000 ? [bytes / 1_000_000, "megabyte"] : [Math.max(1, Math.round(bytes / 1000)), "kilobyte"];
    return new Intl.NumberFormat(lang, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1 }).format(value);
  }

  private label(name: string): string {
    return name.charAt(0).toUpperCase() + name.slice(1);
  }

  private folderTitle(): string {
    if (this.place.q) return t(this.localize, "searchResults");
    if (this.place.label) return this.label(this.place.label);
    const folder = [...FOLDERS, ...MORE_FOLDERS].find((f) => f.role === this.place.box);
    if (folder) return t(this.localize, folder.key);
    return this.boxes.find((b) => b.id === this.place.box)?.name ?? t(this.localize, "inbox");
  }

  override render() {
    return html`
      <div class="columns ${this.place.thread ? "reading" : ""}">
        ${this.folders()}
        <section class="list" aria-labelledby="list-title">
          <div class="list-head">
            <h1 id="list-title" dir="auto">${this.folderTitle()}</h1>
            ${this.place.box === "inbox" && !this.place.q && !this.place.label ? this.filterMenu() : nothing}
          </div>
          <form class="search" role="search" @submit=${this.search}>
            ${ICON_SEARCH}
            <label class="sr" for="q">${t(this.localize, "searchMail")}</label>
            <input id="q" name="q" type="search" .value=${this.place.q} placeholder=${t(this.localize, "searchMail")} autocomplete="off" />
          </form>
          ${this.place.box === "needs" && !this.place.q && !this.place.label ? this.catchUpCard() : nothing}
          ${this.items()}
        </section>
        ${this.reader()}
      </div>
    `;
  }

  private search(event: SubmitEvent): void {
    event.preventDefault();
    const q = String(new FormData(event.target as HTMLFormElement).get("q") ?? "").trim();
    this.go({ q, label: null, thread: null });
  }

  /** A sender outside the installation's own mail domains (none known: nobody is). */
  private outside(address: string | null | undefined): boolean {
    const domain = (address ?? "").split("@")[1]?.toLowerCase();
    if (!domain || !this.domains.length) return false;
    return !this.domains.some((d) => domain === d || domain.endsWith(`.${d}`));
  }

  private outsideBadge(address: string | null | undefined) {
    return this.outside(address) ? html`<span class="outside-badge">${t(this.localize, "outsideBadge")}</span>` : nothing;
  }

  private folders() {
    const count = (f: Folder) => {
      const b = this.boxes.find((x) => x.role === f.role);
      const n = f.count === "needs" ? this.needs.length : f.role === "scheduled" ? this.scheduled.length : !b || !f.count ? 0 : f.count === "unread" ? b.unreadEmails : b.totalEmails;
      return n > 0 ? html`<span class="count">${n}</span>` : nothing;
    };
    const current = (role: string) => (!this.place.q && !this.place.label && this.place.box === role ? "page" : nothing);
    const own = this.boxes.filter((b) => !b.role);
    const folder = (f: Folder) => html`<button class="folder" aria-current=${current(f.role)} @click=${() => this.go({ box: f.role, label: null, q: "", thread: null, tab: "important" })}>
      <span>${t(this.localize, f.key)}</span>${count(f)}
    </button>`;
    // Open by hand, or because the folder shown is one of them.
    const showing = MORE_FOLDERS.some((f) => f.role === this.place.box) || own.some((b) => b.id === this.place.box);
    const open = this.moreFolders ?? showing;
    return html`
      <nav class="folders" aria-label=${t(this.localize, "folders")}>
        <a class="new" href="/mail/compose" @click=${(e: Event) => {
          e.preventDefault();
          navigate("/mail/compose");
        }}>${t(this.localize, "newMessage")}</a>
        ${FOLDERS.map(folder)}
        <button class="folder more-toggle" aria-expanded=${open ? "true" : "false"} aria-controls="more-folders" @click=${() => (this.moreFolders = !open)}>
          <span>${t(this.localize, "moreFolders")}</span>${ICON_CHEVRON}
        </button>
        <div class="more-folders" id="more-folders" ?hidden=${!open}>
          ${MORE_FOLDERS.map(folder)}
          ${own.map(
            (b) => html`<button class="folder" aria-current=${current(b.id)} @click=${() => this.go({ box: b.id, label: null, q: "", thread: null })}>
              <span>${b.name}</span>${b.unreadEmails ? html`<span class="count">${b.unreadEmails}</span>` : nothing}
            </button>`,
          )}
        </div>
        ${this.labels.length
          ? html`<h2 class="labels-head">${t(this.localize, "labels")}</h2>
              ${this.labels.map(
                (l) => html`<button class="folder" aria-current=${this.place.label === l ? "page" : nothing} @click=${() => this.go({ label: l, q: "", thread: null })}>
                  <span class="name"><span class="dot ${tone(l)}" aria-hidden="true"></span>${this.label(l)}</span>
                </button>`,
              )}`
          : nothing}
      </nav>
    `;
  }

  private catchUpCard() {
    if (!this.catchUp.length && !this.catchAlerts.length) return nothing;
    const oldest = this.catchUp.length ? this.catchUp.reduce((a, b) => (a.receivedAt < b.receivedAt ? a : b)) : null;
    const invites = this.catchUp.filter((e) => waiting(e.ortusInvite));
    const replies = this.catchUp.filter((e) => !waiting(e.ortusInvite));
    const names = [...new Set(replies.map((e) => (who(e.from?.[0]) || "").split(" ")[0]))].slice(0, 3).join(", ");
    const lang = document.documentElement.lang || "en";
    // Since the previous visit (else since the oldest of these).
    const from = this.catchSince ?? (oldest ? new Date(oldest.receivedAt).getTime() : Date.now());
    const since = new Intl.DateTimeFormat(lang, { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(from));
    const first = invites.map((e) => e.ortusInvite!.start).filter((x): x is number => x !== null).sort((a, b) => a - b)[0];
    const parts = [
      replies.length ? t(this.localize, "needReply", { count: replies.length, names }) : "",
      invites.length ? (first ? t(this.localize, "invitesFor", { count: invites.length, time: new Intl.DateTimeFormat(lang, { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(first)) }) : t(this.localize, "invites", { count: invites.length })) : "",
      this.catchAlerts.length ? t(this.localize, "alertsLine", { count: this.catchAlerts.length, title: this.catchAlerts[0]!.title }) : "",
    ].filter(Boolean);
    return html`
      <section class="catchup" aria-labelledby="catchup-title">
        <p class="head"><strong id="catchup-title">${t(this.localize, "catchUp")}</strong> · ${t(this.localize, "catchUpSince", { time: since })}</p>
        <p>${parts.join(" ")}</p>
      </section>
    `;
  }

  /** The Filter menu: which of the inbox's mail is listed (people, machines, lists). */
  private filterMenu() {
    const open = this.menu === "filter";
    const chosen = TABS.find((x) => x.id === this.place.tab) ?? TABS[0];
    return html`
      <span class="filtered">${t(this.localize, chosen.key)}</span>
      <div class="wrap" @focusout=${(e: FocusEvent) => closeOnLeave(e, this.closeMenu)}>
        <button class="icon" aria-label=${t(this.localize, "filter")} title=${t(this.localize, "filter")} aria-haspopup="menu" aria-expanded=${open ? "true" : "false"} @click=${() => (this.menu = open ? null : "filter")}>${ICON_FILTER}</button>
        ${open
          ? html`<div class="menu filter-menu" role="menu" @mousedown=${(e: Event) => e.preventDefault()} aria-label=${t(this.localize, "filter")} @keydown=${(e: KeyboardEvent) => menuKeys(e, this.closeMenu)}>
              ${TABS.map(
                (tab) => html`<button role="menuitemradio" aria-checked=${this.place.tab === tab.id ? "true" : "false"} @click=${() => {
                  this.menu = null;
                  this.go({ tab: tab.id, thread: null });
                }}>${t(this.localize, tab.key)}</button>`,
              )}
            </div>`
          : nothing}
      </div>
    `;
  }

  private items() {
    if (this.failed) return html`<div class="empty" role="alert"><h3>${t(this.localize, "loadFailed")}</h3><p><button class="button" @click=${() => this.load()}>${t(this.localize, "tryAgain")}</button></p></div>`;
    if (!this.emails) return html`<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>`;
    if (!this.emails.length) {
      const needs = this.place.box === "needs" && !this.place.q && !this.place.label;
      return html`<div class="empty" role="status">
        <h3>${this.place.q ? t(this.localize, "noResults", { q: this.place.q }) : needs ? t(this.localize, "needsYouEmpty") : this.place.box === "inbox" ? t(this.localize, "empty") : t(this.localize, "emptyFolder")}</h3>
        <p>${this.place.q ? t(this.localize, "noResultsLead") : needs ? t(this.localize, "needsYouEmptyLead") : t(this.localize, "emptyLead")}</p>
      </div>`;
    }
    const sent = ["sent", "drafts", "scheduled"].includes(this.place.box);
    return html`<ul class="items" role="list">
      ${repeat(
        this.emails,
        (e) => e.id,
        (e) => {
          const address = sent ? e.to?.[0] : e.from?.[0];
          const person = who(address);
          const labels = labelsOf(e);
          const marker =
            sent && deliveryState(e.ortusDelivery)
              ? html`<span class="chip ${deliveryState(e.ortusDelivery)}">${t(this.localize, deliveryState(e.ortusDelivery) === "failed" ? "deliveryFailedShort" : "deliveryTryingShort")}</span>`
              : waiting(e.ortusInvite)
                ? html`<span class="chip invite">${t(this.localize, "invite")}</span>`
                : labels[0]
                  ? html`<span class="chip ${tone(labels[0])}">${this.label(labels[0])}</span>`
                  : nothing;
          return html`<li>
            <button class="item ${e.keywords.$seen ? "" : "unread"}" aria-current=${this.place.thread === e.threadId ? "true" : nothing} @click=${() => (this.place.box === "drafts" ? navigate(`/mail/compose?draft=${encodeURIComponent(e.id)}`) : this.go({ thread: e.threadId }))}>
              <span class="line">
                <span class="from" dir="auto">${e.keywords.$seen ? nothing : html`<span class="sr">${t(this.localize, "unread")}</span>`}${person || t(this.localize, "noSender")}</span>
                ${sent ? nothing : this.outsideBadge(address?.email)}
                <span class="time">${this.timeFor(e)}</span>
              </span>
              <span class="subject" dir="auto">${e.subject || t(this.localize, "noSubject")}</span>
              <span class="line"><span class="snippet" dir="auto">${e.preview}</span>${marker}</span>
            </button>
          </li>`;
        },
      )}
    </ul>`;
  }

  /** Back to the list: shown only on a phone, where the thread fills the screen. */
  private backButton() {
    return html`<button class="back" type="button" @click=${() => this.go({ thread: null })}>${ICON_BACK}${t(this.localize, "back")}</button>`;
  }

  private reader() {
    const thread = this.thread;
    if (!thread?.length) {
      // No mail open: the day's agenda takes the reader's place.
      return html`<section class="reader" aria-label=${t(this.localize, "reading")}>
        ${this.backButton()}
        <section class="agenda" aria-labelledby="agenda-title">
          <div class="head">
            <h2 id="agenda-title">${t(this.localize, "agendaToday")}</h2>
            <span class="date">${new Intl.DateTimeFormat(document.documentElement.lang || "en", { weekday: "short", day: "numeric", month: "short" }).format(new Date(this.now))}</span>
          </div>
          ${this.renderAgenda()}
        </section>
        <p class="note">${t(this.localize, "nothingSelected")}</p>
      </section>`;
    }
    const last = thread[thread.length - 1]!;
    const people = new Set(thread.flatMap((m) => [...(m.from ?? []), ...(m.to ?? [])].map((a) => a.email?.toLowerCase())).filter(Boolean));
    const labels = [...new Set(thread.flatMap(labelsOf))];
    const replyName = who(last.replyTo?.[0] ?? last.from?.[0]);
    return html`
      <section class="reader" aria-labelledby="thread-title">
        ${this.backButton()}
        <div class="title">
          <h2 id="thread-title" dir="auto">${last.subject || t(this.localize, "noSubject")}</h2>
          <div class="actions">
            <button class="text-button" title=${t(this.localize, "archiveIt")} @click=${() => this.move("archive")}>${t(this.localize, "done")}</button>
            <div class="wrap" @focusout=${(e: FocusEvent) => closeOnLeave(e, this.closeMenu)}>
              <button class="text-button" aria-haspopup="menu" aria-expanded=${this.menu === "snooze" ? "true" : "false"} @click=${() => (this.menu = this.menu === "snooze" ? null : "snooze")}>${t(this.localize, "snooze")}</button>
              ${this.menu === "snooze"
                ? html`<div class="menu snooze-menu" role="menu" @mousedown=${(e: Event) => e.preventDefault()} aria-label=${t(this.localize, "snooze")} @keydown=${(e: KeyboardEvent) => menuKeys(e, this.closeMenu)}>
                    ${snoozeTimes().map((s) => html`<button role="menuitem" @click=${() => this.snooze(s.at)}>${t(this.localize, s.key)}<small>${this.when(s.at.toISOString())}</small></button>`)}
                  </div>`
                : nothing}
            </div>
            <div class="wrap" @focusout=${(e: FocusEvent) => closeOnLeave(e, this.closeMenu)}>
              <button class="icon" aria-label=${t(this.localize, "moreActions")} title=${t(this.localize, "moreActions")} aria-haspopup="menu" aria-expanded=${this.menu === "more" ? "true" : "false"} @click=${() => (this.menu = this.menu === "more" ? null : "more")}><span aria-hidden="true">⋯</span></button>
              ${this.menu === "more" ? this.moreMenu(thread, last) : nothing}
            </div>
          </div>
        </div>
        <p class="meta">
          ${labels.map((l) => html`<span class="chip ${tone(l)}">${this.label(l)}</span>`)}
          <span>${t(this.localize, "messagesCount", { count: thread.length })} · ${t(this.localize, "peopleCount", { count: people.size })}</span>
        </p>
        ${this.banner(last)}
        ${thread.map((m) => this.message(m))}
        <form class="reply ${this.replyOpen ? "open" : ""}" @submit=${this.reply}>
          <label class="sr" for="reply">${t(this.localize, "replyTo", { name: replyName })}</label>
          <textarea
            id="reply"
            rows="1"
            dir="auto"
            .value=${this.replyText}
            placeholder=${t(this.localize, "replyTo", { name: replyName.split(" ")[0] ?? "" })}
            @focus=${() => (this.replyOpen = true)}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === "Escape" && !this.replyText.trim()) {
                this.replyOpen = false;
                (e.target as HTMLTextAreaElement).blur();
              }
            }}
            @input=${(e: InputEvent) => (this.replyText = (e.target as HTMLTextAreaElement).value)}
          ></textarea>
          ${this.replyOpen
            ? html`<div class="reply-actions">
                <button class="text-button" type="button" @click=${() => this.replyInCompose(last)}>${t(this.localize, "openInCompose")}</button>
                <button class="send" type="submit" ?disabled=${this.sending || !this.replyText.trim()}>${t(this.localize, "send")}</button>
              </div>`
            : html`<button class="send" type="button" @click=${() => {
                this.replyOpen = true;
                void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLTextAreaElement>("#reply")?.focus());
              }}>${t(this.localize, "reply")}</button>`}
        </form>
        ${this.replyNote ? html`<p class="note ${this.replyNote.error ? "error" : ""}" role=${this.replyNote.error ? "alert" : "status"}>${this.replyNote.text}</p>` : nothing}
      </section>
    `;
  }

  /** The thread's other actions: move, labels, junk, trash, files to Drive. */
  private moreMenu(thread: Email[], last: Email) {
    const inBox = (role: string) => Boolean(this.boxId(role) && last.mailboxIds[this.boxId(role)!]);
    const inTrash = inBox("trash");
    const inJunk = inBox("junk");
    const own = this.boxes.filter((b) => !b.role && !last.mailboxIds[b.id]);
    const labels = this.labels;
    const files = this.hasDrive ? thread.flatMap((m) => (m.attachments ?? []).filter((a) => !(m.ortusInvite && (a.type ?? "").toLowerCase().startsWith("text/calendar")))) : [];
    const act = (fn: () => unknown) => () => {
      this.menu = null;
      void fn();
    };
    return html`<div class="menu more-menu" role="menu" @mousedown=${(e: Event) => e.preventDefault()} aria-label=${t(this.localize, "moreActions")} @keydown=${(e: KeyboardEvent) => menuKeys(e, this.closeMenu)}>
      ${inBox("inbox") ? nothing : html`<button role="menuitem" @click=${act(() => this.move("inbox"))}>${t(this.localize, "moveTo", { folder: t(this.localize, "inbox") })}</button>`}
      ${inBox("archive") ? nothing : html`<button role="menuitem" @click=${act(() => this.move("archive"))}>${t(this.localize, "moveTo", { folder: t(this.localize, "archive") })}</button>`}
      ${own.map((b) => html`<button role="menuitem" @click=${act(() => this.moveToBox(b.id))}>${t(this.localize, "moveTo", { folder: b.name })}</button>`)}
      ${labels.length
        ? html`<hr /><span class="menu-head" aria-hidden="true">${t(this.localize, "labels")}</span>
            ${labels.map((l) => {
              const on = thread.some((m) => m.keywords[l]);
              return html`<button role="menuitemcheckbox" aria-checked=${on ? "true" : "false"} @click=${act(() => this.setLabel(l, !on))}>${this.label(l)}</button>`;
            })}`
        : nothing}
      <hr />
      <button role="menuitem" @click=${act(() => this.junk(!inJunk))}>${t(this.localize, inJunk ? "notJunk" : "reportJunk")}</button>
      <button role="menuitem" @click=${act(() => (inTrash ? this.destroy() : this.move("trash")))}>${t(this.localize, inTrash ? "deleteForever" : "moveToTrash")}</button>
      ${files.length
        ? html`<hr />
            ${files.map((a) => html`<button role="menuitem" @click=${act(() => this.saveToDrive(a.blobId, a.name ?? "attachment", a.type))}>${t(this.localize, "saveToDriveNamed", { name: a.name ?? t(this.localize, "attachment") })}</button>`)}`
        : nothing}
    </div>`;
  }

  /** A file's kind for its card: PDF, a sheet, a document, else its ending. */
  private kind(name: string | null, type: string): { text: string; tone: string } {
    const ext = (name ?? "").includes(".") ? (name ?? "").split(".").pop()!.toUpperCase().slice(0, 4) : "";
    const mime = (type ?? "").toLowerCase();
    if (ext === "PDF" || mime === "application/pdf") return { text: "PDF", tone: "pdf" };
    if (["XLSX", "XLS", "ODS", "CSV"].includes(ext) || mime.includes("spreadsheet")) return { text: ext || t(this.localize, "kindSheet"), tone: "sheet" };
    return { text: ext || t(this.localize, "fileKind"), tone: "" };
  }

  private message(m: Email) {
    const from = m.from?.[0];
    const name = who(from);
    const mine = this.person?.email.toLowerCase();
    const to = [...(m.to ?? []), ...(m.cc ?? [])].map((a) => (a.email?.toLowerCase() === mine ? t(this.localize, "me") : (a.name || a.email || "").split(" ")[0])).join(", ");
    if (!this.expanded.has(m.id)) {
      return html`<article class="collapsed" @click=${() => (this.expanded = new Set([...this.expanded, m.id]))}>
        <div class="sender">
          <ortus-avatar class="avatar ${tone(name)}" aria-hidden="true" .name=${name} .email=${from?.email ?? ""}></ortus-avatar>
          <span><span class="name">${name}</span><div class="preview" dir="auto">${m.preview}</div></span>
          <span class="time">${this.when(m.receivedAt)}</span>
        </div>
      </article>`;
    }
    // The invitation is in its card, not among the files.
    const files = (m.attachments ?? []).filter((a) => !(m.ortusInvite && (a.type ?? "").toLowerCase().startsWith("text/calendar")));
    return html`<article>
      <div class="sender">
        <ortus-avatar class="avatar ${tone(name)}" aria-hidden="true" .name=${name} .email=${from?.email ?? ""}></ortus-avatar>
        <span>
          <span class="name" dir="auto">${name}</span>${this.outsideBadge(from?.email)} <span class="address">${from?.email ?? ""}</span>
          <div class="to">${to ? html`${t(this.localize, "toNames", { names: to })} · ` : nothing}${this.when(m.receivedAt)}${m.ortusVerified ? html` · <span class="verified">${t(this.localize, "verifiedSender")}</span>` : nothing}</div>
        </span>
      </div>
      <p class="body" dir="auto">${m.ortusText ?? m.preview}</p>
      ${m.ortusInvite ? this.inviteCard(m, m.ortusInvite) : nothing}
      ${m.ortusDelivery?.length ? this.delivery(m) : nothing}
      ${files.length
        ? html`<div class="files">
            ${files.map((a) => {
              const kind = this.kind(a.name, a.type);
              return html`<a class="file" href="/api/v1/mail/web/download/${encodeURIComponent(a.blobId)}/${encodeURIComponent(a.name ?? "file")}" download=${a.name ?? "file"}>
                <span class="kind ${kind.tone}">${kind.text}</span>
                <span class="file-name" dir="auto">${a.name ?? t(this.localize, "attachment")}</span>
                <small>${this.size(a.size)}</small>
              </a>`;
            })}
          </div>`
        : nothing}
    </article>`;
  }

  /** How a message one sent is getting to each recipient outside. */
  private delivery(m: Email) {
    const list = m.ortusDelivery ?? [];
    const failed = list.some((d) => d.state === "bounced");
    const again = () => {
      const to = list.filter((d) => d.state === "bounced").map((d) => d.recipient)[0] ?? "";
      const p = new URLSearchParams({ to, subject: m.subject ?? "", text: m.ortusText ?? m.preview ?? "" });
      navigate(`/mail/compose?${p}`);
    };
    return html`<div class="delivery" role="status" aria-label=${t(this.localize, "deliveryTitle")}>
      ${list.map((d) => {
        const key = d.state === "sent" ? "deliveryDone" : d.state === "bounced" ? "deliveryFailed" : d.state === "deferred" ? "deliveryTrying" : "deliveryQueued";
        return html`<p class=${d.state}>
          <span aria-hidden="true">${d.state === "sent" ? "✓" : d.state === "bounced" ? "✕" : "·"}</span>
          <span>${t(this.localize, key, { to: d.recipient, tries: String(d.attempts) })}${d.lastError && d.state !== "sent" ? html`<small dir="auto">${d.lastError}</small>` : nothing}</span>
        </p>`;
      })}
      ${failed ? html`<button class="again" @click=${again}>${t(this.localize, "deliveryAgain")}</button>` : nothing}
    </div>`;
  }

  /** The invitation in a message: when, whether one is free, the answer. */
  private inviteCard(m: Email, inv: Invite) {
    const lang = document.documentElement.lang || "en";
    const sender = (who(m.from?.[0]) || "").split(" ")[0] ?? "";
    if (inv.method === "REPLY") {
      const key = inv.replied === "ACCEPTED" ? "repliedAccepted" : inv.replied === "TENTATIVE" ? "repliedTentative" : inv.replied === "DECLINED" ? "repliedDeclined" : null;
      return key ? html`<p class="invite-note" role="status">${t(this.localize, key, { name: sender, what: inv.summary })}</p>` : nothing;
    }
    const time = (ms: number) => new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
    const others = this.overlaps.get(m.id);
    const status = inv.cancelled
      ? t(this.localize, "inviteCancelled")
      : others === undefined
        ? ""
        : others.length
          ? t(this.localize, "overlaps", { what: others[0] ?? "" })
          : t(this.localize, "youAreFree");
    const answers: [string, MailKey][] = [
      ["accepted", "accept"],
      ["tentative", "maybe"],
      ["declined", "decline"],
    ];
    return html`<section class="invite" aria-label=${t(this.localize, "invitation")}>
      <div class="when">
        ${inv.start
          ? html`<span class="day" aria-hidden="true"><small>${new Intl.DateTimeFormat(lang, { weekday: "short" }).format(new Date(inv.start))}</small><strong>${new Date(inv.start).getDate()}</strong></span>`
          : nothing}
        <div>
          <strong dir="auto">${inv.summary}</strong>
          <p>
            ${inv.start ? html`<time datetime=${new Date(inv.start).toISOString()}>${new Intl.DateTimeFormat(lang, { weekday: "long", day: "numeric", month: "long" }).format(new Date(inv.start))}, ${time(inv.start)}${inv.end ? `–${time(inv.end)}` : ""}</time>` : nothing}${status ? html` · <span class=${others?.length || inv.cancelled ? "busy" : "free"}>${status}</span>` : nothing}
          </p>
        </div>
      </div>
      ${inv.cancelled || !inv.inCalendar || inv.answer === null
        ? nothing
        : html`<div class="answers" role="group" aria-label=${t(this.localize, "yourAnswer")}>
            ${answers.map(([a, key]) => html`<button class="button ${inv.answer === a.toUpperCase() ? "primary" : ""}" aria-pressed=${inv.answer === a.toUpperCase() ? "true" : "false"} ?disabled=${this.answering === m.id} @click=${() => this.answerInvite(m, a)}>${t(this.localize, key)}</button>`)}
          </div>`}
    </section>`;
  }

  private renderAgenda() {
    const lang = document.documentElement.lang || "en";
    const time = (ms: number) => new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
    const items = (this.agenda ?? []).filter((e) => e.end > this.now || e.allDay);
    const next = items.find((e) => !e.allDay && e.start > this.now);
    if (!items.length) return html`<p class="quiet">${t(this.localize, "agendaEmpty")}</p>`;
    return html`<ol class="events">
      ${items.map((e) => {
        const soon = e === next && e.start - this.now <= 60 * 60_000;
        return html`<li>
          <a class="event ${soon ? "next" : ""}" href="/calendar?view=day">
            <small>${e.allDay ? t(this.localize, "allDay") : `${time(e.start)} – ${time(e.end)}`}${soon ? ` · ${t(this.localize, "inMinutes", { count: Math.max(1, Math.round((e.start - this.now) / 60_000)) })}` : ""}</small>
            <strong dir="auto">${e.summary}</strong>
          </a>
        </li>`;
      })}
    </ol>`;
  }

  private banner(last: Email) {
    const pending = this.scheduled.find((x) => this.thread?.some((m) => m.id === x.emailId));
    if (pending) {
      const failed = pending.ortusState === "failed";
      return html`<div class="banner ${failed ? "bad" : ""}" role="status">
        <span>${failed ? t(this.localize, "couldNotSend") : t(this.localize, "sendsAt", { time: this.when(pending.sendAt) })}</span>
        ${failed
          ? html`<button class="button" @click=${() => navigate(`/mail/compose?draft=${encodeURIComponent(pending.emailId)}`)}>${t(this.localize, "editDraft")}</button>`
          : html`<button class="button" @click=${() => this.cancelScheduled(pending.id, pending.emailId)}>${t(this.localize, "cancelSending")}</button>`}
      </div>`;
    }
    const snoozed = this.boxId("snoozed");
    if (snoozed && last.mailboxIds[snoozed]) {
      return html`<div class="banner" role="status">
        <span>${t(this.localize, "snoozedTill", { time: last.ortusSnoozedUntil ? this.when(last.ortusSnoozedUntil) : "" })}</span>
        <button class="button" @click=${() => this.wake()}>${t(this.localize, "unsnooze")}</button>
      </div>`;
    }
    return nothing;
  }

  private async cancelScheduled(id: string, draft: string): Promise<void> {
    await jmap([["EmailSubmission/set", { update: { [id]: { undoStatus: "canceled" } } }, "c"]]);
    navigate(`/mail/compose?draft=${encodeURIComponent(draft)}`);
  }

  private async snooze(at: Date): Promise<void> {
    this.menu = null;
    if (!this.thread) return;
    const update: Record<string, unknown> = {};
    const until = at.toISOString().replace(/\.\d+Z$/, "Z");
    for (const m of this.thread) update[m.id] = { ortusSnoozedUntil: until };
    await jmap([["Email/set", { update }, "z"]]);
    this.go({ thread: null });
  }

  private async wake(): Promise<void> {
    if (!this.thread) return;
    const update: Record<string, unknown> = {};
    for (const m of this.thread) update[m.id] = { ortusSnoozedUntil: null };
    await jmap([["Email/set", { update }, "w"]]);
    this.go({ thread: null });
  }

  /** Moves the open thread's messages here out of the folder shown. */
  private async move(role: string): Promise<void> {
    const target = this.boxId(role);
    if (target) await this.moveToBox(target);
  }

  /** Moves the open thread's messages to the mailbox `target`. */
  private async moveToBox(target: string): Promise<void> {
    if (!this.thread) return;
    const update: Record<string, unknown> = {};
    for (const m of this.thread) update[m.id] = { mailboxIds: { [target]: true } };
    await jmap([["Email/set", { update }, "m"]]);
    this.go({ thread: null });
  }

  /** Gives the open thread's messages the label, or takes it away. */
  private async setLabel(label: string, on: boolean): Promise<void> {
    if (!this.thread) return;
    const update: Record<string, unknown> = {};
    for (const m of this.thread) update[m.id] = { [`keywords/${label}`]: on ? true : null };
    await jmap([["Email/set", { update }, "l"]]);
    void this.load(true);
  }

  /** "Report junk" (or "Not junk"): the thread moves, and the filter learns its senders. */
  private async junk(junk: boolean): Promise<void> {
    if (!this.thread) return;
    const mine = this.person?.email.toLowerCase();
    const theirs = this.thread.filter((m) => m.from?.[0]?.email?.toLowerCase() !== mine);
    for (const m of theirs.length ? theirs : this.thread) {
      await call("POST", `/mail/messages/${encodeURIComponent(m.id)}/junk`, { junk }).catch(() => undefined);
    }
    this.go({ thread: null });
  }

  /** The reply, carried into Compose (with what is written so far). */
  private replyInCompose(last: Email): void {
    const p = new URLSearchParams({ reply: last.id });
    if (this.replyText.trim()) p.set("text", this.replyText);
    navigate(`/mail/compose?${p}`);
  }

  private async destroy(): Promise<void> {
    if (!this.thread) return;
    await jmap([["Email/set", { destroy: this.thread.map((m) => m.id) }, "d"]]);
    this.go({ thread: null });
  }

  private async reply(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const thread = this.thread;
    const text = this.replyText.trim();
    if (!thread?.length || !text || this.sending) return;
    const last = thread[thread.length - 1]!;
    const drafts = this.boxId("drafts");
    this.sending = true;
    this.replyNote = null;
    try {
      const ids = await jmap([["Identity/get", {}, "i"]]);
      const identity = (ids.i!.list as { id: string; email: string; name: string }[])[0];
      if (!identity || !drafts) throw new MethodError("forbiddenFrom", {});
      const to = last.replyTo?.length ? last.replyTo : last.from ?? [];
      const subject = /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`;
      const references = [...(last.references ?? []), ...(last.messageId ?? [])];
      const r = await jmap([
        ["Email/set", { create: { r: { mailboxIds: { [drafts]: true }, keywords: { $draft: true, $seen: true }, from: [{ name: identity.name, email: identity.email }], to, subject, inReplyTo: last.messageId ?? null, references, textBody: [{ partId: "1", type: "text/plain" }], bodyValues: { "1": { value: text } } } } }, "c"],
        ["EmailSubmission/set", { create: { s: { identityId: identity.id, emailId: "#r" } }, onSuccessDestroyEmail: ["#s"] }, "s"],
      ]);
      const failed = (r.s!.notCreated as Record<string, { type: string; description?: string }> | undefined)?.s;
      if (failed) {
        const address = String((failed as { ortusAddress?: string }).ortusAddress ?? "");
        const needsReason = Boolean((failed as { ortusNeedsReason?: boolean }).ortusNeedsReason);
        this.replyNote = { error: true, text: failed.type === "forbiddenToSend" ? t(this.localize, needsReason ? "needsReason" : "notAllowed", { address }) : t(this.localize, "sendFailed") };
        // The draft stays in Drafts to finish in Compose.
      } else {
        this.replyText = "";
        this.replyOpen = false;
        this.replyNote = { error: false, text: t(this.localize, "replySent") };
        // Answered: it leaves Needs you.
        await jmap([["Email/set", { update: { [last.id]: { "keywords/$answered": true } } }, "a"]]).catch(() => undefined);
        void this.load(true);
      }
    } catch {
      this.replyNote = { error: true, text: t(this.localize, "sendFailed") };
    } finally {
      this.sending = false;
    }
  }
}
