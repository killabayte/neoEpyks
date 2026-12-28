import { expect, test, type Page } from "@playwright/test";
import { button, contact, couple, enter, everybodyLeaves, heard, invite, line, listed, messages, pair, write } from "./people";
import { db } from "../playwright.config";

// Nobody calls look() here: calls appear by themselves.
test.afterEach(everybodyLeaves);

const status = (page: Page, text: string) => page.getByRole("status").getByText(text, { exact: true });
const microphone = (page: Page) => page.evaluate(() => (window as any).microphones.map((track: MediaStreamTrack) => track.readyState));

/** Remembers the microphones that the page opened. */
const watchMicrophones = (page: Page) => page.evaluate(() => {
  const all: MediaStreamTrack[] = ((window as any).microphones = []);
  const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (options) => {
    const stream = await open(options);
    all.push(...stream.getTracks());
    return stream;
  };
});

test("two people call, talk, mute and hang up", async ({ browser }) => {
  const [alice, bob] = await couple(browser, "Agata", "Bogdan");
  await watchMicrophones(alice);
  await button(alice, "Call").click();
  await expect(status(alice, "Calling…")).toBeVisible();
  await expect(alice.getByRole("heading")).toHaveText("Bogdan");
  await expect(status(bob, "Incoming call")).toBeVisible();
  await expect(bob.getByRole("heading")).toHaveText("Agata");
  await expect(bob).toHaveTitle("Agata is calling");
  const ringing = (page: Page) => page.evaluate(() => [...(window as any).ringing].map(({ state }) => state));
  for (const page of [alice, bob]) await expect.poll(() => ringing(page)).toEqual(["running"]);
  await button(bob, "Answer").click();
  await expect.poll(() => heard(alice)).toBeGreaterThan(0.0001);
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001);
  for (const page of [alice, bob]) expect(await ringing(page)).toEqual(["closed"]);
  await expect(bob).toHaveTitle("neoEpyks");

  await button(alice, "Mute").click();
  await expect(bob.getByRole("listitem").filter({ hasText: "Agata" })).toContainText("microphone off");
  await expect.poll(() => heard(bob)).toBeLessThan(0.000001);
  expect(await heard(alice)).toBeGreaterThan(0.0001);
  await button(alice, "Unmute").click();
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001);

  await button(bob, "Hang up").click();
  for (const page of [alice, bob]) {
    await expect(messages(page)).toHaveText(["Today", /^Call · \d+ s\d\d:\d\d$/]);
    await expect(contact(page, page === alice ? "Bogdan" : "Agata")).toBeVisible();
  }
  expect(await microphone(alice)).toEqual(["ended"]);
  await expect(contact(bob, "Agata")).toHaveAccessibleName("Agata");
});

test("declined, cancelled and missed calls stand in the conversation", async ({ browser }) => {
  const [one, two] = await couple(browser, "Marta", "Roman");
  await watchMicrophones(one);
  await write(one, "Are you there?");
  await button(one, "Call").click();
  await button(two, "Decline").click();
  await expect(messages(one)).toHaveText(["Today", /^Are you/, /^Declined/]);
  // The message is still new, the call that he declined is not a reason to look.
  await expect(two.getByRole("heading")).toContainText(["Contacts", "Welcome"]);
  await contact(two, "Marta").click();
  await expect(messages(two)).toHaveText(["Today", /Are you/, /^Declined/]);
  await two.goBack();

  await button(one, "Call").click();
  await expect(button(two, "Answer")).toBeVisible();
  await button(one, "Hang up").click();
  await expect(button(two, "Answer")).toHaveCount(0);
  await expect(messages(one).last()).toHaveText(/^You cancelled the call/);
  expect(await microphone(one)).toEqual(["ended", "ended"]);
  await expect(contact(two, "Marta")).toHaveAccessibleName("Marta Unread messages: 1");
  await expect(two).toHaveTitle("(1) neoEpyks");
  await contact(two, "Marta").click();
  await expect(messages(two).last()).toHaveText(/^Missed call/);
  await expect(contact(two, "Marta")).toHaveAccessibleName("Marta");
});

test("somebody in a call is busy, and one device of several answers", async ({ browser }) => {
  const [one, two] = await couple(browser, "Sofia", "Artem");
  const tablet = await enter(browser, invite("-account", listed(db, "Artem")[1]!), "Artem");
  const third = await enter(browser, invite(), "Lydia");
  await button(one, "Call").click();
  for (const page of [two, tablet]) await expect(status(page, "Incoming call")).toBeVisible();
  await button(tablet, "Answer").click();
  await expect(button(two, "Answer")).toHaveCount(0);
  await expect(two.getByRole("heading", { name: "Welcome, Artem!" })).toBeVisible();
  await expect.poll(() => heard(tablet)).toBeGreaterThan(0.0001);

  await contact(third, "Artem").click();
  await button(third, "Call").click();
  await expect(messages(third)).toHaveText(["Today", /^Busy/]);
  await expect(contact(two, "Lydia")).toHaveAccessibleName("Lydia Unread messages: 1");
  // He cannot begin a second call on the other device.
  await contact(two, "Lydia").click();
  await expect(messages(two)).toHaveText(["Today", /^Missed call/]);
  await button(two, "Call").click();
  await expect(two.getByRole("heading")).toHaveText("You’re already in a call on another device");
  await button(two, "Back to the conversation").click();
  await expect(messages(two)).toHaveCount(2);
  await expect.poll(() => heard(tablet)).toBeGreaterThan(0.0001);
});

test("both call each other at the same moment and talk", async ({ browser }) => {
  const [one, two] = await couple(browser, "Klara", "Viktor");
  await contact(two, "Klara").click();
  // Hold the first ring back until both have pressed the button.
  await Promise.all([one, two].map((page) => page.route("**/api/home", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  })));
  await Promise.all([one, two].map((page) => button(page, "Call").click()));
  for (const page of [one, two]) await expect.poll(() => heard(page)).toBeGreaterThan(0.0001);
  await button(one, "Hang up").click();
  for (const page of [one, two]) await expect(messages(page)).toHaveText(["Today", /^Call ·/]);
});

test("without a microphone nobody rings and nobody waits", async ({ browser }) => {
  const [one, two] = await couple(browser, "Inna", "Pyotr", { permissions: [] });
  // The callee refuses the microphone: the call ends for both.
  await button(one, "Call").click();
  await button(two, "Answer").click();
  await expect(two.getByRole("heading")).toHaveText("The microphone is not available");
  await expect(messages(one)).toHaveText(["Today", /^Call · 0 s/]);
  await button(two, "Back to the conversation").click();
  await expect(messages(two)).toHaveText(["Today", /^Call · 0 s/]);
  // The caller refuses it: nothing happens at the other side.
  await button(two, "Call").click();
  await expect(two.getByRole("heading")).toHaveText("The microphone is not available");
  await one.waitForTimeout(300);
  await expect(button(one, "Answer")).toHaveCount(0);
  await expect(messages(one)).toHaveCount(2);
  // Somebody who calls now is heard all the same.
  await button(one, "Call").click();
  await expect(button(two, "Answer")).toBeVisible();
});

test("a reloaded page returns to the call or ends it", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await bob.reload();
  await expect(bob.getByText(/^In a call with Alice/)).toBeVisible();
  await button(bob, "Return to the call").click();
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001);
  await expect.poll(() => heard(alice)).toBeGreaterThan(0.0001);

  // Another window of the same browser takes the call over, and the first one lets go of it.
  const tab = await bob.context().newPage();
  await tab.goto("/");
  await button(tab, "Return to the call").click();
  await expect.poll(() => heard(tab)).toBeGreaterThan(0.0001);
  await expect(bob.getByText(/^In a call with Alice/)).toBeVisible();
  await button(bob, "Hang up").click();
  for (const page of [alice, bob, tab]) {
    await expect(messages(page)).toHaveText(["Today", /^Call ·/]);
    await expect(page.getByText(/^In a call with/)).toHaveCount(0);
  }
});

test("another window takes over a call that still rings", async ({ browser }) => {
  const [one, two] = await couple(browser, "Nadia", "Bronislav");
  await watchMicrophones(one);
  await button(one, "Call").click();
  await expect(button(two, "Answer")).toBeVisible();
  const tab = await one.context().newPage();
  await tab.goto("/");
  // A window that cannot take it over changes nothing.
  await tab.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("", "NotAllowedError"));
  });
  await button(tab, "Return to the call").click();
  await button(tab, "Back to the conversation").click();
  await expect(tab.getByText(/^In a call with Bronislav/)).toBeVisible();
  await expect(status(one, "Calling…")).toBeVisible();
  await tab.reload();
  await button(tab, "Return to the call").click();
  await expect(status(tab, "Calling…")).toBeVisible();
  await expect(one.getByText(/^In a call with Bronislav/)).toBeVisible();
  expect(await microphone(one)).toEqual(["ended"]);
  await button(two, "Answer").click();
  await expect.poll(() => heard(tab)).toBeGreaterThan(0.0001);
  await expect.poll(() => heard(two)).toBeGreaterThan(0.0001);
  await expect(one.getByText(/^In a call with Bronislav/)).toBeVisible();
});

test("without a microphone a reloaded page stops the ringing", async ({ browser }) => {
  const [one, two] = await couple(browser, "Galina", "Zakhar");
  await button(one, "Call").click();
  await expect(button(two, "Answer")).toBeVisible();
  await one.context().clearPermissions();
  await one.reload();
  await button(one, "Return to the call").click();
  await expect(one.getByRole("heading")).toHaveText("The microphone is not available");
  await expect(button(two, "Answer")).toHaveCount(0);
  await button(one, "Back to the conversation").click();
  await expect(messages(one)).toHaveText(["Today", /^You cancelled the call/]);
});

test("a caller who loses the connection does not ring forever", async ({ browser }) => {
  const [one, two] = await couple(browser, "Elena", "Stepan");
  await one.clock.install();
  const net = await line(one);
  await watchMicrophones(one);
  await button(one, "Call").click();
  await expect(button(two, "Answer")).toBeVisible();
  await net.disconnect();
  await one.clock.fastForward(30_000);
  await expect(status(one, "Calling…")).toBeVisible();
  await one.clock.fastForward(6_000);
  await expect(one.getByRole("heading")).toHaveText("The call was interrupted");
  expect(await microphone(one)).toEqual(["ended"]);
});

test("a window that lost the call does not take it back late", async ({ browser }) => {
  const [one, two] = await couple(browser, "Larisa", "Fyodor");
  // The first window asks for its way in and gets the answer only when the second one has the call.
  let release = () => {};
  const late = new Promise<void>((resolve) => (release = resolve));
  let reached = () => {};
  const asked = new Promise<void>((resolve) => (reached = resolve));
  let joins = 0;
  await one.route("**/api/calls/*/join", async (route) => {
    const response = await route.fetch();
    if (joins++ === 0) {
      reached();
      await late;
    }
    await route.fulfill({ response });
  });
  await button(one, "Call").click();
  await button(two, "Answer").click();
  await asked;
  // It does not hear either that it lost the call.
  await one.route("**/api/home", (route) => route.abort());
  const tab = await one.context().newPage();
  await tab.goto("/");
  await button(tab, "Return to the call").click();
  await expect.poll(() => heard(two)).toBeGreaterThan(0.0001);
  await button(tab, "Mute").click();
  let returned = 0;
  tab.on("request", (request) => void (request.url().endsWith("/join") && returned++));
  release();
  await expect.poll(() => returned).toBeGreaterThan(0); // LiveKit let the first one in, and the second one came back
  await expect.poll(() => joins).toBe(2); // the first one was refused
  await expect(button(one, "Mute")).toHaveCount(0);
  await expect.poll(() => heard(tab)).toBeGreaterThan(0.0001);
  expect(await heard(two)).toBeLessThan(0.000001); // still muted
  await button(tab, "Unmute").click();
  await expect.poll(() => heard(two)).toBeGreaterThan(0.0001);
});

test("hanging up reaches the server in the end", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  let attempts = 0;
  await alice.route("**/api/calls/*/end", (route) => attempts++ < 2 ? route.abort() : route.continue());
  await button(alice, "Hang up").click();
  await expect(messages(bob)).toHaveText(["Today", /^Call ·/]);
  await expect(messages(alice)).toHaveText(["Today", /^Call ·/]);
  expect(attempts).toBe(3);
});

test("a page without a connection stops showing that somebody calls", async ({ browser }) => {
  const [one, two] = await couple(browser, "Ulyana", "Matvei");
  await two.clock.install();
  const net = await line(two);
  await button(one, "Call").click();
  await expect(two).toHaveTitle("Ulyana is calling");
  await net.disconnect();
  await two.clock.fastForward(30_000);
  await expect(status(two, "Incoming call")).toBeVisible();
  await two.clock.fastForward(6_000);
  await expect(two.getByRole("heading", { name: "Welcome, Matvei!" })).toBeVisible();
  await two.clock.runFor(100);
  await expect(two).toHaveTitle("neoEpyks");
  // The next call is shown again.
  await button(one, "Hang up").click();
  await net.connect();
  await button(one, "Call").click();
  await two.clock.runFor(4_000);
  await expect(status(two, "Incoming call")).toBeVisible();
});

test("a call that cannot connect is explained and ends", async ({ browser }) => {
  const [one, two] = await couple(browser, "Yulia", "Maksim");
  await two.routeWebSocket(/\/rtc/, (socket) => socket.close());
  await two.route("**/rtc/**", (route) => route.abort());
  await button(one, "Call").click();
  await button(two, "Answer").click();
  await expect(two.getByRole("heading")).toHaveText("The call was interrupted");
  await expect(messages(one)).toHaveText(["Today", /^Call ·/]);
});

test("the page without a link asks for one", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading")).toHaveText("This page needs a link");
});
