import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  CatalogCategoryListSchema,
  CatalogCategoryOptionsSchema,
  CatalogManagedProductDetailSchema,
  CatalogProductFilterOptionsSchema,
  DEFAULT_PUBLIC_CATALOG_PAGE_SIZE,
} from "@aaraj/contracts";
import { auth } from "../src/auth/auth.js";
import { AppModule } from "../src/app.module.js";
import { configureApp } from "../src/configure-app.js";
import { deriveCartCookieSigningSecret } from "../src/cart/cart-cookie.js";
import { getPostgresPool } from "../src/platform/database/database-client.js";
import { auditEvent } from "../src/platform/audit/audit-schema.js";
import { DatabaseService } from "../src/platform/database/database.service.js";
import { AccessService } from "../src/platform/authorization/access.service.js";
import { getRedisClient } from "../src/platform/redis/redis-client.js";
import {
  catalogCategory,
  catalogProduct,
  catalogProductMedia,
  catalogProductVariant,
} from "../src/catalog/catalog-schema.js";
import { getPublishedFilterOptionsCacheKey } from "../src/catalog/published-filter-cache.js";
import { readyCatalogImageValues } from "./catalog-test-media.js";

type Account = { id: string; email: string; cookie: string };
const origin = "http://localhost:3000";
const password = "aaraj-e2e-password-123";
const productEtag = (productId: string, revision: number) =>
  `"catalog-product:${productId}:r${revision}"`;
const categoryEtag = (categoryId: string, revision: number) =>
  `"catalog-category:${categoryId}:r${revision}"`;
const sizeGuideEtag = (guideId: string, revision: number) =>
  `"catalog-size-guide:${guideId}:r${revision}"`;

describe("catalog and security audit", () => {
  let app: NestExpressApplication;
  let database: DatabaseService;
  let owner: Account;
  let admin: Account;
  let staff: Account;
  let customer: Account;
  const productIdsToClean = new Set<string>();

  async function createAccount(name: string): Promise<Account> {
    const email = `${name}@catalog-e2e.example`;
    const response = await auth.api.signUpEmail({
      body: { name, email, password },
      headers: new Headers({ Origin: origin }),
      asResponse: true,
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: { id: string } };
    return {
      id: body.user.id,
      email,
      cookie: response.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
    };
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({
      bodyParser: false,
      logger: false,
      cookies: { secret: deriveCartCookieSigningSecret() },
    });
    configureApp(app);
    await app.init();
    database = app.get(DatabaseService);
    owner = await createAccount("owner");
    admin = await createAccount("admin");
    staff = await createAccount("staff");
    customer = await createAccount("customer");
    const access = app.get(AccessService);
    await access.bootstrapSuperadmin(owner.id, { reason: "E2E test owner" });
    await access.changeRole(owner, admin.id, "admin", "grant", {
      reason: "E2E catalog administrator",
    });
    await access.changeRole(owner, staff.id, "staff", "grant", {
      reason: "E2E catalog staff",
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  afterEach(async () => {
    if (productIdsToClean.size) {
      await database.db
        .delete(catalogProduct)
        .where(inArray(catalogProduct.id, [...productIdsToClean]));
      productIdsToClean.clear();
    }
  });

  it("replays product creation safely and rejects a reused command with changed input", async () => {
    const commandId = randomUUID();
    const input = {
      commandId,
      slug: `idempotent-product-${randomUUID()}`,
      name: "Idempotent product",
      audience: "unisex",
      reason: "Check safe product create retries",
    };
    const createRequest = () =>
      request(app.getHttpServer())
        .post("/api/v1/catalog/products")
        .set("Cookie", staff.cookie)
        .set("Origin", origin)
        .send(input)
        .expect(201);
    const [created, replay] = await Promise.all([
      createRequest(),
      createRequest(),
    ]);
    productIdsToClean.add(created.body.id as string);
    expect(replay.body.id).toBe(created.body.id);

    await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({ ...input, name: "Changed after retry" })
      .expect(409);

    const commands = await database.db
      .select({ id: catalogProduct.id })
      .from(catalogProduct)
      .where(eq(catalogProduct.createCommandId, commandId));
    expect(commands).toEqual([{ id: created.body.id }]);
  });

  it("reconciles a SKU swap in one product without changing variant identity", async () => {
    const created = await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: `sku-swap-${randomUUID()}`,
        name: "SKU swap product",
        audience: "unisex",
        variants: [
          {
            sku: `SWAP-A-${randomUUID()}`,
            color: "Black",
            sizeLabel: "M",
            price: { amountBdt: 1000 },
          },
          {
            sku: `SWAP-B-${randomUUID()}`,
            color: "Navy",
            sizeLabel: "M",
            price: { amountBdt: 1100 },
          },
        ],
      })
      .expect(201);
    productIdsToClean.add(created.body.id as string);
    const managed = await request(app.getHttpServer())
      .get(`/api/v1/catalog/products/manage/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    const before = managed.body.variants as Array<{
      id: string;
      sku: string;
      color: string;
      sizeLabel: string;
    }>;
    const updateResponse = await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(created.body.id, managed.body.editRevision))
      .send({
        variants: [
          {
            sku: before[1]!.sku,
            color: "Black",
            sizeLabel: "M",
            price: { amountBdt: 1000 },
          },
          {
            sku: before[0]!.sku,
            color: "Navy",
            sizeLabel: "M",
            price: { amountBdt: 1100 },
          },
        ],
        reason: "Swap the two product SKUs",
      });
    expect(updateResponse.status, JSON.stringify(updateResponse.body)).toBe(
      200,
    );
    const updated = updateResponse;

    expect(
      updated.body.variants.map(({ id }: { id: string }) => id).sort(),
    ).toEqual(before.map(({ id }) => id).sort());
    expect(
      updated.body.variants.map(
        ({ color, sku }: { color: string; sku: string }) => `${color}:${sku}`,
      ),
    ).toEqual([`Black:${before[1]!.sku}`, `Navy:${before[0]!.sku}`]);
  });

  it("sorts product management results by updatedAt in either direction", async () => {
    const token = randomUUID();
    const products = await Promise.all(
      ["older", "newer"].map((label) =>
        request(app.getHttpServer())
          .post("/api/v1/catalog/products")
          .set("Cookie", staff.cookie)
          .set("Origin", origin)
          .send({
            slug: `updated-sort-${label}-${token}`,
            name: `Updated sort ${label} ${token}`,
            audience: "unisex",
          })
          .expect(201),
      ),
    );
    products.forEach(({ body }) => productIdsToClean.add(body.id as string));
    const oldDate = new Date("2020-01-01T00:00:00.000Z");
    const newDate = new Date("2021-01-01T00:00:00.000Z");
    await database.db
      .update(catalogProduct)
      .set({ updatedAt: oldDate })
      .where(eq(catalogProduct.id, products[0]!.body.id));
    await database.db
      .update(catalogProduct)
      .set({ updatedAt: newDate })
      .where(eq(catalogProduct.id, products[1]!.body.id));

    const oldestFirst = await request(app.getHttpServer())
      .get(`/api/v1/catalog/products/manage?search=${token}&sort=updated-asc`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(
      oldestFirst.body.products.map(({ id }: { id: string }) => id),
    ).toEqual(products.map(({ body }) => body.id));
    const newestFirst = await request(app.getHttpServer())
      .get(`/api/v1/catalog/products/manage?search=${token}&sort=updated-desc`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(
      newestFirst.body.products.map(({ id }: { id: string }) => id),
    ).toEqual(products.map(({ body }) => body.id).reverse());
  });

  it("requires a current product ETag and rejects stale product edits", async () => {
    const created = await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "revision-checked-product",
        name: "Revision checked product",
        audience: "unisex",
        reason: "Create edit revision test product",
      })
      .expect(201);

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({ name: "No precondition", reason: "Check required ETag" })
      .expect(428);

    const initial = await request(app.getHttpServer())
      .get(`/api/v1/catalog/products/manage/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(initial.body.editRevision).toBe(1);
    expect(initial.headers.etag).toBe(productEtag(created.body.id, 1));

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(randomUUID(), 1))
      .send({ name: "Wrong resource", reason: "Check ETag resource scope" })
      .expect(412);

    const saved = await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", initial.headers.etag!)
      .send({ description: "Saved by editor one", reason: "Test revision" })
      .expect(200);
    expect(saved.headers.etag).toBe(productEtag(created.body.id, 2));

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", initial.headers.etag!)
      .send({ name: "Stale overwrite", reason: "Test stale revision" })
      .expect(412);

    const latest = await request(app.getHttpServer())
      .get(`/api/v1/catalog/products/manage/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(latest.body.name).toBe("Revision checked product");
    expect(latest.body.description).toBe("Saved by editor one");
    expect(latest.body.editRevision).toBe(2);
    await database.db
      .delete(catalogProduct)
      .where(eq(catalogProduct.id, created.body.id as string));
  });

  it("protects drafts, audits catalog changes, and exposes audit only to superadmins", async () => {
    await request(app.getHttpServer())
      .post("/api/auth/sign-in/email")
      .set("Origin", origin)
      .send({ email: customer.email, password: "incorrect-password-123" })
      .expect(401);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .expect(200)
      .expect({
        products: [],
        limit: DEFAULT_PUBLIC_CATALOG_PAGE_SIZE,
        offset: 0,
        hasMore: false,
        nextOffset: null,
        filters: {
          categories: [],
          colors: [],
          sizes: [],
          priceRange: null,
        },
      });
    expect(
      await getRedisClient().get(getPublishedFilterOptionsCacheKey()),
    ).not.toBeNull();
    await request(app.getHttpServer())
      .get("/api/v1/catalog/categories")
      .expect(200)
      .expect({ categories: [] });
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products?limit=101")
      .expect(400);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products?limit=49")
      .expect(400);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products?unexpected=value")
      .expect(400);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products?audience=all")
      .expect(400);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products?color=Black&color=White")
      .expect(200);
    await request(app.getHttpServer())
      .get(`/api/v1/catalog/products?search=${"x".repeat(161)}`)
      .expect(400);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products?search=shirt&search=tee")
      .expect(400);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products/manage")
      .expect(401);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products/manage")
      .set("Cookie", customer.cookie)
      .expect(403);

    await request(app.getHttpServer())
      .get("/api/v1/catalog/size-guides/manage")
      .expect(401);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/size-guides/manage")
      .set("Cookie", customer.cookie)
      .expect(403);

    await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/manage")
      .expect(401);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/manage")
      .set("Cookie", staff.cookie)
      .expect(403);
    const staffCategories = await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/options/manage")
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(
      CatalogCategoryListSchema.safeParse(staffCategories.body).success,
    ).toBe(true);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/options/manage")
      .set("Cookie", customer.cookie)
      .expect(403);
    await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({ name: "Forbidden", slug: "forbidden", reason: "Must be admin" })
      .expect(403);

    const parentCategory = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send({
        name: "Clothing",
        slug: "clothing",
        reason: "Create clothing category group",
      })
      .expect(201);
    expect(
      await getRedisClient().get(getPublishedFilterOptionsCacheKey()),
    ).toBeNull();
    const leafCategory = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send({
        name: "T-shirts",
        slug: "t-shirts",
        parentId: parentCategory.body.id,
        reason: "Create T-shirt leaf category",
      })
      .expect(201);
    const unusedCategory = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", admin.cookie)
      .set("Origin", origin)
      .send({
        name: "Accessories",
        slug: "accessories",
        reason: "Test administrator category access",
      })
      .expect(201);
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/categories/${unusedCategory.body.id}`)
      .set("Cookie", admin.cookie)
      .set("Origin", origin)
      .set("If-Match", categoryEtag(unusedCategory.body.id, 1))
      .send({ isActive: false, reason: "Archive unused category" })
      .expect(200);
    const activeCategories = await request(app.getHttpServer())
      .get("/api/v1/catalog/categories")
      .expect(200);
    expect(
      activeCategories.body.categories.map(
        ({ slug }: { slug: string }) => slug,
      ),
    ).not.toContain("accessories");
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/categories/${unusedCategory.body.id}`)
      .set("Cookie", admin.cookie)
      .set("Origin", origin)
      .set("If-Match", categoryEtag(unusedCategory.body.id, 2))
      .send({ isActive: true, reason: "Restore unused category" })
      .expect(200);
    const categoryId = leafCategory.body.id as string;
    expect(leafCategory.body).toMatchObject({
      name: "T-shirts",
      slug: "t-shirts",
      parentId: parentCategory.body.id,
      path: "Clothing / T-shirts",
      isLeaf: true,
      isActive: true,
    });
    const managedCategories = await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/manage")
      .set("Cookie", admin.cookie)
      .expect(200);
    expect(managedCategories.body.categories).toHaveLength(3);

    const parentWithInactiveChild = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", admin.cookie)
      .set("Origin", origin)
      .send({
        name: "Archived hierarchy",
        slug: "archived-hierarchy",
        reason: "Check leaf options with an inactive child",
      })
      .expect(201);
    const inactiveChild = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", admin.cookie)
      .set("Origin", origin)
      .send({
        name: "Archived child",
        slug: "archived-child",
        parentId: parentWithInactiveChild.body.id,
        reason: "Create child for leaf consistency check",
      })
      .expect(201);
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/categories/${inactiveChild.body.id}`)
      .set("Cookie", admin.cookie)
      .set("Origin", origin)
      .set("If-Match", categoryEtag(inactiveChild.body.id, 1))
      .send({ isActive: false, reason: "Archive the child category" })
      .expect(200);
    const inactiveChildOptions = await request(app.getHttpServer())
      .get("/api/v1/catalog/categories")
      .expect(200);
    expect(
      inactiveChildOptions.body.categories.find(
        ({ slug }: { slug: string }) => slug === "archived-hierarchy",
      ),
    ).toMatchObject({ isLeaf: false });
    expect(
      inactiveChildOptions.body.categories.map(
        ({ slug }: { slug: string }) => slug,
      ),
    ).not.toContain("archived-child");
    await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "inactive-child-parent-product",
        name: "Inactive child parent product",
        audience: "unisex",
        categoryId: parentWithInactiveChild.body.id,
        reason: "Parent with an inactive child remains non-leaf",
      })
      .expect(400);
    await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "invalid-parent-category-product",
        name: "Invalid category product",
        audience: "unisex",
        categoryId: parentCategory.body.id,
        reason: "Parent categories cannot be product categories",
      })
      .expect(400);
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/categories/${parentCategory.body.id}`)
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .set("If-Match", categoryEtag(parentCategory.body.id, 1))
      .send({
        parentId: leafCategory.body.id,
        reason: "Reject category cycle",
      })
      .expect(400);

    const guide = await request(app.getHttpServer())
      .post("/api/v1/catalog/size-guides")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        name: "Aaraj classic T-shirt",
        categoryId: parentCategory.body.id,
        fit: "Regular",
        measurementBasis: "garment",
        rows: [
          {
            sizeLabel: "M",
            measurements: [
              { key: "chest_width", value: "20.0" },
              { key: "body_length", value: "28.0" },
            ],
          },
          {
            sizeLabel: "L",
            measurements: [
              { key: "chest_width", value: "21.0" },
              { key: "body_length", value: "29.0" },
            ],
          },
        ],
        reason: "Create reusable T-shirt size guide",
      })
      .expect(201);
    const guideId = guide.body.id as string;
    expect(guide.body.category.id).toBe(parentCategory.body.id);
    expect(guide.body.rows[0].measurements).toContainEqual({
      key: "chest_width",
      valueIn: "20.0",
    });
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/categories/${parentCategory.body.id}`)
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .set("If-Match", categoryEtag(parentCategory.body.id, 1))
      .send({ isActive: false, reason: "Reject category still in use" })
      .expect(409);
    await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send({
        name: "Long sleeve T-shirts",
        slug: "long-sleeve-t-shirts",
        parentId: parentCategory.body.id,
        reason: "Add a child beneath a shared size guide",
      })
      .expect(201);
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/categories/${unusedCategory.body.id}`)
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .set("If-Match", categoryEtag(unusedCategory.body.id, 3))
      .send({
        parentId: parentCategory.body.id,
        reason: "Move a category beneath a shared size guide",
      })
      .expect(200);
    expect(guide.body.rows[0].measurements).toEqual(
      expect.arrayContaining([
        { key: "chest_width", valueIn: "20.0" },
        { key: "body_length", valueIn: "28.0" },
      ]),
    );
    await request(app.getHttpServer())
      .get("/api/v1/catalog/size-guides/manage?limit=10")
      .set("Cookie", staff.cookie)
      .expect("Cache-Control", "no-store")
      .expect(200);

    await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", customer.cookie)
      .set("Origin", origin)
      .send({
        slug: "customer-tee",
        name: "Customer tee",
        audience: "unisex",
        categoryId,
        reason: "Catalog draft",
      })
      .expect(403);

    await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "missing-size-tee",
        name: "Missing size tee",
        audience: "unisex",
        categoryId,
        fit: "Regular",
        sizeGuideId: guideId,
        isPublished: true,
        reason: "Reject unavailable size",
        variants: [
          {
            sku: "TEE-MISSING-S",
            color: "Black",
            sizeLabel: "S",
            price: { amountBdt: 1999 },
          },
        ],
      })
      .expect(400);

    await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "fractional-price-tee",
        name: "Fractional price tee",
        audience: "unisex",
        categoryId,
        fit: "Regular",
        sizeGuideId: guideId,
        reason: "Reject fractional BDT price",
        variants: [
          {
            sku: "TEE-FRACTIONAL-M",
            color: "Black",
            sizeLabel: "M",
            price: { amountBdt: 1999.5 },
          },
        ],
      })
      .expect(400);

    await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "invalid-compare-at-tee",
        name: "Invalid compare at tee",
        audience: "unisex",
        categoryId,
        fit: "Regular",
        sizeGuideId: guideId,
        reason: "Reject reference price below selling price",
        variants: [
          {
            sku: "TEE-COMPARE-INVALID-M",
            color: "Black",
            sizeLabel: "M",
            price: { amountBdt: 1999 },
            compareAtPrice: { amountBdt: 1999 },
          },
        ],
      })
      .expect(400);

    const created = await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "aaraj-draft-tee",
        name: "Aaraj Draft Tee",
        description: "Local apparel test product",
        audience: "unisex",
        categoryId,
        fit: "Regular",
        sizeGuideId: guideId,
        variants: [
          { sku: "AA-TEE-BLK-M", color: "Black", sizeLabel: "M", price: null },
        ],
        reason: "Initial catalog entry",
      })
      .expect(201);
    const createdRequestId = created.headers["x-request-id"] as
      string | undefined;
    expect(createdRequestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(created.body).toMatchObject({
      slug: "aaraj-draft-tee",
      name: "Aaraj Draft Tee",
      isPublished: false,
    });

    const managedProduct = await request(app.getHttpServer())
      .get(`/api/v1/catalog/products/manage/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(
      CatalogManagedProductDetailSchema.safeParse(managedProduct.body).success,
    ).toBe(true);
    expect(managedProduct.body.sizeGuide).not.toHaveProperty("editRevision");

    await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .expect(200)
      .expect({
        products: [],
        limit: DEFAULT_PUBLIC_CATALOG_PAGE_SIZE,
        offset: 0,
        hasMore: false,
        nextOffset: null,
        filters: {
          categories: [],
          colors: [],
          sizes: [],
          priceRange: null,
        },
      });
    await request(app.getHttpServer())
      .get("/api/v1/catalog/products/aaraj-draft-tee")
      .expect(404);
    const managed = await request(app.getHttpServer())
      .get("/api/v1/catalog/products/manage")
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(managed.body.products).toHaveLength(1);
    expect(managed.body.products[0].id).toBe(created.body.id);
    const managedDetail = await request(app.getHttpServer())
      .get(`/api/v1/catalog/products/manage/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(managedDetail.body.variants).toHaveLength(1);
    expect(managedDetail.body.variants[0].price).toBeNull();
    expect(managedDetail.body.sizeGuide.id).toBe(guideId);

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(created.body.id, 1))
      .send({ isPublished: true, reason: "Reject a missing variant price" })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(created.body.id, 1))
      .send({
        variants: [
          {
            sku: "TEE-M-1",
            color: "Black",
            sizeLabel: "M",
            price: null,
          },
          {
            sku: "TEE-M-2",
            color: " black ",
            sizeLabel: "m",
            price: null,
          },
        ],
        reason: "Reject duplicate color size",
      })
      .expect(400);

    await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "duplicate-sku-tee",
        name: "Duplicate SKU Tee",
        audience: "men",
        categoryId,
        variants: [
          {
            sku: "aa-tee-blk-m",
            color: "White",
            sizeLabel: "M",
            price: null,
          },
        ],
        reason: "Reject reused SKU",
      })
      .expect(409);

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(created.body.id, 1))
      .send({ isPublished: true, reason: "Approved for storefront" })
      .expect(400);

    const publishInput = {
      variants: [
        {
          sku: "AA-TEE-BLK-M",
          color: "Black",
          sizeLabel: "M",
          price: { amountBdt: 1999 },
          compareAtPrice: { amountBdt: 2499 },
        },
      ],
      isPublished: true,
      reason: "Set price and publish product",
    };
    const missingImage = await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(created.body.id, 1))
      .send(publishInput)
      .expect(400);
    expect(missingImage.body.message).toContain(
      "Add at least one ready product image before publishing.",
    );

    await database.db
      .insert(catalogProductMedia)
      .values(
        readyCatalogImageValues(
          created.body.id as string,
          staff.id,
          "Front view of Aaraj Draft Tee",
        ),
      );

    const published = await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(created.body.id, 1))
      .send(publishInput)
      .expect(200);
    expect(published.headers.etag).toBe(productEtag(created.body.id, 2));
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${created.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(created.body.id, 2))
      .send({
        name: "Aaraj City Tee",
        fabricComposition: "100% cotton",
        careInstructions: "ঠান্ডা পানিতে হাতে ধুতে হবে",
        reason: "Corrected product details",
      })
      .expect(200);

    const publicProduct = await request(app.getHttpServer())
      .get("/api/v1/catalog/products/aaraj-draft-tee")
      .expect(200);
    expect(publicProduct.body.name).toBe("Aaraj City Tee");
    expect(publicProduct.body.variants).toHaveLength(1);
    expect(publicProduct.body.price).toEqual({ amountBdt: 1999 });
    expect(publicProduct.body.variants[0].price).toEqual({ amountBdt: 1999 });
    expect(publicProduct.body.variants[0].compareAtPrice).toEqual({
      amountBdt: 2499,
    });
    expect(publicProduct.body.variants[0]).toMatchObject({
      sku: "AA-TEE-BLK-M",
    });
    expect(publicProduct.body.compareAtPrice).toEqual({ amountBdt: 2499 });
    expect(publicProduct.body.sizeGuide.rows).toHaveLength(2);
    expect(publicProduct.body.fabricComposition).toBe("100% cotton");

    const cityShirt = await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "aaraj-city-shirt",
        name: "Aaraj City Shirt",
        description: "A lightweight city shirt in woven cotton.",
        audience: "men",
        categoryId,
        fit: "Regular",
        sizeGuideId: guideId,
        variants: [
          {
            sku: "AA-TEE-WHT-L",
            color: "White",
            sizeLabel: "L",
            price: { amountBdt: 2499 },
          },
        ],
        reason: "Second item for pagination coverage",
      })
      .expect(201);
    await database.db
      .insert(catalogProductMedia)
      .values(readyCatalogImageValues(cityShirt.body.id as string, staff.id));
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${cityShirt.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(cityShirt.body.id, 1))
      .send({ isPublished: true, reason: "Publish city shirt fixture" })
      .expect(200);

    const variantFilterProbe = await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: "variant-filter-probe",
        name: "Variant Filter Probe",
        description: "Variant filter integration test product.",
        audience: "unisex",
        categoryId,
        fit: "Regular",
        sizeGuideId: guideId,
        variants: [
          {
            sku: "AA-PROBE-BLK-M",
            color: "Black",
            sizeLabel: "M",
            price: { amountBdt: 1999 },
          },
          {
            sku: "AA-PROBE-blk-L",
            color: "black",
            sizeLabel: "L",
            price: { amountBdt: 2399 },
          },
          {
            sku: "AA-PROBE-WHT-L",
            color: "White",
            sizeLabel: "L",
            price: { amountBdt: 2199 },
          },
          {
            sku: "AA-PROBE-RED-M",
            color: "Red",
            sizeLabel: "M",
            price: { amountBdt: 2299 },
          },
        ],
        reason: "Test filters against individual variants",
      })
      .expect(201);
    await database.db
      .insert(catalogProductMedia)
      .values(
        readyCatalogImageValues(variantFilterProbe.body.id as string, staff.id),
      );
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${variantFilterProbe.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(variantFilterProbe.body.id, 1))
      .send({ isPublished: true, reason: "Publish variant filter fixture" })
      .expect(200);

    const literalPercentSearch = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .query({ search: "%" })
      .expect(200);
    expect(
      literalPercentSearch.body.products.map(
        (product: { slug: string }) => product.slug,
      ),
    ).toEqual(["aaraj-draft-tee"]);

    const unicodeSearch = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .query({ search: "হাতে ধুতে" })
      .expect(200);
    expect(
      unicodeSearch.body.products.map(
        (product: { slug: string }) => product.slug,
      ),
    ).toEqual(["aaraj-draft-tee"]);

    const escapedUnderscoreSearch = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .query({ search: "Aaraj_" })
      .expect(200);
    expect(escapedUnderscoreSearch.body.products).toEqual([]);

    const searchPage = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .query({ search: "aaraj city", limit: 1, offset: 0 })
      .expect(200);
    expect(searchPage.body.products).toHaveLength(1);
    expect(searchPage.body.hasMore).toBe(true);
    const nextSearchPage = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .query({ search: "aaraj city", limit: 1, offset: 1 })
      .expect(200);
    expect(nextSearchPage.body.products).toHaveLength(1);
    expect(nextSearchPage.body.products[0].id).not.toBe(
      searchPage.body.products[0].id,
    );

    const combinedSearchAndFilter = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .query({ search: "aaraj city", audience: "men" })
      .expect(200);
    expect(
      combinedSearchAndFilter.body.products.map(
        (product: { slug: string }) => product.slug,
      ),
    ).toEqual(["aaraj-city-shirt"]);

    const descriptionSearch = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .query({ search: "LOCAL APPAREL" })
      .expect(200);
    expect(
      descriptionSearch.body.products.map(
        (product: { slug: string }) => product.slug,
      ),
    ).toContain("aaraj-draft-tee");

    const fitSearch = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .query({ search: "regular" })
      .expect(200);
    expect(
      fitSearch.body.products.map((product: { slug: string }) => product.slug),
    ).toContain("aaraj-draft-tee");

    const maximumLengthSearch = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .query({ search: "x".repeat(160) })
      .expect(200);
    expect(maximumLengthSearch.body.products).toEqual([]);

    const unisexTshirts = await request(app.getHttpServer())
      .get("/api/v1/catalog/products?audience=unisex&category=t-shirts")
      .expect(200);
    expect(
      unisexTshirts.body.products.map(
        (product: { slug: string }) => product.slug,
      ),
    ).toEqual(
      expect.arrayContaining(["aaraj-draft-tee", "variant-filter-probe"]),
    );

    const matchingVariant = await request(app.getHttpServer())
      .get("/api/v1/catalog/products?color=black&color=red&size=m")
      .expect(200);
    expect(
      matchingVariant.body.products.map(
        (product: { slug: string }) => product.slug,
      ),
    ).toEqual(
      expect.arrayContaining(["aaraj-draft-tee", "variant-filter-probe"]),
    );

    const matchingLargeVariant = await request(app.getHttpServer())
      .get("/api/v1/catalog/products?color=black&size=l")
      .expect(200);
    expect(
      matchingLargeVariant.body.products.map(
        (product: { slug: string }) => product.slug,
      ),
    ).toContain("variant-filter-probe");

    const matchingPriceVariants = await request(app.getHttpServer())
      .get(
        "/api/v1/catalog/products?category=t-shirts&minPriceBdt=2200&maxPriceBdt=2400",
      )
      .expect(200);
    expect(
      matchingPriceVariants.body.products.map(
        (product: { slug: string }) => product.slug,
      ),
    ).toEqual(["variant-filter-probe"]);
    expect(matchingPriceVariants.body.products[0]).toMatchObject({
      price: { amountBdt: 1999 },
      matchedVariantPrice: { amountBdt: 2299 },
    });

    const ascendingPrices = await request(app.getHttpServer())
      .get("/api/v1/catalog/products?category=t-shirts&sort=price-ascending")
      .expect(200);
    const ascendingPriceValues = ascendingPrices.body.products.map(
      (product: { price: { amountBdt: number } }) => product.price.amountBdt,
    );
    expect(ascendingPriceValues).toEqual(
      [...ascendingPriceValues].sort((left, right) => left - right),
    );

    const descendingPrices = await request(app.getHttpServer())
      .get("/api/v1/catalog/products?category=t-shirts&sort=price-descending")
      .expect(200);
    const descendingPriceValues = descendingPrices.body.products.map(
      (product: { price: { amountBdt: number } }) => product.price.amountBdt,
    );
    expect(descendingPriceValues).toEqual(
      [...descendingPriceValues].sort((left, right) => right - left),
    );

    await request(app.getHttpServer())
      .get("/api/v1/catalog/products?minPriceBdt=2400&maxPriceBdt=2200")
      .expect(400);

    for (const query of ["color=white&size=m"]) {
      const noMatchingVariant = await request(app.getHttpServer())
        .get(`/api/v1/catalog/products?${query}`)
        .expect(200);
      expect(noMatchingVariant.body.products).toEqual([]);
    }

    const filterOptions = await request(app.getHttpServer())
      .get("/api/v1/catalog/products")
      .expect(200);
    expect(filterOptions.body.filters).toMatchObject({
      categories: expect.arrayContaining([
        expect.objectContaining({ slug: "clothing", path: "Clothing" }),
        expect.objectContaining({
          slug: "t-shirts",
          path: "Clothing / T-shirts",
        }),
      ]),
      sizes: ["L", "M"],
    });
    expect(
      filterOptions.body.filters.colors.map((color: string) =>
        color.toLowerCase(),
      ),
    ).toEqual(["black", "red", "white"]);
    expect(filterOptions.body.filters.priceRange).toEqual({
      minPriceBdt: 1999,
      maxPriceBdt: 2499,
    });
    const listedProbe = filterOptions.body.products.find(
      (product: { slug: string }) => product.slug === "variant-filter-probe",
    );
    expect(listedProbe.priceVaries).toBe(true);
    const singlePriceProduct = filterOptions.body.products.find(
      (product: { slug: string }) => product.slug === "aaraj-draft-tee",
    );
    expect(singlePriceProduct.priceVaries).toBe(false);
    const probeDetail = await request(app.getHttpServer())
      .get("/api/v1/catalog/products/variant-filter-probe")
      .expect(200);
    expect(probeDetail.body.price).toEqual(listedProbe.price);
    expect(
      probeDetail.body.variants.map(
        ({ color, sizeLabel }: { color: string; sizeLabel: string }) =>
          `${color.toLowerCase()}:${sizeLabel}`,
      ),
    ).toEqual(["black:M", "black:L", "red:M", "white:L"]);
    const parentCategoryProducts = await request(app.getHttpServer())
      .get("/api/v1/catalog/products?category=clothing")
      .expect(200);
    expect(parentCategoryProducts.body.products.length).toBeGreaterThan(0);

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${variantFilterProbe.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(variantFilterProbe.body.id, 2))
      .send({
        variants: [
          {
            sku: "AA-PROBE-BLK-M",
            color: "Black",
            sizeLabel: "M",
            price: { amountBdt: 1999 },
          },
        ],
        reason: "Remove unavailable test variants",
      })
      .expect(200);
    const activeOnlyFilters = await request(app.getHttpServer())
      .get("/api/v1/catalog/products?color=red")
      .expect(200);
    expect(activeOnlyFilters.body.products).toEqual([]);
    expect(activeOnlyFilters.body.filters.colors).not.toContain("Red");

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/size-guides/${guideId}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", sizeGuideEtag(guideId, 1))
      .send({
        name: "Aaraj incomplete chart",
        categoryId,
        fit: "Regular",
        measurementBasis: "garment",
        rows: [
          {
            sizeLabel: "M",
            measurements: [
              { key: "chest_width", value: "20" },
              { key: "body_length", value: "28" },
            ],
          },
        ],
        reason: "Try removing active size",
      })
      .expect(400);

    const firstProductPage = await request(app.getHttpServer())
      .get("/api/v1/catalog/products?limit=1")
      .expect(200);
    expect(firstProductPage.body.products).toHaveLength(1);
    expect(firstProductPage.body.hasMore).toBe(true);
    expect(firstProductPage.body.nextOffset).toBe(1);
    const secondProductPage = await request(app.getHttpServer())
      .get(
        `/api/v1/catalog/products?limit=1&offset=${firstProductPage.body.nextOffset}`,
      )
      .expect(200);
    expect(secondProductPage.body.products).toHaveLength(1);
    expect(secondProductPage.body.hasMore).toBe(true);
    expect(secondProductPage.body.nextOffset).toBe(2);
    expect(secondProductPage.body.products[0].id).not.toBe(
      firstProductPage.body.products[0].id,
    );
    const thirdProductPage = await request(app.getHttpServer())
      .get(
        `/api/v1/catalog/products?limit=1&offset=${secondProductPage.body.nextOffset}`,
      )
      .expect(200);
    expect(thirdProductPage.body.products).toHaveLength(1);
    expect(thirdProductPage.body.hasMore).toBe(false);
    expect(thirdProductPage.body.nextOffset).toBeNull();
    expect(thirdProductPage.body.products[0].id).not.toBe(
      secondProductPage.body.products[0].id,
    );

    const publicList = await request(app.getHttpServer())
      .get("/api/v1/catalog/products?limit=10")
      .expect(200);
    expect(
      publicList.body.products.map((product: { slug: string }) => product.slug),
    ).toHaveLength(3);

    await request(app.getHttpServer()).get("/api/v1/audit/events").expect(401);
    await request(app.getHttpServer())
      .get("/api/v1/audit/events")
      .set("Cookie", customer.cookie)
      .expect(403);

    const page = await request(app.getHttpServer())
      .get(
        "/api/v1/audit/events?eventType=catalog.product_updated&actorId=" +
          staff.id +
          "&limit=1",
      )
      .set("Cookie", owner.cookie)
      .expect(200);
    const categoryAuditPage = await request(app.getHttpServer())
      .get(
        `/api/v1/audit/events?eventType=catalog.category_created&actorId=${owner.id}&limit=10`,
      )
      .set("Cookie", owner.cookie)
      .expect(200);
    expect(categoryAuditPage.body.events).toHaveLength(3);
    expect(
      categoryAuditPage.body.events.map(
        (event: { subjectType: string }) => event.subjectType,
      ),
    ).toEqual(["catalog_category", "catalog_category", "catalog_category"]);
    expect(page.body.events).toHaveLength(1);
    expect(page.body.nextCursor).toEqual(expect.any(String));
    expect(() =>
      JSON.parse(
        Buffer.from(page.body.nextCursor, "base64url").toString("utf8"),
      ),
    ).toThrow();
    const finalCursorCharacter = page.body.nextCursor.slice(-1);
    const tamperedCursor =
      page.body.nextCursor.slice(0, -1) +
      (finalCursorCharacter === "A" ? "B" : "A");
    await request(app.getHttpServer())
      .get(
        `/api/v1/audit/events?eventType=catalog.product_updated&actorId=${staff.id}&limit=1&cursor=${encodeURIComponent(tamperedCursor)}`,
      )
      .set("Cookie", owner.cookie)
      .expect(400);
    await request(app.getHttpServer())
      .get(
        `/api/v1/audit/events?eventType=catalog.product_created&actorId=${staff.id}&limit=1&cursor=${encodeURIComponent(page.body.nextCursor)}`,
      )
      .set("Cookie", owner.cookie)
      .expect(400);
    let updateCursor: string | null = page.body.nextCursor;
    let remainingUpdateCount = 0;
    while (updateCursor) {
      const updatePage = await request(app.getHttpServer())
        .get(
          `/api/v1/audit/events?eventType=catalog.product_updated&actorId=${staff.id}&limit=1&cursor=${encodeURIComponent(updateCursor)}`,
        )
        .set("Cookie", owner.cookie)
        .expect(200);
      expect(updatePage.body.events).toHaveLength(1);
      remainingUpdateCount += updatePage.body.events.length;
      updateCursor = updatePage.body.nextCursor;
    }
    expect(remainingUpdateCount).toBeGreaterThan(0);

    await getPostgresPool().query(
      `INSERT INTO audit.event
        (actor_type, event_type, subject_type, subject_id, occurred_at)
       VALUES
        ('service', 'audit.cursor_probe', 'test', 'microsecond-later', $1::timestamptz),
        ('service', 'audit.cursor_probe', 'test', 'microsecond-earlier', $2::timestamptz)`,
      ["2020-01-01T00:00:00.123456Z", "2020-01-01T00:00:00.123455Z"],
    );
    const expectedCursorIds = (
      await getPostgresPool().query<{ id: string }>(
        "SELECT id FROM audit.event WHERE event_type = $1 ORDER BY occurred_at DESC, id DESC",
        ["audit.cursor_probe"],
      )
    ).rows.map((row) => row.id);
    const firstCursorPage = await request(app.getHttpServer())
      .get("/api/v1/audit/events?eventType=audit.cursor_probe&limit=1")
      .set("Cookie", owner.cookie)
      .expect(200);
    const secondCursorPage = await request(app.getHttpServer())
      .get(
        `/api/v1/audit/events?eventType=audit.cursor_probe&limit=1&cursor=${encodeURIComponent(firstCursorPage.body.nextCursor)}`,
      )
      .set("Cookie", owner.cookie)
      .expect(200);
    expect([
      ...firstCursorPage.body.events.map((event: { id: string }) => event.id),
      ...secondCursorPage.body.events.map((event: { id: string }) => event.id),
    ]).toEqual(expectedCursorIds);
    expect(secondCursorPage.body.nextCursor).toBeNull();

    const auditViews = await database.db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.eventType, "audit.events_viewed"),
          eq(auditEvent.actorId, owner.id),
        ),
      );
    expect(auditViews.length).toBeGreaterThanOrEqual(4);
    expect(
      auditViews.some((event) =>
        Object.entries({
          eventType: "audit.cursor_probe",
          limit: 1,
          returned: 1,
        }).every(([key, value]) => event.metadata[key] === value),
      ),
    ).toBe(true);

    const authEvents = await database.db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.eventType, "auth.email_sign_up"),
          eq(auditEvent.actorId, staff.id),
        ),
      );
    expect(authEvents).toHaveLength(1);
    expect(authEvents[0]?.metadata).toEqual({ outcome: "success" });
    const failedSignIns = await database.db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.eventType, "auth.email_sign_in"));
    expect(failedSignIns).toHaveLength(1);
    expect(failedSignIns[0]?.actorType).toBe("anonymous");
    expect(failedSignIns[0]?.metadata).toEqual({ outcome: "failure" });
    const denialEvents = await database.db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.eventType, "authorization.denied"),
          eq(auditEvent.actorId, customer.id),
        ),
      );
    expect(denialEvents.length).toBeGreaterThanOrEqual(2);
    expect(denialEvents.every((event) => !("email" in event.metadata))).toBe(
      true,
    );

    const productEvents = await database.db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.subjectId, created.body.id))
      .orderBy(asc(auditEvent.occurredAt), asc(auditEvent.id));
    expect(productEvents.map((event) => event.eventType)).toEqual([
      "catalog.product_created",
      "catalog.product_updated",
      "catalog.product_updated",
    ]);
    expect(productEvents[0]?.reason).toBe("Initial catalog entry");
    expect(productEvents[0]?.requestId).toBe(createdRequestId);
    const priceUpdateEvent = productEvents.find(
      (event) => event.reason === "Set price and publish product",
    );
    expect(priceUpdateEvent?.metadata).toMatchObject({
      variantPriceChanges: [
        {
          previousAmountBdt: null,
          nextAmountBdt: 1999,
        },
      ],
    });

    await expect(
      getPostgresPool().query(
        "UPDATE audit.event SET reason = $1 WHERE id = $2",
        ["tampered", productEvents[0]!.id],
      ),
    ).rejects.toThrow("audit.event is append-only");
    await expect(
      getPostgresPool().query("DELETE FROM audit.event WHERE id = $1", [
        productEvents[0]!.id,
      ]),
    ).rejects.toThrow("audit.event is append-only");
    await expect(
      getPostgresPool().query("TRUNCATE audit.event"),
    ).rejects.toThrow("audit.event is append-only");

    const [legacyProduct] = await database.db
      .insert(catalogProduct)
      .values({
        slug: "legacy-unpublished-item",
        name: "Legacy item",
        isPublished: true,
      })
      .returning();
    if (!legacyProduct) throw new Error("Legacy product insert failed.");
    await database.db.insert(catalogProductVariant).values({
      productId: legacyProduct.id,
      sku: "LEGACY-UNPRICED-M",
      color: "Black",
      sizeLabel: "M",
      priceBdt: null,
    });
    await request(app.getHttpServer())
      .get(`/api/v1/catalog/products/${legacyProduct.slug}`)
      .expect(404);
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/products/${legacyProduct.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", productEtag(legacyProduct.id, 1))
      .send({ isPublished: false, reason: "Unpublish legacy catalog row" })
      .expect(200);
  });

  it("requires saved media before initial publish and rejects stale category and size-guide edits", async () => {
    const suffix = randomUUID().slice(0, 8);
    const category = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send({
        name: `Revision category ${suffix}`,
        slug: `revision-category-${suffix}`,
        reason: "Create revision conflict fixture",
      })
      .expect(201);
    expect(category.body.editRevision).toBe(1);
    expect(category.headers.etag).toBe(categoryEtag(category.body.id, 1));

    const categoryUpdate = {
      name: `Updated category ${suffix}`,
      slug: `updated-category-${suffix}`,
      parentId: null,
      isActive: true,
      reason: "Update category with its current revision",
    };
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/categories/${category.body.id}`)
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send(categoryUpdate)
      .expect(428);

    const savedCategory = await request(app.getHttpServer())
      .patch(`/api/v1/catalog/categories/${category.body.id}`)
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .set("If-Match", categoryEtag(category.body.id, 1))
      .send(categoryUpdate)
      .expect(200);
    expect(savedCategory.body.editRevision).toBe(2);
    expect(savedCategory.headers.etag).toBe(categoryEtag(category.body.id, 2));

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/categories/${category.body.id}`)
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .set("If-Match", categoryEtag(category.body.id, 1))
      .send({
        name: `Stale category ${suffix}`,
        slug: `stale-category-${suffix}`,
        parentId: null,
        isActive: true,
        reason: "Reject a stale category form",
      })
      .expect(412);

    const managedCategories = await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/manage")
      .set("Cookie", owner.cookie)
      .expect(200);
    expect(
      managedCategories.body.categories.find(
        ({ id }: { id: string }) => id === category.body.id,
      ),
    ).toMatchObject({
      name: categoryUpdate.name,
      slug: categoryUpdate.slug,
      editRevision: 2,
    });

    const initialGuideInput = {
      name: `Revision guide ${suffix}`,
      categoryId: category.body.id as string,
      fit: "Regular",
      measurementBasis: "garment" as const,
      rows: [
        {
          sizeLabel: "S",
          measurements: [
            { key: "chest_width" as const, value: "20" },
            { key: "body_length" as const, value: "28" },
          ],
        },
      ],
      reason: "Create revision conflict fixture",
    };
    const createdGuide = await request(app.getHttpServer())
      .post("/api/v1/catalog/size-guides")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send(initialGuideInput)
      .expect(201);
    expect(createdGuide.body.editRevision).toBe(1);
    expect(createdGuide.headers.etag).toBe(
      sizeGuideEtag(createdGuide.body.id, 1),
    );

    const guideUpdate = {
      ...initialGuideInput,
      name: `Updated guide ${suffix}`,
      rows: [
        {
          sizeLabel: "S",
          measurements: [
            { key: "chest_width" as const, value: "20.5" },
            { key: "body_length" as const, value: "28" },
          ],
        },
      ],
      reason: "Update size guide with its current revision",
    };
    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/size-guides/${createdGuide.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send(guideUpdate)
      .expect(428);

    const savedGuide = await request(app.getHttpServer())
      .patch(`/api/v1/catalog/size-guides/${createdGuide.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", sizeGuideEtag(createdGuide.body.id, 1))
      .send(guideUpdate)
      .expect(200);
    expect(savedGuide.body.editRevision).toBe(2);
    expect(savedGuide.headers.etag).toBe(
      sizeGuideEtag(createdGuide.body.id, 2),
    );

    await request(app.getHttpServer())
      .patch(`/api/v1/catalog/size-guides/${createdGuide.body.id}`)
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .set("If-Match", sizeGuideEtag(createdGuide.body.id, 1))
      .send({
        ...initialGuideInput,
        reason: "Reject a stale size-guide form",
      })
      .expect(412);

    const currentGuide = await request(app.getHttpServer())
      .get(`/api/v1/catalog/size-guides/manage/${createdGuide.body.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(currentGuide.body).toMatchObject({
      name: guideUpdate.name,
      editRevision: 2,
      rows: [
        {
          sizeLabel: "S",
          measurements: expect.arrayContaining([
            { key: "chest_width", valueIn: "20.5" },
            { key: "body_length", valueIn: "28.0" },
          ]),
        },
      ],
    });
    expect(currentGuide.headers.etag).toBe(
      sizeGuideEtag(createdGuide.body.id, 2),
    );

    const productSlug = `draft-first-${suffix}`;
    const rejectedPublish = await request(app.getHttpServer())
      .post("/api/v1/catalog/products")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        slug: productSlug,
        name: `Draft first product ${suffix}`,
        description: "A product that must be saved before adding its image.",
        audience: "unisex",
        categoryId: category.body.id,
        fit: "Regular",
        sizeGuideId: createdGuide.body.id,
        variants: [
          {
            sku: `DRAFT-FIRST-${suffix}`,
            color: "Black",
            sizeLabel: "S",
            price: { amountBdt: 1999 },
          },
        ],
        isPublished: true,
        reason: "Ensure first publish requires a saved product image",
      })
      .expect(400);
    expect(rejectedPublish.body.message).toContain(
      "Save the product as a draft, add at least one ready image, then publish it.",
    );
    const persistedProduct = await database.db
      .select({ id: catalogProduct.id })
      .from(catalogProduct)
      .where(eq(catalogProduct.slug, productSlug));
    expect(persistedProduct).toEqual([]);
  });

  it("serializes concurrent category moves so they cannot create a cycle", async () => {
    const suffix = randomUUID().slice(0, 8);
    const first = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send({
        name: `Concurrent category A ${suffix}`,
        slug: `concurrent-category-a-${suffix}`,
        reason: "Create concurrent category move fixture",
      })
      .expect(201);
    const second = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send({
        name: `Concurrent category B ${suffix}`,
        slug: `concurrent-category-b-${suffix}`,
        reason: "Create concurrent category move fixture",
      })
      .expect(201);

    const categoryIds = [first.body.id as string, second.body.id as string];
    try {
      const [moveFirstUnderSecond, moveSecondUnderFirst] = await Promise.all([
        request(app.getHttpServer())
          .patch(`/api/v1/catalog/categories/${first.body.id}`)
          .set("Cookie", owner.cookie)
          .set("Origin", origin)
          .set("If-Match", categoryEtag(first.body.id, 1))
          .send({
            parentId: second.body.id,
            reason: "Move first category concurrently",
          }),
        request(app.getHttpServer())
          .patch(`/api/v1/catalog/categories/${second.body.id}`)
          .set("Cookie", owner.cookie)
          .set("Origin", origin)
          .set("If-Match", categoryEtag(second.body.id, 1))
          .send({
            parentId: first.body.id,
            reason: "Move second category concurrently",
          }),
      ]);

      expect(
        [moveFirstUnderSecond.status, moveSecondUnderFirst.status].sort(
          (left, right) => left - right,
        ),
      ).toEqual([200, 400]);
      const managed = await request(app.getHttpServer())
        .get("/api/v1/catalog/categories/manage")
        .set("Cookie", owner.cookie)
        .expect(200);
      const savedFirst = managed.body.categories.find(
        ({ id }: { id: string }) => id === first.body.id,
      );
      const savedSecond = managed.body.categories.find(
        ({ id }: { id: string }) => id === second.body.id,
      );
      expect(
        [savedFirst.parentId, savedSecond.parentId].filter(Boolean),
      ).toHaveLength(1);
      expect(
        savedFirst.parentId === second.body.id ||
          savedSecond.parentId === first.body.id,
      ).toBe(true);
    } finally {
      await database.db
        .update(catalogCategory)
        .set({ parentId: null })
        .where(inArray(catalogCategory.id, categoryIds));
      await database.db
        .delete(catalogCategory)
        .where(inArray(catalogCategory.id, categoryIds));
    }
  });

  it("enforces the category limit atomically and keeps legacy overflow readable", async () => {
    const existingRows = await database.db
      .select({ id: catalogCategory.id })
      .from(catalogCategory);
    expect(existingRows.length).toBeLessThan(497);

    await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send({
        name: "Below limit category",
        slug: "category-below-limit-control",
        reason: "Verify category creation below limit",
      })
      .expect(201);

    const rowsBeforeFilling = await database.db
      .select({ id: catalogCategory.id })
      .from(catalogCategory);
    const fillerCount = 499 - rowsBeforeFilling.length;
    expect(fillerCount).toBeGreaterThan(1);
    const fillers = await database.db
      .insert(catalogCategory)
      .values(
        Array.from({ length: fillerCount }, (_, index) => ({
          name: `Category limit fixture ${index}`,
          slug: `category-limit-fixture-${String(index).padStart(3, "0")}`,
          parentId: null,
          isActive: index !== 0,
        })),
      )
      .returning({
        id: catalogCategory.id,
        slug: catalogCategory.slug,
        isActive: catalogCategory.isActive,
      });
    const inactiveFiller = fillers.find(({ isActive }) => !isActive);
    const removableFiller = fillers.find(({ isActive }) => isActive);
    if (!inactiveFiller || !removableFiller) {
      throw new Error("Category limit fixtures were not inserted.");
    }
    const at499 = await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/manage")
      .set("Cookie", admin.cookie)
      .expect(200);
    expect(at499.body.categories).toHaveLength(499);
    expect(
      at499.body.categories.some(
        ({ slug, isActive }: { slug: string; isActive: boolean }) =>
          slug === inactiveFiller.slug && !isActive,
      ),
    ).toBe(true);

    const parentRows = await database.db
      .select({ id: catalogCategory.id })
      .from(catalogCategory)
      .where(eq(catalogCategory.slug, "clothing"))
      .limit(1);
    const parent = parentRows[0];
    if (!parent) throw new Error("Expected category hierarchy fixture.");

    const atBoundary = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send({
        name: "Category limit boundary child",
        slug: "category-limit-boundary-child",
        parentId: parent.id,
        reason: "Verify category limit boundary",
      })
      .expect(201);
    expect(atBoundary.body).toMatchObject({
      parentId: parent.id,
      path: "Clothing / Category limit boundary child",
      isLeaf: true,
    });

    const limitError = await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", owner.cookie)
      .set("Origin", origin)
      .send({
        name: "Over limit category",
        slug: "over-limit-category",
        reason: "Verify category cap rejection",
      })
      .expect(400);
    expect(limitError.body).toMatchObject({
      statusCode: 400,
      message: "The catalog category limit is 500.",
    });

    await request(app.getHttpServer())
      .post("/api/v1/catalog/categories")
      .set("Cookie", staff.cookie)
      .set("Origin", origin)
      .send({
        name: "Unauthorized category",
        slug: "unauthorized-category-at-limit",
        reason: "Authorization precedes limit checks",
      })
      .expect(403);

    await database.db
      .delete(catalogCategory)
      .where(eq(catalogCategory.id, removableFiller.id));
    const countBeforeConcurrent = await database.db
      .select({ id: catalogCategory.id })
      .from(catalogCategory);
    expect(countBeforeConcurrent).toHaveLength(499);

    const concurrentResults = await Promise.all(
      ["first", "second"].map((suffix) =>
        request(app.getHttpServer())
          .post("/api/v1/catalog/categories")
          .set("Cookie", owner.cookie)
          .set("Origin", origin)
          .send({
            name: `Concurrent category ${suffix}`,
            slug: `concurrent-category-${suffix}`,
            reason: "Verify concurrent category limit",
          }),
      ),
    );
    expect(
      concurrentResults.map(({ status }) => status).sort((a, b) => a - b),
    ).toEqual([201, 400]);
    const concurrentRejection = concurrentResults.find(
      ({ status }) => status === 400,
    );
    expect(concurrentRejection?.body).toMatchObject({
      statusCode: 400,
      message: "The catalog category limit is 500.",
    });
    const countAfterConcurrent = await database.db
      .select({ id: catalogCategory.id })
      .from(catalogCategory);
    expect(countAfterConcurrent).toHaveLength(500);

    const activeRows = await database.db
      .select({ id: catalogCategory.id })
      .from(catalogCategory)
      .where(eq(catalogCategory.isActive, true));
    const legacyFixtureCount = Math.max(1, 501 - activeRows.length);
    await database.db.insert(catalogCategory).values(
      Array.from({ length: legacyFixtureCount }, (_, index) => ({
        name:
          index === 0
            ? "Legacy overflow category"
            : `Legacy overflow fixture ${index}`,
        slug:
          index === 0
            ? "legacy-overflow-category"
            : `legacy-overflow-fixture-${index}`,
        parentId: null,
        isActive: true,
      })),
    );

    const managed = await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/manage")
      .set("Cookie", admin.cookie)
      .expect(200);
    expect(managed.body.categories.length).toBeGreaterThan(500);
    expect(CatalogCategoryListSchema.safeParse(managed.body).success).toBe(
      true,
    );
    expect(
      managed.body.categories.some(
        ({ slug }: { slug: string }) => slug === "legacy-overflow-category",
      ),
    ).toBe(true);
    expect(
      managed.body.categories.some(
        ({ slug, isActive }: { slug: string; isActive: boolean }) =>
          slug === inactiveFiller.slug && !isActive,
      ),
    ).toBe(true);

    const publicCategories = await request(app.getHttpServer())
      .get("/api/v1/catalog/categories")
      .expect(200);
    expect(publicCategories.body.categories.length).toBeGreaterThan(500);
    expect(
      CatalogCategoryOptionsSchema.safeParse(publicCategories.body).success,
    ).toBe(true);
    expect(
      CatalogProductFilterOptionsSchema.safeParse({
        categories: publicCategories.body.categories.map(
          (category: Record<string, unknown>) => ({
            ...category,
            publishedProductCount: 0,
          }),
        ),
        colors: [],
        sizes: [],
      }).success,
    ).toBe(true);

    await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/manage")
      .expect(401);
    await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/options/manage")
      .expect(401);
    const staffManaged = await request(app.getHttpServer())
      .get("/api/v1/catalog/categories/options/manage")
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(staffManaged.body.categories.length).toBeGreaterThan(500);
    expect(
      staffManaged.body.categories.some(
        ({ slug, isActive }: { slug: string; isActive: boolean }) =>
          slug === inactiveFiller.slug && !isActive,
      ),
    ).toBe(true);
  }, 30_000);
});
