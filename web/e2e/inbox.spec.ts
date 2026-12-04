// The inbox (board MailInbox): Needs you with its count and the catch-up
// card on top, the Filter menu, reading a thread (files as cards, the
// Outside mark), labels and search, Done and the More menu, a reply that
// opens out, new mail arriving while it is open, and the agenda where no
// mail is open.
import { expect, test, type Page } from "@playwright/test";
import en from "../src/locales/en.js";
import { boardTime, importMessage, withApp } from "./seed.js";

test.describe.configure({ mode: "serial" });

const inbox = (page: Page) => page.locator("ortus-mail-inbox");
const folders = (page: Page) => inbox(page).getByRole("navigation", { name: en.folders });

test("Needs you lists mail waiting for the person, with its count and the catch-up on top", async ({ page }) => {
  await page.goto("/mail");
  const needs = folders(page).getByRole("button", { name: new RegExp(`^${en.needsYou}`) });
  // Mail from people to Olena, not read, not answered: Anna and Daniel
  // (not the river's alerts, the city's digest, or what she has read).
  await expect(needs).toHaveText(new RegExp(`${en.needsYou}\\s*2`));
  await needs.click();
  await expect(page).toHaveURL(/box=needs/);
  await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText(en.needsYou);
  const card = inbox(page).getByRole("region", { name: en.catchUp });
  await expect(card).toContainText("2 need a reply (Anna, Daniel).");
  const items = inbox(page).locator(".item");
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: "Anna Kowalska" })).toHaveCount(1);
  await expect(items.filter({ hasText: "Daniel Price" })).toHaveCount(1);
  // The count is what the folder shows.
  const shown = await items.count();
  await expect(needs.locator(".count")).toHaveText(String(shown));
});

test("the Filter menu parts mail from people, machines and lists", async ({ page }) => {
  await page.goto("/mail");
  const list = inbox(page).locator("ul.items");
  await expect(list).toContainText("Anna Kowalska");
  await expect(list).not.toContainText("River Authority");
  const filter = inbox(page).getByRole("button", { name: en.filter });
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  await filter.click();
  const menu = inbox(page).getByRole("menu", { name: en.filter });
  await expect(menu.getByRole("menuitemradio", { name: en.tabImportant })).toHaveAttribute("aria-checked", "true");
  // The keyboard: the first choice has focus, arrows move.
  await expect(menu.getByRole("menuitemradio").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: en.tabOther })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/tab=other/);
  await expect(list).toContainText("River Authority");
  await expect(list).not.toContainText("Anna Kowalska");
  await expect(inbox(page).locator(".list-head")).toContainText(en.tabOther);
  await filter.click();
  await inbox(page).getByRole("menuitemradio", { name: en.tabFeeds }).click();
  await expect(list).toContainText("City News");
  // Escape closes the menu back to its button.
  await filter.click();
  await page.keyboard.press("Escape");
  await expect(inbox(page).getByRole("menu")).toHaveCount(0);
  await expect(filter).toBeFocused();
});

test("a thread opens with its messages, its files as cards, its label and the Outside mark, and is read", async ({ page }) => {
  await page.goto("/mail");
  const anna = inbox(page).getByRole("button", { name: /Anna Kowalska/ });
  await expect(anna).toHaveClass(/unread/);
  // Anna writes from outside the installation's domains; Ana Ferreira does not.
  await expect(anna.locator(".outside-badge")).toHaveText(en.outsideBadge);
  await expect(inbox(page).getByRole("button", { name: /Ana Ferreira/ }).locator(".outside-badge")).toHaveCount(0);
  await anna.click();
  const reader = inbox(page).getByRole("region", { name: "Re: Gauge report and updated shelter agreement" });
  await expect(reader.getByRole("heading", { level: 2 })).toBeVisible();
  await expect(reader).toContainText("2 messages · 3 people");
  await expect(reader).toContainText("Legal should look at clause 4.");
  await expect(reader.locator(".chip")).toHaveText("Flood");
  await expect(reader.locator(".sender .outside-badge").first()).toHaveText(en.outsideBadge);
  await expect(anna).not.toHaveClass(/unread/);
  // The file is a card: its kind, its name, its size.
  const file = reader.getByRole("link", { name: /gauge-report\.pdf/ });
  await expect(file.locator(".kind")).toHaveText("PDF");
  await expect(file.locator(".file-name")).toHaveText("gauge-report.pdf");
  await expect(file.locator("small")).toHaveText(/\d+\s*kB/);
  const download = page.waitForEvent("download");
  await file.click();
  expect((await download).suggestedFilename()).toBe("gauge-report.pdf");
  // The earlier message is folded; a click opens it.
  await reader.getByText("the gauge report follows within the hour").click();
  await expect(reader).toContainText("Anna");
  await page.screenshot({ path: "test-results/inbox.png" });
});

test("labels and search find mail", async ({ page }) => {
  await page.goto("/mail");
  await folders(page).getByRole("button", { name: "Flood" }).click();
  await expect(inbox(page).locator(".item")).toHaveCount(1);
  await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText("Flood");
  await inbox(page).getByRole("searchbox", { name: en.searchMail }).fill("hydrology");
  await inbox(page).getByRole("searchbox", { name: en.searchMail }).press("Enter");
  await expect(inbox(page).locator(".item")).toHaveCount(1);
  await expect(inbox(page).locator(".item")).toContainText("Daniel Price");
  await inbox(page).getByRole("searchbox", { name: en.searchMail }).fill("nothing like this");
  await inbox(page).getByRole("searchbox", { name: en.searchMail }).press("Enter");
  await expect(inbox(page).getByRole("status")).toContainText(en.noResults.replace("{q}", "nothing like this"));
});

test("Done takes a thread out of the inbox and into Archive; More moves it back", async ({ page }) => {
  await page.goto("/mail");
  await inbox(page).getByRole("button", { name: /Jonas Weber/ }).click();
  await inbox(page).getByRole("region", { name: "Police escort schedule" }).getByRole("button", { name: en.done, exact: true }).click();
  await expect(inbox(page).getByRole("button", { name: /Jonas Weber/ })).toHaveCount(0);
  await folders(page).getByRole("button", { name: en.archive }).click();
  await inbox(page).getByRole("button", { name: /Jonas Weber/ }).click();
  const reader = inbox(page).getByRole("region", { name: "Police escort schedule" });
  await reader.getByRole("button", { name: en.moreActions }).click();
  const more = reader.getByRole("menu", { name: en.moreActions });
  await expect(more.getByRole("menuitem").first()).toBeFocused();
  // Every action the reader had: moving, labels, junk, trash.
  await expect(more.getByRole("menuitemcheckbox", { name: "Flood" })).toHaveAttribute("aria-checked", "false");
  await expect(more.getByRole("menuitem", { name: en.reportJunk })).toBeVisible();
  await expect(more.getByRole("menuitem", { name: en.moveToTrash })).toBeVisible();
  await more.getByRole("menuitem", { name: en.moveTo.replace("{folder}", en.inbox) }).click();
  await expect(inbox(page).getByRole("button", { name: /Jonas Weber/ })).toHaveCount(0);
  await folders(page).getByRole("button", { name: new RegExp(`^${en.inbox}`) }).click();
  await expect(inbox(page).getByRole("button", { name: /Jonas Weber/ })).toBeVisible();
});

test("a reply opens out from its line, goes out, is kept in Sent and leaves Needs you", async ({ page }) => {
  await page.goto("/mail");
  await inbox(page).getByRole("button", { name: /Daniel Price/ }).click();
  const reader = inbox(page).getByRole("region", { name: "Invitation: hydrology briefing" });
  const line = reader.getByRole("textbox", { name: "Reply to Daniel Price…" });
  await expect(reader.locator("form.reply")).not.toHaveClass(/open/);
  await reader.getByRole("button", { name: en.reply, exact: true }).click();
  await expect(reader.locator("form.reply")).toHaveClass(/open/);
  await expect(line).toBeFocused();
  await expect(reader.getByRole("button", { name: en.openInCompose })).toBeVisible();
  await line.fill("Yes, I will join on Thursday.");
  await reader.getByRole("button", { name: en.send }).click();
  await expect(inbox(page).getByRole("status").filter({ hasText: en.replySent })).toHaveText(en.replySent);
  await expect(reader.locator("form.reply")).not.toHaveClass(/open/);
  await folders(page).getByRole("button", { name: en.sent }).click();
  await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText(en.sent);
  await expect(inbox(page).locator(".item").filter({ hasText: "Re: Invitation: hydrology briefing" })).toHaveCount(1);
  // Answered, Daniel's is no longer in Needs you.
  await folders(page).getByRole("button", { name: new RegExp(`^${en.needsYou}`) }).click();
  await expect(inbox(page).locator("ul.items")).not.toContainText("Daniel Price");
});

test("new mail appears while the inbox is open", async ({ page }) => {
  await page.goto("/mail");
  await expect(inbox(page).getByRole("button", { name: /Anna Kowalska/ })).toBeVisible();
  const me = await (await page.request.get("/api/v1/me")).json();
  const token = (await page.context().cookies()).find((c) => c.name === "ortus")?.value ?? "";
  const boxes = await (await page.request.post("/api/v1/mail/web/jmap", { headers: { "X-Requested-With": "ortus" }, data: { using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"], methodCalls: [["Mailbox/get", {}, "0"]] } })).json();
  const id = boxes.methodResponses[0][1].list.find((b: { role: string }) => b.role === "inbox").id;
  await importMessage(page.request, token, me.id, id, "From: Marek Nowak <marek@ministry.example>\nTo: olena@ministry.example\nSubject: Shelter capacity sheet\nMessage-ID: <cap@ministry.example>\n\nUpdated numbers.\n", {});
  await expect(inbox(page).getByRole("button", { name: /Marek Nowak/ })).toBeVisible({ timeout: 10_000 });
  // A colleague here: no Outside mark.
  await expect(inbox(page).getByRole("button", { name: /Marek Nowak/ }).locator(".outside-badge")).toHaveCount(0);
});

test("an invitation shows its card; without the calendar app there is nothing to answer", async ({ page }) => {
  await page.goto("/mail");
  const me = await (await page.request.get("/api/v1/me")).json();
  const token = (await page.context().cookies()).find((c) => c.name === "ortus")?.value ?? "";
  const boxes = await (await page.request.post("/api/v1/mail/web/jmap", { headers: { "X-Requested-With": "ortus" }, data: { using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"], methodCalls: [["Mailbox/get", {}, "0"]] } })).json();
  const id = boxes.methodResponses[0][1].list.find((b: { role: string }) => b.role === "inbox").id;
  const raw = [
    "From: Daniel Price <daniel@hydro.example>",
    "To: olena@ministry.example",
    "Subject: Invitation: river levels",
    "Message-ID: <levels@hydro.example>",
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "Join us.",
    "--b",
    "Content-Type: text/calendar; method=REQUEST",
    "",
    "BEGIN:VCALENDAR\nVERSION:2.0\nMETHOD:REQUEST\nBEGIN:VEVENT\nUID:levels@hydro.example\nDTSTAMP:20261120T090000Z\nDTSTART:20261126T140000Z\nDTEND:20261126T143000Z\nSUMMARY:River levels\nORGANIZER:mailto:daniel@hydro.example\nATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:olena@ministry.example\nEND:VEVENT\nEND:VCALENDAR",
    "--b--",
    "",
  ].join("\n");
  await importMessage(page.request, token, me.id, id, raw, {});
  await inbox(page).getByRole("button", { name: /Daniel Price.*river levels/i }).click();
  const card = inbox(page).getByRole("region", { name: en.invitation, exact: true });
  await expect(card).toContainText("River levels");
  await expect(card.getByRole("group", { name: en.yourAnswer })).toHaveCount(0);
  await expect(inbox(page).locator(".files")).toHaveCount(0);
});

test("with no mail open, the reader shows the day's agenda", async ({ page }) => {
  await page.goto("/mail");
  const reader = inbox(page).getByRole("region", { name: en.reading });
  const agenda = reader.getByRole("region", { name: en.agendaToday });
  await expect(agenda.getByRole("heading", { name: en.agendaToday })).toBeVisible();
  // Without the calendar app, the day is empty.
  await expect(agenda).toContainText(en.agendaEmpty);
  // A thread open, the agenda makes way for it.
  await inbox(page).getByRole("button", { name: /Ana Ferreira/ }).click();
  await expect(inbox(page).getByRole("region", { name: en.agendaToday })).toHaveCount(0);
});

test("the agenda lists the day's events from the calendar", async ({ page }) => {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const at = (h: number, m = 0) => day.getTime() + (h * 60 + m) * 60_000;
  await page.clock.setFixedTime(new Date(at(10, 15)));
  await withApp(page, "calendar");
  await page.route("**/api/v1/calendar/events?**", (route) =>
    route.fulfill({
      json: {
        events: [
          { uid: "a", summary: "Shelter site visit", start: at(10, 45), end: at(11, 30), allDay: false, answer: "ACCEPTED" },
          { uid: "b", summary: "Hydrology briefing", start: at(14), end: at(15), allDay: false, answer: "NEEDS-ACTION" },
          { uid: "c", summary: "Declined call", start: at(16), end: at(17), allDay: false, answer: "DECLINED" },
        ],
      },
    }),
  );
  await page.goto("/mail");
  const agenda = inbox(page).getByRole("region", { name: en.agendaToday });
  await expect(agenda.getByRole("link")).toHaveCount(2);
  await expect(agenda.getByRole("link").first()).toContainText("Shelter site visit");
  await expect(agenda.getByRole("link").first()).toHaveClass(/next/);
  await expect(agenda).not.toContainText("Declined call");
});

test("More folders keeps Today, Snoozed, Scheduled, Junk and Trash, and opens for one of them", async ({ page }) => {
  await page.goto("/mail");
  const more = folders(page).getByRole("button", { name: en.moreFolders });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(folders(page).getByRole("button", { name: en.trash })).toBeHidden();
  await more.click();
  for (const key of ["today", "snoozed", "scheduled", "junk", "trash"] as const) {
    await expect(folders(page).getByRole("button", { name: new RegExp(`^${en[key]}`) })).toBeVisible();
  }
  await folders(page).getByRole("button", { name: en.trash }).click();
  await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText(en.trash);
  // By address, the group is open for the folder shown.
  await page.goto("/mail?box=junk");
  await expect(folders(page).getByRole("button", { name: en.moreFolders })).toHaveAttribute("aria-expanded", "true");
  await expect(folders(page).getByRole("button", { name: en.junk })).toHaveAttribute("aria-current", "page");
});

test("the inbox at 1440 by 900, for the board", async ({ page }) => {
  await page.clock.setFixedTime(boardTime());
  await page.goto("/mail");
  await inbox(page).getByRole("button", { name: /Anna Kowalska/ }).click();
  await expect(inbox(page).getByRole("region", { name: "Re: Gauge report and updated shelter agreement" }).getByRole("link", { name: /gauge-report/ })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/next-ui-mail-inbox.png" });
});
