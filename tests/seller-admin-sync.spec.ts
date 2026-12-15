import { expect, test } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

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

async function createPgliteBackend(sellerId: string, sellerEmail: string, sellerName: string) {
  const pg = new PGlite();
  const dir = path.resolve(process.cwd(), "supabase/migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const sql = (f: string) => readFileSync(path.join(dir, f), "utf8");

  await pg.exec(sql("20260101000000_marketplace_schema.sql"));
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('test.role', true), ''), 'authenticated')::text $$;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1, '/') $$;
  `);
  for (const f of files) {
    if (f === "20260101000000_marketplace_schema.sql") continue;
    await pg.exec(sql(f));
  }
  await pg.exec(`
    set test.role = 'service_role';
    insert into auth.users (id, email, raw_user_meta_data)
    values ('${sellerId}', '${sellerEmail}', '{"full_name":"${sellerName}"}');
  `);
  return pg;
}

test("creating a listing on /sell/new saves via save_listing and appears on /products", async ({
  page,
}) => {
  const sellerId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const sellerEmail = "realseller@lelam.co";
  const pg = await createPgliteBackend(sellerId, sellerEmail, "Real Seller");

  await seedSupabaseToken(page, { id: sellerId, email: sellerEmail, name: "Real Seller" });

  await page.route("**/auth/v1/user", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: sellerId, email: sellerEmail, role: "authenticated" }),
    }),
  );

  await page.route("**/storage/v1/object/product-images/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ Key: `product-images/${sellerId}/test.png` }),
    }),
  );

  await page.route("**/rest/v1/rpc/save_listing", async (route) => {
    const body = route.request().postDataJSON() as { p_payload: unknown; p_images: string[] };
    await pg.exec(`set test.role = 'authenticated'; set test.uid = '${sellerId}';`);
    const res = await pg.query<{ id: string }>(
      "select public.save_listing($1::jsonb, $2::text[]) as id",
      [JSON.stringify(body.p_payload), body.p_images],
    );
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(res.rows[0].id),
    });
  });

  await page.route("**/rest/v1/public_products*", async (route) => {
    await pg.exec(`set test.role = 'authenticated'; set test.uid = '${sellerId}';`);
    const res = await pg.query("select * from public.public_products order by created_at desc");
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(res.rows),
    });
  });

  await page.route("**/rest/v1/platform_settings*", async (route) => {
    const res = await pg.query("select key, value from public.platform_settings");
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(res.rows),
    });
  });

  await page.route("**/rest/v1/profiles*", async (route) => {
    const res = await pg.query("select id, email, full_name, role, is_seller, seller_tier, is_blocked, created_at from public.profiles");
    const accept = route.request().headers()["accept"] || "";
    const rows = res.rows;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(accept.includes("vnd.pgrst.object") ? (rows[0] ?? null) : rows),
    });
  });

  await page.route("**/rest/v1/auctions*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route("**/rest/v1/orders*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route("**/rest/v1/seller_settlements*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route("**/rest/v1/product_reports*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route("**/rest/v1/offers*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route("**/rest/v1/addresses*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route("**/rest/v1/seller_profiles*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "null" }),
  );

  await page.goto("/sell/new");
  await expect(page.locator("#listing-title")).toBeVisible();

  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  await page.locator('.sell-upload input[type="file"]').setInputFiles({
    name: "linen-shirt.png",
    mimeType: "image/png",
    buffer: tinyPng,
  });

  const uniqueTitle = "Self Created Linen Shirt E2E";
  await page.locator("#listing-title").fill(uniqueTitle);
  await page.locator(".sell-block textarea").fill("Crisp handloom linen shirt, worn twice.");
  await page.locator("#listing-price").fill("1499");
  await page.locator('.seller-consent input[type="checkbox"]').check();
  await page.getByRole("button", { name: /Hang it on the rail/i }).click();

  await expect(page).toHaveURL(/\/product\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: uniqueTitle })).toBeVisible();

  // Navigate to the public listings page (/products) and verify it appears there
  await page.goto("/products");
  await expect(page.getByText(uniqueTitle)).toBeVisible();

  // Verify anon visitor (not signed in) also sees it in public_products
  await pg.exec("reset test.uid; set test.role = 'anon';");
  const anonCheck = await pg.query<{ title: string; status: string }>(
    "select title, status from public.public_products where title = $1",
    [uniqueTitle],
  );
  expect(anonCheck.rows).toEqual([{ title: uniqueTitle, status: "active" }]);
});
