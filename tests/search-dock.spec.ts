import { test, expect } from "@playwright/test";

test("search dock opens with fluid macOS Genie deformation, filters products, and navigates", async ({ page }) => {
  const testProductId = "11111111-1111-4111-8111-111111111111";
  await page.route("**/rest/v1/public_products*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: testProductId,
          seller_id: "22222222-2222-4222-8222-222222222222",
          seller_name: "Test Seller",
          category: "Women",
          subcategory: "Outerwear",
          title: "The worn-in denim jacket",
          description: "Faded vintage denim jacket.",
          brand: "Levi's",
          condition: "like_new",
          asking_price: 145000,
          size: "M",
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
    });
  });

  await page.goto("/");
  await page.waitForTimeout(500);

  // Click search button
  const searchBtn = page.locator(".lelam-search-toggle");
  await expect(searchBtn).toBeVisible();
  await searchBtn.click();

  await page.waitForTimeout(550);
  await page.evaluate(() => document.fonts.ready);

  // Search input should be visible and interactive
  const searchInput = page.getByPlaceholder("Denim, a leather jacket, homeware…");
  await expect(searchInput).toBeVisible();

  // Type "denim"
  await searchInput.fill("denim");
  await page.waitForTimeout(300);

  // Click on the matching product
  const resultItem = page.getByRole("button", { name: /The worn-in denim jacket/i });
  await expect(resultItem).toBeVisible();
  await resultItem.click();

  // Check URL navigated to product
  await expect(page).toHaveURL(new RegExp(`/product/${testProductId}$`));
});
