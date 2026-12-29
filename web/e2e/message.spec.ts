import { expect, test, type Page } from "@playwright/test";
import { button, contact, couple, everybodyLeaves, field, invite, line, listed, look, messages, neod, write } from "./people";
import { db } from "../playwright.config";

test.afterEach(everybodyLeaves);

test("a message waits for somebody who is offline and arrives once", async ({ browser }) => {
  const [one, two] = await couple(browser, "Vera", "Boris");
  await two.goto("about:blank");

  // Nothing arrives, not even the start of the conversation. What she writes stays in the browser.
  await one.route("**/api/**", (route) => route.abort());
  await write(one, "First");
  await expect(messages(one).getByText("Not sent yet")).toBeVisible();
  await one.unroute("**/api/**");
  await one.reload();
  await expect(messages(one)).toHaveText(["Today", /^First/]);
  await expect(one.locator(".pending")).toHaveCount(0);

  // The server keeps the next message, but no answer comes back, twice. Then Vera reloads the page.
  let lost = 0;
  await one.route("**/events*", async (route) => {
    if (route.request().method() === "POST") {
      await route.fetch();
      lost++;
    }
    await route.abort();
  });
  await write(one, "Hello\n<b>Peter</b>");
  await expect(messages(one).getByText("Not sent yet")).toBeVisible();
  await look(one);
  await expect.poll(() => lost).toBeGreaterThan(1);
  await one.unrouteAll({ behavior: "wait" });
  await one.reload();
  await write(one, "How are you?");
  await expect(one.locator(".pending")).toHaveCount(0);
  const all = ["Today", /^First/, /^Hello\n<b>Peter<\/b>\d\d:\d\d$/, /^How are you\?\d\d:\d\d$/];
  await expect(messages(one)).toHaveText(all);
  await one.close();

  await two.goto("/");
  await expect(contact(two, "Vera")).toHaveAccessibleName("Vera Unread messages: 3");
  await contact(two, "Vera").click();
  await expect(messages(two)).toHaveCount(4);
  await expect(messages(two).nth(2)).toContainText("<b>Peter</b>");
  await expect(contact(two, "Vera")).toHaveAccessibleName("Vera");
  await two.reload();
  await expect(messages(two)).toHaveCount(4);
});

test("a refused message is shown, stops nothing and can be deleted", async ({ browser }) => {
  const [one, two] = await couple(browser, "Nina", "Lev");
  await one.setViewportSize({ width: 360, height: 480 });
  await one.route("**/events", (route) => route.request().method() === "POST" ? route.fulfill({ status: 403 }) : route.continue());
  await write(one, "Too long\n".repeat(30));
  await expect(messages(one).getByText("This message could not be sent.")).toBeVisible();
  await one.unroute("**/events");
  await write(one, "Again");
  await expect(messages(one)).toHaveText(["Today", /^Again/, /^Too long/]);
  await expect(one.locator(".pending")).toHaveCount(0);

  // It stands below everything that arrives, so a new message can be out of sight and is not seen then.
  await one.goBack();
  await look(two);
  await contact(two, "Nina").click();
  await write(two, "An answer");
  await expect(two.locator(".pending")).toHaveCount(0);
  await one.goForward();
  await expect(messages(one).getByText("An answer")).not.toBeInViewport();
  await one.goBack();
  await expect(contact(one, "Lev")).toHaveAccessibleName("Lev Unread messages: 1");
  await one.goForward();
  await expect(messages(one)).toHaveCount(4);
  const seen = one.waitForResponse((response) => response.url().endsWith("/seen"));
  await button(one, "Delete").click();
  await expect(messages(one)).toHaveText(["Today", /^Again/, /^LAn answer/]);
  await seen;
  await one.goBack();
  await expect(contact(one, "Lev")).toHaveAccessibleName("Lev");
});

test("a message finds its conversation again if the server does not know the first answer any more", async ({ browser }) => {
  const [one, two] = await couple(browser, "Yulian", "Miron");
  await one.route("**/api/direct", (route) => route.fulfill({ json: { room: "of-the-old-server" } }), { times: 1 });
  const refused = one.waitForResponse((response) => response.url().includes("of-the-old-server"));
  await write(one, "Hello");
  expect((await refused).status()).toBe(404);
  await expect(messages(one)).toHaveText(["Today", /^Hello\d\d:\d\d$/]);
  await look(two);
  await contact(two, "Yulian").click();
  await expect(messages(two)).toHaveText(["Today", /^YHello/]);
});

test("another message under a used ID is not taken for the first", async ({ browser }) => {
  const [one] = await couple(browser, "Yana", "Denis");
  await one.addInitScript(() => (crypto.getRandomValues = (array) => array)); // every ID is zero
  await one.reload();
  await write(one, "Hello");
  await expect(one.locator(".pending")).toHaveCount(0);
  await write(one, "Goodbye");
  const both = ["Today", /^Hello/, /^Goodbye.*This message could not be sent/];
  await expect(messages(one)).toHaveText(both);
  await one.reload();
  await expect(messages(one)).toHaveText(both);
  await button(one, "Delete").click();
  await expect(messages(one)).toHaveCount(2);
});

test("the count is cleared later if that fails at first, and Forward opens what is new", async ({ browser }) => {
  const [one, two] = await couple(browser, "Kira", "Mark");
  await one.goBack();
  await look(two);
  await contact(two, "Kira").click();
  await write(two, "Hello");
  await expect(two.locator(".pending")).toHaveCount(0);
  let failed = 0;
  await one.route("**/seen", (route) => {
    failed++;
    return route.abort();
  });
  await one.goForward();
  await expect(messages(one)).toHaveText(["Today", /^MHello/]);
  await expect(contact(one, "Mark")).toHaveAccessibleName("Mark Unread messages: 1");
  await expect.poll(() => failed).toBeGreaterThan(0);
  await one.unroute("**/seen");
  await look(one);
  await expect(contact(one, "Mark")).toHaveAccessibleName("Mark");
});

test("a new sign-in in the same browser doubles nothing and shows nothing of somebody else", async ({ browser }) => {
  const [one, two] = await couple(browser, "Alla", "Timur");
  const [, account, device] = listed(db, "Alla");
  // The message arrives, the answer does not, and she cannot see it in the history either.
  let sent = 0;
  await one.route("**/events", async (route) => {
    if (route.request().method() === "POST") {
      if (sent++) return route.continue();
      await route.fetch();
    }
    await route.abort();
  });
  // The page tries again. Between its two requests she signs in anew in a second tab.
  let attempts = 0;
  let goOn = () => {};
  const signedIn = new Promise<void>((resolve) => (goOn = resolve));
  await one.route("**/api/direct", async (route) => {
    const response = await route.fetch();
    if (++attempts > 1) await signedIn;
    await route.fulfill({ response });
  });
  await write(one, "Hello");
  await expect(messages(one).getByText("Not sent yet")).toBeVisible();
  await look(one);
  await expect.poll(() => attempts).toBe(2);
  neod("revoke", "-db", db, device!);
  const tab = await one.context().newPage();
  await tab.goto(invite("-account", account!));
  await button(tab, "Continue on this device").click();
  await expect(contact(tab, "Timur")).toBeVisible();
  const second = one.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/events"));
  await one.unroute("**/events");
  goOn();
  expect((await second).status()).toBe(410);
  await expect(messages(one)).toHaveText(["Today", /^Hello\d\d:\d\d$/]);
  expect(await one.evaluate(() => JSON.stringify(localStorage))).not.toContain("Hello");
  await look(two);
  await contact(two, "Alla").click();
  await expect(messages(two)).toHaveText(["Today", /^AHello/]);

  // She leaves a draft and a message that does not get through. Then the browser is somebody else's.
  await one.context().route("**/events", (route) => route.abort()); // its other tab would send the message
  await write(one, "Secret");
  await expect(messages(one).getByText("Not sent yet")).toBeVisible();
  await field(one).fill("Also secret");
  neod("revoke", "-db", db, await tab.evaluate(async () => (await (await fetch("/api/home")).json()).device));
  await tab.goto(invite());
  await tab.getByLabel("Your name").fill("Olga");
  await button(tab, "Accept the invitation").click();
  await expect(tab.getByRole("heading", { name: "Welcome, Olga!" })).toBeVisible();
  await one.context().unroute("**/events");
  await look(one);
  await expect(one.locator(".profile")).toContainText("Olga");
  await contact(one, "Timur").click();
  await expect(field(one)).toHaveValue("");
  await expect(messages(one)).toHaveCount(0);
  expect(await one.evaluate(() => JSON.stringify(localStorage))).not.toContain("ecret");
});

/** Many messages at once, as if typed on the page. */
const chatter = (page: Page, from: number, to: number) => page.evaluate(async ([from, to]) => {
  const { people, device } = await (await fetch("/api/home")).json();
  const { room } = people.find(({ room }: { room?: string }) => room);
  for (let n = from!; n <= to!; n++) {
    const id = n.toString(16).padStart(32, "0");
    const body = JSON.stringify({ id, version: 1, payload: JSON.stringify({ text: `Message ${n}` }) });
    await fetch(`/api/rooms/${room}/events`, { method: "POST", body, headers: { device } });
  }
}, [from, to]);

test("an answer that comes late does not move an old message to the end", async ({ browser }) => {
  const [one, two] = await couple(browser, "Dina", "Pavel");
  let reads = false;
  await one.route("**/events", async (route) => {
    if (route.request().method() === "POST") await route.fetch();
    else if (reads) return route.continue();
    await route.abort();
  });
  await write(one, "Message 1");
  await expect(messages(one).getByText("Not sent yet")).toBeVisible();
  await one.goBack();
  await chatter(two, 2, 105);
  reads = true;
  (await line(one)).mute(); // so that she learns nothing by herself below
  await contact(one, "Pavel").click();
  await expect(messages(one)).toHaveCount(103); // the button, the day, 100 and the one that waits
  await expect(messages(one).last()).toHaveText(/^Message 1\d\d:\d\d/);
  await one.unrouteAll({ behavior: "wait" });
  await look(one);
  await expect(messages(one).last()).toContainText("Message 105");
  await expect(messages(one)).toHaveCount(102); // with the day and the button

  // The page learns from any request that she is signed out.
  neod("revoke", "-db", db, listed(db, "Dina")[2]!);
  await button(one, "Earlier messages").click();
  await expect(one.getByRole("heading", { name: "You are signed out on this browser" })).toBeVisible();
});

test("a long history opens at its end and goes back page by page", async ({ browser }) => {
  const [one, two] = await couple(browser, "Rita", "Gleb");
  const sent = one.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/events"));
  await write(one, "Message 1");
  await sent; // the page shows it earlier, but only now there is a conversation
  await expect(messages(one)).toHaveCount(2);
  await chatter(one, 2, 230);
  await look(one);
  await expect(messages(one)).toHaveCount(231);
  // What she sent long ago belongs to the earlier messages now, not to the end.
  await one.goBack();
  await contact(one, "Gleb").click();
  await expect(messages(one)).toHaveCount(102); // with the day and the button
  await expect(messages(one).last()).toContainText("Message 230");

  await look(two);
  await contact(two, "Rita").click();
  await expect(two.getByText("Message 230", { exact: true })).toBeInViewport();
  await expect(contact(two, "Rita")).toHaveAccessibleName("Rita");
  await button(two, "Earlier messages").click();
  await expect(messages(two)).toHaveCount(202);
  await expect(two.getByText("Message 131", { exact: true })).toBeInViewport();
  await button(two, "Earlier messages").click();
  await expect(messages(two)).toHaveCount(231);
  await expect(button(two, "Earlier messages")).toHaveCount(0);
  await expect(two.getByText("Message 31", { exact: true })).toBeInViewport();

  // Reading old messages does not dismiss a new one.
  await write(one, "One more");
  await expect(one.locator(".pending")).toHaveCount(0);
  await look(two);
  await expect(messages(two)).toHaveCount(232);
  await expect(two.getByText("Message 31", { exact: true })).toBeInViewport();
  await expect(contact(two, "Rita")).toHaveAccessibleName("Rita Unread messages: 1");
  await two.getByRole("region", { name: "Messages" }).evaluate((history) => history.scrollTo(0, 0));
  await expect(contact(two, "Rita")).toHaveAccessibleName("Rita");
});

test("a phone goes back to the contacts and keeps the draft", async ({ browser }) => {
  const [one] = await couple(browser, "Zoya", "Egor");
  await one.setViewportSize({ width: 360, height: 740 });
  await field(one).fill("Not finished");
  await expect(contact(one, "Egor")).toBeHidden();
  await button(one, "Back to contacts").click();
  await contact(one, "Egor").click();
  await expect(field(one)).toHaveValue("Not finished");
  await button(one, "Send").click();
  await expect(messages(one)).toHaveCount(2);
  await expect(field(one)).toHaveValue("");
  await one.goBack();
  await expect(contact(one, "Egor")).toBeVisible();
  expect(one.url()).toMatch(/\/$/);
});
