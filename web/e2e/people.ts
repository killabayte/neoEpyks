import { execFileSync } from "node:child_process";
import { expect, type Browser, type BrowserContextOptions, type Page, type WebSocketRoute } from "@playwright/test";
import { db, keys, site } from "../playwright.config";

export function links(): string[] {
  const out = execFileSync("../.bin/neod", ["test-links", "-url", site], { env: keys, encoding: "utf8" });
  return out.trim().split("\n").map((line) => line.slice(line.indexOf("http")));
}

/** Runs a command of the operator. */
export const neod = (...args: string[]) => execFileSync("../.bin/neod", args, { encoding: "utf8" }).trim();
export const invite = (...options: string[]) => neod("invite", "-db", db, "-url", site, ...options);

/** The line of `neod revoke` about a person with one device: name, account, device. */
export const listed = (file: string, name: string) =>
  neod("revoke", "-db", file).split("\n").map((line) => line.split(/\s+/)).find(([first]) => first === name)!;

/** Accepts an invitation in a browser of its own. */
export async function enter(browser: Browser, link: string, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(link);
  await page.getByLabel("Your name").fill(name);
  await button(page, "Accept the invitation").click();
  await expect(page.getByRole("heading", { name: `Welcome, ${name}!` })).toBeVisible();
  return page;
}

/** What the page does by itself when a person returns to it. */
export const look = (page: Page) => page.evaluate(() => void dispatchEvent(new Event("focus")));

export const contact = (page: Page, name: string) => page.getByRole("listitem").getByRole("button", { name });
export const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
/** The days and the messages, an incoming one begins with the letter of the portrait. */
export const messages = (page: Page) => page.getByRole("region", { name: "Messages" }).getByRole("listitem");

/** Two people, the first has opened the conversation. Names are unique, because all tests share one household. */
export async function couple(browser: Browser, one: string, two: string): Promise<[Page, Page]> {
  const first = await enter(browser, invite(), one);
  const second = await enter(browser, invite(), two);
  await look(first);
  await contact(first, two).click();
  return [first, second];
}

export async function write(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  await field(page).press("Enter");
}

/** Loads the page again with a hand on its line to the server and on its network. */
export async function line(page: Page) {
  const lines: WebSocketRoute[] = [];
  let down = false;
  let muted = false;
  await page.routeWebSocket(/\/api\/ws/, async (socket) => {
    if (down) return socket.close();
    const server = socket.connectToServer();
    server.onMessage((word) => muted || socket.send(word));
    lines.push(socket);
  });
  await page.reload();
  await expect.poll(() => lines.length).toBe(1);
  return {
    lines,
    /** From now on the page hears only what the test says. Other tests make news for everybody, too. */
    mute: () => void (muted = true),
    say: (word: string) => lines.at(-1)!.send(word),
    /** Only the line breaks. */
    cut: () => lines.at(-1)!.close(),
    async disconnect() {
      down = true;
      await page.route("**/api/**", (route) => route.abort());
      await lines.at(-1)!.close();
    },
    async connect() {
      down = false;
      await page.unroute("**/api/**");
    },
  };
}

/** Opens a link in its own browser profile and keeps its peer connections for heard(). */
export async function person(browser: Browser, link: string, options: BrowserContextOptions = {}): Promise<Page> {
  const page = await (await browser.newContext({ permissions: ["microphone"], ...options })).newPage();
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

/** Two people in one call. The options describe Bob's device. */
export async function pair(browser: Browser, options?: BrowserContextOptions): Promise<[alice: Page, bob: Page]> {
  const [first, second] = links();
  const both = await Promise.all([person(browser, first!), person(browser, second!, options)]);
  for (const page of both) await button(page, "Join the call").click();
  for (const page of both) await page.getByRole("listitem").nth(1).waitFor();
  return both;
}

/** The sound energy that arrives from the other side within two seconds. */
export async function heard(page: Page): Promise<number> {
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

/** Tests in one worker share the browser: a forgotten document would be offered to the next test. */
export async function everybodyLeaves({ browser }: { browser: Browser }): Promise<void> {
  await Promise.all(browser.contexts().map((context) => context.close()));
}
