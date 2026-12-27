import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { db } from "../playwright.config";
import { button, everybodyLeaves, invite, neod } from "./people";

test.afterEach(everybodyLeaves);

/** A link in a browser of its own. */
async function open(browser: Browser, link: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(link);
  return page;
}

async function enter(browser: Browser, link: string, name: string): Promise<Page> {
  const page = await open(browser, link);
  await page.getByLabel("Your name").fill(name);
  await button(page, "Accept the invitation").click();
  await expect(page.getByRole("heading", { name: `Welcome, ${name}!` })).toBeVisible();
  return page;
}

/** The line of `neod revoke` about a person: name, account, device. */
const listed = (file: string, name: string) =>
  neod("revoke", "-db", file).split("\n").map((line) => line.split(/\s+/)).find(([first]) => first === name)!;

const contact = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name });

test("an invitation lets one browser in and keeps it", async ({ browser }) => {
  const file = join(mkdtempSync(join(tmpdir(), "neoepyks-")), "neoepyks.db");
  const address = "http://localhost:18081";
  const start = async () => {
    const server = spawn("../.bin/neod", ["serve", "-db", file, "-listen", "127.0.0.1:18081"], { stdio: "ignore" });
    await expect.poll(() => fetch(address).then((r) => r.ok, () => false)).toBe(true);
    return async () => {
      const gone = new Promise((resolve) => server.once("exit", resolve));
      server.kill();
      await gone;
    };
  };
  let stop = await start();
  try {
    const link = neod("invite", "-db", file, "-url", address);
    const anna = await open(browser, link);
    await expect(anna.getByText("does not use end-to-end encryption")).toBeVisible();
    await anna.getByLabel("Your name").fill("Anna");
    await button(anna, "Accept the invitation").click();
    const welcome = anna.getByRole("heading", { name: "Welcome, Anna!" });
    await expect(welcome).toBeVisible();
    await expect(anna).toHaveURL(address + "/");

    await anna.reload();
    await expect(welcome).toBeVisible();
    await stop();
    await anna.reload().catch(() => {});
    stop = await start();
    await anna.goto(address);
    await expect(welcome).toBeVisible();

    // The link in the messenger stays an entrance for her, also from another website.
    await anna.goto("data:text/html," + encodeURIComponent(`<a href="${link}">neoEpyks</a>`));
    await anna.getByRole("link").click();
    await expect(welcome).toBeVisible();

    const eve = await open(browser, link);
    await eve.getByLabel("Your name").fill("Eve");
    await button(eve, "Accept the invitation").click();
    await expect(eve.getByRole("heading")).toHaveText("This link no longer works");

    neod("revoke", "-db", file, listed(file, "Anna")[2]!);
    await anna.evaluate(() => dispatchEvent(new Event("focus")));
    const signedOut = anna.getByRole("heading", { name: "You are signed out on this browser" });
    await expect(signedOut).toBeVisible();
    await anna.reload();
    await expect(signedOut).toBeVisible();
    // A new link brings her back.
    await anna.goto(neod("invite", "-db", file, "-url", address, "-account", listed(file, "Anna")[1]!));
    await button(anna, "Continue on this device").click();
    await expect(welcome).toBeVisible();
  } finally {
    await stop();
  }
});

test("a lost answer does not leave the person outside", async ({ browser }) => {
  const link = invite();
  const page = await open(browser, link);
  await page.getByLabel("Your name").fill("L".repeat(41));
  await button(page, "Accept the invitation").click();
  await expect(page.getByRole("alert")).toHaveText("Enter a name of up to 40 characters.");
  await page.route("**/api/join", async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await page.getByLabel("Your name").fill("Lena");
  await button(page, "Accept the invitation").click();
  await expect(page.getByRole("alert")).toContainText("That did not work.");
  await button(page, "Accept the invitation").click();
  await expect(page.getByRole("heading", { name: "Welcome, Lena!" })).toBeVisible();
  expect(neod("revoke", "-db", db).match(/^Lena /gm)).toHaveLength(1);
});

test("a second device belongs to the same person", async ({ browser }) => {
  const peter = await enter(browser, invite(), "Peter");
  await enter(browser, invite(), "Maria");
  const [, account, phone] = listed(db, "Maria");

  const tablet = await open(browser, invite("-account", account!));
  await expect(tablet.getByLabel("Your name")).toHaveCount(0);
  await button(tablet, "Continue on this device").click();
  await expect(tablet.getByRole("heading", { name: "Welcome, Maria!" })).toBeVisible();
  await expect(contact(tablet, "Peter")).toBeVisible();
  await expect(contact(tablet, "Maria")).toHaveCount(0);

  // The phone is lost, Maria is not.
  neod("revoke", "-db", db, phone!);
  await peter.evaluate(() => dispatchEvent(new Event("focus")));
  await expect(contact(peter, "Maria")).toHaveCount(1);
});

test("the inviter chooses the language, the person can change it", async ({ browser }) => {
  const link = invite("-language", "ru");
  const page = await open(browser, link);
  await expect(page.getByRole("heading")).toHaveText("Вас пригласили в neoEpyks");
  await page.getByLabel("Ваше имя").fill("Олег");
  await button(page, "Принять приглашение").click();
  await expect(page.getByRole("heading", { name: "Здравствуйте, Олег!" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Здравствуйте, Олег!" })).toBeVisible();

  await button(page, "English").click();
  await expect(page.getByRole("heading", { name: "Welcome, Олег!" })).toBeVisible();
  await page.goto("about:blank");
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Welcome, Олег!" })).toBeVisible();
});
