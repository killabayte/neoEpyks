import { expect, test, type Browser, type Page } from "@playwright/test";
import { button, contact, enter, everybodyLeaves, field, invite, look, messages, write } from "./people";

test.afterEach(everybodyLeaves);

/** Three people of whom none has written yet, their names, and a name for their group. */
async function three(browser: Browser): Promise<[pages: [Page, Page, Page], names: [string, string, string], family: string]> {
  const tag = Math.random().toString(36).slice(2, 8);
  const names = ["Papa", "Mama", "Brother"].map((name) => `${name} ${tag}`) as [string, string, string];
  const pages = [];
  for (const name of names) pages.push(await enter(browser, invite(), name));
  for (const page of pages) await look(page);
  return [pages as [Page, Page, Page], names, `Family ${tag}`];
}

const box = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });
/** How often a group stands in the contacts. */
const listed = (page: Page, name: string) => page.locator(".contacts").getByRole("button", { name });

async function begin(page: Page, name: string, others: string[]): Promise<void> {
  await button(page, "New group").click();
  if (name) await page.getByLabel("Group name").fill(name);
  for (const other of others) await box(page, other).check();
  await button(page, "Create group").click();
}

test("a group reads one history, and nobody else learns of it", async ({ browser }) => {
  const [[papa, mama, brother], names, family] = await three(browser);
  const outsider = await enter(browser, invite(), `Eve ${names[0]}`);
  await begin(papa, family, names.slice(1));
  await expect(papa.getByRole("heading", { name: family })).toBeVisible();
  for (const name of names) await expect(papa.locator(".peer")).toContainText(name);
  await expect(button(papa, "Call")).toHaveCount(0);

  await write(papa, "Is the table ready?");
  await write(papa, "I will call soon.");
  await expect(contact(mama, family)).toHaveAccessibleName(`${family} Unread messages: 2`);
  await contact(mama, family).click();
  await write(mama, "Everybody is here!");
  await contact(brother, family).click();
  await write(brother, "Me too.");

  // Each run of messages carries its author's name, one's own do not.
  const texts = [names[0] + "Is the table ready?", names[0] + "I will call soon.", names[1] + "Everybody is here!", names[2] + "Me too."];
  const own = ["Is the table ready?", "I will call soon.", "Everybody is here!", "Me too."];
  for (const [i, page] of [papa, mama, brother].entries()) {
    const expected = texts.map((text, j) => (j < 2 ? 0 : j - 1) === i ? own[j]! : text);
    await expect(messages(page).locator("p")).toHaveText(expected);
    await expect(page.locator(".author")).toHaveText(names.filter((_, j) => j !== i));
  }
  await brother.reload();
  await expect(messages(brother)).toHaveCount(5);
  await expect(contact(papa, family)).toHaveAccessibleName(family);

  await look(outsider);
  await expect(contact(outsider, names[0])).toHaveCount(1); // the person
  await expect(listed(outsider, family)).toHaveCount(0);
});

test("a message to a group waits in the browser and goes only there", async ({ browser }) => {
  const [[papa, mama], names, family] = await three(browser);
  await begin(papa, family, names.slice(1));
  await expect(field(papa)).toBeVisible();
  await papa.route("**/api/rooms/**", (route) => route.abort());
  await write(papa, "Happy New Year!");
  await expect(messages(papa).getByText("Not sent yet")).toBeVisible();
  // A page from before there were groups, still open in another tab, sends every "message:" that it finds to a person.
  expect(await papa.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("message:")))).toEqual([]);
  // The next page does not know the group yet when it finds the message.
  await papa.route("**/api/home", async (route) => {
    const response = await route.fetch();
    const home = await response.json();
    await route.fulfill({ response, json: { ...home, people: home.people.filter(({ members }: { members?: object }) => !members) } });
  });
  await papa.unroute("**/api/rooms/**");
  const direct: string[] = [];
  papa.on("request", (request) => void (request.url().endsWith("/api/direct") && direct.push(request.url())));
  await papa.reload();
  await contact(mama, family).click();
  await expect(messages(mama)).toHaveText(["Today", /Happy New Year!/]);
  await expect(papa.locator(".pending")).toHaveCount(0);
  expect(direct).toEqual([]);
  await expect(contact(mama, names[0])).toHaveAccessibleName(names[0]);
});

test("a group without a name is called after the others", async ({ browser }) => {
  const [[papa, mama], names] = await three(browser);
  await button(papa, "New group").click();
  const create = button(papa, "Create group");
  await expect(create).toBeDisabled();
  await box(papa, names[1]).check();
  await expect(create).toBeDisabled(); // two people have a conversation already
  await box(papa, names[2]).check();
  await create.click();
  const [, second, third] = names; // in the order in which they joined, and that can be the same second
  await expect(papa.getByRole("heading", { name: new RegExp(`^(${second}, ${third}|${third}, ${second})$`) })).toBeVisible();
  await expect(listed(mama, names[1])).toHaveCount(0); // everybody sees the others' names
  await expect(mama.locator(".contacts .contact:has(.trio)")).toContainText([names[0]]);

  // Back leads to the contacts and not to the form.
  await papa.goBack();
  await expect(papa.getByText("You’re signed in on this browser.")).toBeVisible();
});

test("a lost answer does not make a second group", async ({ browser }) => {
  const [[papa, mama, brother], names, family] = await three(browser);
  const asked: string[] = [];
  await papa.route("**/api/rooms", async (route) => {
    asked.push(route.request().postData()!);
    if (asked.length > 1) return route.continue();
    await route.fetch();
    await route.abort();
  });
  await begin(papa, `${family}\tat home`, names.slice(1));
  await expect(papa.getByRole("alert")).toBeVisible();
  // Meanwhile a message changes the order of the contacts, and of the boxes.
  const [first] = (await papa.locator(".picker .contact bdi").allTextContents()).filter((name) => names.includes(name));
  const last = first === names[1] ? brother : mama;
  await contact(last, names[0]).click();
  await write(last, "Hello");
  await expect(papa.locator(".contacts .contact").first()).toContainText("Unread messages: 1");
  await button(papa, "Create group").click();
  await expect(papa.getByRole("heading", { name: family })).toBeVisible();
  await expect(listed(mama, family)).toHaveCount(1);
  await expect(listed(papa, family)).toHaveCount(1);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toBe(asked[0]);
});

test("whoever went back is not led into the new group", async ({ browser }) => {
  const [[papa], names, family] = await three(browser);
  let answer: (() => void) | undefined;
  await button(papa, "New group").click();
  await expect(box(papa, names[1])).toBeVisible();
  await papa.route("**/api/home", async (route) => {
    if (!answer) await new Promise<void>((resolve) => (answer = resolve));
    await route.continue();
  });
  await papa.getByLabel("Group name").fill(family);
  for (const name of names.slice(1)) await box(papa, name).check();
  const created = papa.waitForResponse("**/api/rooms");
  await button(papa, "Create group").click();
  await created;
  await expect.poll(() => answer).toBeDefined();
  await papa.goBack();
  const welcome = papa.getByText("You’re signed in on this browser.");
  await expect(welcome).toBeVisible();
  answer!();
  await expect(listed(papa, family)).toHaveCount(1);
  await expect(welcome).toBeVisible();
});

test("a group has at most 15 people, and one press shows them all", async ({ browser }) => {
  const [[papa], names] = await three(browser);
  const guests = Array.from({ length: 15 }, (_, i) => ({ id: `guest-${i}`, name: `Guest ${i}`, unread: 0 }));
  await papa.route("**/api/home", async (route) => {
    const response = await route.fetch();
    const home = await response.json();
    await route.fulfill({ response, json: { ...home, people: [...home.people.filter(({ name }: { name: string }) => names.includes(name)), ...guests] } });
  });
  await button(papa, "New group").click();
  for (let i = 0; i < 14; i++) await box(papa, `Guest ${i}`).check();
  await expect(box(papa, "Guest 14")).toBeDisabled();
  await expect(box(papa, names[1])).toBeDisabled();
  await box(papa, "Guest 3").uncheck();
  await expect(box(papa, "Guest 14")).toBeEnabled();
  await papa.unroute("**/api/home");

  await papa.setViewportSize({ width: 320, height: 480 });
  await papa.reload();
  for (const name of names.slice(1)) await box(papa, name).check();
  await button(papa, "Create group").click();
  const everybody = papa.locator(".group span");
  const cut = () => everybody.evaluate((line) => line.scrollWidth > line.clientWidth);
  await expect(everybody).toContainText(names[0]);
  expect(await cut()).toBe(true);
  await everybody.click();
  expect(await cut()).toBe(false);
});
