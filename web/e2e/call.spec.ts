import { expect, test } from "@playwright/test";
import { button, everybodyLeaves, heard, links, person } from "./people";

test.afterEach(everybodyLeaves);

test("two people talk, mute and leave", async ({ browser }) => {
  const [first, second] = links();
  const alice = await person(browser, first!);
  const bob = await person(browser, second!);

  await expect(alice.getByText("does not use end-to-end encryption")).toBeVisible();
  await button(alice, "Join the call").click();
  await expect(alice.getByText("Waiting for the other person…")).toBeVisible();
  await button(bob, "Join the call").click();
  await expect(alice.getByRole("listitem").filter({ hasText: "Bob" })).toBeVisible();
  await expect(bob.getByRole("listitem").filter({ hasText: "Alice" })).toBeVisible();

  await expect.poll(() => heard(alice)).toBeGreaterThan(0.0001);
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001);

  await button(alice, "Mute").click();
  await expect(bob.getByRole("listitem").filter({ hasText: "Alice" })).toContainText("microphone off");
  await expect.poll(() => heard(bob)).toBeLessThan(0.000001);
  expect(await heard(alice)).toBeGreaterThan(0.0001);

  await button(alice, "Unmute").click();
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001);

  await button(alice, "Leave").click();
  await expect(alice.getByText("You left the call.")).toBeVisible();
  await expect(bob.getByRole("listitem").filter({ hasText: "Alice" })).toHaveCount(0);
  await expect(bob.getByText("Waiting for the other person…")).toBeVisible();

  await button(alice, "Join again").click();
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001);
});

test("a changed link is refused", async ({ browser }) => {
  const page = await person(browser, links()[0]!.slice(0, -6) + "AAAAAA");
  await button(page, "Join the call").click();
  await expect(page.getByRole("heading")).toHaveText("This link no longer works");
});

test("a denied microphone is explained", async ({ browser }) => {
  const page = await person(browser, links()[0]!, { permissions: [] });
  await button(page, "Join the call").click();
  await expect(page.getByRole("heading")).toHaveText("The microphone is not available");
  await expect(button(page, "Try again")).toBeVisible();
});

test("the page without a link asks for one", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading")).toHaveText("This page needs a link");
});
