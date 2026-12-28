import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { button, call, contact, enter, everybodyLeaves, field, heard, household, listed, look, messages, neod, write } from "./people";

test.afterEach(everybodyLeaves);

test("a household moves to another host, and open pages forget what came after the backup", async ({ browser }) => {
  test.slow();
  const home = household(18089);
  let stop = await home.start();
  try {
    const alice = await enter(browser, home.invite(), "Alice");
    const bob = await enter(browser, home.invite(), "Bob");
    const carol = await enter(browser, home.invite(), "Carol");
    const dan = await enter(browser, home.invite(), "Dan");
    const signedOut = dan.getByRole("heading", { name: "You are signed out on this browser" });
    neod("revoke", "-db", home.file, listed(home.file, "Dan")[2]!);
    await look(dan);
    await expect(signedOut).toBeVisible();
    await contact(alice, "Bob").click();
    await write(alice, "One");
    await contact(bob, "Alice").click();
    await expect(messages(bob)).toHaveText(["Today", /One/]);
    await write(bob, "Two");
    await expect(messages(alice)).toHaveText(["Today", /One/, /Two/]);

    const backup = join(mkdtempSync(join(tmpdir(), "neoepyks-backup-")), "family.db");
    expect(neod("backup", "-db", home.file, backup)).toBe(`Backed up to ${backup} (people=4, messages=2)`);

    // Alice begins a conversation. Then she only learns that her messages have arrived, the history does not come.
    await contact(alice, "Carol").click();
    await write(alice, "Lost at the beginning");
    await contact(carol, "Alice").click();
    await expect(messages(carol)).toHaveText(["Today", /Lost at the beginning/]);
    await contact(alice, "Bob").click();
    await expect(messages(alice)).toHaveCount(3);
    let silent = true;
    let releaseHistory = () => {};
    const historyMoved = new Promise<void>((resolve) => (releaseHistory = resolve));
    const oldHistory = alice.waitForResponse(async (response) => response.url().includes("/events?") && (await response.text()).includes("late"));
    let read = false;
    await alice.route("**/events?*", async (route) => {
      if (!silent) return route.continue();
      const response = await route.fetch();
      if (!(await response.text()).includes("Answered late")) return route.abort();
      read = true;
      await historyMoved;
      await route.fulfill({ response });
    });
    for (const text of ["Lost 1", "Lost 2"]) await write(alice, text);
    await expect(messages(bob)).toHaveText(["Today", /One/, /Two/, /Lost 1/, /Lost 2/]);
    await expect(alice.locator(".pending")).toHaveCount(0);
    // The old server still accepts this one, but its answer comes after the move, and so does the history with it.
    let release = () => {};
    const moved = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await alice.route("**/events", async (route) => {
      if (held++) return route.continue();
      const response = await route.fetch();
      await moved;
      await route.fulfill({ response });
    });
    await write(alice, "Answered late");
    await expect(messages(bob)).toHaveCount(6);
    await expect.poll(() => read).toBe(true);

    await stop();
    await write(alice, "Waits for Bob");
    await contact(alice, "Carol").click();
    await write(alice, "Waits for Carol");
    await contact(alice, "Bob").click();
    await field(alice).fill("Half a mess");
    silent = false;

    const elsewhere = join(mkdtempSync(join(tmpdir(), "neoepyks-elsewhere-")), "neoepyks.db");
    expect(neod("restore", "-db", elsewhere, backup)).toBe(`Restored to ${elsewhere} (people=4, messages=2)`);
    stop = await home.start(elsewhere);

    // Nobody loads a page again.
    await expect(messages(bob)).toHaveText(["Today", /One/, /Two/], { timeout: 15_000 });
    await expect(messages(alice)).toHaveText(["Today", /One/, /Two/, /Answered late/, /Waits for Bob/]);
    await expect(alice.locator(".pending")).toHaveCount(2);
    releaseHistory();
    await (await oldHistory).finished();
    await alice.waitForTimeout(200); // the page has read it
    await expect(alice.locator(".pending")).toHaveCount(2);
    release();
    const both = ["Today", /One/, /Two/, /Answered late/, /Waits for Bob/];
    for (const page of [alice, bob]) await expect(messages(page)).toHaveText(both);
    await expect(messages(carol)).toHaveText(["Today", /Waits for Carol/]);
    await expect(field(alice)).toHaveValue("Half a mess");
    await contact(alice, "Carol").click();
    await expect(messages(alice)).toHaveText(["Today", /Waits for Carol/]);
    await expect(alice.locator(".pending")).toHaveCount(0);

    await contact(alice, "Bob").click();
    await call(alice, bob);
    for (const page of [alice, bob]) await expect.poll(() => heard(page), { timeout: 25_000 }).toBeGreaterThan(0.0001);
    await button(alice, "Hang up").click();
    for (const page of [alice, bob]) {
      await expect(messages(page)).toHaveText([...both, /^Call/]);
      await page.reload();
      await contact(page, page === alice ? "Bob" : "Alice").click();
      await expect(messages(page)).toHaveText([...both, /^Call/]);
    }
    await dan.reload();
    await expect(signedOut).toBeVisible();
  } finally {
    await stop();
  }
});
