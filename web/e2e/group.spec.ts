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

const box = (page: Page, name: string) => page.getByRole("checkbox", { name });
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
  const [[papa, mama], names, family] = await three(browser);
  let lost = 0;
  await papa.route("**/api/rooms", async (route) => {
    if (lost++ > 0) return route.continue();
    await route.fetch();
    await route.abort();
  });
  await begin(papa, family, names.slice(1));
  await expect(papa.getByRole("alert")).toBeVisible();
  await button(papa, "Create group").click();
  await expect(papa.getByRole("heading", { name: family })).toBeVisible();
  await expect(listed(mama, family)).toHaveCount(1);
  await expect(listed(papa, family)).toHaveCount(1);
  expect(lost).toBe(2);
});
