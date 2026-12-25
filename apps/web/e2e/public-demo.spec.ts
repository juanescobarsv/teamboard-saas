import { demoSignIn, expect, test } from "./fixtures";

const BOARD = "/boards/seed-board-acme-q4-launch";

/** What an anonymous visitor of the public demo can reach with a phone, and what they cannot break. */
test.describe("public demo at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("AI tools and the palette are reachable by touch; the summary is cited and labelled", async ({
    page,
  }) => {
    await demoSignIn(page, "avery", "acme");
    await page.goto(BOARD);
    await page.getByRole("button", { name: /^Commands/ }).tap();
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await page.getByRole("button", { name: "Close dialog" }).tap();

    const tools = page.getByRole("navigation", { name: "AI tools" });
    await tools.getByRole("button", { name: "Create with AI" }).tap();
    await expect(page.getByRole("dialog", { name: "Create task with AI" })).toBeVisible();
    await page.getByRole("button", { name: "Close dialog" }).tap();

    await tools.getByRole("link", { name: "Weekly summary" }).tap();
    await page.getByRole("button", { name: "Generate summary" }).tap();
    await expect(
      page.getByText(/Recorded model answer for the seeded week ending 2026-11-29/),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: /^T\d+$/ }).first()).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("the seeded owner sees members but no way to change or delete anything", async ({
    page,
  }) => {
    await demoSignIn(page, "avery", "acme");
    await page.goto("/members");
    await expect(page.getByTestId("demo-locked")).toBeVisible();
    await expect(page.getByText("Casey Nguyen")).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: /^(Remove|Delete organization|Leave organization|Send invite)/,
      }),
    ).toHaveCount(0);
  });
});

test("security headers, robots, sitemap; dev pages are not served", async ({ request }) => {
  const res = await request.get("/sign-in");
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(res.headers()["x-powered-by"]).toBeUndefined();
  expect(await (await request.get("/robots.txt")).text()).toContain("Sitemap:");
  expect(await (await request.get("/sitemap.xml")).text()).toContain("/sign-in</loc>");
  expect((await request.get("/dev/ui")).status()).toBe(404);
  expect((await request.get("/dev/shell")).status()).toBe(404);
});
