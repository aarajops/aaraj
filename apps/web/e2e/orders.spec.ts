import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  BANGLADESH_GEOGRAPHY_SCHEMA_VERSION,
  DEFAULT_LIST_PAGE_SIZE,
} from "@aaraj/contracts";
import { chooseSelectOption } from "./select";

const testDivisionId = "00000000-0000-4000-8000-000000000101";
const testDistrictId = "00000000-0000-4000-8000-000000000102";

async function mockManualOrderGeography(page: Page) {
  await page.route("**/api/v1/geography", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        schemaVersion: BANGLADESH_GEOGRAPHY_SCHEMA_VERSION,
        datasetVersion: "E2E_GEOGRAPHY_V1",
        authority: "Bangladesh National Portal",
        snapshotDate: "2026-10-08",
        locations: [
          {
            id: testDivisionId,
            level: "division",
            parentId: null,
            name: "Dhaka",
          },
          {
            id: testDistrictId,
            level: "district",
            parentId: testDivisionId,
            name: "Dhaka District",
          },
        ],
      }),
    });
  });
}

async function signInAsStaff(
  context: BrowserContext,
  baseURL: string | undefined,
) {
  await context.addCookies([
    {
      name: "aaraj-e2e-role",
      value: "staff",
      url: baseURL!,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

test("Orders uses shared pagination, order previews, and stable URL history", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  await page.goto("/admin/orders");

  await expect(
    page.getByRole("heading", { name: "Orders", level: 1 }),
  ).toBeVisible();
  const table = page.getByRole("table", { name: "Orders" });
  await expect(table).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(DEFAULT_LIST_PAGE_SIZE);
  await expect(
    table.getByRole("columnheader", { name: "Completed orders" }),
  ).toBeVisible();
  await expect(table.getByText("Uncollected", { exact: true })).toHaveCount(0);
  await expect(table.getByText("Not payable", { exact: true })).toHaveCount(0);
  await expect(table.getByText("ORD-026-00001", { exact: true })).toBeVisible();
  const firstOrderRow = table.getByRole("row", { name: /ORD-026-00001/ });
  await expect(firstOrderRow.getByRole("cell").nth(6)).toHaveText("18");
  await expect(
    table.getByRole("button", { name: "ORD-026-00001", exact: true }),
  ).toHaveAttribute("aria-haspopup", "dialog");
  await page.getByRole("link", { name: "Go to next page" }).click();
  await expect(page).toHaveURL(
    new RegExp(
      `/admin/orders\\?limit=${DEFAULT_LIST_PAGE_SIZE}&offset=${DEFAULT_LIST_PAGE_SIZE}$`,
    ),
  );
  await expect(table.locator("tbody tr")).toHaveCount(DEFAULT_LIST_PAGE_SIZE);
  await expect(table.getByText("ORD-026-00021", { exact: true })).toBeVisible();
  await expect(
    table.getByRole("button", { name: "ORD-026-00021", exact: true }),
  ).toHaveAttribute("aria-haspopup", "dialog");

  await page.getByRole("link", { name: "Go to previous page" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/admin/orders\\?limit=${DEFAULT_LIST_PAGE_SIZE}$`),
  );
  await page.goBack();
  await expect(page).toHaveURL(
    new RegExp(
      `/admin/orders\\?limit=${DEFAULT_LIST_PAGE_SIZE}&offset=${DEFAULT_LIST_PAGE_SIZE}$`,
    ),
  );
  await page.goForward();
  await expect(page).toHaveURL(
    new RegExp(`/admin/orders\\?limit=${DEFAULT_LIST_PAGE_SIZE}$`),
  );
});

test("Orders displays the latest Pathao shipment progress", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  await page.goto("/admin/orders");

  const row = page
    .getByRole("table", { name: "Orders" })
    .getByRole("row", { name: /ORD-026-00003/ });
  await expect(row.getByText("Delivered", { exact: true })).toBeVisible();
  await expect(row.getByText("Needs review", { exact: true })).toHaveCount(0);
  await expect(
    row.getByText("E2E-PATHAO-DELIVERED", { exact: true }),
  ).toHaveCount(0);
});

test("staff can open manual order creation and select an existing customer", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  await mockManualOrderGeography(page);

  await page.goto("/admin/orders");
  await page.getByRole("link", { name: "Create order" }).click();
  await expect(page).toHaveURL(/\/admin\/orders\/create$/);
  await expect(
    page.getByRole("heading", { name: "Create Order", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Delivery details" }),
  ).toBeVisible();
  const customerSearch = page.getByRole("searchbox", {
    name: "Search existing customer accounts (optional)",
  });
  await customerSearch.fill("E2E Returning Customer");
  await page.getByRole("button", { name: /E2E Returning Customer/ }).click();
  await expect(page.getByLabel("Recipient name")).toHaveValue(
    "E2E Returning Customer",
  );
  await chooseSelectOption(page, "Division", "Dhaka");
  await chooseSelectOption(page, "District", "Dhaka District");
  await page
    .getByLabel("Street address and delivery instructions")
    .fill("House 12, Road 5");
  await expect(
    page.getByRole("button", { name: "Preview current total" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Create confirmed COD Order" }),
  ).toHaveCount(0);
});

test("manual order confirms the server total before creating a COD order", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  await mockManualOrderGeography(page);

  const productId = "00000000-0000-4000-8000-000000000201";
  const variantId = "00000000-0000-4000-8000-000000000202";
  const replacementVariantId = "00000000-0000-4000-8000-000000000204";
  const createdOrderId = "00000000-0000-4000-8000-000000000203";
  const timestamp = "2026-10-08T12:00:00.000Z";
  const product = {
    id: productId,
    productType: "single",
    slug: "manual-e2e-jacket",
    name: "Manual E2E Jacket",
    description: null,
    audience: "unisex",
    category: null,
    fit: null,
    fabricComposition: null,
    careInstructions: null,
    sizeGuideId: null,
    price: { amountBdt: 3000 },
    compareAtPrice: { amountBdt: 4000 },
    isPublished: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  let previewRequest: Record<string, unknown> | null = null;
  let createRequest: Record<string, unknown> | null = null;
  let createIdempotencyKey: string | undefined;

  await page.route("**/api/v1/catalog/products/manage**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/catalog/products/manage") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          products: [{ ...product, thumbnail: null }],
          limit: 10,
          offset: 0,
          hasMore: false,
          nextOffset: null,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...product,
        editRevision: 1,
        variants: [
          {
            id: variantId,
            color: "Black",
            sizeLabel: "M",
            price: { amountBdt: 3000 },
            compareAtPrice: { amountBdt: 4000 },
            sku: "MANUAL-E2E-01",
            isActive: true,
          },
          {
            id: replacementVariantId,
            color: "Black",
            sizeLabel: "L",
            price: { amountBdt: 3000 },
            compareAtPrice: { amountBdt: 4000 },
            sku: "MANUAL-E2E-02",
            isActive: true,
          },
        ],
        sizeGuide: null,
        combo: null,
      }),
    });
  });
  await page.route("**/api/v1/orders/manage/manual/preview", async (route) => {
    previewRequest = route.request().postDataJSON() as Record<string, unknown>;
    const manualDiscountBdt = Number(previewRequest.manualDiscountBdt ?? 0);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        lines: [
          {
            variantId: replacementVariantId,
            comboGroupId: null,
            productName: "Manual E2E Jacket",
            color: "Black",
            sizeLabel: "L",
            quantity: 1,
            unitPriceBdt: 3000,
            compareAtPriceBdt: 4000,
            grossAmountBdt: 3000,
          },
        ],
        comboGroups: [],
        merchandiseGrossBdt: 3000,
        manualDiscountBdt,
        deliveryAmountBdt: 120,
        totalBdt: 3120 - manualDiscountBdt,
        fingerprint: "a".repeat(64),
      }),
    });
  });
  await page.route("**/api/v1/orders/manage/manual", async (route) => {
    createRequest = route.request().postDataJSON() as Record<string, unknown>;
    createIdempotencyKey = route.request().headers()["idempotency-key"];
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        id: createdOrderId,
        reference: "ORD-026-00009",
        totalBdt: 2920,
        codAmountDueBdt: 2920,
        status: "confirmed",
        paymentMethod: "cod",
        collectionStatus: "uncollected",
        fulfillmentStatus: "awaiting_dispatch",
        createdAt: timestamp,
        guestAccessExpiresAt: null,
        replayed: false,
      }),
    });
  });

  await page.goto("/admin/orders");
  await page.getByRole("link", { name: "Create order" }).click();
  await page.getByLabel("Recipient name").fill("Manual Guest Recipient");
  await page.getByLabel("Bangladesh mobile number").fill("01712345678");
  await chooseSelectOption(page, "Division", "Dhaka");
  await chooseSelectOption(page, "District", "Dhaka District");
  await page
    .getByLabel("Street address and delivery instructions")
    .fill("House 12, Road 5");
  await page
    .getByRole("searchbox", { name: "Search published products" })
    .fill("Manual E2E");
  await page.getByRole("button", { name: "Manual E2E Jacket" }).click();
  await chooseSelectOption(page, "Color and size", "Black · M · ৳3,000");
  await page.getByRole("button", { name: "Add item" }).click();
  await page
    .getByRole("button", { name: "Edit Manual E2E Jacket Black M" })
    .click();
  await chooseSelectOption(page, "Color and size", "Black · L · ৳3,000");
  await page.getByRole("button", { name: "Update item" }).click();
  await expect(page.getByText("Black · L · Qty 1")).toBeVisible();
  await page.getByLabel("Discount (optional)").fill("1,000");
  await expect(page.getByText("Enter a whole amount.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Preview current total" }),
  ).toBeDisabled();
  await page.getByLabel("Discount (optional)").fill("200");
  await page.getByRole("button", { name: "Preview current total" }).click();
  await expect(
    page.getByRole("heading", { name: "Current COD total" }),
  ).toBeVisible();
  await expect(page.getByText("−৳200", { exact: true })).toBeVisible();
  await expect(page.getByText("৳2,920", { exact: true })).toBeVisible();
  await page
    .getByRole("checkbox", {
      name: "The customer agreed to pay ৳2,920 by cash on delivery.",
    })
    .check();
  await page
    .getByRole("button", { name: "Create confirmed COD Order" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${createdOrderId}$`));
  expect(previewRequest).toMatchObject({
    customerId: null,
    lines: [{ variantId: replacementVariantId, quantity: 1 }],
    manualDiscountBdt: 200,
  });
  expect(createRequest).toMatchObject({
    acceptedTotalBdt: 2920,
    manualDiscountBdt: 200,
    customerAgreed: true,
    previewFingerprint: "a".repeat(64),
  });
  expect(createIdempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
});

const manualCombo = {
  productId: "00000000-0000-4000-8000-000000000301",
  jacketComponentId: "00000000-0000-4000-8000-000000000302",
  hoodieComponentId: "00000000-0000-4000-8000-000000000303",
  jacketM: "00000000-0000-4000-8000-000000000304",
  hoodieM: "00000000-0000-4000-8000-000000000305",
  hoodieL: "00000000-0000-4000-8000-000000000306",
};

async function mockManualComboProduct(
  page: Page,
  selectionMode: "mix_colors_one_size" | "mix_sizes_and_colors",
  hoodieVariants: Array<[variantId: string, sizeLabel: string]>,
) {
  const timestamp = "2026-10-08T12:00:00.000Z";
  const option = (variantId: string, color: string, sizeLabel: string) => ({
    variantId,
    color,
    sizeLabel,
    price: { amountBdt: 1000 },
    compareAtPrice: null,
    inStock: true,
    availableQuantity: 5,
  });
  const product = {
    id: manualCombo.productId,
    productType: "combo",
    slug: "manual-e2e-combo",
    name: "Manual E2E Combo",
    description: null,
    audience: "unisex",
    category: null,
    fit: null,
    fabricComposition: null,
    careInstructions: null,
    sizeGuideId: null,
    price: { amountBdt: 1800 },
    compareAtPrice: null,
    isPublished: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await page.route("**/api/v1/catalog/products/manage**", async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        url.pathname === "/api/v1/catalog/products/manage"
          ? {
              products: [{ ...product, thumbnail: null }],
              limit: 10,
              offset: 0,
              hasMore: false,
              nextOffset: null,
            }
          : {
              ...product,
              editRevision: 1,
              variants: [],
              sizeGuide: null,
              combo: {
                selectionMode,
                price: { amountBdt: 1800 },
                compareAtPrice: null,
                itemCount: 2,
                revision: 1,
                components: [
                  {
                    id: manualCombo.jacketComponentId,
                    productId: "00000000-0000-4000-8000-000000000307",
                    productName: "Jacket",
                    fixedColor: null,
                    variants: [option(manualCombo.jacketM, "Black", "M")],
                  },
                  {
                    id: manualCombo.hoodieComponentId,
                    productId: "00000000-0000-4000-8000-000000000308",
                    productName: "Hoodie",
                    fixedColor: null,
                    variants: hoodieVariants.map(([variantId, sizeLabel]) =>
                      option(variantId, "Grey", sizeLabel),
                    ),
                  },
                ],
              },
            },
      ),
    });
  });
}

async function openManualComboPicker(page: Page) {
  await page.goto("/admin/orders/create");
  await page.getByLabel("Recipient name").fill("Manual Combo Recipient");
  await page.getByLabel("Bangladesh mobile number").fill("01712345678");
  await chooseSelectOption(page, "Division", "Dhaka");
  await chooseSelectOption(page, "District", "Dhaka District");
  await page
    .getByLabel("Street address and delivery instructions")
    .fill("House 12, Road 5");
  await page
    .getByRole("searchbox", { name: "Search published products" })
    .fill("Manual E2E");
  await page.getByRole("button", { name: "Manual E2E Combo" }).click();
}

test("manual order edits a combo's items across sizes before previewing", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  await mockManualOrderGeography(page);

  const {
    productId: comboId,
    jacketComponentId,
    hoodieComponentId,
    jacketM,
    hoodieM,
    hoodieL,
  } = manualCombo;
  await mockManualComboProduct(page, "mix_sizes_and_colors", [
    [hoodieM, "M"],
    [hoodieL, "L"],
  ]);
  let previewRequest: Record<string, unknown> | null = null;

  await page.route("**/api/v1/orders/manage/manual/preview", async (route) => {
    previewRequest = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        statusCode: 422,
        message: "Preview stopped by the test.",
      }),
    });
  });

  await openManualComboPicker(page);
  await chooseSelectOption(page, "Item 1", /^Black · M/);
  await chooseSelectOption(page, "Item 2", /^Grey · M/);
  await page.getByRole("button", { name: /^Add combo/ }).click();
  await expect(page.getByText("Hoodie · Grey · M")).toBeVisible();

  await page
    .getByRole("button", { name: "Edit Manual E2E Combo combo" })
    .click();
  await expect(page.getByLabel("Item 2", { exact: true })).toHaveText(
    /Hoodie · Grey · M/,
  );
  await chooseSelectOption(page, "Item 2", /^Grey · L/);
  await page.getByRole("button", { name: /^Update combo/ }).click();
  await expect(page.getByText("Hoodie · Grey · L")).toBeVisible();
  await expect(page.getByText("Hoodie · Grey · M")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Edit Manual E2E Combo combo" }),
  ).toHaveCount(1);

  await page.getByRole("button", { name: "Preview current total" }).click();
  await expect(page.getByText("Preview stopped by the test.")).toBeVisible();
  expect(previewRequest).toMatchObject({
    combos: [
      {
        productId: comboId,
        quantity: 1,
        selections: [
          { componentId: jacketComponentId, variantId: jacketM },
          { componentId: hoodieComponentId, variantId: hoodieL },
        ],
      },
    ],
  });
});

test("manual order matches combo sizes regardless of letter case", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  await mockManualOrderGeography(page);
  const { hoodieM, hoodieL } = manualCombo;
  await mockManualComboProduct(page, "mix_colors_one_size", [
    [hoodieM, "m"],
    [hoodieL, "L"],
  ]);

  await openManualComboPicker(page);
  await chooseSelectOption(page, "Size", "M");
  await chooseSelectOption(page, "Item 1", /^Black · M/);
  await page.getByLabel("Item 2", { exact: true }).click();
  await expect(page.getByRole("option", { name: /^Grey · L/ })).toHaveCount(0);
  await page.getByRole("option", { name: /^Grey · m/ }).click();
  await page.getByRole("button", { name: /^Add combo/ }).click();
  await expect(page.getByText("Hoodie · Grey · m")).toBeVisible();
});

const sheetOrderId = "00000000-0000-4000-8000-000000000001";
const sheetGroupId = "00000000-0000-4000-8000-000000000401";
const sheetProducts = {
  ashCoffee: "00000000-0000-4000-8000-000000000410",
  coffeeAsh: "00000000-0000-4000-8000-000000000420",
  shirt: "00000000-0000-4000-8000-000000000430",
};
const shirtVariantId = "00000000-0000-4000-8000-000000000431";

function sheetCombo(
  productId: string,
  name: string,
  priceBdt: number,
  colors: [string, string],
  availableQuantity: number,
) {
  const id = (suffix: number) => `${productId.slice(0, -1)}${suffix}`;
  return {
    id: productId,
    name,
    priceBdt,
    components: ["Sweatshirt", "Jacket"].map((productName, index) => ({
      id: id(index + 1),
      productId: id(index + 3),
      productName,
      fixedColor: colors[index]!,
      variants: ["M", "L"].map((sizeLabel, sizeIndex) => ({
        variantId: id(5 + index * 2 + sizeIndex),
        color: colors[index]!,
        sizeLabel,
        price: { amountBdt: 1000 },
        compareAtPrice: null,
        inStock: availableQuantity > 0,
        availableQuantity,
      })),
    })),
  };
}

const ashCoffee = sheetCombo(
  sheetProducts.ashCoffee,
  "Combo Ash & Coffee",
  1680,
  ["Ash", "Coffee"],
  0,
);
const coffeeAsh = sheetCombo(
  sheetProducts.coffeeAsh,
  "Combo Coffee & Ash",
  1780,
  ["Coffee", "Ash"],
  3,
);

async function openOrderItemsEditor(page: Page) {
  const timestamp = "2026-10-08T12:00:00.000Z";
  const products = [
    { ...ashCoffee, productType: "combo" },
    { ...coffeeAsh, productType: "combo" },
    {
      id: sheetProducts.shirt,
      name: "Combo Extra Shirt",
      priceBdt: 500,
      productType: "single",
      components: null,
    },
  ].map(({ components, priceBdt, ...product }) => ({
    ...product,
    components,
    slug: `sheet-${product.id.slice(-3)}`,
    description: null,
    audience: "unisex",
    category: null,
    fit: null,
    fabricComposition: null,
    careInstructions: null,
    sizeGuideId: null,
    price: { amountBdt: priceBdt },
    compareAtPrice: null,
    isPublished: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  await page.route("**/api/v1/catalog/products/manage**", async (route) => {
    const url = new URL(route.request().url());
    const found = products.find(({ id }) => url.pathname.endsWith(id));
    const { components, ...product } = found ?? products[0]!;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        found
          ? {
              ...product,
              editRevision: 1,
              sizeGuide: null,
              variants: components
                ? []
                : [
                    {
                      id: shirtVariantId,
                      color: "White",
                      sizeLabel: "M",
                      price: { amountBdt: 500 },
                      compareAtPrice: null,
                      sku: "SHEET-SHIRT",
                      isActive: true,
                    },
                  ],
              combo: components && {
                selectionMode: "fixed_combo",
                price: product.price,
                compareAtPrice: null,
                itemCount: 2,
                revision: 1,
                components,
              },
            }
          : {
              products: products.map((item) => ({
                ...item,
                components: undefined,
                thumbnail: null,
              })),
              limit: 10,
              offset: 0,
              hasMore: false,
              nextOffset: null,
            },
      ),
    });
  });

  const selections = ashCoffee.components.map((component, selectionIndex) => ({
    componentId: component.id,
    selectionIndex,
    variantId: component.variants[0]!.variantId,
    productName: component.productName,
    color: component.fixedColor,
    sizeLabel: "M",
    unitPriceBdt: 1000,
    compareAtPriceBdt: null,
  }));
  const order = {
    id: sheetOrderId,
    reference: "ORD-026-00001",
    currency: "BDT",
    status: "pending",
    paymentMethod: "cod",
    collectionStatus: "uncollected",
    collectedAmountBdt: null,
    fulfillmentStatus: "not_started",
    courierHandoff: null,
    lines: selections.map((item, index) => ({
      variantId: item.variantId,
      productId: ashCoffee.components[index]!.productId,
      selectionIndex: item.selectionIndex,
      comboGroupId: sheetGroupId,
      acceptedQuantity: null,
      productName: item.productName,
      color: item.color,
      sizeLabel: item.sizeLabel,
      quantity: 1,
      unitPriceBdt: 840,
      compareAtPriceBdt: null,
      grossAmountBdt: 840,
    })),
    merchandiseGrossBdt: 1680,
    manualDiscountBdt: 100,
    delivery: {
      tariffVersion: "E2E_TARIFF",
      effectiveFrom: "2026-01-01",
      zone: "inside_dhaka",
      grossAmountBdt: 120,
    },
    totalBdt: 1700,
    codAmountDueBdt: 1700,
    comboGroups: [
      {
        id: sheetGroupId,
        productId: ashCoffee.id,
        comboRevision: 1,
        comboName: ashCoffee.name,
        selectionMode: "fixed_combo",
        quantity: 1,
        unitPriceBdt: 1680,
        grossAmountBdt: 1680,
        deliveryOutcome: "pending",
        outcomeReason: null,
        acceptedComponents: [],
        selections,
      },
    ],
    cancellationReason: null,
    cancelledAt: null,
    address: {
      recipientName: "E2E Order Customer",
      phone: "+8801712345678",
      geographyVersion: "E2E_GEOGRAPHY_V1",
      divisionId: testDivisionId,
      divisionName: "Dhaka",
      districtId: testDistrictId,
      districtName: "Dhaka District",
      upazilaId: null,
      upazilaName: null,
      doorstepDetails: "House 12, Road 5",
      street: null,
      house: null,
      postalCode: null,
      instructions: null,
    },
    createdAt: timestamp,
    guestAccessExpiresAt: null,
    availableStatusActions: ["confirmed"],
    canEditItems: true,
    canEditDiscount: true,
    updatedAt: timestamp,
  };
  let saveRequest: unknown = null;
  await page.route(`**/api/v1/orders/manage/${sheetOrderId}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(order),
    }),
  );
  await page.route(
    `**/api/v1/orders/manage/${sheetOrderId}/items`,
    async (route) => {
      saveRequest = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(order),
      });
    },
  );

  await page.goto("/admin/orders");
  await page
    .getByRole("table", { name: "Orders" })
    .getByRole("button", { name: "ORD-026-00001", exact: true })
    .click();
  await page.getByRole("button", { name: "Edit items" }).click();
  return { saveRequest: () => saveRequest, updatedAt: timestamp };
}

test("order sheet switches a fixed combo, changes quantity, and adds an item", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  const editor = await openOrderItemsEditor(page);

  await page
    .getByRole("button", { name: "Edit Combo Ash & Coffee combo" })
    .click();
  await expect(page.getByRole("button", { name: "Save items" })).toBeDisabled();
  await page.getByRole("button", { name: "Change product" }).click();
  const search = page.getByRole("searchbox", {
    name: "Search published products",
  });
  await search.fill("combo");
  await page.getByRole("button", { name: /Combo Coffee & Ash/ }).click();
  await chooseSelectOption(page, "Size", "L");
  await expect(page.getByText("Sweatshirt · Coffee · 3 left")).toBeVisible();
  await page.getByLabel("Combo quantity").fill("2");
  await page.getByRole("button", { name: "Update combo" }).click();

  await search.fill("shirt");
  await page.getByRole("button", { name: /Combo Extra Shirt/ }).click();
  await chooseSelectOption(page, "Color and size", "White · M · ৳500");
  await page.getByRole("button", { name: "Add item" }).click();
  await expect(page.getByText("৳4,080")).toBeVisible();
  await page.getByRole("button", { name: "Save items" }).click();

  await expect.poll(editor.saveRequest).toEqual({
    lines: [{ variantId: shirtVariantId, quantity: 1 }],
    combos: [
      {
        lineId: sheetGroupId,
        productId: coffeeAsh.id,
        comboRevision: 1,
        quantity: 2,
        selections: coffeeAsh.components.map((component) => ({
          componentId: component.id,
          variantId: component.variants[1]!.variantId,
        })),
      },
    ],
    expectedUpdatedAt: editor.updatedAt,
    expectedTotalBdt: 4080,
  });
  await expect(page.getByRole("button", { name: "Edit items" })).toBeVisible();
});

test("order sheet reuses stock the order holds and never saves an empty order", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  await openOrderItemsEditor(page);

  await page
    .getByRole("button", { name: "Edit Combo Ash & Coffee combo" })
    .click();
  await expect(page.getByText("Jacket · Coffee · 1 left")).toBeVisible();
  const update = page.getByRole("button", { name: "Update combo" });
  await expect(update).toBeEnabled();
  await chooseSelectOption(page, "Size", "L");
  await expect(page.getByText("Jacket · Coffee · 0 left")).toBeVisible();
  await expect(update).toBeDisabled();
  await page.getByRole("button", { name: "Cancel edit" }).click();

  await page
    .getByRole("button", { name: "Remove Combo Ash & Coffee combo" })
    .click();
  await expect(
    page.getByText("Add at least one item, or cancel the order instead."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save items" })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Sold as a complete set. · Qty 1")).toBeVisible();
});

test("Orders follows API pagination, search, empty, and error states", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  await page.goto("/admin/orders?limit=25&offset=25");

  const table = page.getByRole("table", { name: "Orders" });
  await expect(table.locator("tbody tr")).toHaveCount(25);
  await expect(table.getByText("ORD-026-00026", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Showing 26–50 orders", { exact: true }),
  ).toBeVisible();

  await expect(
    page.getByRole("combobox", { name: "Rows per page" }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Go to next page" }).click();
  await expect(page).toHaveURL(/\/admin\/orders\?limit=25&offset=50$/);
  await expect(table.locator("tbody tr")).toHaveCount(23);
  await page.getByRole("link", { name: "Go to previous page" }).click();
  await expect(page).toHaveURL(/\/admin\/orders\?limit=25&offset=25$/);

  const search = page.getByRole("searchbox", { name: "Search orders" });
  await search.fill("ORD-026-00033");
  await page.getByRole("button", { name: "Apply orders search" }).click();
  await expect(page).toHaveURL(
    /\/admin\/orders\?limit=25&search=ORD-026-00033$/,
  );
  await expect(search).toHaveValue("ORD-026-00033");
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(table.getByText("ORD-026-00033", { exact: true })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/orders\?limit=25&offset=25$/);
  await page.goForward();
  await expect(page).toHaveURL(
    /\/admin\/orders\?limit=25&search=ORD-026-00033$/,
  );
  await page.reload();
  await expect(search).toHaveValue("ORD-026-00033");
  await expect(table.locator("tbody tr")).toHaveCount(1);

  await search.fill("ORD-026-99998");
  await page.getByRole("button", { name: "Apply orders search" }).click();
  await expect(table.getByText("No matching orders.")).toBeVisible();

  await page.goto("/admin/orders?search=ORD-026-99999");
  await expect(
    page.getByRole("heading", { name: "Orders unavailable" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Order management could not be loaded." }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Try again" })).toHaveAttribute(
    "href",
    "/admin/orders?search=ORD-026-99999",
  );
});

test("Delivery issues renders its server-loaded exception page", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsStaff(context, baseURL);
  await page.goto("/admin/orders/reconciliation");

  await expect(
    page.getByRole("heading", { name: "Delivery issues", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Webhook exceptions" }),
  ).toBeVisible();
  const table = page.getByRole("table", { name: "Webhook exceptions" });
  await expect(
    table.getByRole("row", { name: /Shipment Created/ }),
  ).toBeVisible();
  await expect(
    table.getByRole("button", {
      name: "Actions for webhook exceptions row 1",
    }),
  ).toHaveCount(0);
  await expect(page.getByText("Loading Pathao issues…")).toHaveCount(0);
});
