import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { aliceAndBob, button, call, contact, couple, enter, everybodyLeaves, fresh, heard, invite, line, listed, look, messages, microphones, pair, slowNetwork, write } from "./people";
import { db, stun } from "../playwright.config";

// Nobody calls look() here: calls appear by themselves.
test.afterEach(everybodyLeaves);

const status = (page: Page, text: string) => page.getByRole("status").getByText(text, { exact: true });
test("two people call, talk, mute and hang up", async ({ browser }) => {
  const [alice, bob] = await couple(browser, "Agata", "Bogdan");
  // A person has the same colour in the contacts and in a call.
  const colour = (portrait: Locator) => portrait.evaluate((x) => getComputedStyle(x).backgroundColor);
  const other = (page: Page) => page.locator("li:not(.self) > .avatar");
  const colours = await Promise.all([contact(alice, "Bogdan"), contact(bob, "Agata")].map((x) => colour(x.locator(".portrait"))));
  await button(alice, "Call").click();
  await expect(status(alice, "Calling…")).toBeVisible();
  await expect(alice.getByRole("heading")).toHaveText("Bogdan");
  await expect(status(bob, "Incoming call")).toBeVisible();
  await expect(bob.getByRole("heading")).toHaveText("Agata");
  expect(await Promise.all([alice, bob].map((page) => colour(other(page))))).toEqual(colours);
  await expect(bob).toHaveTitle("Agata is calling");
  const ringing = (page: Page) => page.evaluate(() => [...(window as any).ringing].map(({ state }) => state));
  for (const page of [alice, bob]) await expect.poll(() => ringing(page)).toEqual(["running"]);
  await button(bob, "Answer").click();
  await expect.poll(() => heard(alice)).toBeGreaterThan(0.0001);
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001);
  for (const page of [alice, bob]) expect(await ringing(page)).toEqual(["closed"]);
  // The addresses come from LiveKit. A list of its own would keep the page from the relay.
  expect(await alice.evaluate(() => [...(window as any).asked])).toEqual([`stun:${stun(17880)}`]);
  await expect(bob).toHaveTitle("neoEpyks");
  expect(await Promise.all([alice, bob].map((page) => colour(other(page))))).toEqual(colours);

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
  expect(await microphones(alice)).toEqual(["ended"]);
  await expect(contact(bob, "Agata")).toHaveAccessibleName("Agata");
});

test("declined, cancelled and missed calls stand in the conversation", async ({ browser }) => {
  const [one, two] = await couple(browser, "Marta", "Roman");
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
  expect(await microphones(one)).toEqual(["ended", "ended"]);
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

test("news that come before the server knows the call do no harm", async ({ browser }) => {
  const [alice, bob] = await couple(browser, "Alice early", "Bob early");
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await alice.route("**/api/calls", async (route) => {
    await released;
    await route.continue();
  });
  await button(alice, "Call").click();
  await expect(alice.getByText("Connecting")).toBeVisible();
  for (let i = 0; i < 3; i++) {
    const news = alice.waitForResponse("**/api/home");
    await look(alice);
    await news;
  }
  release();
  await button(bob, "Answer").click();
  for (const page of [alice, bob]) await expect(page.locator(".side > :not(.ringing) .people li")).toHaveCount(2);
});

test("without a microphone nobody rings and nobody waits", async ({ browser }) => {
  const [one, two] = await couple(browser, "Inna", "Pyotr", { permissions: [] });
  // The callee refuses the microphone: the call ends for both.
  await button(one, "Call").click();
  await button(two, "Answer").click();
  await expect(two.getByRole("heading")).toHaveText("The microphone is not available");
  await expect(one.getByRole("heading")).toHaveText("The call was interrupted");
  await button(one, "Back to the conversation").click();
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

for (const next of ["leaves", "reloads"]) test(`a call ends at once for both when somebody hangs up and ${next}`, async ({ browser }) => {
  const network = await slowNetwork();
  const [alice, bob] = await aliceAndBob(browser);
  await bob.goto(network.address);
  await call(alice, bob);
  // In one step: the request is still on its way.
  await Promise.all([bob.waitForEvent("load"), bob.evaluate((leave) => {
    document.querySelector<HTMLElement>("[aria-label='Hang up']")!.click();
    if (leave) location.href = "about:blank";
    else location.reload();
  }, next === "leaves")]);
  // To somebody who disappears the server gives 30 seconds.
  await expect(messages(alice).last()).toHaveText(/^Call ·/, { timeout: 5_000 });
  if (next === "reloads") {
    await expect(bob.locator(".profile")).toBeVisible();
    await bob.waitForTimeout(1000);
    await expect(button(bob, "Hang up")).toHaveCount(0);
    await expect(bob.getByText(/^In a call with/)).toHaveCount(0);
  }
  network.stop();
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
  expect(await microphones(one)).toEqual(["ended"]);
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
  await button(one, "Call").click();
  await expect(button(two, "Answer")).toBeVisible();
  await net.disconnect();
  await one.clock.fastForward(30_000);
  await expect(status(one, "Calling…")).toBeVisible();
  await one.clock.fastForward(6_000);
  await expect(one.getByRole("heading")).toHaveText("No connection to neoEpyks");
  expect(await microphones(one)).toEqual(["ended"]);
});

/**
 * A call whose first window asks for its way in and gets the answer only after a second one, the tab, took the call over.
 * The first window does not hear either that it lost the call.
 */
async function lateWindow(browser: Browser, names: [string, string]) {
  const [one, two] = await couple(browser, ...names);
  const gate = () => {
    let open = () => {};
    return { opened: new Promise<void>((resolve) => (open = resolve)), open: () => open() };
  };
  const [asked, late] = [gate(), gate()];
  let joins = 0;
  await one.route("**/api/calls/*/join", async (route) => {
    const response = await route.fetch();
    if (joins++ === 0) {
      asked.open();
      await late.opened;
    }
    await route.fulfill({ response });
  });
  await button(one, "Call").click();
  await button(two, "Answer").click();
  await asked.opened;
  await one.route("**/api/home", (route) => route.abort());
  const tab = await one.context().newPage();
  await tab.goto("/");
  await button(tab, "Return to the call").click();
  await expect.poll(() => heard(two)).toBeGreaterThan(0.0001);
  return { one, two, tab, gate, release: late.open };
}

test("a window that lost the call is not heard and does not take it back", async ({ browser }) => {
  const { one, two, tab, gate, release } = await lateWindow(browser, ["Larisa", "Fyodor"]);
  await button(tab, "Mute").click();
  const [thrownOut, back] = [gate(), gate()];
  await tab.route("**/api/calls/*/join", async (route) => {
    thrownOut.open();
    await back.opened;
    await route.continue();
  });
  release();
  await thrownOut.opened; // LiveKit let the first one in
  expect(await heard(two)).toBeLessThan(0.000001);
  await expect.poll(() => microphones(one)).toEqual(["ended"]); // it was refused
  await one.unroute("**/api/home");
  await look(one);
  await expect(button(one, "Return to the call")).toBeVisible();
  back.open();
  await expect.poll(() => heard(tab)).toBeGreaterThan(0.0001);
  expect(await heard(two)).toBeLessThan(0.000001); // still muted
  await button(tab, "Unmute").click();
  await expect.poll(() => heard(two)).toBeGreaterThan(0.0001);
});

test("a window that cannot come back ends the call", async ({ browser }) => {
  const { two, tab, release } = await lateWindow(browser, ["Yadviga", "Savely"]);
  await tab.route("**/api/calls/*/join", (route) => route.abort());
  release();
  await expect(tab.getByRole("heading")).toHaveText("No connection to neoEpyks");
  await expect(two.getByRole("heading")).toHaveText("The call was interrupted");
});

test("a decline that comes late does not hang up in another window", async ({ browser }) => {
  const [one, two] = await couple(browser, "Evdokia", "Trofim");
  const tab = await two.context().newPage();
  await tab.goto("/");
  await button(one, "Call").click();
  let attempts = 0;
  const declined = two.waitForResponse("**/api/calls/*/end");
  await two.route("**/api/calls/*/end", (route) => attempts++ < 2 ? route.abort() : route.continue());
  await button(two, "Decline").click();
  await button(tab, "Answer").click();
  await declined;
  await expect(two.getByText(/^In a call with Evdokia/)).toBeVisible();
  await expect.poll(() => heard(tab)).toBeGreaterThan(0.0001);
  await expect.poll(() => heard(one)).toBeGreaterThan(0.0001);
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

test("a call whose beginning got lost does not ring on", async ({ browser }) => {
  const [one, two] = await couple(browser, "Aglaya", "Nikon");
  let lose = () => {};
  await one.route("**/api/calls", async (route) => {
    await route.fetch();
    await new Promise<void>((resolve) => (lose = resolve));
    await route.abort();
  });
  // She hangs up before the page knows that it rings.
  await button(one, "Call").click();
  await expect(button(two, "Answer")).toBeVisible();
  await button(one, "Hang up").click();
  await expect(messages(one)).toHaveText(["Today", /^You cancelled the call/]);
  await expect(button(two, "Answer")).toHaveCount(0);
  lose();
  // Now she waits.
  await button(one, "Call").click();
  await expect(button(two, "Answer")).toBeVisible();
  lose();
  await expect(one.getByRole("heading")).toHaveText("No connection to neoEpyks");
  await expect(button(two, "Answer")).toHaveCount(0);
  await button(one, "Back to the conversation").click();
  await expect(messages(one)).toHaveCount(3);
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
  for (const page of [one, two]) await expect(page.getByRole("heading")).toHaveText("The call was interrupted");
});

test("the page without a link asks for one", async ({ browser }) => {
  const page = await (await fresh(browser)).newPage();
  await page.goto("/");
  await expect(page.getByRole("heading")).toHaveText("This page needs a link");
});
