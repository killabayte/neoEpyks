import { expect, test } from "@playwright/test";
import { button, contact, couple, enter, everybodyLeaves, field, invite, line, listed, messages, neod, write } from "./people";
import { db } from "../playwright.config";

// Nobody calls look() here: whatever changes has to appear by itself.
test.afterEach(everybodyLeaves);

test("both write at the same time, one loses the connection, and both have the same history after it", async ({ browser }) => {
  const [one, two] = await couple(browser, "Faina", "Oleg");
  await write(one, "Hello");
  await contact(two, "Faina").click();
  await expect(messages(two)).toHaveText(["Today", /^FHello/]);
  const network = await line(two);
  await expect(messages(two)).toHaveCount(2);

  const both = async (what: string) => {
    for (let n = 1; n <= 5; n++) await Promise.all([write(one, `${what} ${n} by Faina`), write(two, `${what} ${n} by Oleg`)]);
  };
  await both("Together");
  for (const page of [one, two]) await expect(messages(page)).toHaveCount(12);
  await network.disconnect();
  await both("Apart");
  await expect(messages(two).getByText("Not sent yet").first()).toBeVisible();
  await expect(messages(one)).toHaveCount(17);
  await network.connect();

  // The line is back as well.
  await expect.poll(() => network.lines.length).toBe(2);
  await expect(two.locator(".pending")).toHaveCount(0);
  await write(one, "Back");
  await expect(messages(two).last()).toContainText("Back");

  const texts = (page: typeof one) => messages(page).locator("p").allTextContents();
  for (const page of [one, two]) {
    await expect(messages(page)).toHaveCount(23);
    await expect(page.locator(".pending")).toHaveCount(0);
  }
  const history = await texts(one);
  expect(await texts(two)).toEqual(history);
  expect(new Set(history).size).toBe(22);
  for (const name of ["Faina", "Oleg"]) {
    const own = history.filter((text) => text.endsWith(name));
    expect(own).toEqual(["Together", "Apart"].flatMap((what) => [1, 2, 3, 4, 5].map((n) => `${what} ${n} by ${name}`)));
  }
});

test("what is new shows in the title and in the contacts, and moves nobody who reads further up", async ({ browser }) => {
  const [one, two] = await couple(browser, "Zhanna", "Ruslan");
  await write(one, "The first\n".repeat(60));
  await write(one, "The second");
  await expect(contact(two, "Zhanna")).toHaveAccessibleName("Zhanna Unread messages: 2");
  await expect(two).toHaveTitle("(2) neoEpyks");

  // Another window of the same browser learns of everything as well.
  const tab = await two.context().newPage();
  await tab.goto("/");
  await expect(tab).toHaveTitle("(2) neoEpyks");
  await contact(two, "Zhanna").click();
  for (const page of [two, tab]) {
    await expect(contact(page, "Zhanna")).toHaveAccessibleName("Zhanna");
    await expect(page).toHaveTitle("neoEpyks");
  }

  const history = two.getByRole("region", { name: "Messages" });
  const place = () => messages(two).nth(1).evaluate((message) => Math.round(message.getBoundingClientRect().top));
  await history.evaluate((history) => history.scrollBy(0, -400));
  const before = await place();
  await write(one, "The third");
  await expect(messages(two)).toHaveCount(4);
  await expect(contact(two, "Zhanna")).toHaveAccessibleName("Zhanna Unread messages: 1");
  await expect(two).toHaveTitle("(1) neoEpyks");
  expect(await place()).toBe(before);
  await history.evaluate((history) => history.scrollTo(0, 0));
  await expect(two).toHaveTitle("neoEpyks");
  await write(one, "The fourth");
  await expect(messages(two).last()).toContainText("The fourth");
  await expect(messages(two).last()).toBeInViewport();

  // Somebody who joins appears for everybody, and a draft survives that.
  await field(two).fill("Not finished");
  await enter(browser, invite(), "Taras");
  for (const page of [one, two]) await expect(contact(page, "Taras")).toBeVisible();
  await expect(field(two)).toHaveValue("Not finished");
});

test("a message that is seen in the history does not hold up the next one", async ({ browser }) => {
  const [one] = await couple(browser, "Polina", "Artur");
  let fail = () => {};
  const failed = new Promise<void>((resolve) => (fail = resolve));
  let sent = 0;
  await one.route("**/events", async (route) => {
    if (route.request().method() !== "POST" || sent++) return route.continue();
    await route.fetch();
    await failed;
    await route.abort();
  });
  await write(one, "The first");
  await expect(messages(one)).toHaveCount(2);
  await expect(one.locator(".pending")).toHaveCount(0); // the server announced it
  await write(one, "The second");
  await expect(one.locator(".pending")).toHaveCount(1);
  fail();
  await expect(one.locator(".pending")).toHaveCount(0, { timeout: 2000 });
  await expect(messages(one)).toHaveText(["Today", /^The first/, /^The second/]);
  expect(sent).toBe(2);
});

test("a page asks again after an answer was lost, and learns from a broken line that it is signed out", async ({ browser }) => {
  const [one, two] = await couple(browser, "Emma", "Igor");
  const network = await line(two);
  network.mute();
  let asked = 0;
  two.on("request", (request) => void (request.url().includes("/api/") && asked++));
  /** Until the page has asked for everything that it wants. */
  const quiet = async () => {
    for (let before = -1; before !== asked;) {
      before = asked;
      await two.waitForTimeout(300);
    }
  };

  // What happens while the page is already asking is not lost.
  let asking = false;
  let goOn = () => {};
  const written = new Promise<void>((resolve) => (goOn = resolve));
  await two.route("**/api/home", async (route) => {
    const response = await route.fetch();
    asking = true;
    await written;
    await route.fulfill({ response });
  });
  network.say("changed");
  await expect.poll(() => asking).toBe(true);
  await write(one, "Hello");
  await expect(one.locator(".pending")).toHaveCount(0);
  network.say("changed");
  goOn();
  await expect(contact(two, "Emma")).toHaveAccessibleName("Emma Unread messages: 1");
  await two.unroute("**/api/home");
  await contact(two, "Emma").click();
  await expect(messages(two)).toHaveCount(2);
  await quiet();

  // The line holds, but first the home and then the history does not arrive.
  let lost = 0;
  for (const [n, what] of ["**/api/home", "**/events*"].entries()) {
    await two.route(what, (route) => {
      lost++;
      return route.abort();
    });
    lost = 0;
    await write(one, `News ${n}`);
    await expect(one.locator(".pending")).toHaveCount(0);
    network.say("changed");
    await expect.poll(() => lost).toBe(1);
    await two.unroute(what);
    await expect(messages(two).getByText(`News ${n}`)).toHaveCount(0);
    network.say("alive");
    await expect(messages(two).last()).toContainText(`News ${n}`);
    await quiet();
  }

  // Nothing is missing, so nothing is asked.
  await expect(two.locator(".notice")).toHaveCount(0);
  asked = 0;
  network.say("alive");
  await two.waitForTimeout(500);
  expect(asked).toBe(0);

  // Another network: the old line may be dead without a sign, so there is a new one at once.
  await two.evaluate(() => void dispatchEvent(new Event("online")));
  await expect.poll(() => network.lines.length, { timeout: 2000 }).toBe(2);

  await network.cut();
  await expect.poll(() => network.lines.length).toBe(3);
  neod("revoke", "-db", db, listed(db, "Igor")[2]!);
  await network.cut();
  await expect(two.getByRole("heading", { name: "You are signed out on this browser" })).toBeVisible();
  await two.waitForTimeout(3500);
  expect(network.lines.length).toBe(3);
  await expect(button(two, "Send")).toHaveCount(0);
});
