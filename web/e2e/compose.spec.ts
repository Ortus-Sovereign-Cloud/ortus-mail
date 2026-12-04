// Compose (board MailCompose): a dialog over the inbox, in every language,
// and its flows: suggestions, Cc and Bcc as chips, a draft saved as one
// writes and kept on close, formats sent as HTML with a plain-text part,
// a file and a Drive link, undo send, send later (tomorrow or a time
// picked) and calling it back, the label policy asking for a reason;
// snooze.
import { expect, test, type Page } from "@playwright/test";
import ar from "../src/locales/ar.js";
import de from "../src/locales/de.js";
import en from "../src/locales/en.js";
import es from "../src/locales/es.js";
import fr from "../src/locales/fr.js";
import it from "../src/locales/it.js";
import pl from "../src/locales/pl.js";
import uk from "../src/locales/uk.js";
import { boardTime, withApp } from "./seed.js";

const compose = (page: Page) => page.locator("ortus-mail-compose");
const dialog = (page: Page) => compose(page).getByRole("dialog", { name: en.newMessage });
const inbox = (page: Page) => page.locator("ortus-mail-inbox");

/** A message as JMAP has it (the newest whose subject is `subject`). */
async function stored(page: Page, subject: string, properties: string[]): Promise<Record<string, unknown>> {
  const r = await page.request.post("/api/v1/mail/web/jmap", {
    headers: { "X-Requested-With": "ortus" },
    data: {
      using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
      methodCalls: [
        ["Email/query", { filter: { subject }, sort: [{ property: "receivedAt", isAscending: false }], limit: 1 }, "q"],
        ["Email/get", { "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties, fetchHTMLBodyValues: true, fetchTextBodyValues: true }, "g"],
      ],
    },
  });
  return (await r.json()).methodResponses[1][1].list[0];
}

for (const [code, texts, dir] of [["en", en, "ltr"], ["pl", pl, "ltr"], ["uk", uk, "ltr"], ["de", de, "ltr"], ["fr", fr, "ltr"], ["es", es, "ltr"], ["it", it, "ltr"], ["ar", ar, "rtl"]] as const) {
  test(`Compose opens in ${code}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.addInitScript((c) => localStorage.setItem("ortus.locale", c), code);
    await page.goto("/mail/compose");
    const box = compose(page).getByRole("dialog", { name: texts.newMessage as string });
    await expect(box).toBeVisible();
    await expect(box.getByRole("combobox", { name: texts.to as string })).toBeVisible();
    await expect(box.getByRole("combobox", { name: texts.cc as string, exact: true })).toBeVisible();
    await expect(box.getByRole("button", { name: texts.bcc as string, exact: true })).toBeVisible();
    await expect(box.getByRole("textbox", { name: texts.subject as string })).toBeVisible();
    await expect(box.getByRole("toolbar", { name: texts.formatting as string })).toBeVisible();
    await expect(box.getByRole("button", { name: texts.send as string, exact: true })).toBeDisabled();
    await expect(box.getByRole("button", { name: texts.sendLater as string })).toBeVisible();
    await expect(box.getByRole("button", { name: texts.closeKeepDraft as string })).toBeVisible();
    await expect(box.getByRole("combobox", { name: texts.label as string })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", dir);
    // The inbox is behind it.
    await expect(inbox(page).getByRole("navigation", { name: texts.folders as string })).toBeAttached();
    expect(errors).toEqual([]);
  });
}

test.describe("flows", () => {
  test.describe.configure({ mode: "serial" });

  test("write to someone suggested, attach, send, and undo", async ({ page }) => {
    await page.goto("/mail");
    await inbox(page).getByRole("link", { name: en.newMessage }).click();
    await expect(page).toHaveURL(/\/mail\/compose$/);
    const to = dialog(page).getByRole("combobox", { name: en.to });
    await expect(to).toBeFocused();
    await to.fill("anna");
    await dialog(page).getByRole("option", { name: /Anna Kowalska/ }).click();
    // Someone outside is marked so on their chip.
    const chip = dialog(page).locator(".person", { hasText: "Anna Kowalska" });
    await expect(chip.locator(".outside-badge")).toHaveText(en.outsideBadge);
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Shelter agreement review: pick a time");
    await dialog(page).getByRole("textbox", { name: en.message }).fill("Hi both,\n\nLet's do a 30-minute review of the shelter agreement changes.");
    await expect(dialog(page).getByText(en.draftSavedAt.replace("{time}", ""))).toBeVisible();
    await dialog(page).locator('input[type="file"]').setInputFiles({ name: "agenda.txt", mimeType: "text/plain", buffer: Buffer.from("1. Clause 4\n") });
    await expect(dialog(page).getByRole("group", { name: en.attachments })).toContainText("agenda.txt");
    await expect(dialog(page).getByRole("group", { name: en.attachments })).not.toContainText(en.uploading);
    await page.screenshot({ path: "test-results/compose.png" });
    await dialog(page).getByRole("button", { name: en.send, exact: true }).click();
    await expect(compose(page)).toHaveCount(0);
    const toast = page.locator("ortus-mail-app").getByRole("status").filter({ hasText: "Sent to 1 person" });
    await expect(toast).toBeVisible();
    await toast.getByRole("button", { name: /Undo/ }).click();
    await expect(dialog(page).getByRole("textbox", { name: en.subject })).toHaveValue("Shelter agreement review: pick a time");
    await expect(dialog(page).getByRole("textbox", { name: en.message })).toContainText("Let's do a 30-minute review");
    await expect(dialog(page).getByRole("group", { name: en.attachments })).toContainText("agenda.txt");
  });

  test("Cc and Bcc are chips with suggestions, and go with the message", async ({ page }) => {
    await page.goto("/mail/compose");
    await dialog(page).getByRole("combobox", { name: en.to }).fill("daniel@hydro.example");
    await dialog(page).getByRole("combobox", { name: en.to }).press("Enter");
    const cc = dialog(page).getByRole("combobox", { name: en.cc, exact: true });
    await cc.fill("anna");
    await expect(cc).toHaveAttribute("aria-expanded", "true");
    await dialog(page).getByRole("option", { name: /Anna Kowalska/ }).click();
    const ccChip = dialog(page).locator(".person", { hasText: "Anna Kowalska" });
    await expect(ccChip).toBeVisible();
    // Bcc is behind its link.
    await expect(dialog(page).getByRole("combobox", { name: en.bcc })).toHaveCount(0);
    await dialog(page).getByRole("button", { name: en.bcc, exact: true }).click();
    const bcc = dialog(page).getByRole("combobox", { name: en.bcc });
    await expect(bcc).toBeFocused();
    await bcc.fill("finance@ministry.example");
    await bcc.press("Enter");
    await expect(dialog(page).locator(".person", { hasText: "finance@ministry.example" })).toBeVisible();
    // A chip's remove button takes it away.
    await cc.fill("kasia@nowhere.example");
    await cc.press("Enter");
    await dialog(page).getByRole("button", { name: en.removeRecipient.replace("{name}", "kasia@nowhere.example") }).click();
    await expect(dialog(page).locator(".person", { hasText: "kasia@nowhere.example" })).toHaveCount(0);
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Copies for the record");
    await dialog(page).getByRole("textbox", { name: en.message }).fill("For the record.");
    await expect(dialog(page).getByText(en.draftSavedAt.replace("{time}", ""))).toBeVisible();
    const draft = await stored(page, "Copies for the record", ["to", "cc", "bcc"]);
    expect((draft.to as { email: string }[]).map((a) => a.email)).toEqual(["daniel@hydro.example"]);
    expect((draft.cc as { email: string }[]).map((a) => a.email)).toEqual(["anna@regional.example"]);
    expect((draft.bcc as { email: string }[]).map((a) => a.email)).toEqual(["finance@ministry.example"]);
    await dialog(page).getByRole("button", { name: en.send, exact: true }).click();
    await expect(page.locator("ortus-mail-app").getByRole("status").filter({ hasText: "Sent to 3 people" })).toBeVisible();
  });

  test("bold, italic, a list and a link go as HTML with a plain-text part", async ({ page }) => {
    await page.goto("/mail/compose");
    await dialog(page).getByRole("combobox", { name: en.to }).fill("daniel@hydro.example");
    await dialog(page).getByRole("combobox", { name: en.to }).press("Enter");
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Formats for the briefing");
    const text = dialog(page).getByRole("textbox", { name: en.message });
    await text.click();
    // Bold on the word chosen.
    await page.keyboard.type("Agenda");
    await page.keyboard.press("Shift+Home");
    const bold = dialog(page).getByRole("button", { name: en.bold });
    await bold.click();
    await expect(bold).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await bold.click();
    await expect(bold).toHaveAttribute("aria-pressed", "false");
    await dialog(page).getByRole("button", { name: en.bulletList }).click();
    await page.keyboard.type("Gauges");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Shelters");
    await page.keyboard.press("Shift+Home");
    await dialog(page).getByRole("button", { name: en.italic }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    // Out of the list, italic goes on with the line until it is turned off.
    const italic = dialog(page).getByRole("button", { name: en.italic });
    await expect(italic).toHaveAttribute("aria-pressed", "true");
    await italic.click();
    await expect(italic).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.type("Notes: ");
    await dialog(page).getByRole("button", { name: en.link }).click();
    const address = dialog(page).getByRole("textbox", { name: en.linkAddress });
    await expect(address).toBeFocused();
    await address.fill("example.org/notes");
    await address.press("Enter");
    await expect(text.locator("b")).toHaveText("Agenda");
    await expect(text.locator("ul li")).toHaveText(["Gauges", "Shelters"]);
    await expect(text.locator("i")).toHaveText("Shelters");
    await expect(text.locator("a")).toHaveAttribute("href", "https://example.org/notes");
    // Pasted markup comes in as plain text.
    await text.evaluate((box) => {
      const data = new DataTransfer();
      data.setData("text/html", '<img src="x" onerror="alert(1)"><b>pasted</b>');
      data.setData("text/plain", " pasted");
      box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(text).toContainText("pasted");
    await expect(text.locator("img")).toHaveCount(0);
    await expect(dialog(page).getByText(en.draftSavedAt.replace("{time}", ""))).toBeVisible();
    const draft = await stored(page, "Formats for the briefing", ["htmlBody", "textBody", "bodyValues"]);
    const values = draft.bodyValues as Record<string, { value: string }>;
    const html = values[(draft.htmlBody as { partId: string }[])[0]!.partId]!.value;
    const plain = values[(draft.textBody as { partId: string }[])[0]!.partId]!.value.replace(/\r\n/g, "\n");
    expect(html).toContain("<b>Agenda</b>");
    expect(html).toMatch(/<ul><li>Gauges<\/li><li><i>Shelters<\/i><\/li><\/ul>/);
    expect(html).toContain('<a href="https://example.org/notes">example.org/notes</a>');
    expect(html).not.toMatch(/<img|onerror|style=/);
    expect(plain).toContain("Agenda\n- Gauges\n- Shelters");
    expect(plain).toContain("Notes: example.org/notes (https://example.org/notes) pasted");
    // Closed and opened again, the formats are kept.
    await dialog(page).getByRole("button", { name: en.closeKeepDraft }).click();
    await page.goto("/mail?box=drafts");
    await inbox(page).getByRole("button", { name: /Formats for the briefing/ }).click();
    await expect(dialog(page).getByRole("textbox", { name: en.message }).locator("b")).toHaveText("Agenda");
  });

  test("close and keep draft: Compose goes, the draft stays in Drafts", async ({ page }) => {
    await page.goto("/mail?box=sent");
    await inbox(page).getByRole("link", { name: en.newMessage }).click();
    await dialog(page).getByRole("combobox", { name: en.to }).fill("jonas@police.example");
    await dialog(page).getByRole("combobox", { name: en.to }).press("Enter");
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Escort for Thursday");
    await dialog(page).getByRole("textbox", { name: en.message }).fill("Can the escort leave at 06:30?");
    await dialog(page).getByRole("button", { name: en.closeKeepDraft }).click();
    await expect(compose(page)).toHaveCount(0);
    // Back where the person was.
    await expect(page).toHaveURL(/\/mail\?box=sent$/);
    await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText(en.sent);
    await inbox(page).getByRole("navigation").getByRole("button", { name: new RegExp(`^${en.drafts}`) }).click();
    await inbox(page).getByRole("button", { name: /Escort for Thursday/ }).click();
    await expect(dialog(page).getByRole("textbox", { name: en.subject })).toHaveValue("Escort for Thursday");
    await expect(dialog(page).getByRole("textbox", { name: en.message })).toHaveText("Can the escort leave at 06:30?");
    // Escape first closes what is open in it: suggestions, the link field, Send later.
    const to = dialog(page).getByRole("combobox", { name: en.to });
    await to.fill("anna");
    await expect(dialog(page).getByRole("listbox", { name: en.suggestions })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page).getByRole("listbox", { name: en.suggestions })).toHaveCount(0);
    await expect(dialog(page)).toBeVisible();
    await to.fill("");
    await dialog(page).getByRole("button", { name: en.link }).click();
    await expect(dialog(page).getByRole("textbox", { name: en.linkAddress })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog(page).getByRole("textbox", { name: en.linkAddress })).toHaveCount(0);
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: en.sendLater }).click();
    await page.keyboard.press("Escape");
    await expect(dialog(page).getByLabel(en.pickTime)).toHaveCount(0);
    await expect(dialog(page)).toBeVisible();
    // Then Escape closes Compose, keeping the draft.
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Escort for Thursday, early");
    await page.keyboard.press("Escape");
    await expect(compose(page)).toHaveCount(0);
    await expect(inbox(page).getByRole("button", { name: /Escort for Thursday, early/ })).toBeVisible();
  });

  test("a file from Drive goes as a view link, and comes back with the draft", async ({ page }) => {
    await withApp(page, "drive");
    const linked: string[] = [];
    await page.route("**/api/v1/drive/items", (route) =>
      route.fulfill({
        json: {
          items: [
            { id: "f1", kind: "folder", name: "Harbour Library", mime: null },
            { id: "d1", kind: "file", name: "Shelter agreement.pdf", mime: "application/pdf" },
          ],
        },
      }),
    );
    await page.route("**/api/v1/drive/items?parent=f1", (route) => route.fulfill({ json: { items: [{ id: "s1", kind: "file", name: "Area schedule", mime: "application/vnd.ortus.sheet" }] } }));
    await page.route("**/api/v1/drive/items/s1/shares", (route) => route.fulfill({ json: { people: [], groups: [], outside: [], link: null, label: null } }));
    await page.route("**/api/v1/drive/items/s1/link", (route) => {
      linked.push(route.request().method());
      return route.fulfill({ json: { people: [], groups: [], outside: [], link: { url: "http://localhost/drive/public/s/tok123" }, label: null } });
    });
    await page.goto("/mail/compose");
    await dialog(page).getByRole("combobox", { name: en.to }).fill("anna@regional.example");
    await dialog(page).getByRole("combobox", { name: en.to }).press("Enter");
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Area schedule for the review");
    await dialog(page).getByRole("textbox", { name: en.message }).fill("Here is the schedule.");
    await dialog(page).getByRole("button", { name: en.attachFromDrive }).click();
    const picker = compose(page).getByRole("dialog", { name: en.attachFromDrive });
    await expect(picker.getByRole("button", { name: /Shelter agreement\.pdf/ })).toBeVisible();
    await picker.getByRole("button", { name: /Harbour Library/ }).click();
    await picker.getByRole("button", { name: /Area schedule/ }).click();
    await expect(picker).toHaveCount(0);
    expect(linked).toEqual(["POST"]);
    const files = dialog(page).getByRole("group", { name: en.attachments });
    await expect(files).toContainText("Area schedule");
    await expect(files).toContainText(en.driveLink);
    await expect(files.locator(".kind")).toHaveText(en.kindSheet);
    await expect(dialog(page).getByText(en.draftSavedAt.replace("{time}", ""))).toBeVisible();
    const draft = await stored(page, "Area schedule for the review", ["textBody", "bodyValues"]);
    const values = draft.bodyValues as Record<string, { value: string }>;
    expect(values[(draft.textBody as { partId: string }[])[0]!.partId]!.value.replace(/\r\n/g, "\n").trimEnd()).toBe("Here is the schedule.\n\nArea schedule: http://localhost/drive/public/s/tok123");
    // Closed and opened again: the link is a card again, not text.
    await dialog(page).getByRole("button", { name: en.closeKeepDraft }).click();
    await page.goto("/mail?box=drafts");
    await inbox(page).getByRole("button", { name: /Area schedule for the review/ }).click();
    await expect(dialog(page).getByRole("group", { name: en.attachments })).toContainText("Area schedule");
    await expect(dialog(page).getByRole("textbox", { name: en.message })).toHaveText("Here is the schedule.");
    // A file that already has a link keeps it (no new link replaces it).
    await page.route("**/api/v1/drive/items/d1/shares", (route) => route.fulfill({ json: { link: { url: "http://localhost/drive/public/s/old" } } }));
    await page.route("**/api/v1/drive/items/d1/link", (route) => {
      linked.push("d1");
      return route.abort();
    });
    await dialog(page).getByRole("button", { name: en.attachFromDrive }).click();
    await compose(page).getByRole("dialog", { name: en.attachFromDrive }).getByRole("button", { name: /Shelter agreement\.pdf/ }).click();
    await expect(dialog(page).getByRole("group", { name: en.attachments })).toContainText("Shelter agreement.pdf");
    expect(linked).toEqual(["POST"]);
  });

  test("send later waits in Scheduled and can be called back", async ({ page }) => {
    await page.goto("/mail/compose");
    await dialog(page).getByRole("combobox", { name: en.to }).fill("daniel@hydro.example");
    await dialog(page).getByRole("combobox", { name: en.to }).press("Enter");
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Briefing notes");
    await dialog(page).getByRole("textbox", { name: en.message }).fill("Notes for Thursday.");
    await dialog(page).getByRole("button", { name: en.sendLater }).click();
    await dialog(page).getByRole("button", { name: /Send tomorrow/ }).click();
    await expect(page.locator("ortus-mail-app").getByRole("status").filter({ hasText: "Scheduled for" })).toBeVisible();
    await inbox(page).getByRole("navigation").getByRole("button", { name: en.moreFolders }).click();
    await inbox(page).getByRole("navigation").getByRole("button", { name: new RegExp(`^${en.scheduled}`) }).click();
    await inbox(page).getByRole("button", { name: /Briefing notes/ }).click();
    const reader = inbox(page).getByRole("region", { name: "Briefing notes" });
    await expect(reader.getByRole("status")).toContainText("Goes");
    await reader.getByRole("button", { name: en.cancelSending }).click();
    await expect(dialog(page).getByRole("textbox", { name: en.subject })).toHaveValue("Briefing notes");
  });

  test("send later at a time picked", async ({ page }) => {
    await page.goto("/mail/compose");
    await dialog(page).getByRole("combobox", { name: en.to }).fill("daniel@hydro.example");
    await dialog(page).getByRole("combobox", { name: en.to }).press("Enter");
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Gauge review next week");
    await dialog(page).getByRole("button", { name: en.sendLater }).click();
    const when = dialog(page).getByLabel(en.pickTime);
    // A time gone by is refused.
    await when.fill("2020-01-01T09:00");
    await dialog(page).getByRole("button", { name: en.schedule }).click();
    await expect(dialog(page).getByRole("alert")).toHaveText(en.timeInPast);
    const later = new Date(Date.now() + 3 * 86_400_000);
    later.setHours(9, 30, 0, 0);
    const pad = (n: number) => String(n).padStart(2, "0");
    await when.fill(`${later.getFullYear()}-${pad(later.getMonth() + 1)}-${pad(later.getDate())}T09:30`);
    // Enter in the field schedules (it does not send now).
    await when.press("Enter");
    await expect(page.locator("ortus-mail-app").getByRole("status").filter({ hasText: "Scheduled for" })).toContainText("09:30");
    const submissions = await page.request.post("/api/v1/mail/web/jmap", { headers: { "X-Requested-With": "ortus" }, data: { using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:submission"], methodCalls: [["EmailSubmission/get", { ids: null }, "s"]] } });
    const sendAts = ((await submissions.json()).methodResponses[0][1].list as { sendAt: string }[]).map((s) => new Date(s.sendAt).getTime());
    expect(sendAts).toContain(later.getTime());
  });

  test("a label that needs a reason asks for one before sending", async ({ page }) => {
    await page.goto("/mail/compose");
    await dialog(page).getByRole("combobox", { name: en.to }).fill("anna@regional.example");
    await dialog(page).getByRole("combobox", { name: en.to }).press("Enter");
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Clause 4");
    await dialog(page).getByRole("combobox", { name: en.label }).selectOption("internal");
    const warning = dialog(page).getByRole("status").filter({ hasText: "needs a reason" });
    await expect(warning).toContainText("anna@regional.example");
    await expect(dialog(page).getByRole("button", { name: en.send, exact: true })).toBeDisabled();
    await dialog(page).getByRole("textbox", { name: en.reason }).fill("Anna drafted the agreement with us");
    await expect(dialog(page).getByRole("button", { name: en.send, exact: true })).toBeEnabled();
  });

  test("snooze takes a thread away until later, and it can come back now", async ({ page }) => {
    await page.goto("/mail?tab=other");
    await inbox(page).getByRole("button", { name: /River Authority/ }).click();
    const reader = inbox(page).getByRole("region", { name: "Gauge at the bridge passed 4.2 m" });
    // By keyboard: the menu takes focus, arrows move, Escape closes it
    // back to its button.
    await reader.getByRole("button", { name: en.snooze }).focus();
    await page.keyboard.press("Enter");
    const items = reader.getByRole("menuitem");
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(reader.getByRole("menu")).toHaveCount(0);
    await expect(reader.getByRole("button", { name: en.snooze })).toBeFocused();
    await reader.getByRole("button", { name: en.snooze }).click();
    await reader.getByRole("menuitem", { name: new RegExp(en.tomorrow) }).click();
    await expect(inbox(page).getByRole("button", { name: /River Authority/ })).toHaveCount(0);
    await inbox(page).getByRole("navigation").getByRole("button", { name: en.moreFolders }).click();
    await inbox(page).getByRole("navigation").getByRole("button", { name: new RegExp(`^${en.snoozed}`) }).click();
    await inbox(page).getByRole("button", { name: /River Authority/ }).click();
    await expect(reader.getByRole("status")).toContainText("Snoozed until");
    await reader.getByRole("button", { name: en.unsnooze }).click();
    await inbox(page).getByRole("navigation").getByRole("button", { name: new RegExp(`^${en.inbox}`) }).click();
    await inbox(page).getByRole("button", { name: en.filter }).click();
    await inbox(page).getByRole("menuitemradio", { name: en.tabOther }).click();
    await expect(inbox(page).getByRole("button", { name: /River Authority/ })).toBeVisible();
  });

  test("a sent message shows how its delivery goes, and Sent marks it", async ({ page }) => {
    await page.goto("/mail/compose");
    await dialog(page).getByRole("combobox", { name: en.to }).fill("kasia@nowhere.example");
    await dialog(page).getByRole("combobox", { name: en.to }).press("Enter");
    await dialog(page).getByRole("textbox", { name: en.subject }).fill("Delivery check");
    await dialog(page).getByRole("textbox", { name: en.message }).fill("Does this reach you?");
    await dialog(page).getByRole("button", { name: en.send, exact: true }).click();
    await expect(page.locator("ortus-mail-app").getByRole("status").filter({ hasText: "Sent to 1 person" })).toBeVisible();
    // nowhere.example has no mail servers: Ortus keeps trying, and says so.
    await expect(async () => {
      await page.goto("/mail?box=sent");
      const row = inbox(page).getByRole("button", { name: /Delivery check/ });
      await expect(row).toContainText(en.deliveryTryingShort, { timeout: 2000 });
      await row.click();
      const delivery = inbox(page).getByRole("region", { name: "Delivery check" }).getByRole("status", { name: en.deliveryTitle });
      await expect(delivery).toContainText(en.deliveryTrying.replace("{to}", "kasia@nowhere.example").split(";")[0]!, { timeout: 2000 });
      await expect(delivery).toContainText("no address for the mail servers of nowhere.example");
    }).toPass({ timeout: 60_000 });
  });

  test("a draft opens in Compose from Drafts", async ({ page }) => {
    await page.goto("/mail?box=drafts");
    await inbox(page).getByRole("button", { name: /Briefing notes/ }).click();
    await expect(dialog(page).getByRole("textbox", { name: en.subject })).toHaveValue("Briefing notes");
  });

  test("a reply carried from the inbox into Compose keeps its text", async ({ page }) => {
    await page.goto("/mail?tab=feeds");
    await inbox(page).getByRole("button", { name: /City News/ }).click();
    const reader = inbox(page).getByRole("region", { name: "Weekly digest" });
    await reader.getByRole("textbox", { name: /Reply to/ }).fill("Which roads?");
    await reader.getByRole("button", { name: en.openInCompose }).click();
    await expect(dialog(page).getByRole("textbox", { name: en.subject })).toHaveValue("Re: Weekly digest");
    await expect(dialog(page).locator(".person", { hasText: "City News" })).toBeVisible();
    await expect(dialog(page).getByRole("textbox", { name: en.message })).toHaveText("Which roads?");
  });
});

test("without the calendar app, Compose offers no times", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto("/mail/compose");
  const to = dialog(page).getByRole("combobox", { name: en.to });
  await to.fill("anna@regional.example");
  await to.press("Enter");
  await expect(dialog(page).getByRole("button", { name: en.timesThatWork })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("another app starts a message with a subject and text: Compose opens over the inbox", async ({ page }) => {
  await page.goto("/mail/compose?subject=shelter-agreement.docx&text=https%3A%2F%2Fexample.org%2Fdrive%3Ffile%3Dd1");
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole("textbox", { name: en.subject })).toHaveValue("shelter-agreement.docx");
  await expect(dialog(page).getByRole("textbox", { name: en.message })).toHaveText("https://example.org/drive?file=d1");
  // The inbox is behind it, and comes back when it closes.
  await expect(inbox(page)).toBeAttached();
  await dialog(page).getByRole("button", { name: en.closeKeepDraft }).click();
  await expect(page).toHaveURL(/\/mail$/);
  await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText(en.inbox);
});

test("Compose to someone by address", async ({ page }) => {
  await page.goto("/mail/compose?to=daniel%40hydro.example");
  await expect(dialog(page).locator(".person", { hasText: "daniel@hydro.example" })).toBeVisible();
  await expect(dialog(page).getByRole("textbox", { name: en.message })).toBeFocused();
});

test("someone with no mail address here is told so, and cannot send", async ({ page, browser }) => {
  const email = `outside-${Date.now()}@gmail.example`;
  const invited = await page.request.post("/api/v1/admin/users", { headers: { "X-Requested-With": "ortus" }, data: { email, name: "Petro Kovalenko" } });
  expect(invited.status(), await invited.text()).toBe(200);
  const link = new URL(((await invited.json()) as { link: string }).link);
  const petro = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await petro.goto(link.pathname + link.hash);
  await expect(petro).toHaveURL(/\/welcome$/);
  await petro.goto("/mail/compose?to=olena%40ministry.example");
  const compose = petro.locator("ortus-mail-compose");
  await expect(compose.getByText(en.cannotSendNoAddress)).toBeVisible();
  await expect(compose.getByRole("button", { name: en.send, exact: true })).toBeDisabled();
});

test("Compose at 1440 by 900, for the board", async ({ page }) => {
  await page.clock.setFixedTime(boardTime());
  await withApp(page, "drive");
  await page.route("**/api/v1/drive/items", (route) => route.fulfill({ json: { items: [{ id: "s1", kind: "file", name: "Area schedule, Harbour Library", mime: "application/vnd.ortus.sheet" }] } }));
  await page.route("**/api/v1/drive/items/s1/shares", (route) => route.fulfill({ json: { link: { url: "http://localhost/drive/public/s/area" } } }));
  await page.goto("/mail/compose");
  await dialog(page).getByRole("combobox", { name: en.to }).fill("ana@ministry.example");
  await dialog(page).getByRole("combobox", { name: en.to }).press("Enter");
  await dialog(page).getByRole("combobox", { name: en.cc, exact: true }).fill("anna");
  await dialog(page).getByRole("option", { name: /Anna Kowalska/ }).click();
  await dialog(page).getByRole("textbox", { name: en.subject }).fill("Reading room options for the client review");
  await dialog(page).getByRole("textbox", { name: en.message }).fill("Dear Ana,\n\nAhead of Wednesday's review, here are the three reading room options with their areas. Option C gives the 274 m² you asked for, with the café kept on the harbour side.\n\nBest regards,\nOlena");
  await dialog(page).getByRole("button", { name: en.attachFromDrive }).click();
  await compose(page).getByRole("dialog", { name: en.attachFromDrive }).getByRole("button", { name: /Area schedule/ }).click();
  await expect(dialog(page).getByText(en.draftSavedAt.replace("{time}", "11:58"))).toBeVisible();
  // The suggestions open, as on the board.
  await dialog(page).getByRole("combobox", { name: en.to }).fill("da");
  await expect(dialog(page).getByRole("listbox", { name: en.suggestions })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/next-ui-mail-compose.png" });
  await dialog(page).getByRole("combobox", { name: en.to }).fill("");
  await dialog(page).getByRole("button", { name: en.closeKeepDraft }).click();
});
