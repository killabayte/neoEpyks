import { expect, test, type Browser, type Page } from "@playwright/test";
import { button, call, contact, everybodyLeaves, heard, look, messages, openDocument, screen, show, three, voices } from "./people";

test.afterEach(everybodyLeaves);

/** Three people with a group that all of them have open. */
async function family(browser: Browser): Promise<[pages: [Page, Page, Page], names: [string, string, string], family: string]> {
  const [pages, names, group] = await three(browser);
  const [papa, ...others] = pages;
  await button(papa, "New group").click();
  await papa.getByLabel("Group name").fill(group);
  for (const name of names.slice(1)) await papa.getByRole("checkbox", { name }).check();
  await button(papa, "Create group").click();
  for (const page of others) await contact(page, group).click();
  await expect(button(papa, "Call")).toBeVisible();
  return [pages, names, group];
}

const people = (page: Page) => page.locator(".side > :not(.ringing) :is(.people, .roster) > li");
const names = (page: Page) => people(page).locator(".name bdi");
/** The people who are really there, without those who are on their way or have not answered. */
const there = (page: Page) => page.locator(".side > :not(.ringing) :is(.people, .roster) > li:not(.rings, .connecting)");

/** Holds up an answer of the server until it opens. */
function gate() {
  let open = () => {}, reach = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (reach = resolve));
  return { reached, open, passes: () => (reach(), opened) };
}

test("three people talk, and come and go while one of them presents", async ({ browser }) => {
  const [[papa, mama, brother], [Papa, Mama, Brother], group] = await family(browser);
  await button(papa, "Call").click();
  await expect(papa.getByRole("heading", { name: group })).toBeVisible();
  await expect(papa.getByRole("status")).toHaveText("Calling…");
  for (const page of [mama, brother]) {
    await expect(page.getByRole("heading", { name: `${Papa} is calling` })).toBeVisible();
    await expect(page.getByRole("status")).toHaveText(group);
  }
  // The first answer begins the talk, and it still rings for the third.
  await button(mama, "Answer").click();
  for (const page of [papa, mama]) {
    await expect(there(page)).toHaveCount(2);
    await expect(people(page).filter({ hasText: Brother })).toContainText("Ringing…");
  }
  await expect(button(brother, "Answer")).toBeVisible();
  await button(brother, "Answer").click();
  for (const page of [papa, mama, brother]) await expect(there(page)).toHaveCount(3);
  await expect(names(papa).last()).toHaveText(Papa); // oneself comes last
  for (const page of [papa, mama, brother]) await expect.poll(() => voices(page)).toBe(2);

  await openDocument(mama);
  await show(mama);
  for (const page of [papa, brother]) await expect(screen(page, "Mama")).toBeVisible();
  for (const page of [papa, brother]) await expect(there(page)).toHaveCount(3);

  // Whoever began the call leaves. The others and the document stay.
  await papa.bringToFront();
  await button(papa, "Hang up").click();
  await expect(papa.getByText(/^In the call: /)).toContainText(Mama);
  await expect(messages(papa)).toHaveCount(0); // no line yet
  await expect(there(brother)).toHaveCount(2);
  await expect(screen(brother, "Mama")).toBeVisible();
  await expect.poll(() => voices(brother)).toBe(1);
  await button(papa, "Join the call").click();
  await expect(screen(papa, "Mama")).toBeVisible();
  for (const page of [papa, mama, brother]) await expect.poll(() => voices(page)).toBe(2);

  // The one who presents leaves.
  await button(mama, "Hang up").click();
  for (const page of [papa, brother]) {
    await expect(screen(page, "Mama")).toHaveCount(0);
    await expect(there(page)).toHaveCount(2);
  }
  await button(brother, "Hang up").click();
  for (const page of [papa, mama, brother]) {
    await expect(messages(page).last()).toContainText(/^Call · /);
    await expect(button(page, "Call")).toBeVisible();
    await expect(contact(page, group)).toHaveAccessibleName(group); // no news
  }
});

test("a group call that nobody answers, and one that is cancelled", async ({ browser }) => {
  const [[papa, mama, brother]] = await family(browser);
  await button(papa, "Call").click();
  await button(mama, "Decline").click();
  await expect(papa.getByRole("status")).toHaveText("Calling…"); // the other one can still answer
  await button(brother, "Decline").click();
  for (const page of [papa, mama, brother]) await expect(messages(page).last()).toContainText("No answer");
  await button(brother, "Call").click();
  await expect(button(papa, "Answer")).toBeVisible();
  await button(brother, "Hang up").click();
  for (const page of [papa, mama, brother]) await expect(messages(page).last()).toContainText("Call cancelled");
});

test("whoever declined or was in another call comes in later", async ({ browser }) => {
  const [[papa, mama, brother], [Papa, , Brother], group] = await family(browser);
  // The two others talk with each other, so it rings for nobody.
  await contact(mama, Brother).click();
  await call(mama, brother);
  await button(papa, "Call").click();
  await expect(messages(papa).last()).toContainText("Busy");
  await button(brother, "Hang up").click();
  await button(papa, "Call").click();
  await button(mama, "Answer").click();
  await button(brother, "Decline").click();
  await expect(people(papa)).toHaveCount(2);
  await contact(brother, group).click();
  await expect(brother.getByText(/^In the call: /)).toContainText(Papa);
  await button(brother, "Join the call").click();
  for (const page of [papa, mama, brother]) await expect.poll(() => voices(page)).toBe(2);
});

test("to join a call that ended meanwhile calls nobody", async ({ browser }) => {
  const [[papa, mama, brother]] = await family(browser);
  await button(papa, "Call").click();
  await button(mama, "Answer").click();
  await button(brother, "Decline").click();
  let join = () => {};
  const held = new Promise<void>((resolve) => (join = resolve));
  await brother.route("**/api/calls", async (route) => {
    await held;
    await route.continue();
  });
  const asks = brother.waitForRequest("**/api/calls");
  await button(brother, "Join the call").click();
  await asks;
  await button(papa, "Hang up").click();
  await expect(messages(mama).last()).toContainText(/^Call · /);
  const answer = brother.waitForResponse("**/api/calls");
  join();
  expect(await (await answer).json()).toBeNull();
  await brother.waitForTimeout(500);
  for (const page of [papa, mama, brother]) await expect(button(page, "Call")).toBeVisible(); // it rings nowhere
});

test("whoever still thinks about the microphone does not wait for a call that is over", async ({ browser }) => {
  const [[papa, mama, brother]] = await family(browser);
  await button(papa, "Call").click();
  await button(mama, "Answer").click();
  await button(brother, "Decline").click();
  await brother.evaluate(() => void (navigator.mediaDevices.getUserMedia = () => new Promise(() => {})));
  await button(brother, "Join the call").click();
  await expect(brother.getByRole("status")).toHaveText("Connecting…");
  await button(papa, "Hang up").click();
  await expect(button(brother, "Call")).toBeVisible();
});

test("a window that wants the call from another one does not wait for a place that is gone", async ({ browser }) => {
  const [[papa, mama, brother], , group] = await family(browser);
  await button(papa, "Call").click();
  for (const page of [mama, brother]) await button(page, "Answer").click();
  await expect(there(papa)).toHaveCount(3);
  const tab = await mama.context().newPage();
  await tab.goto("/");
  await contact(tab, group).click();
  await tab.evaluate(() => void (navigator.mediaDevices.getUserMedia = () => new Promise(() => {})));
  await button(tab, "Return to the call").click();
  await expect(tab.getByRole("status")).toHaveText("Connecting…");
  await mama.bringToFront();
  await button(mama, "Hang up").click(); // the others go on
  await expect(button(tab, "Join the call")).toBeVisible();
  await expect(there(papa)).toHaveCount(2);
});

test("whoever comes in and hangs up at once has not answered", async ({ browser }) => {
  const [[papa, mama, brother]] = await family(browser);
  await button(papa, "Call").click();
  await button(mama, "Decline").click();
  let release = () => {};
  const late = new Promise<void>((resolve) => (release = resolve));
  await mama.route("**/api/calls", async (route) => {
    await late;
    await route.continue();
  });
  const asks = mama.waitForRequest("**/api/calls");
  await button(mama, "Join the call").click();
  await asks;
  const ends = mama.waitForResponse("**/end");
  await button(mama, "Hang up").click();
  await ends;
  const answer = mama.waitForResponse("**/api/calls");
  release();
  expect(await (await answer).json()).toBeNull();
  await button(brother, "Decline").click();
  await expect(messages(papa).last()).toContainText("No answer");
});

// The caller, and a second window that wants the call while it still rings. Somebody answers while the server's word about the
// place of this window is on its way. A home tells of the answer, and the page looks at it before that word or after it.
for (const [who, path] of [["the caller", "**/api/calls"], ["another window", "**/join"]] as const) {
  for (const first of ["the home", "the word"]) {
    test(`${who} hears of an answer, ${first} comes first`, async ({ browser }) => {
      const [[papa, mama], , group] = await family(browser);
      let window = papa;
      if (who === "another window") {
        await button(papa, "Call").click();
        await expect(button(mama, "Answer")).toBeVisible();
        window = await papa.context().newPage();
        await window.goto("/");
        await contact(window, group).click();
      }
      const [word, home] = [gate(), gate()];
      await window.route(path, async (route) => {
        const response = await route.fetch();
        await word.passes();
        await route.fulfill({ response });
      });
      let told = false;
      await window.route("**/api/home", async (route) => {
        if (told) return new Promise(() => {}); // nothing puts it right later
        const response = await route.fetch();
        if ((await response.json()).call?.answered) {
          told = true;
          await home.passes();
        }
        await route.fulfill({ response });
      });
      await button(window, who === "the caller" ? "Call" : "Return to the call").click();
      await word.reached;
      await button(mama, "Answer").click();
      await home.reached;
      const order = first === "the home" ? [home, word] : [word, home];
      order[0]!.open();
      await window.waitForTimeout(300); // for the page to look at it
      order[1]!.open();
      await expect(there(window)).toHaveCount(2);
      await expect.poll(() => voices(window)).toBe(1);
    });
  }
}

test("a home from before somebody came in does not undo what they found there", async ({ browser }) => {
  const [[papa, mama, brother]] = await family(browser);
  const home = gate();
  let told = false;
  await brother.route("**/api/home", async (route) => {
    if (told) return new Promise(() => {}); // nothing puts it right later
    const response = await route.fetch();
    if ((await response.json()).call) {
      told = true;
      await home.passes();
    }
    await route.fulfill({ response });
  });
  await button(papa, "Call").click();
  await home.reached; // it still rings for two, and he does not know it yet
  await button(mama, "Answer").click();
  await expect(there(papa)).toHaveCount(2);
  await button(brother, "Call").click();
  await expect(there(brother)).toHaveCount(3);
  home.open();
  await brother.waitForTimeout(300);
  await expect(there(brother)).toHaveCount(3);
  await expect.poll(() => voices(brother)).toBe(2);
});

test("an old answer of the server does not bring back who has left", async ({ browser }) => {
  const [[papa, mama, brother], [Papa, Mama, Brother]] = await family(browser);
  await button(papa, "Call").click();
  await button(mama, "Answer").click();
  await button(brother, "Decline").click();
  await expect(there(papa)).toHaveCount(2);
  let release = () => {};
  const late = new Promise<void>((resolve) => (release = resolve));
  let released = false;
  await brother.route("**/api/calls", async (route) => {
    const response = await route.fetch();
    await late;
    await route.fulfill({ response });
  });
  await brother.route("**/api/home", (route) => released ? new Promise(() => {}) : route.continue()); // then nothing puts it right
  await button(brother, "Join the call").click();
  await expect(people(papa).filter({ hasText: Brother })).toHaveCount(1); // the server let him in
  const news = brother.waitForResponse(async (response) => response.url().endsWith("/api/home")
    && (await response.json()).call?.people.length === 2);
  await button(mama, "Hang up").click();
  await news;
  released = true;
  release();
  await expect(there(brother)).toHaveCount(2);
  await expect(names(brother)).toHaveText([Papa, Brother]);
  await expect(people(brother).filter({ hasText: Mama })).toHaveCount(0);
});

test("one person waits for the others while it still rings", async ({ browser }) => {
  const [[papa, mama, brother], [, , Brother]] = await family(browser);
  await button(papa, "Call").click();
  await button(mama, "Answer").click();
  await expect(there(mama)).toHaveCount(2);
  await button(papa, "Hang up").click();
  const waiting = mama.getByRole("status").getByText("Waiting for the others…");
  await expect(waiting).toBeVisible();
  // On a phone also above the conversation.
  const { width, height } = mama.viewportSize()!;
  await mama.setViewportSize({ width: 390, height: 844 });
  await button(mama, "Messages").click();
  await expect(waiting).toBeInViewport();
  await button(mama, "Return to the call").click();
  await mama.setViewportSize({ width, height });
  await expect(people(mama).filter({ hasText: Brother })).toContainText("Ringing…");
  await button(brother, "Answer").click();
  await expect(there(mama)).toHaveCount(2);
  await expect(waiting).toHaveCount(0);
  await expect.poll(() => voices(mama)).toBe(1);
});

test("the server takes the call from a window that does not listen", async ({ browser }) => {
  const [[papa, mama, brother]] = await family(browser);
  await button(papa, "Call").click();
  for (const page of [mama, brother]) await button(page, "Answer").click();
  for (const page of [papa, mama, brother]) await expect.poll(() => voices(page)).toBe(2);
  const tab = await mama.context().newPage();
  await tab.goto("/");
  await mama.route("**/api/**", (route) => route.abort()); // it hears of nothing and stops nothing by itself
  await button(tab, "Return to the call").click();
  await expect(there(tab)).toHaveCount(3);
  await expect.poll(() => heard(mama)).toBe(0);
  for (const page of [papa, tab, brother]) await expect.poll(() => voices(page)).toBe(2);
});

test("nobody is heard who is not in the call for the server", async ({ browser }) => {
  const [[papa, mama, brother], [, Mama]] = await family(browser);
  // The browser of Papa plays nobody yet.
  await papa.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      return (window as any).plays ? play.call(this) : Promise.reject(new DOMException("not yet", "NotAllowedError"));
    };
  });
  await button(papa, "Call").click();
  for (const page of [mama, brother]) await button(page, "Answer").click();
  await expect(there(papa)).toHaveCount(3);
  const silent = () => papa.locator("audio").evaluateAll((all: HTMLAudioElement[]) => all.map(({ muted }) => muted).sort());
  await expect.poll(silent).toEqual([false, false]);
  const id = await mama.evaluate(async () => (await (await fetch("/api/home")).json()).me.id);
  await papa.route("**/api/home", async (route) => {
    const response = await route.fetch();
    const home = await response.json();
    if (home.call) home.call.people = home.call.people.filter((person: { id: string }) => person.id !== id);
    await route.fulfill({ response, json: home }).catch(() => {}); // the test can be over
  });
  await look(papa);
  await expect(people(papa).filter({ hasText: Mama })).toHaveCount(0);
  await expect.poll(silent).toEqual([false, true]);
  // Not even for a moment when the sound begins.
  expect(await papa.evaluate(() => {
    (window as any).plays = true;
    document.querySelector<HTMLButtonElement>(".unsilence")!.click();
    return [...document.querySelectorAll("audio")].map(({ muted }) => muted).sort();
  })).toEqual([false, true]);
  await expect(button(papa, "Turn on sound")).toHaveCount(0);
  expect(await silent()).toEqual([false, true]);
});

test("a screen counts only from the person whose turn it is", async ({ browser }) => {
  const [[papa, mama, brother], [Papa]] = await family(browser);
  await button(papa, "Call").click();
  for (const page of [mama, brother]) await button(page, "Answer").click();
  await openDocument(mama);
  await show(mama);
  await expect(screen(brother, "Mama")).toBeVisible();
  await brother.route("**/api/home", async (route) => {
    const response = await route.fetch();
    const home = await response.json();
    const family = home.people.find(({ members }: { members?: object }) => members);
    if (home.call) home.call.presenter = family.members.find(({ name }: { name: string }) => name === Papa).id;
    await route.fulfill({ response, json: home }).catch(() => {}); // the test can be over
  });
  await look(brother);
  await expect(screen(brother, "Mama")).toHaveCount(0);
});

test("long names leave room for the call", async ({ browser }) => {
  const [[papa, mama], names, group] = await family(browser);
  const long = Array.from({ length: 12 }, (_, i) => ({ id: `guest${i}`, name: `Alexandra Constantinopolskaya-Longname ${i}` }));
  await mama.route("**/api/home", async (route) => {
    const response = await route.fetch();
    const home = await response.json();
    const family = home.people.find(({ name }: { name: string }) => name === group);
    family.name = "";
    family.members.push(...long);
    home.call?.people.push(...long.map(({ id }) => ({ id })));
    await route.fulfill({ response, json: home }).catch(() => {}); // the test can be over
  });
  await button(papa, "Call").click();
  const seen = async (name: string) => {
    for (const [width, height] of [[320, 480], [740, 360], [1280, 720]] as const) {
      await mama.setViewportSize({ width, height });
      await expect(button(mama, name)).toBeInViewport({ ratio: 1 });
      await expect(mama.locator(".avatar").first()).toBeInViewport({ ratio: 1 });
    }
  };
  await expect(mama.getByRole("status")).toContainText(names[2]);
  await expect(mama.getByRole("status")).toContainText("Longname 11");
  await seen("Answer");
  await button(mama, "Answer").click();
  await expect(people(mama)).toHaveCount(15);
  await seen("Hang up");
});

test("a page that is loaded again comes back, and another window takes its place", async ({ browser }) => {
  const [[papa, mama, brother], [, Mama]] = await family(browser);
  await button(papa, "Call").click();
  for (const page of [mama, brother]) await button(page, "Answer").click();
  for (const page of [papa, mama, brother]) await expect(there(page)).toHaveCount(3);
  await mama.reload();
  await expect(people(papa).filter({ hasText: Mama })).toContainText("Connecting…");
  await expect.poll(() => voices(brother)).toBe(1); // the others go on
  await button(mama, "Return to the call").click();
  for (const page of [papa, mama, brother]) await expect.poll(() => voices(page)).toBe(2);

  const tab = await mama.context().newPage();
  await tab.goto("/");
  await button(tab, "Return to the call").click();
  await expect(there(tab)).toHaveCount(3);
  await expect(button(mama, "Return to the call")).toBeVisible(); // and no word about a call that broke
  await expect(there(papa)).toHaveCount(3);
  for (const page of [papa, tab, brother]) await expect.poll(() => voices(page)).toBe(2);
  expect(await heard(mama)).toBe(0);
});
