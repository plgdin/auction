import { expect, test } from "@playwright/test";

const SUPABASE_REF = "siyfrqqjzmhpwkohofgn";

function seedSupabaseToken(
  page: import("@playwright/test").Page,
  user: { id: string; email: string; name: string },
) {
  return page.addInitScript(
    ({ ref, u }) => {
      window.localStorage.setItem(
        `sb-${ref}-auth-token`,
        JSON.stringify({
          access_token: "header.payload.sig",
          refresh_token: "refresh",
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          token_type: "bearer",
          user: {
            id: u.id,
            email: u.email,
            role: "authenticated",
            user_metadata: { full_name: u.name },
          },
        }),
      );
    },
    { ref: SUPABASE_REF, u: user },
  );
}

test("admin page surfaces newly added active listings on Overview and Listings tabs", async ({
  page,
}) => {
  const adminId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const newProdId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  await seedSupabaseToken(page, { id: adminId, email: "admin@lelam.co", name: "Admin" });

  await page.route("**/auth/v1/user", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: adminId, email: "admin@lelam.co", role: "authenticated" }),
    }),
  );

  await page.route("**/rest/v1/profiles*", (route) => {
    const accept = route.request().headers()["accept"] || "";
    const row = {
      id: adminId,
      email: "admin@lelam.co",
      full_name: "Admin",
      role: "admin",
      is_seller: true,
      seller_tier: "normal",
      is_blocked: false,
      created_at: new Date().toISOString(),
    };
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(accept.includes("vnd.pgrst.object") ? row : [row]),
    });
  });

  await page.route("**/rest/v1/public_products*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: newProdId,
          seller_id: adminId,
          seller_name: "Real Seller",
          category: "Women",
          subcategory: "Outerwear",
          title: "Freshly Added Trench Coat",
          description: "Newly published user listing",
          condition: "good",
          asking_price: 250000,
          quantity: 1,
          is_unique: true,
          location: "Trivandrum, Kerala",
          shipping_fee: 4900,
          status: "active",
          allow_offers: true,
          auction_consent: false,
          created_at: new Date().toISOString(),
          views: 0,
          images: ["/images/denim.jpg"],
        },
      ]),
    }),
  );

  await page.route("**/rest/v1/auctions*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );

  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Latest listings" })).toBeVisible();
  await expect(page.getByText("Freshly Added Trench Coat")).toBeVisible();

  await page.getByRole("tab", { name: /Listings/i }).click();
  await expect(page.locator(".admin-all-listings")).toContainText("Freshly Added Trench Coat");
  await expect(page.getByLabel("Filter listings by status")).toBeVisible();
});

test("profile save surfaces Supabase errors instead of faking local success", async ({ page }) => {
  const userId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  await seedSupabaseToken(page, { id: userId, email: "seller@lelam.co", name: "Seller" });

  await page.route("**/auth/v1/user", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: userId, email: "seller@lelam.co", role: "authenticated" }),
    }),
  );

  await page.route("**/rest/v1/profiles*", (route) => {
    if (route.request().method() === "PATCH") {
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ message: "Permission denied for profiles update" }),
      });
    }
    const accept = route.request().headers()["accept"] || "";
    const row = {
      id: userId,
      email: "seller@lelam.co",
      full_name: "Seller",
      role: "user",
      is_seller: true,
      seller_tier: "normal",
      is_blocked: false,
      created_at: new Date().toISOString(),
    };
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(accept.includes("vnd.pgrst.object") ? row : [row]),
    });
  });

  await page.goto("/account?tab=profile");
  await page.locator(".profile-form input").first().fill("Updated Seller Name");
  await page.getByRole("button", { name: /Save profile/i }).click();
  await expect(page.locator(".toast-host")).toContainText("Permission denied for profiles update");
});
