// WCAG 2.2 AA with axe on this app's screens: desktop and phone, light
// and dark. The page's CSP forbids inline scripts; the test bypasses it
// to put axe in.
import { expect, test } from "@playwright/test";
import en from "../src/locales/en.js";
import { axe } from "./axe.js";

test.use({ bypassCSP: true });

const PAGES = ["/mail", "/mail?tab=other", "/mail?box=needs", "/mail?box=junk", "/mail/compose", "/admin/domains", "/admin/migrations", "/admin/deliverability", "/admin/addresses"];

for (const [name, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the mail screens pass axe: ${name}, ${scheme}`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme });
      const failures: string[] = [];
      for (const path of PAGES) {
        await page.goto(path);
        // Live streams keep the network busy: wait for the screen instead.
        await page.locator("main#content > *").first().waitFor();
        await page.waitForTimeout(1000);
        failures.push(...(await axe(page)).map((f) => `${path}: ${f}`));
      }
      expect(failures).toEqual([]);
    });
  }
}

for (const [name, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  test(`a thread with its menus open, and Compose with everything open, pass axe: ${name}`, async ({ page }) => {
    await page.setViewportSize(size);
    const failures: string[] = [];
    const inbox = page.locator("ortus-mail-inbox");
    await page.goto("/mail");
    await inbox.getByRole("button", { name: /Ana Ferreira/ }).click();
    const reader = inbox.getByRole("region", { name: "Town hall tonight: talking points" });
    await reader.getByRole("button", { name: en.moreActions }).click();
    await expect(reader.getByRole("menu")).toBeVisible();
    failures.push(...(await axe(page)).map((f) => `more menu: ${f}`));
    await page.keyboard.press("Escape");
    await reader.getByRole("textbox", { name: /Reply to/ }).click();
    await expect(reader.getByRole("button", { name: en.openInCompose })).toBeVisible();
    failures.push(...(await axe(page)).map((f) => `reply: ${f}`));
    if (name === "desktop") {
      await page.goto("/mail");
      await inbox.getByRole("button", { name: en.filter, exact: true }).click();
      failures.push(...(await axe(page)).map((f) => `filter menu: ${f}`));
    }

    await page.goto("/mail/compose?to=anna%40regional.example");
    const dialog = page.locator("ortus-mail-compose").getByRole("dialog", { name: en.newMessage });
    await dialog.getByRole("combobox", { name: en.cc, exact: true }).fill("dan");
    await expect(dialog.getByRole("listbox", { name: en.suggestions })).toBeVisible();
    failures.push(...(await axe(page)).map((f) => `suggestions: ${f}`));
    await dialog.getByRole("combobox", { name: en.cc, exact: true }).press("Enter");
    await dialog.getByRole("button", { name: en.bcc, exact: true }).click();
    await dialog.getByRole("textbox", { name: en.subject }).fill("Checks");
    await dialog.getByRole("button", { name: en.link }).click();
    await dialog.getByRole("button", { name: en.sendLater }).click();
    await expect(dialog.getByLabel(en.pickTime)).toBeVisible();
    failures.push(...(await axe(page)).map((f) => `compose: ${f}`));
    expect(failures).toEqual([]);
  });
}
