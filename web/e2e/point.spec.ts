import { expect, test, type Browser, type Page } from "@playwright/test";
import { button, call, contact, enter, everybodyLeaves, invite, look, openDocument, pair, screen, show, three } from "./people";

test.afterEach(everybodyLeaves);

const waiting = "You’ll see their cursor here.";
const pencil = (reader: Page) => button(reader, "Draw on the shared screen");
type Point = readonly [x: number, y: number];

/** Where a point of the shared picture, from 0 to 1, is on the page of a reader. */
async function place(reader: Page, [x, y]: Point, of?: string): Promise<[number, number]> {
  const box = (await screen(reader, of).boundingBox())!;
  return [box.x + x * box.width, box.y + y * box.height];
}

/** Moves the mouse over the picture. */
async function hover(reader: Page, point: Point, { steps = 1, of = undefined as string | undefined } = {}) {
  await reader.mouse.move(...await place(reader, point, of), { steps });
}

/** Goes from point to point with the button held. */
async function drag(reader: Page, points: Point[], { steps = 8, of = undefined as string | undefined, hold = false } = {}) {
  await hover(reader, points[0]!, { of });
  await reader.mouse.down();
  for (const point of points.slice(1)) await hover(reader, point, { steps, of });
  if (!hold) await reader.mouse.up();
}

const readable = (reader: Page, of?: string, width = 1920) =>
  expect.poll(() => screen(reader, of).evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(width);

/**
 * What a person sees of the others' hands right now, measured on the page: on the shared picture, or as the presenter in the small
 * window or in its place on the page. Places are from 0 to 1 of the picture.
 */
const board = (page: Page) => page.evaluate(() => {
  const small = window.documentPictureInPicture?.window?.document;
  const place = small ?? document;
  const picture = (place.querySelector(".point-crop video") ?? document.querySelector(".frame video"))?.getBoundingClientRect();
  const area = place.querySelector(".point-crop")?.getBoundingClientRect();
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const shown = picture && picture.width > 0 ? picture : undefined;
  return {
    onTop: small !== undefined,
    text: place.querySelector(".point-window > p")?.textContent ?? undefined,
    // Of the cutout: its size, where the picture begins in it, and how large that is.
    cut: area && area.width > 0 && shown ? [shown.x - area.x, shown.y - area.y, shown.width, shown.height].map(Math.round) : undefined,
    area: area && [area.width, area.height].map(Math.round),
    cursors: shown ? [...place.querySelectorAll<HTMLElement>(".cursor")].map((cursor) => {
      const { x, y } = cursor.getBoundingClientRect(); // it has no size: this is the tip of the arrow
      const name = cursor.querySelector("bdi")?.getBoundingClientRect();
      const seen = area ?? document.querySelector(".frame")!.getBoundingClientRect();
      return {
        x: round((x - shown.x) / shown.width),
        y: round((y - shown.y) / shown.height),
        // Whether a person can see it, and not only the page knows it.
        visible: x >= seen.left && x <= seen.right && y >= seen.top && y <= seen.bottom,
        name: cursor.querySelector("bdi")?.textContent ?? undefined,
        colour: getComputedStyle(cursor).color,
        // Whether the whole name can be read.
        readable: name && name.left >= seen.left && name.right <= seen.right && name.top >= seen.top && name.bottom <= seen.bottom,
      };
    }) : [],
    lines: shown ? [...place.querySelectorAll(".trace")].map((trace) => {
      const points = trace.querySelector("polyline")!.getAttribute("points")!.split(" ").map((point) => point.split(",").map(Number));
      const box = trace.querySelector("polyline")!.getBoundingClientRect();
      return {
        from: points[0], to: points.at(-1), count: points.length, done: trace.classList.contains("done"),
        colour: getComputedStyle(trace).color,
        inside: !!area && box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.bottom,
      };
    }) : [],
  };
});
type Board = Awaited<ReturnType<typeof board>>;

/** A cursor at this place that can be seen. */
const near = ([x, y]: Point) => expect.objectContaining({ x: expect.closeTo(x, 2), y: expect.closeTo(y, 2), visible: true });
const cursorsOf = async (page: Page) => (await board(page)).cursors;
const linesOf = async (page: Page) => (await board(page)).lines;

/** A browser that has no window on top of the others. What the presenter sees stands in the page, in the size of that window. */
const without = (page: Page) => page.evaluate(() => void Object.defineProperty(window, "documentPictureInPicture", { value: undefined }));

/**
 * Does something with the mouse on the picture faster than a test can, all at once. A step without a place is the end of the press
 * or, after that, the way out of the picture. held: whether the button is down.
 */
const quickly = (reader: Page, steps: [type: "pointerdown" | "pointermove" | "pointerup" | "pointerleave", at?: Point, held?: boolean][]) =>
  reader.locator(".frame").evaluate((frame, steps) => {
    const video = frame.querySelector("video")!;
    const { x, y, width, height } = video.getBoundingClientRect();
    frame.setPointerCapture = () => {}; // no such pointer exists
    let at = [0, 0] as readonly [number, number];
    for (const [type, place, held = type !== "pointerleave"] of steps) {
      at = place ?? at;
      (type === "pointerleave" ? frame : video).dispatchEvent(new PointerEvent(type, {
        bubbles: type !== "pointerleave", isPrimary: true, pointerId: 77, pointerType: "mouse", button: type === "pointermove" ? -1 : 0,
        buttons: held ? 1 : 0, clientX: x + at[0] * width, clientY: y + at[1] * height,
      }));
    }
  }, steps);

/** Papa shows his document to a group. */
async function family(browser: Browser, before = async (_papa: Page) => {}) {
  const [[papa, mama, brother], names, name] = await three(browser);
  await button(papa, "New group").click();
  await papa.getByLabel("Group name").fill(name);
  for (const member of names.slice(1)) await papa.getByRole("checkbox", { name: member }).check();
  await button(papa, "Create group").click();
  await button(papa, "Call").click();
  for (const page of [mama, brother]) await button(page, "Answer").click();
  await openDocument(papa);
  await before(papa);
  await show(papa);
  for (const page of [mama, brother]) await readable(page, "Papa");
  return { papa, mama, brother, names };
}

test("the presenter sees where the reader's mouse is", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await show(alice);
  await readable(bob);
  await expect.poll(() => board(alice)).toMatchObject({ onTop: true, text: waiting, cursors: [] });
  await expect(alice.locator(".point-window")).toHaveCount(0);
  await expect(bob.locator(".call-info time")).toBeVisible(); // a mouse needs no hint

  // No press. In a call of two everybody knows whose hand it is, and Bob has a cursor already.
  await hover(bob, [0.7, 0.8]);
  await hover(bob, [0.21, 0.13], { steps: 40 });
  await expect.poll(() => cursorsOf(alice)).toEqual([near([0.21, 0.13])]);
  expect((await cursorsOf(alice))[0]).toMatchObject({ name: undefined, colour: "rgb(0, 109, 176)" });
  expect(await board(alice)).toMatchObject({ text: undefined, lines: [] });
  expect(await cursorsOf(bob)).toEqual([]);
  // The document goes on living there.
  expect(await alice.evaluate(async () => {
    const video = documentPictureInPicture.window.document.querySelector("video")!;
    return [video.paused, video.videoWidth];
  })).toEqual([false, 1920]);

  // A hand that rests disappears, and is there again when it moves.
  await alice.waitForTimeout(3000);
  expect(await cursorsOf(alice)).toHaveLength(1);
  await expect.poll(() => board(alice)).toMatchObject({ text: waiting, cursors: [] });
  await hover(bob, [0.5, 0.5]);
  await expect.poll(() => cursorsOf(alice), { timeout: 2000 }).toEqual([near([0.5, 0.5])]);

  // Most of these words may get lost on their way. The place where the hand stops may not.
  await bob.evaluate(() => {
    const send = RTCDataChannel.prototype.send as (this: RTCDataChannel, data: any) => void;
    RTCDataChannel.prototype.send = function (data: any) {
      if (this.label === "_lossy") (window as any).lost = true;
      else send.call(this, data);
    };
  });
  await hover(bob, [0.6, 0.3], { steps: 20 });
  await expect.poll(() => cursorsOf(alice), { timeout: 2000 }).toEqual([near([0.6, 0.3])]);
  expect(await bob.evaluate(() => (window as any).lost)).toBe(true);

  // It leaves the picture, or the window.
  await button(bob, "Larger").hover();
  await expect.poll(() => cursorsOf(alice), { timeout: 2000 }).toEqual([]);
  await hover(bob, [0.4, 0.4]);
  await expect.poll(() => cursorsOf(alice), { timeout: 2000 }).toHaveLength(1);
  await bob.evaluate(() => void dispatchEvent(new Event("blur")));
  await expect.poll(() => cursorsOf(alice), { timeout: 2000 }).toEqual([]);
  // It only crosses a corner, and is gone before anybody was told.
  await quickly(bob, [["pointermove", [0.02, 0.05], false], ["pointermove", [0.03, 0.02], false], ["pointerleave"]]);
  for (let i = 0; i < 8; i++) {
    expect(await cursorsOf(alice)).toEqual([]);
    await alice.waitForTimeout(50);
  }
});

test("the pencil draws lines that fade", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await show(alice);
  await readable(bob);
  await drag(bob, [[0.1, 0.1], [0.3, 0.1]]); // without the pencil
  await alice.waitForTimeout(300);
  for (const page of [alice, bob]) expect(await linesOf(page)).toEqual([]);

  await pencil(bob).click();
  await expect(pencil(bob)).toHaveAttribute("aria-pressed", "true");
  await drag(bob, [[0.1, 0.2], [0.3, 0.2]], { hold: true });
  // Both see it while it grows, and Alice sees the hand at its end.
  const growing = { from: [expect.closeTo(0.1, 2), expect.closeTo(0.2, 2)], to: [expect.closeTo(0.3, 2), expect.closeTo(0.2, 2)], done: false };
  expect(await linesOf(bob)).toMatchObject([growing]);
  await expect.poll(() => board(alice)).toMatchObject({ lines: [growing], cursors: [near([0.3, 0.2])] });
  await bob.mouse.up();
  await expect.poll(() => linesOf(alice)).toMatchObject([{ done: true }]);

  // The next one is a line of its own, and both go when their time has come. A press alone makes a dot.
  await bob.waitForTimeout(1500);
  await drag(bob, [[0.1, 0.3], [0.3, 0.3]]);
  await expect.poll(() => linesOf(alice)).toMatchObject([{ done: true, from: growing.from }, { done: true, from: [expect.closeTo(0.1, 2), expect.closeTo(0.3, 2)] }]);
  for (const page of [bob, alice]) await expect.poll(() => linesOf(page)).toMatchObject([{ from: [expect.closeTo(0.1, 2), expect.closeTo(0.3, 2)] }]);
  await drag(bob, [[0.5, 0.5]]);
  await expect.poll(() => linesOf(alice)).toContainEqual(expect.objectContaining({ count: 2, from: [expect.closeTo(0.5, 2), expect.closeTo(0.5, 2)] }));
  for (const page of [bob, alice]) await expect.poll(() => linesOf(page)).toEqual([]);
  await expect.poll(() => board(alice)).toMatchObject({ text: waiting });

  // At the edge of the picture a line ends, and nothing joins it to the next one.
  const [x, y] = await place(bob, [0.95, 0.02]);
  await bob.mouse.move(x - 100, y);
  await bob.mouse.down();
  await bob.mouse.move(x, y, { steps: 5 });
  await bob.mouse.move(x, y - 60, { steps: 5 });
  await bob.mouse.move(x - 300, y - 60, { steps: 5 });
  await bob.mouse.move(x - 300, y + 40, { steps: 10 });
  expect(await linesOf(bob)).toMatchObject([{ done: true }, { done: false }]);
  await expect.poll(() => linesOf(alice)).toMatchObject([{ done: true }, { done: false }]);
  await bob.mouse.move(x - 300, y - 60);
  await expect.poll(() => cursorsOf(alice), { timeout: 2000 }).toEqual([]); // outside there is no hand
  await bob.mouse.move(x - 300, y + 40, { steps: 3 });

  // Escape puts the pencil away, also in the middle of a line.
  await bob.keyboard.press("Escape");
  await expect(pencil(bob)).toHaveAttribute("aria-pressed", "false");
  await bob.mouse.move(x - 300, y + 80, { steps: 3 });
  await bob.mouse.up();
  await expect.poll(async () => (await linesOf(alice)).every(({ done }) => done)).toBe(true);
});

test("a line ends when the page hears no more of the hand", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await show(alice);
  await readable(bob);
  await pencil(bob).click();
  // Another window comes to the front in the middle of it.
  await drag(bob, [[0.1, 0.2], [0.2, 0.2]], { hold: true });
  await bob.evaluate(() => void dispatchEvent(new Event("blur")));
  const first = { to: [expect.closeTo(0.2, 2), expect.closeTo(0.2, 2)], done: true };
  await expect.poll(() => board(alice)).toMatchObject({ lines: [first], cursors: [] });
  await hover(bob, [0.4, 0.6], { steps: 5 });
  for (const page of [bob, alice]) expect(await linesOf(page)).toMatchObject([first]);
  await bob.mouse.up();
  // The browser takes the hand away, or the mouse comes back with its button up.
  const second = { to: [0.6, 0.5], done: true };
  await quickly(bob, [["pointerdown", [0.5, 0.5]], ["pointermove", [0.6, 0.5]]]);
  await bob.locator(".frame").evaluate((frame) => void frame.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 77 })));
  await expect.poll(async () => (await linesOf(alice)).at(-1)).toMatchObject(second);
  await quickly(bob, [["pointerdown", [0.5, 0.7]], ["pointermove", [0.6, 0.7]], ["pointermove", [0.9, 0.9], false], ["pointermove", [0.9, 0.95], false]]);
  await expect.poll(() => cursorsOf(alice)).toEqual([near([0.9, 0.95])]);
  expect((await linesOf(alice)).at(-1)).toMatchObject({ to: [0.6, 0.7], done: true });
});

test("a very long line goes on", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await show(alice);
  await readable(bob);
  await pencil(bob).click();
  // Faster than a test can move the mouse: to and fro over the whole picture, 2400 steps.
  await bob.locator(".frame").evaluate(async (frame) => {
    frame.setPointerCapture = () => {};
    const { x, y, width } = frame.querySelector("video")!.getBoundingClientRect();
    const send = (type: string, i: number) => frame.querySelector("video")!.dispatchEvent(new PointerEvent(type, {
      bubbles: true, isPrimary: true, pointerId: 77, pointerType: "mouse", button: type === "pointermove" ? -1 : 0, buttons: 1,
      clientX: x + 5 + (i * 7) % (width - 10), clientY: y + 10 + i / 20,
    }));
    send("pointerdown", 0);
    for (let i = 1; i <= 2400; i++) {
      send("pointermove", i);
      if (i % 200 === 0) await new Promise((resolve) => setTimeout(resolve, 60));
    }
    send("pointerup", 2400);
  });
  for (const page of [bob, alice]) await expect.poll(() => linesOf(page)).toMatchObject([{ count: 2000 }, { count: 401, done: true }]);
});

test("three people see everybody's hand, however large their picture is", async ({ browser }) => {
  test.slow();
  const { papa, mama, brother, names } = await family(browser);
  await mama.setViewportSize({ width: 500, height: 800 });
  await brother.bringToFront();
  for (let i = 0; i < 3; i++) await button(brother, "Larger").click();
  await hover(brother, [0.12, 0.2], { of: "Papa" });
  await hover(mama, [0.3, 0.1], { of: "Papa" });
  const [mamas, brothers] = [{ name: names[1] }, { name: names[2] }];
  await expect.poll(() => cursorsOf(mama)).toMatchObject([{ ...brothers, x: expect.closeTo(0.12, 2), y: expect.closeTo(0.2, 2) }]);
  await expect.poll(() => cursorsOf(brother)).toMatchObject([{ ...mamas, x: expect.closeTo(0.3, 2), y: expect.closeTo(0.1, 2) }]);
  await expect.poll(async () => (await cursorsOf(papa)).length).toBe(2);
  // One person has the same colour on every page.
  const colours = new Map((await cursorsOf(papa)).map(({ name, colour }) => [name, colour]));
  expect(new Set(colours.values()).size).toBe(2);
  expect((await cursorsOf(mama))[0]!.colour).toBe(colours.get(names[2]));
  expect((await cursorsOf(brother))[0]!.colour).toBe(colours.get(names[1]));

  // Both draw at once. A line keeps its place, whatever the reader does with the picture.
  for (const page of [mama, brother]) await pencil(page).click();
  await drag(brother, [[0.1, 0.25], [0.2, 0.25]], { of: "Papa", hold: true });
  await drag(mama, [[0.5, 0.3], [0.6, 0.3]], { of: "Papa" });
  await brother.mouse.up();
  for (const page of [papa, mama, brother]) {
    await expect.poll(async () => (await linesOf(page)).map(({ colour }) => colour).sort())
      .toEqual([colours.get(names[1]), colours.get(names[2])].sort());
  }
  await hover(mama, [0.4, 0.4], { of: "Papa" });
  await button(brother, "Smaller").click();
  await brother.locator(".frame").evaluate((frame) => frame.scrollBy(90, 60));
  await brother.setViewportSize({ width: 900, height: 700 });
  await button(brother, "Messages").click();
  await expect.poll(() => cursorsOf(brother)).toMatchObject([{ x: expect.closeTo(0.4, 2), y: expect.closeTo(0.4, 2) }]);

  // Papa closes the small window. The hand that it followed has just gone, but the other one is still there.
  await button(brother, "Whole page").click();
  await button(mama, "Larger").hover();
  await expect.poll(() => cursorsOf(papa)).toEqual([]);
  await hover(mama, [0.9, 0.9], { of: "Papa" });
  await hover(brother, [0.5, 0.3], { of: "Papa" });
  await expect.poll(async () => (await cursorsOf(papa)).length).toBe(2);
  await button(mama, "Larger").hover();
  await expect.poll(() => cursorsOf(papa)).toEqual([near([0.5, 0.3])]);
  await papa.evaluate(() => documentPictureInPicture.window.close());
  await expect.poll(() => board(papa)).toMatchObject({ onTop: false, cursors: [near([0.5, 0.3])] });
  await expect.poll(async () => (await board(papa)).cut?.[2]).toBe(1920); // the video has begun, too
  const { cut, area } = await board(papa);
  expect(Math.abs(cut![0]! + 0.5 * cut![2]! - area![0]! / 2)).toBeLessThan(3); // in the middle
  expect(Math.abs(cut![1]! + 0.3 * cut![3]! - area![1]! / 2)).toBeLessThan(3);
  // A name can be read also in a corner.
  for (const point of [[0.01, 0.01], [0.99, 0.01], [0.01, 0.99], [0.99, 0.99]] as const) {
    await hover(brother, point, { of: "Papa" });
    await expect.poll(() => cursorsOf(papa)).toEqual([near(point)]);
    expect(await cursorsOf(papa)).toMatchObject([{ readable: true }]);
    await expect.poll(() => cursorsOf(mama)).toMatchObject([{ x: expect.closeTo(point[0], 2), y: expect.closeTo(point[1], 2), readable: true }]);
  }
});

test("two hands do not pull the presenter's view to and fro", async ({ browser }) => {
  test.slow();
  const { papa, mama, brother, names } = await family(browser, without);
  const corner = async () => (await board(papa)).cut?.slice(0, 2).join();
  await hover(mama, [0.2, 0.2], { of: "Papa" });
  await expect.poll(async () => (await cursorsOf(papa)).length).toBe(1);
  const mamas = await corner();
  // Her hand moves inside the page. A busy computer can make a test wait longer than a hand may rest.
  const moving = await mama.locator(".frame video").evaluate((video) => {
    const { x, y, width, height } = video.getBoundingClientRect();
    let i = 0;
    return window.setInterval(() => video.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true, isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: x + (0.2 + (i++ % 2) / 100) * width, clientY: y + 0.2 * height,
    })), 60);
  });
  const seen = new Set<string | undefined>();
  for (let i = 0; i < 12; i++) {
    await hover(brother, [0.8 + (i % 2) / 100, 0.8], { of: "Papa" });
    seen.add(await corner());
    await papa.waitForTimeout(100);
  }
  expect([...seen]).toEqual([mamas]);
  await mama.evaluate((id) => clearInterval(id), moving);
  // She rests, and he goes on.
  await mama.waitForTimeout(1000);
  await hover(brother, [0.7, 0.7], { of: "Papa" });
  await expect.poll(corner).not.toBe(mamas);
  // Whoever draws comes first until the line is ready, also when the other one draws, too.
  for (const page of [mama, brother]) await pencil(page).click();
  await hover(brother, [0.7, 0.7], { of: "Papa" });
  await expect.poll(() => cursorsOf(papa)).toEqual([near([0.7, 0.7])]);
  await papa.waitForTimeout(1000);
  await drag(mama, [[0.1, 0.1], [0.15, 0.1]], { of: "Papa", hold: true });
  await expect.poll(async () => (await linesOf(papa))[0]?.inside).toBe(true);
  const drawing = await corner();
  await papa.waitForTimeout(1000);
  await hover(brother, [0.8, 0.8], { of: "Papa", steps: 5 });
  await papa.waitForTimeout(300);
  expect(await corner()).toBe(drawing);
  await drag(brother, [[0.8, 0.8], [0.85, 0.8]], { of: "Papa", hold: true });
  await expect.poll(async () => (await linesOf(papa)).length).toBe(2);
  expect(await corner()).toBe(drawing);
  await mama.mouse.up();
  await expect.poll(async () => (await linesOf(papa)).map(({ inside }) => inside)).toEqual([false, true]);
  await brother.mouse.up();

  // Somebody shows a place once, and then waits. The view comes to it when the other hand rests, or goes away.
  const of = async (person: 1 | 2) => (await cursorsOf(papa)).find(({ name }) => name === names[person]);
  for (const how of ["rests", "goes away"]) {
    // Whatever else happens on the board would wake it, too.
    await expect.poll(() => board(papa)).toMatchObject({ text: waiting });
    await hover(mama, [0.1, 0.1], { of: "Papa" });
    await expect.poll(() => of(1)).toEqual(near([0.1, 0.1]));
    await hover(brother, [0.9, 0.9], { of: "Papa" });
    await expect.poll(() => of(2)).toBeDefined();
    if (how === "goes away") await button(mama, "Larger").hover();
    await expect.poll(() => of(2), { timeout: 2000 }).toEqual(near([0.9, 0.9]));
  }
});

test("the presenter can read while the hand moves", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  const letter = await openDocument(alice);
  await without(alice);
  await show(alice);
  await readable(bob);
  const at = async (point: Point): Promise<Board> => {
    await hover(bob, point, { steps: 3 });
    await expect.poll(() => cursorsOf(alice)).toEqual([near(point)]);
    return board(alice);
  };
  // As large as on their desktop, with the hand in the middle.
  const first = await at([0.5, 0.5]);
  const [width, height] = first.area!;
  expect([width, height]).toEqual([382, 166]); // and a border
  expect(first.cut).toEqual([Math.round(width! / 2 - 960), Math.round(height! / 2 - 540), 1920, 1080]);
  // The text stands still as long as the hand is inside.
  expect((await at([0.56, 0.54])).cut).toEqual(first.cut);
  expect((await at([0.43, 0.46])).cut).toEqual(first.cut);
  const next = await at([0.65, 0.5]);
  expect(next.cut).not.toEqual(first.cut);
  expect(next.cut![0]! + 0.65 * 1920).toBeCloseTo(width! / 2, -1);
  // In the corners it ends with the picture.
  expect((await at([0.002, 0.004])).cut).toEqual([0, 0, 1920, 1080]);
  expect((await at([0.997, 0.995])).cut).toEqual([width! - 1920, height! - 1080, 1920, 1080]);

  // It is the living document.
  const pixels = () => alice.locator(".point-crop video").evaluate((video: HTMLVideoElement) => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [192, 108];
    canvas.getContext("2d")!.drawImage(video, 0, 0, 192, 108);
    return canvas.toDataURL();
  });
  const before = await pixels();
  await letter.evaluate(() => void (document.body.style.marginTop = "300px"));
  await expect.poll(pixels).not.toBe(before);

  // A whole line stays in view. If there is no other way, the letters get smaller, and are large again afterwards.
  await pencil(bob).click();
  await drag(bob, [[0.2, 0.3], [0.3, 0.3]], { hold: true });
  await expect.poll(() => board(alice)).toMatchObject({ lines: [{ to: [expect.closeTo(0.3, 2), expect.anything()], inside: true }] });
  expect((await board(alice)).cut![2]).toBe(1920);
  // It does not slide along with every movement then, either.
  const grown = async (x: number) => {
    await hover(bob, [x, 0.3]); // in one step, so that the view gets wider only once
    await expect.poll(() => board(alice)).toMatchObject({ lines: [{ to: [expect.closeTo(x, 2), expect.anything()], inside: true }] });
    return (await board(alice)).cut!;
  };
  const wider = await grown(0.4);
  expect(wider[2]).toBeLessThan(1000);
  expect(await grown(0.42)).toEqual(wider);
  await hover(bob, [0.8, 0.35], { steps: 20 });
  await expect.poll(() => board(alice)).toMatchObject({ lines: [{ to: [expect.closeTo(0.8, 2), expect.anything()], inside: true }] });
  expect((await board(alice)).cut![2]).toBeLessThan(700);
  await bob.mouse.up();
  await expect.poll(() => board(alice)).toMatchObject({ text: waiting });
  expect((await at([0.5, 0.5])).cut).toEqual(first.cut);

  // Also a line that was ready before anybody saw it, and one whose last part came with its end.
  const whole = { inside: true, done: true };
  await quickly(bob, [["pointerdown", [0.1, 0.8]], ["pointermove", [0.15, 0.8]], ["pointermove", [0.25, 0.8]], ["pointerup"]]);
  await expect.poll(async () => (await linesOf(alice)).at(-1)).toMatchObject({ ...whole, to: [0.25, 0.8] });
  await quickly(bob, [["pointerdown", [0.4, 0.2]], ["pointermove", [0.45, 0.2]]]);
  await expect.poll(async () => (await linesOf(alice)).at(-1)).toMatchObject({ to: [0.45, 0.2], done: false });
  await quickly(bob, [["pointermove", [0.5, 0.2]], ["pointermove", [0.55, 0.2]], ["pointerup"]]);
  await expect.poll(async () => (await linesOf(alice)).at(-1)).toMatchObject({ ...whole, to: [0.55, 0.2] });
  // The letters are large again as soon as the hand goes on, and not only after a rest.
  await drag(bob, [[0.1, 0.6], [0.9, 0.6]]);
  await expect.poll(async () => (await linesOf(alice)).at(-1)).toMatchObject(whole);
  expect((await board(alice)).cut![2]).toBeLessThan(700);
  expect((await at([0.7, 0.5])).cut![2]).toBe(1920);
  // A finger does not move between two lines, and the second one is short.
  await quickly(bob, [["pointerdown", [0.1, 0.6]], ["pointermove", [0.9, 0.6]], ["pointerup"]]);
  await expect.poll(async () => (await board(alice)).cut![2]).toBeLessThan(700);
  await quickly(bob, [["pointerdown", [0.5, 0.6]], ["pointermove", [0.55, 0.6]], ["pointerup"]]);
  await expect.poll(async () => (await linesOf(alice)).at(-1)).toMatchObject({ ...whole, to: [0.55, 0.6] });
  expect((await board(alice)).cut![2]).toBe(1920);
});

test("who moves the picture does not show anything on it", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await show(alice);
  await readable(bob);
  for (let i = 0; i < 3; i++) await button(bob, "Larger").click();
  const frame = bob.locator(".frame");
  const scrolled = () => frame.evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop]);
  const [x, y] = await place(bob, [0.25, 0.25]);
  await bob.mouse.move(x, y);
  await expect.poll(() => cursorsOf(alice)).toHaveLength(1);
  await bob.mouse.down();
  await bob.mouse.move(x - 80, y - 60, { steps: 5 });
  await expect.poll(() => cursorsOf(alice), { timeout: 2000 }).toEqual([]);
  expect((await scrolled())[0]).toBeGreaterThan(50);
  await bob.mouse.up();
  await bob.mouse.move(x - 81, y - 60);
  await expect.poll(() => cursorsOf(alice)).toHaveLength(1);
  // The pencil draws there, and the picture stands still.
  await pencil(bob).click();
  const before = await scrolled();
  await bob.mouse.move(x, y);
  await bob.mouse.down();
  await bob.mouse.move(x - 80, y - 60, { steps: 5 });
  await expect.poll(() => linesOf(alice)).toHaveLength(1);
  await bob.keyboard.press("Escape"); // the same hand does not begin to move the picture then
  await bob.mouse.move(x - 160, y - 120, { steps: 5 });
  await bob.mouse.up();
  expect(await scrolled()).toEqual(before);
  // Beside the picture there is nothing to point at.
  await button(bob, "Whole page").click();
  await bob.setViewportSize({ width: 500, height: 900 });
  const box = (await frame.boundingBox())!;
  await bob.mouse.move(box.x + 20, box.y + 20);
  await bob.mouse.down();
  await bob.mouse.move(box.x + 60, box.y + 20, { steps: 3 });
  await bob.mouse.up();
  await expect.poll(() => board(alice)).toMatchObject({ text: waiting });
  expect(await linesOf(bob)).toEqual([]);
});

test("a finger taps to point and draws with the pencil", async ({ browser }) => {
  const phone = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 };
  const [alice, bob] = await pair(browser, phone);
  await openDocument(alice);
  await show(alice);
  await readable(bob);
  await expect(bob.getByText("Tap to point")).toBeVisible();
  await bob.bringToFront();
  for (let i = 0; i < 2; i++) await button(bob, "Larger").click();
  const frame = bob.locator(".frame");
  const { x, y, width, height } = (await frame.boundingBox())!;
  const [middleX, middleY] = [x + width / 2, y + height / 2];
  const touches = await bob.context().newCDPSession(bob);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...points: Point[]) =>
    touches.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ id, x, y })) });
  const pinch = async () => {
    const before = (await screen(bob).boundingBox())!.width;
    for (const [type, half] of [["touchStart", 40], ["touchMove", 50], ["touchMove", 60]] as const) {
      await touch(type, [middleX - half, middleY], [middleX + half, middleY]);
    }
    await touch("touchEnd");
    expect((await screen(bob).boundingBox())!.width).toBeGreaterThan(before * 1.2);
  };
  const scrolled = () => frame.evaluate(({ scrollLeft }) => scrollLeft);
  await touches.send("Input.synthesizeScrollGesture", { x: middleX, y: middleY, xDistance: -90, yDistance: 0, gestureSourceType: "touch" });
  expect(await scrolled()).toBeGreaterThan(50);
  await pinch();
  await bob.waitForTimeout(500);
  for (const page of [alice, bob]) expect(await cursorsOf(page)).toEqual([]);

  // A finger leaves no cursor, so both see the arrow.
  const picture = (await screen(bob).boundingBox())!;
  const at = near([(middleX - picture.x) / picture.width, (middleY - picture.y) / picture.height]);
  await bob.touchscreen.tap(middleX, middleY);
  await expect.poll(() => cursorsOf(bob)).toEqual([at]);
  await expect.poll(() => cursorsOf(alice)).toEqual([at]);
  await expect(bob.getByText("Tap to point")).toHaveCount(0);
  // It stays there when the finger goes on reading.
  await touches.send("Input.synthesizeScrollGesture", { x: middleX, y: middleY, xDistance: -30, yDistance: 0, gestureSourceType: "touch" });
  await alice.waitForTimeout(500);
  expect(await cursorsOf(alice)).toEqual([at]);

  await pencil(bob).tap();
  const before = await scrolled();
  await touch("touchStart", [middleX, middleY]);
  for (let i = 1; i <= 6; i++) await touch("touchMove", [middleX - i * 12, middleY]);
  await touch("touchEnd");
  expect(await scrolled()).toBe(before);
  expect(await cursorsOf(bob)).toEqual([]);
  await expect.poll(() => linesOf(alice)).toMatchObject([{ done: true }]);
  // The second finger ends the line and enlarges the picture.
  const larger = (await screen(bob).boundingBox())!;
  const second = (middleX + 40 - larger.x) / larger.width;
  await touch("touchStart", [middleX - 40, middleY]);
  await touch("touchMove", [middleX - 40, middleY + 12]);
  await pinch();
  await expect.poll(async () => (await linesOf(alice)).every(({ done }) => done)).toBe(true);
  for (const { from } of await linesOf(bob)) expect(Math.abs(from![0]! - second)).toBeGreaterThan(0.01);
});

test("without the small window the presenter sees it in the call", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await show(alice);
  await readable(bob);
  // She closes it while somebody draws.
  await pencil(bob).click();
  await drag(bob, [[0.3, 0.1], [0.4, 0.1]], { hold: true });
  await expect.poll(() => board(alice)).toMatchObject({ onTop: true, lines: [{ done: false }] });
  await alice.evaluate(() => documentPictureInPicture.window.close());
  await expect.poll(() => board(alice)).toMatchObject({ onTop: false, lines: [{ done: false, inside: true }], cursors: [near([0.4, 0.1])] });
  await hover(bob, [0.42, 0.1], { steps: 3 });
  await expect.poll(() => board(alice)).toMatchObject({ lines: [{ to: [expect.closeTo(0.42, 2), expect.anything()] }] });
  await alice.bringToFront();
  await expect.poll(() => alice.locator(".point-crop video").evaluate((video: HTMLVideoElement) => [video.paused, video.videoWidth])).toEqual([false, 1920]);

  // It ends with the showing, also in the middle of a line.
  await button(alice, "Stop showing").click();
  await expect(alice.locator(".point-window")).toHaveCount(0, { timeout: 2000 });
  await expect(screen(bob)).toHaveCount(0, { timeout: 2000 });
  await bob.mouse.up();

  await without(alice);
  await show(alice);
  await readable(bob);
  await expect(pencil(bob)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => board(alice)).toMatchObject({ onTop: false, text: waiting, lines: [] });
  await hover(bob, [0.5, 0.05]);
  await expect.poll(() => cursorsOf(alice)).toEqual([near([0.5, 0.05])]);
});

test("on a sharp screen the document has its size", async ({ browser }) => {
  const tag = Math.random().toString(36).slice(2, 8);
  const alice = await enter(browser, invite(), `Alice ${tag}`, { deviceScaleFactor: 2 });
  const bob = await enter(browser, invite(), `Bob ${tag}`);
  await look(alice);
  await contact(alice, `Bob ${tag}`).click();
  await call(alice, bob);
  const letter = await openDocument(alice);
  await letter.setViewportSize({ width: 900, height: 500 });
  await without(alice);
  await show(alice);
  await readable(bob, undefined, 1800);
  await hover(bob, [0.4, 0.3]);
  await expect.poll(async () => (await board(alice)).cut?.slice(2)).toEqual([900, 500]);
});

test("who is about to show their own screen still points at the other one", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  for (const page of [alice, bob]) await openDocument(page);
  await show(alice);
  await readable(bob);
  // The server lets Bob wait for the turn.
  let goOn = () => {};
  const waited = new Promise<void>((resolve) => (goOn = resolve));
  await bob.route("**/api/calls/*/show", async (route) => {
    await waited;
    await route.continue();
  });
  await show(bob);
  await expect.poll(() => board(bob)).toMatchObject({ onTop: true, text: waiting });
  await bob.bringToFront();
  await hover(bob, [0.5, 0.5], { steps: 3 });
  // His window has closed hers, because they share a browser here.
  await expect.poll(() => board(alice)).toMatchObject({ onTop: false, cursors: [near([0.5, 0.5])] });
  expect(await board(bob)).toMatchObject({ text: waiting, cursors: [] });
  goOn();
  await expect(screen(alice, "Bob")).toBeVisible();
  expect(await board(bob)).toMatchObject({ onTop: true, text: waiting, cursors: [] });
});

test("the small window goes with the showing", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  for (const page of [alice, bob]) await openDocument(page);
  await show(alice);
  await readable(bob);
  await bob.bringToFront();
  await pencil(bob).click();
  await drag(bob, [[0.3, 0.5], [0.5, 0.5]], { hold: true });
  await expect.poll(() => linesOf(alice)).toHaveLength(1);
  await bob.mouse.up();
  // Bob takes the turn. Alice's window closes, and his opens without that line.
  await show(bob);
  await expect(screen(alice, "Bob")).toBeVisible();
  await expect.poll(async () => (await board(alice)).onTop).toBe(false);
  await expect.poll(() => board(bob)).toMatchObject({ onTop: true, text: waiting, lines: [] });
  await expect(alice.locator(".point-window")).toHaveCount(0);
  expect(await linesOf(alice)).toEqual([]);
  await bob.bringToFront();
  await button(bob, "Hang up").click();
  await expect.poll(async () => (await board(bob)).onTop).toBe(false);
});

test("only what belongs to the screen that is shown counts", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await show(alice);
  await readable(bob);
  // Bob's page sends something else instead of its next word about a place, with a number of its own.
  await bob.evaluate(() => {
    const own = window as any;
    const write = JSON.stringify;
    JSON.stringify = (what: any, ...how: any[]) => {
      if (!what?.show || !("n" in what) || "stroke" in what) return write(what, ...how);
      own.last = what.n;
      if (!own.instead) return write(what, ...how);
      const word = write(own.instead.word).replace("this-one", what.show).replace('"next"', what.n);
      own.instead = undefined;
      return word;
    };
  });
  let i = 0;
  const say = async (instead: unknown) => {
    await bob.evaluate((word) => void ((window as any).instead = { word }), instead);
    await button(bob, "Larger").hover(); // his own place is no answer
    await hover(bob, [0.3 + (i++ % 5) / 100, 0.3]);
    await expect.poll(() => bob.evaluate(() => "instead" in window && (window as any).instead === undefined)).toBe(true);
    await button(bob, "Larger").hover();
    await expect.poll(() => cursorsOf(alice)).toEqual([]);
  };
  const show1 = "this-one";
  const line = { show: show1, n: "next", stroke: 1, at: 0, points: [[0.1, 0.1], [0.2, 0.1]] };
  for (const bad of [
    null, 7, "{", {}, { ...line, show: "an-old-one" }, { ...line, n: undefined }, { ...line, points: "0.1,0.1" },
    { ...line, points: [[0.1, 1.1]] }, { ...line, points: [[0.1]] }, { ...line, points: [["0.1", 0.1]] }, { ...line, stroke: "1" }, { ...line, points: [] },
    { ...line, points: Array(2001).fill([0.4, 0.4]), end: true },
    { ...line, at: 5 }, // its beginning is missing: this page came later
  ]) await say(bad);
  expect(await linesOf(alice)).toEqual([]);
  await say(line);
  await expect.poll(() => linesOf(alice)).toMatchObject([{ count: 2, done: false }]);
  await say({ ...line, at: 1, points: [[0.9, 0.9]] }); // this part has been there already
  await say({ ...line, at: 2, points: Array(1999).fill([0.4, 0.4]) }); // too long
  await say({ ...line, at: 2, points: [[0.3, 0.1]], end: true });
  await expect.poll(() => linesOf(alice)).toMatchObject([{ count: 3, to: [0.3, 0.1], done: true }]);

  // Nobody hears the end of a line. The view follows the hand all the same.
  await bob.evaluate((word) => void ((window as any).instead = { word }), { ...line, stroke: 2 });
  await hover(bob, [0.3, 0.3]);
  await expect.poll(async () => (await linesOf(alice)).at(-1)).toMatchObject({ done: false });
  await hover(bob, [0.97, 0.95]);
  await expect.poll(() => cursorsOf(alice)).toEqual([near([0.97, 0.95])]);

  // A place that comes after a newer one is too late, and one outside the picture is none.
  await hover(bob, [0.5, 0.5]);
  await expect.poll(() => cursorsOf(alice)).toEqual([near([0.5, 0.5])]);
  await bob.waitForTimeout(300);
  await alice.evaluate(() => {
    const all: number[] = ((window as any).places = []);
    const window_ = documentPictureInPicture.window;
    new MutationObserver(() => {
      for (const cursor of window_.document.querySelectorAll<HTMLElement>(".cursor")) all.push(Number(cursor.style.getPropertyValue("--x")));
    }).observe(window_.document.body, { subtree: true, childList: true, attributes: true });
  });
  // Between the last place and the last word there is a line.
  await pencil(bob).click();
  await drag(bob, [[0.5, 0.52], [0.52, 0.52]]);
  const last = await bob.evaluate(() => (window as any).last as number);
  await alice.waitForTimeout(300);
  for (const word of [{ n: last + 1, x: 0.9, y: 0.9 }, { n: 5, x: 0.9, y: 0.9 }, { n: "next", x: 1.5, y: 0.5 },
    { ...line, n: 5, stroke: 3, points: [[0.9, 0.9]] }]) { // this one may still complete a line, but the hand is not there any more

    await bob.evaluate((word) => void ((window as any).instead = { word }), { show: show1, ...word });
    await hover(bob, [0.51, 0.5]);
    await hover(bob, [0.52, 0.5]);
    await alice.waitForTimeout(300);
  }
  await hover(bob, [0.53, 0.5]);
  await expect.poll(() => cursorsOf(alice)).toEqual([near([0.53, 0.5])]);
  const places = await alice.evaluate(() => (window as any).places as number[]);
  expect(places.length).toBeGreaterThan(0);
  expect(Math.max(...places)).toBeLessThan(0.6);
});
