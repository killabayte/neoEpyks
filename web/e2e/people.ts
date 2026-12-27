import { execFileSync } from "node:child_process";
import type { Browser, Page } from "@playwright/test";
import { keys, site } from "../playwright.config";

export function links(): string[] {
  const out = execFileSync("../.bin/neod", ["test-links", "-url", site], { env: keys, encoding: "utf8" });
  return out.trim().split("\n").map((line) => line.slice(line.indexOf("http")));
}

/** Opens a link in its own browser profile and keeps its peer connections for heard(). */
export async function person(browser: Browser, link: string, permissions = ["microphone"]): Promise<Page> {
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

export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** Two people in one call. */
export async function pair(browser: Browser): Promise<[alice: Page, bob: Page]> {
  const [first, second] = links();
  const both = await Promise.all([person(browser, first!), person(browser, second!)]);
  for (const page of both) await button(page, "Join the call").click();
  for (const page of both) await page.getByRole("listitem").nth(1).waitFor();
  return both;
}

/** Tests in one worker share the browser: a forgotten document would be offered to the next test. */
export async function everybodyLeaves({ browser }: { browser: Browser }): Promise<void> {
  await Promise.all(browser.contexts().map((context) => context.close()));
}
