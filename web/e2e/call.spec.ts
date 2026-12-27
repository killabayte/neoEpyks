import { execFileSync } from "node:child_process";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { keys, site } from "../playwright.config";

function links(): string[] {
  const out = execFileSync("../.bin/neod", ["test-links", "-url", site], { env: keys, encoding: "utf8" });
  return out.trim().split("\n").map((line) => line.slice(line.indexOf("http")));
}

/** Opens a link in its own browser profile and keeps its peer connections for heard(). */
async function person(browser: Browser, link: string, permissions = ["microphone"]): Promise<Page> {
  const page = await (await browser.newContext({ permissions })).newPage();
  await page.addInitScript(() => {
    const all: RTCPeerConnection[] = ((window as any).connections = []);
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(...args: ConstructorParameters<typeof RTCPeerConnection>) {
        super(...args);
        all.push(this);
      }
    };
  });
  // Playwright prints the address of a failed page.goto, so the grant goes in separately.
  await page.addInitScript((fragment) => history.replaceState(null, "", fragment), new URL(link).hash);
  await page.goto("/");
  return page;
}

/** The sound energy that arrives from the other side within two seconds. */
async function heard(page: Page): Promise<number> {
  const energy = () =>
    page.evaluate(async () => {
      let sum = 0;
      for (const connection of (window as any).connections as RTCPeerConnection[]) {
        for (const report of (await connection.getStats()).values()) {
          if (report.type === "inbound-rtp" && report.kind === "audio") sum += report.totalAudioEnergy ?? 0;
        }
      }
      return sum;
    });
  const before = await energy();
  await page.waitForTimeout(2000);
  return (await energy()) - before;
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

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
  const page = await person(browser, links()[0]!, []);
  await button(page, "Join the call").click();
  await expect(page.getByRole("heading")).toHaveText("The microphone is not available");
  await expect(button(page, "Try again")).toBeVisible();
});

test("the page without a link asks for one", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading")).toHaveText("This page needs a link");
});
