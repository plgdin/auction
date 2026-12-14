import { expect, test } from "@playwright/test";

test("stale u-admin sessionUserId in localStorage cannot open Admin panel", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".site-shell")).toBeVisible();

  // Simulate a leftover local demo admin session from before the auth fix.
  await page.evaluate(() => {
    const raw = window.localStorage.getItem("lelam-marketplace-v1");
    const parsed = raw ? JSON.parse(raw) : {};
    parsed.sessionUserId = "u-admin";
    window.localStorage.setItem("lelam-marketplace-v1", JSON.stringify(parsed));
  });

  // Abort Supabase REST calls so we specifically prove loadDatabase() writes null back on boot.
  await page.route("**/rest/v1/**", (route) => route.abort());

  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Admin only." })).toBeVisible();
  await expect(page.getByText("The running list.")).toHaveCount(0);

  const stored = await page.evaluate(() => {
    const raw = window.localStorage.getItem("lelam-marketplace-v1");
    return raw ? JSON.parse(raw) : null;
  });
  expect(stored?.sessionUserId ?? null).toBeNull();
});
