import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Browser, type BrowserContext, type BrowserContextOptions, type Page, type WebSocketRoute } from "@playwright/test";
import { db, documentTitle, environment, livekit, site, stun } from "../playwright.config";

/** Runs a command of the operator. */
export const neod = (...args: string[]) => execFileSync("../.bin/neod", args, { encoding: "utf8" }).trim();
export const invite = (...options: string[]) => neod("invite", "-db", db, "-url", site, ...options);

/** Starts a program that answers at this port. The returned function kills it. */
async function run(port: number, program: string, args: string[], env: object): Promise<() => Promise<void>> {
  const running = spawn(program, args, { stdio: "ignore", env: { ...process.env, ...env } });
  await expect.poll(() => fetch(`http://127.0.0.1:${port}`).then((r) => r.ok, () => false)).toBe(true);
  return async () => {
    if (running.exitCode !== null || running.signalCode !== null) return;
    const gone = new Promise((resolve) => running.once("exit", resolve));
    running.kill("SIGKILL");
    await gone;
  };
}

/**
 * A slow way to the server: what a page sends needs 300 ms, and it is lost if the page takes it back meanwhile. Returns
 * the address for the browser and a function that ends it.
 */
export async function slowNetwork(): Promise<{ address: string; stop: () => void }> {
  const { hostname, port } = new URL(site);
  const network = createServer((browser) => {
    const server = connect(Number(port), "127.0.0.1");
    const over = () => {
      server.destroy();
      browser.destroy();
    };
    browser.on("data", (data) => setTimeout(() => server.writable && server.write(data), 300)).on("error", over).on("close", over);
    server.on("data", (data) => browser.write(data)).on("error", over).on("close", over);
  });
  await new Promise<void>((resolve) => network.listen(0, "127.0.0.1", resolve));
  const { port: own } = network.address() as { port: number };
  return { address: `http://${hostname}:${own}`, stop: () => void network.close() };
}

/** A household of its own, whose servers a test can start and stop. */
export function household(port: number, media = 17880) {
  const file = join(mkdtempSync(join(tmpdir(), "neoepyks-")), "neoepyks.db");
  const address = `http://localhost:${port}`;
  return {
    file,
    address,
    /** With the file of another host it takes the place of this one. */
    start: (restored = file) => run(port, "../.bin/neod",
      ["serve", "-db", restored, "-listen", `127.0.0.1:${port}`, "-livekit", `http://127.0.0.1:${media}`], environment),
    startMedia: () => run(media, "../.bin/livekit-server", [], livekit(media)),
    invite: () => neod("invite", "-db", file, "-url", address),
  };
}

/** The line of `neod revoke` about a person with one device: name, account, device. */
export const listed = (file: string, name: string) =>
  neod("revoke", "-db", file).split("\n").map((line) => line.split(/\s+/)).find(([first]) => first === name)!;

/** What went wrong in the pages without anybody noticing. */
const errors = new Set<string>();

/** A browser of its own. */
export async function fresh(browser: Browser, options?: BrowserContextOptions): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  context.on("weberror", (event) => errors.add(String(event.error())));
  return context;
}

/** Accepts an invitation in a browser of its own, which keeps its peer connections for heard(), its microphones, its cameras and its tones. */
export async function enter(browser: Browser, link: string, name: string, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await fresh(browser, { permissions: ["microphone"], ...options });
  await context.addInitScript((own) => {
    const all: RTCPeerConnection[] = ((window as any).connections = []);
    const asked = ((window as any).asked = new Set<string>());
    // A server outside the household would learn who calls and when. The test fails, see everybodyLeaves().
    const inspect = (configuration?: RTCConfiguration) => {
      for (const url of configuration?.iceServers?.flatMap(({ urls }) => urls) ?? []) {
        asked.add(url);
        if (!own.includes(url)) setTimeout(() => { throw new Error(`the page asks ${url}`); });
      }
    };
    // A page with this mark may only use a relay, and here is none. See noWay().
    const limit = (configuration?: RTCConfiguration): RTCConfiguration =>
      (window as any).noWay ? { ...configuration, iceTransportPolicy: "relay" } : { ...configuration };
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(configuration?: RTCConfiguration) {
        super(limit(configuration));
        inspect(configuration);
        all.push(this);
      }
      setConfiguration(configuration?: RTCConfiguration) {
        inspect(configuration);
        super.setConfiguration(limit(configuration));
      }
    };
    const microphones: MediaStreamTrack[] = ((window as any).microphones = []);
    const cameras: MediaStreamTrack[] = ((window as any).cameras = []);
    const open = navigator.mediaDevices?.getUserMedia.bind(navigator.mediaDevices);
    if (open) navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await open(options);
      microphones.push(...stream.getAudioTracks());
      cameras.push(...stream.getVideoTracks());
      // A person can take a long time to answer the browser's question. See camera.spec.ts.
      if (options?.video) await (window as any).question;
      return stream;
    };
    const ringing = ((window as any).ringing = new Set<AudioContext>());
    window.AudioContext = class extends AudioContext {
      createOscillator() {
        ringing.add(this);
        return super.createOscillator();
      }
    };
  }, [17880, 17890, 17893, 17896].map((port) => `stun:${stun(port)}`));
  const page = await context.newPage();
  await page.goto(link);
  if (link.includes("device")) await button(page, "Continue on this device").click();
  else {
    await page.getByLabel("Your name").fill(name);
    await button(page, "Accept the invitation").click();
  }
  await expect(page.locator(".profile")).toHaveText(new RegExp(`${name}$`));
  return page;
}

/** Whether the network of this page lets no call through. The website still works. */
export const noWay = (page: Page, blocked: boolean) => page.evaluate((x) => void ((window as any).noWay = x), blocked);

/** What the page does by itself when a person returns to it. */
export const look = (page: Page) => page.evaluate(() => void dispatchEvent(new Event("focus")));

export const contact = (page: Page, name: string) => page.getByRole("listitem").getByRole("button", { name });
export const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
/** The days and the messages, an incoming one begins with the letter of the portrait. */
export const messages = (page: Page) => page.getByRole("region", { name: "Messages" }).getByRole("listitem");

/** Two people, the first has opened the conversation. Names are unique, because all tests share one household. */
export async function couple(browser: Browser, one: string, two: string, options?: BrowserContextOptions): Promise<[Page, Page]> {
  const first = await enter(browser, invite(), one);
  const second = await enter(browser, invite(), two, options);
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

export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** The first has the conversation open and calls, the second answers. */
export async function call(alice: Page, bob: Page): Promise<void> {
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  for (const page of [alice, bob]) await expect(page.locator(".side > :not(.ringing) .people li")).toHaveCount(2);
}

/** Alice and Bob, before a call. The options describe Bob's device. */
export function aliceAndBob(browser: Browser, options?: BrowserContextOptions): Promise<[alice: Page, bob: Page]> {
  const tag = Math.random().toString(36).slice(2, 8);
  return couple(browser, `Alice ${tag}`, `Bob ${tag}`, options);
}

/** Alice and Bob in one call. */
export async function pair(browser: Browser, options?: BrowserContextOptions): Promise<[alice: Page, bob: Page]> {
  const both = await aliceAndBob(browser, options);
  await call(...both);
  return both;
}

/** Three people of whom none has written yet, their names, and a name for their group. */
export async function three(browser: Browser): Promise<[pages: [Page, Page, Page], names: [string, string, string], family: string]> {
  const tag = Math.random().toString(36).slice(2, 8);
  const names = ["Papa", "Mama", "Brother"].map((name) => `${name} ${tag}`) as [string, string, string];
  const pages = [];
  for (const name of names) pages.push(await enter(browser, invite(), name));
  for (const page of pages) await look(page);
  return [pages as [Page, Page, Page], names, `Family ${tag}`];
}

const passage =
  "On 14 March the heating was switched off for 36 hours. Flat 27 paid 1,848.60, invoice KX-70915-B. " +
  "Дедушка читает: счёт № 4096 от 12 июля, сумма 1 235,40, оплатить до 30 сентября. ";

/** Opens a page of 14-point text next to the call, as another tab of the same browser. */
export async function openDocument(owner: Page): Promise<Page> {
  const page = await owner.context().newPage();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.setContent(`<title>${documentTitle}</title><p style="font: 14pt/1.5 serif">${passage.repeat(20)}</p>`);
  return page;
}

/** Chrome brings the chosen tab to the front, so the owner comes back to the call before showing again. */
export async function show(owner: Page): Promise<void> {
  await owner.bringToFront();
  await button(owner, "Show my screen").click();
}

/** The document of somebody, on the page of somebody else. */
export const screen = (page: Page, of = "Alice") => page.getByLabel(new RegExp(`^${of} \\w+’s screen$`));

/** The state of every microphone that the page opened. */
export const microphones = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as any).microphones.map(({ readyState }: MediaStreamTrack) => readyState));

/** The state of every camera that the page opened. */
export const cameras = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as any).cameras.map(({ readyState }: MediaStreamTrack) => readyState));

/** Lets the browser open the camera without a question. */
export const allowCamera = (...pages: Page[]) =>
  Promise.all(pages.map((page) => page.context().grantPermissions(["microphone", "camera"], { origin: site })));

/** Whether every picture on the page moves. Chrome's false camera shows a clock. */
export const moves = async (page: Page) => {
  const times = () => page.locator("video").evaluateAll((videos: HTMLVideoElement[]) => videos.map((video) => video.getVideoPlaybackQuality().totalVideoFrames));
  const before = await times();
  await page.waitForTimeout(500);
  const after = await times();
  return after.length > 0 && after.every((frames, i) => frames > before[i]!);
};

/**
 * The width of the picture that arrives from the only other camera. Which of the larger sizes it is depends on the network
 * and on how busy this computer is.
 */
export const face = (page: Page): Promise<number> =>
  page.locator("li:not(.self) .film video").evaluate((video: HTMLVideoElement) => video.videoWidth);

/** The width of every size of its own camera that the page sends. */
export const sent = (page: Page): Promise<number[]> =>
  page.evaluate(() => ((window as any).connections as RTCPeerConnection[]).filter(({ connectionState }) => connectionState !== "closed")
    .flatMap((connection) => connection.getSenders()).filter(({ track }) => (window as any).cameras.includes(track))
    .flatMap((sender) => sender.getParameters().encodings.filter(({ active }) => active)
      .map(({ scaleResolutionDownBy = 1 }) => Math.round(sender.track!.getSettings().width! / scaleResolutionDownBy)))
    .sort((a, b) => a - b));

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

/** From how many others sound arrives within two seconds, on a track that an element plays. */
export async function voices(page: Page): Promise<number> {
  const energies = () =>
    page.evaluate(async () => {
      const all: Record<string, number> = {};
      const plays = new Set([...document.querySelectorAll("audio")].filter(({ muted, paused }) => !muted && !paused)
        .flatMap(({ srcObject }) => (srcObject as MediaStream | null)?.getAudioTracks().map(({ id }) => id) ?? []));
      for (const [i, connection] of ((window as any).connections as RTCPeerConnection[]).entries()) {
        for (const report of (await connection.getStats()).values()) {
          if (report.type !== "inbound-rtp" || !plays.has(report.trackIdentifier)) continue;
          all[`${i} ${report.ssrc}`] = report.totalAudioEnergy ?? 0;
        }
      }
      return all;
    });
  const before = await energies();
  await page.waitForTimeout(2000);
  // Whoever is heard only since a moment ago counts next time.
  return Object.entries(await energies()).filter(([id, energy]) => id in before && energy - before[id]! > 0.0001).length;
}

/** Tests in one worker share the browser: a forgotten document would be offered to the next test. */
export async function everybodyLeaves({ browser }: { browser: Browser }): Promise<void> {
  // A request that a test still holds or reads at its end is no failure.
  await Promise.all(browser.contexts().flatMap((context) => context.pages()).map((page) => page.unrouteAll({ behavior: "ignoreErrors" })));
  await Promise.all(browser.contexts().map((context) => context.close()));
  const found = [...errors];
  errors.clear();
  expect(found).toEqual([]);
}
