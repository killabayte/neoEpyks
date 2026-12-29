import { devices, expect, test, type Page } from "@playwright/test";
import { button, call, contact, everybodyLeaves, field, heard, messages, openDocument, pair, screen, show, three, write } from "./people";

test.afterEach(everybodyLeaves);

const bubble = (page: Page) => button(page, "Messages");
/** The number on the button, or above the conversation where that covers the call. */
const count = (page: Page) => page.locator(".message-count:visible");
const phone = { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } };
const talking = (page: Page) => expect.poll(() => heard(page)).toBeGreaterThan(0.0001);

test("two people write to each other while they talk", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await bubble(alice).click();
  await expect(bubble(alice)).toHaveAttribute("aria-pressed", "true");
  await expect(field(alice)).toBeFocused();
  await write(alice, "Flat 27, third floor");
  await write(alice, "The bell is broken");
  await expect(messages(alice).getByText("The bell is broken")).toBeVisible();

  // Nothing on Bob's side opens by itself, but he learns of it.
  await expect(count(bob)).toHaveText("2");
  await expect(bubble(bob)).toHaveAccessibleDescription("Unread messages: 2");
  await expect(field(bob)).toHaveCount(0);
  await bubble(bob).click();
  await expect(messages(bob).getByText("Flat 27, third floor")).toBeVisible();
  await expect(count(bob)).toHaveCount(0);
  await expect(bubble(bob)).not.toHaveAccessibleDescription(/Unread/);
  await write(bob, "I am coming");
  await expect(messages(alice).getByText("I am coming")).toBeVisible();
  await expect(count(alice)).toHaveCount(0);

  for (const page of [alice, bob]) await talking(page);
  await bubble(bob).click();
  await expect(field(bob)).toHaveCount(0);
  await alice.goBack();
  await expect(field(alice)).toHaveCount(0);
  await expect(bubble(alice)).toBeFocused();
  await expect(bob.locator(".side > :not(.ringing) .people li")).toHaveCount(2);
  await button(alice, "Hang up").click();
  await expect(button(alice, "Call")).toBeVisible(); // Back closed only what stood beside the call
});

test("on a phone the conversation covers the call, and the call is within reach", async ({ browser }) => {
  const [alice, bob] = await pair(browser, phone);
  await bubble(bob).tap();
  await expect(field(bob)).toBeInViewport();
  await expect(field(bob)).not.toBeFocused(); // no keyboard for somebody who only wants to read
  await expect(button(bob, "Mute")).toHaveCount(0); // what is covered cannot be pressed
  await expect(bob.locator(".call-strip time")).toBeVisible();
  await expect(bob.locator(".call-strip .trio")).toHaveCount(0);
  await talking(bob);

  await button(bob, "Return to the call").tap();
  await expect(button(bob, "Mute")).toBeVisible();
  await expect(field(bob)).toHaveCount(0);

  await bubble(bob).tap();
  await expect(field(bob)).toBeVisible();
  await bob.goBack(); // the phone's own Back
  await expect(button(bob, "Mute")).toBeVisible();
  await expect(field(bob)).toHaveCount(0);
  await talking(alice);

  await bubble(bob).tap();
  await field(bob).fill("What I have not sent");
  await button(bob, "Hang up").tap();
  await expect(button(bob, "Call")).toBeVisible();
  await expect(button(alice, "Call")).toBeVisible();
  await expect(field(bob)).toHaveValue("What I have not sent");
  await button(bob, "Back to contacts").tap(); // once is enough
  await expect(contact(bob, "Alice").first()).toBeVisible();
});

test("the end of the call leaves the person in the conversation", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  // Back leads out of the conversation beneath the call. The call does not mind.
  await alice.goBack();
  await expect(button(alice, "Hang up")).toBeVisible();
  await bubble(alice).click();
  await field(alice).fill("Half a sent");
  await button(bob, "Hang up").click();
  await expect(button(alice, "Call")).toBeVisible();
  await expect(field(alice)).toHaveValue("Half a sent");
  await field(alice).press("End");
  await field(alice).pressSequentially("ence");
  await expect(field(alice)).toHaveValue("Half a sentence");

  // The next call begins without it, also if somebody goes back and forth in the browser.
  await call(alice, bob);
  await expect(field(alice)).toHaveCount(0);
  await bubble(alice).click();
  await expect(field(alice)).toBeVisible();
  await alice.goBack();
  await expect(field(alice)).toHaveCount(0);
  await alice.evaluate(() => new Promise((there) => {
    addEventListener("popstate", there, { once: true });
    history.forward();
  }).then(() => {}));
  await expect.poll(() => alice.evaluate(() => history.state.chat)).toBeUndefined();
  await expect(bubble(alice)).toHaveAttribute("aria-pressed", "false");
  await expect(field(alice)).toHaveCount(0);
});

test("a page that is loaded again comes back to the call without the conversation", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await bubble(alice).click();
  await expect(field(alice)).toBeVisible();
  await alice.reload();
  await button(alice, "Return to the call").click();
  await expect(bubble(alice)).toHaveAttribute("aria-pressed", "false");
  await bubble(alice).click();
  await write(alice, "Here I am again");
  await expect(count(bob)).toHaveText("1");
  await button(alice, "Hang up").click();
  await expect(button(alice, "Call")).toBeVisible();
  await alice.goBack(); // once is enough here too
  await expect(alice.getByRole("heading", { name: /^Welcome/ })).toBeVisible();
});

test("in the call of a group everybody reads what one writes", async ({ browser }) => {
  const [[papa, mama, brother], names] = await three(browser);
  await button(papa, "New group").click();
  for (const name of names.slice(1)) await papa.getByRole("checkbox", { name }).check();
  await button(papa, "Create group").click();
  await button(papa, "Call").click();
  for (const page of [mama, brother]) await button(page, "Answer").click();
  for (const page of [papa, mama, brother]) await expect(page.locator(".gallery > li:not(.rings, .connecting)")).toHaveCount(3);

  await bubble(papa).click();
  await write(papa, "Look at page two");
  for (const page of [mama, brother]) {
    await expect(count(page)).toHaveText("1");
    await bubble(page).click();
    await expect(messages(page).getByText("Look at page two")).toBeVisible();
    await expect(messages(page).getByText(names[0])).toBeVisible();
    // Whoever is in the call is not asked to come in, and sees no second way to call.
    await expect(button(page, "Join the call")).toHaveCount(0);
    await expect(button(page, "Call")).toHaveCount(0);
  }

  // Without a name it is called like its people. On a small phone the first of them fills the strip, but the sign of a group is there.
  await brother.setViewportSize({ width: 320, height: 568 });
  const strip = brother.locator(".call-strip");
  expect(await strip.locator(".clip").evaluate((name) => name.scrollWidth > name.clientWidth)).toBe(true);
  await expect(strip.locator(".trio")).toBeInViewport({ ratio: 1 });
  for (const name of names) await expect(strip.locator(".spoken")).toContainText(name);
});

test("whoever writes beside a document sees that a group reads it", async ({ browser }) => {
  const [[papa, mama, brother], names, family] = await three(browser);
  await button(papa, "New group").click();
  await papa.getByLabel("Group name").fill(family);
  for (const name of names.slice(1)) await papa.getByRole("checkbox", { name }).check();
  await button(papa, "Create group").click();
  await contact(brother, family).click();
  await button(papa, "Call").click();
  for (const page of [mama, brother]) await button(page, "Answer").click();
  await expect(papa.locator(".gallery > li:not(.rings, .connecting)")).toHaveCount(3);
  await openDocument(mama);
  await show(mama);
  await expect(screen(papa, "Mama")).toBeVisible();
  await button(brother, "Hang up").click();
  await expect(papa.locator(".roster > li")).toHaveCount(2);

  // Two are left in the call, but the third one reads along.
  await bubble(papa).click();
  await expect(papa.getByRole("heading", { name: family })).toBeVisible();
  for (const name of names) await expect(papa.locator(".peer")).toContainText(name);
  await write(papa, "The number is KX-70915-B");
  await expect(messages(brother).getByText("The number is KX-70915-B")).toBeVisible();
  await papa.setViewportSize(phone.viewport);
  await expect(papa.locator(".call-strip")).toContainText(family);

  // The last one who could hear is on the way back.
  await mama.reload();
  await expect(papa.getByRole("status").getByText("Waiting for the others…")).toBeInViewport();
  await button(mama, "Return to the call").click();
  await expect(papa.locator(".call-strip time")).toBeVisible();
});

test("on a phone the strip says that nobody is there", async ({ browser }) => {
  const [alice, bob] = await pair(browser, phone);
  await bubble(bob).tap();
  const waiting = bob.getByRole("status").getByText("Waiting for the other person…");
  await expect(bob.locator(".call-strip time")).toBeVisible();
  await alice.reload();
  await expect(waiting).toBeInViewport();
  await button(alice, "Return to the call").click();
  await expect(bob.locator(".call-strip time")).toBeVisible();
  await expect(waiting).toHaveCount(0);
});

test("full screen shows the call and its conversation", async ({ browser }) => {
  const [alice] = await pair(browser);
  await button(alice, "Full screen").click();
  await expect(button(alice, "Exit full screen")).toBeVisible();
  await bubble(alice).click();
  await expect(field(alice)).toBeInViewport();
  expect(await field(alice).evaluate((element) => document.fullscreenElement!.contains(element))).toBe(true);
});
