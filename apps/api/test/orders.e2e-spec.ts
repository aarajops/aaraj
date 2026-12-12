import { randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Pool } from "pg";
import request from "supertest";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { afterEach, beforeEach, vi } from "vitest";
import {
  API_V1_BASE_PATH,
  type BangladeshGeography,
  type CreateOrderInput,
  type Order,
  type OrderAddress,
} from "@aaraj/contracts";
import { auth } from "../src/auth/auth.js";
import { AppModule } from "../src/app.module.js";
import { CartService } from "../src/cart/cart.service.js";
import { guestCartRevisionReceipt } from "../src/cart/cart-schema.js";
import { configureApp } from "../src/configure-app.js";
import { deriveCartCookieSigningSecret } from "../src/cart/cart-cookie.js";
import {
  catalogCategory,
  catalogProduct,
  catalogProductMedia,
  catalogProductVariant,
} from "../src/catalog/catalog-schema.js";
import { bangladeshBusinessDate } from "../src/delivery/delivery.service.js";
import {
  deliveryTariff,
  deliveryTariffDistrict,
} from "../src/delivery/delivery-schema.js";
import { AccessService } from "../src/platform/authorization/access.service.js";
import { AuditService } from "../src/platform/audit/audit.service.js";
import { getPostgresPool } from "../src/platform/database/database-client.js";
import { DatabaseService } from "../src/platform/database/database.service.js";
import {
  inventoryReservationCommand,
  inventoryStockBalance,
  inventoryStockReservation,
} from "../src/inventory/inventory-schema.js";
import { auditEvent } from "../src/platform/audit/audit-schema.js";
import {
  customerOrder,
  customerOrderLine,
  checkoutDraft,
  orderIdempotency,
  orderComboGroup,
  orderPathaoBookingClaim,
  orderReferenceCounter,
} from "../src/orders/orders-schema.js";
import { DashboardService } from "../src/dashboard/dashboard.service.js";
import { OrdersService } from "../src/orders/orders.service.js";
import {
  pathaoApiToken,
  pathaoBooking,
  pathaoWebhookInbox,
  pathaoWebhookResolution,
} from "../src/delivery/pathao/pathao-schema.js";
import { PathaoService } from "../src/delivery/pathao/pathao.service.js";
import { PathaoTokenService } from "../src/delivery/pathao/pathao-token.service.js";
import { getRedisClient } from "../src/platform/redis/redis-client.js";
import { QuoteService } from "../src/quote/quote.service.js";
import { quoteSnapshot } from "../src/quote/quote-schema.js";
import {
  decryptOrderAddressSnapshot,
  encryptOrderAddressSnapshot,
  orderAddressSearchTokens,
} from "../src/orders/order-address-crypto.js";
import { readyCatalogImageValues } from "./catalog-test-media.js";

const origin = "http://localhost:3000";
const password = "aaraj-orders-e2e-password-123";
const cartCookieName = "aaraj_guest_cart";
const execFileAsync = promisify(execFile);

type Account = { id: string; cookie: string };
type GuestCart = { cookie: string; revision: number };
type Destination = {
  geographyVersion: string;
  divisionId: string;
  districtId: string;
  upazilaId?: string;
};

describe("COD Orders and checkout", () => {
  let app: NestExpressApplication;
  let database: DatabaseService;
  let staff: Account;
  let secondStaff: Account;
  let customer: Account;
  let geography: BangladeshGeography;
  let dhaka: BangladeshGeography["locations"][number];
  let dhakaDivision: BangladeshGeography["locations"][number];
  const pathaoEnvironmentKeys = [
    "PATHAO_CLIENT_ID",
    "PATHAO_CLIENT_SECRET",
    "PATHAO_USERNAME",
    "PATHAO_PASSWORD",
    "PATHAO_WEBHOOK_SECRET",
  ];
  const previousPathaoEnvironment = new Map<string, string | undefined>();
  const orderPiiEnvironmentKeys = [
    "ORDER_PII_ENCRYPTION_KEY",
    "ORDER_PII_KEYRING",
  ];
  const previousOrderPiiEnvironment = new Map(
    orderPiiEnvironmentKeys.map((key) => [key, process.env[key]]),
  );
  const retainedOrderPiiKeys = new Map<string, string>();

  async function account(name: string): Promise<Account> {
    const response = await auth.api.signUpEmail({
      body: {
        name,
        email: `${name}-${randomUUID()}@orders-e2e.example`,
        password,
      },
      headers: new Headers({ Origin: origin }),
      asResponse: true,
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: { id: string } };
    return {
      id: body.user.id,
      cookie: response.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
    };
  }

  async function createVariant(stock = 0, price = 250): Promise<string> {
    const [product] = await database.db
      .insert(catalogProduct)
      .values({
        slug: `order-${randomUUID()}`,
        name: `Order E2E product ${randomUUID().slice(0, 8)}`,
        description: "Storefront order integration test product.",
        audience: "unisex",
        isPublished: true,
      })
      .returning();
    if (!product) throw new Error("Could not create an Order test product.");
    await database.db
      .insert(catalogProductMedia)
      .values(readyCatalogImageValues(product.id, "orders-e2e"));
    const [variant] = await database.db
      .insert(catalogProductVariant)
      .values({
        productId: product.id,
        sku: `ORDER-${randomUUID()}`,
        color: "Blue",
        sizeLabel: "M",
        priceBdt: price,
        compareAtPriceBdt: price + 1000,
      })
      .returning({ id: catalogProductVariant.id });
    if (!variant) throw new Error("Could not create an Order test variant.");
    if (stock > 0) {
      await database.db.insert(inventoryStockBalance).values({
        variantId: variant.id,
        quantityOnHand: stock,
        quantityReserved: 0,
      });
    }
    return variant.id;
  }

  async function createComboFixture(
    stock = 4,
    itemCount = 3,
    selectionMode:
      | "fixed_combo"
      | "mix_colors_one_size"
      | "mix_sizes_and_colors" = "mix_colors_one_size",
  ) {
    const variantIds = await Promise.all(
      [500, 600, 700].map((price) => createVariant(stock, price)),
    );
    const variants = await database.db
      .select({
        id: catalogProductVariant.id,
        productId: catalogProductVariant.productId,
        priceBdt: catalogProductVariant.priceBdt,
      })
      .from(catalogProductVariant)
      .where(inArray(catalogProductVariant.id, variantIds));
    const redVariants = await database.db
      .insert(catalogProductVariant)
      .values(
        variants.map(({ productId }) => ({
          productId,
          sku: `COMBO-RED-${randomUUID()}`,
          color: "Red",
          sizeLabel: "M",
          priceBdt: 550,
          compareAtPriceBdt: 1550,
        })),
      )
      .returning({
        id: catalogProductVariant.id,
        productId: catalogProductVariant.productId,
      });
    const differentSizeVariants = await database.db
      .insert(catalogProductVariant)
      .values(
        variants.map(({ productId }) => ({
          productId,
          sku: `COMBO-L-${randomUUID()}`,
          color: "Black",
          sizeLabel: "L",
          priceBdt: 650,
          compareAtPriceBdt: 1650,
        })),
      )
      .returning({
        id: catalogProductVariant.id,
        productId: catalogProductVariant.productId,
      });
    if (stock > 0) {
      await database.db.insert(inventoryStockBalance).values(
        [...redVariants, ...differentSizeVariants].map(({ id }) => ({
          variantId: id,
          quantityOnHand: stock,
          quantityReserved: 0,
        })),
      );
    }
    const [product] = await database.db
      .insert(catalogProduct)
      .values({
        productType: "combo",
        slug: `combo-${randomUUID()}`,
        name: "Three piece E2E combo",
        description: "Combo checkout integration fixture.",
        isPublished: true,
      })
      .returning();
    if (!product) throw new Error("Could not create a combo E2E product.");
    await database.db
      .insert(catalogProductMedia)
      .values(readyCatalogImageValues(product.id, "orders-combo-e2e"));
    const productDetail = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/catalog/products/manage/${product.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(productDetail.body.combo).toBeNull();
    const productEtag = productDetail.headers.etag;
    if (!productEtag) throw new Error("Combo product did not return an ETag.");
    const configuration = await request(app.getHttpServer())
      .put(`${API_V1_BASE_PATH}/catalog/combos/manage/${product.id}`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("If-Match", productEtag)
      .send({
        selectionMode,
        itemCount,
        price: { amountBdt: 1200 },
        components: variants.map(({ productId }) => ({
          productId,
          fixedColor: selectionMode === "fixed_combo" ? "Blue" : null,
        })),
      })
      .expect(200);
    expect(configuration.body).toMatchObject({
      selectionMode,
      itemCount,
      price: { amountBdt: 1200 },
      revision: 1,
      productRevision: 2,
    });
    expect(configuration.body.components).toHaveLength(3);
    await request(app.getHttpServer())
      .put(`${API_V1_BASE_PATH}/catalog/combos/manage/${product.id}`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("If-Match", productEtag)
      .send({
        selectionMode,
        itemCount,
        price: { amountBdt: 1300 },
        components: variants.map(({ productId }) => ({
          productId,
          fixedColor: null,
        })),
      })
      .expect(412);
    const candidates = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/catalog/combos/manage/candidates`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(candidates.body.map(({ id }: { id: string }) => id)).toEqual(
      expect.arrayContaining(variants.map(({ productId }) => productId)),
    );
    for (const { productId } of variants) {
      const candidate = candidates.body.find(
        ({ id }: { id: string }) => id === productId,
      );
      expect(candidate.thumbnail.card.src).toMatch(
        new RegExp(
          `^${API_V1_BASE_PATH}/catalog/media/[^/]+/card/[a-f0-9]+\\.webp$`,
        ),
      );
    }
    const components = configuration.body.components as Array<{
      id: string;
      productId: string;
    }>;
    return {
      productId: product.id,
      priceBdt: 1200,
      itemCount,
      components,
      componentProductIds: components.map(({ productId }) => productId),
      componentSelections: comboSelectionsFor(components, variants),
      redSelections: comboSelectionsFor(components, redVariants),
      differentSizeSelections: comboSelectionsFor(
        components,
        differentSizeVariants,
      ),
      variants,
      redVariants,
      differentSizeVariants,
      variantIds,
    };
  }

  function comboSelectionsFor(
    components: readonly { id: string; productId: string }[],
    selectedVariants: readonly { id: string; productId: string }[],
  ) {
    return components.map((component) => ({
      componentId: component.id,
      variantId: selectedVariants.find(
        ({ productId }) => productId === component.productId,
      )!.id,
    }));
  }

  async function configureComboMode(
    productId: string,
    selectionMode:
      "fixed_combo" | "mix_colors_one_size" | "mix_sizes_and_colors",
    componentProductIds: readonly string[],
    itemCount = componentProductIds.length,
  ) {
    const current = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/catalog/combos/manage/${productId}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    const etag = current.headers.etag;
    if (!etag) throw new Error("Combo configuration did not return an ETag.");
    return request(app.getHttpServer())
      .put(`${API_V1_BASE_PATH}/catalog/combos/manage/${productId}`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("If-Match", etag)
      .send({
        selectionMode,
        itemCount,
        price: { amountBdt: 1200 },
        components: componentProductIds.map((productId) => ({
          productId,
          fixedColor: selectionMode === "fixed_combo" ? "Blue" : null,
        })),
      })
      .expect(200);
  }

  async function newGuestCart(
    variantIds: readonly string[],
    quantity = 1,
  ): Promise<GuestCart> {
    let cart: GuestCart = { cookie: "", revision: 0 };
    for (const variantId of variantIds) {
      const response = await request(app.getHttpServer())
        .put(`${API_V1_BASE_PATH}/cart/lines/${variantId}`)
        .set("Origin", origin)
        .set("Cookie", cart.cookie)
        .send({ revision: cart.revision, quantity })
        .expect(200);
      const setCookie = setCookieHeaders(response.headers).find((value) =>
        value.startsWith(`${cartCookieName}=`),
      );
      if (setCookie) cart.cookie = setCookie.split(";")[0]!;
      if (!cart.cookie) throw new Error("Guest cart cookie was not issued.");
      cart.revision = response.body.revision as number;
    }
    return cart;
  }

  async function addCustomerLines(variantIds: readonly string[], quantity = 1) {
    let revision = 0;
    for (const variantId of variantIds) {
      const response = await request(app.getHttpServer())
        .put(`${API_V1_BASE_PATH}/cart/lines/${variantId}`)
        .set("Origin", origin)
        .set("Cookie", customer.cookie)
        .send({ revision, quantity })
        .expect(200);
      revision = response.body.revision as number;
    }
  }

  async function createQuote(
    cookie: string,
    destination: Destination = destinationRef(),
  ) {
    const cart = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/quotes`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .send(destination)
      .expect(201);
    return cart.body as { id: string; totalBdt: number; cartRevision: number };
  }

  async function prepareGuestCheckout(
    cookie: string,
    idempotencyKey: string,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/checkout-access`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .set("Idempotency-Key", idempotencyKey)
      .expect(204);
    const attemptCookie = setCookieHeaders(response.headers).find((value) =>
      value.startsWith(`aaraj_order_attempt_${idempotencyKey}=`),
    );
    if (!attemptCookie) {
      throw new Error("Guest checkout access cookie was not issued.");
    }
    return `${cookie}; ${attemptCookie.split(";")[0]}`;
  }

  function destinationRef(): Destination {
    return {
      geographyVersion: geography.datasetVersion,
      divisionId: dhakaDivision.id,
      districtId: dhaka.id,
    };
  }

  function checkoutBody(
    quoteId: string,
    extra: Partial<CreateOrderInput["address"]> = {},
  ): CreateOrderInput {
    return {
      quoteId,
      address: {
        recipientName: "E2E Recipient",
        phone: "01712345678",
        ...destinationRef(),
        doorstepDetails: "House 12, Road 5, near the park",
        ...extra,
      },
    };
  }

  function placeOrder(
    cookie: string,
    input: CreateOrderInput,
    key = randomUUID(),
  ) {
    return request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .set("Idempotency-Key", key)
      .send(input);
  }

  function dispatchOrder(
    orderId: string,
    cookie: string,
    commandId = randomUUID(),
    input: {
      deliveryProvider?: "manual" | "pathao";
      deliveryOperator: string;
      handoffReference?: string;
    } = {
      deliveryProvider: "manual",
      deliveryOperator: "AARAJ Dispatch Desk",
      handoffReference: "HANDOFF-TEST-01",
    },
  ) {
    return request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${orderId}/dispatch`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .set("Idempotency-Key", commandId)
      .send(input);
  }

  async function confirmOrder(orderId: string) {
    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${orderId}/status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        status: "confirmed",
        reason: "Customer confirmed delivery details",
      })
      .expect(200);
  }

  async function stockFor(variantId: string) {
    const [stock] = await database.db
      .select()
      .from(inventoryStockBalance)
      .where(eq(inventoryStockBalance.variantId, variantId));
    return stock ?? { quantityOnHand: 0, quantityReserved: 0 };
  }

  async function orderById(id: string) {
    const [row] = await database.db
      .select()
      .from(customerOrder)
      .where(eq(customerOrder.id, id));
    return row;
  }

  async function createGuestOrder(
    stock = 2,
    addressExtra: Partial<CreateOrderInput["address"]> = {},
  ) {
    const variantId = await createVariant(stock);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const response = await placeOrder(
      checkoutCookie,
      checkoutBody(quote.id, addressExtra),
      key,
    ).expect(201);
    const orderCookie = setCookieHeaders(response.headers).find((value) =>
      value.startsWith(`aaraj_order_${response.body.id}=`),
    );
    if (!orderCookie) throw new Error("Guest Order cookie was not issued.");
    const stored = await orderById(response.body.id);
    if (!stored) throw new Error("Guest Order fixture was not saved.");
    return {
      id: response.body.id as string,
      cookie: orderCookie.split(";")[0]!,
      variantId,
      reservationId: stored.reservationId,
    };
  }

  function mockPathaoApi(
    options: {
      orderReference?: string;
      consignmentId?: string;
      createOrderFails?: boolean;
      createOrderStarted?: () => void;
      waitBeforeCreateOrderResponse?: Promise<void>;
      rejectRefresh?: boolean;
      rejectPassword?: boolean;
      rejectPasswordAfterFirst?: boolean;
    } = {},
  ) {
    const requests: Array<{
      url: string;
      method: string;
      body: Record<string, unknown> | null;
    }> = [];
    const state = {
      infoStatus: "pending",
      infoUnavailable: false,
      tokenGrants: [] as string[],
    };
    const consignmentPrefix =
      options.consignmentId ??
      `PATHAO-TEST-${randomUUID().slice(0, 8).toUpperCase()}`;
    let tokenNumber = 0;
    let createdOrderNumber = 0;
    const nextConsignmentId = () => {
      createdOrderNumber += 1;
      if (options.consignmentId && createdOrderNumber === 1) {
        return options.consignmentId;
      }
      return `${consignmentPrefix}-${String(createdOrderNumber).padStart(4, "0")}`;
    };
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const requestUrl =
          input instanceof Request ? input.url : input.toString();
        const url = new URL(requestUrl);
        const method = init?.method ?? "GET";
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null;
        requests.push({ url: url.toString(), method, body });

        if (url.pathname.endsWith("/issue-token")) {
          const grant =
            typeof body?.grant_type === "string" ? body.grant_type : "";
          state.tokenGrants.push(grant);
          if (
            (grant === "refresh_token" && options.rejectRefresh) ||
            (grant === "password" &&
              (options.rejectPassword ||
                (options.rejectPasswordAfterFirst &&
                  state.tokenGrants.filter((item) => item === "password")
                    .length > 1)))
          ) {
            return new Response(JSON.stringify({ message: "invalid_grant" }), {
              status: 401,
              headers: { "Content-Type": "application/json" },
            });
          }
          tokenNumber += 1;
          return new Response(
            JSON.stringify({
              token_type: "Bearer",
              expires_in: 432000,
              access_token: `test-access-${tokenNumber}`,
              refresh_token: `test-refresh-${tokenNumber}`,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.pathname.endsWith("/stores")) {
          return new Response(
            JSON.stringify({
              data: {
                data: [
                  {
                    store_id: 101,
                    store_name: "Active Test Store",
                    is_active: 1,
                    is_default_store: 1,
                  },
                  {
                    store_id: 202,
                    store_name: "Inactive Test Store",
                    is_active: 0,
                    is_default_store: 0,
                  },
                ],
                last_page: 1,
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.pathname.endsWith("/orders") && method === "POST") {
          if (options.createOrderFails) throw new TypeError("injected timeout");
          options.createOrderStarted?.();
          await options.waitBeforeCreateOrderResponse;
          return new Response(
            JSON.stringify({
              data: {
                consignment_id: nextConsignmentId(),
                merchant_order_id: body?.merchant_order_id,
                order_status: "Pending",
                delivery_fee: 83.46,
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (
          url.pathname.includes("/orders/") &&
          url.pathname.endsWith("/info")
        ) {
          if (state.infoUnavailable) {
            return new Response(
              JSON.stringify({ message: "temporary failure" }),
              {
                status: 503,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
          const consignmentId = decodeURIComponent(
            url.pathname.split("/").at(-2) ?? "",
          );
          return new Response(
            JSON.stringify({
              data: {
                consignment_id: consignmentId,
                merchant_order_id: options.orderReference ?? null,
                order_status_slug: state.infoStatus,
                updated_at: "2026-10-10T00:00:00Z",
                invoice_id: null,
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("{}", {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    return { requests, state, fetchMock };
  }

  async function setOrderAge(orderId: string, ageHours: number) {
    await setOrderCreatedAt(
      orderId,
      sql`clock_timestamp() - ${ageHours} * interval '1 hour'`,
    );
  }

  async function setOrderCreatedAt(orderId: string, createdAt: SQL) {
    await database.db.transaction(async (transaction) => {
      await transaction.execute(
        sql`ALTER TABLE orders.order_header DISABLE TRIGGER order_header_protect_update`,
      );
      try {
        await transaction.execute(sql`
          WITH fixture_time AS (
            SELECT ${createdAt} AS created_at
          )
          UPDATE orders.order_header AS order_row
          SET created_at = fixture_time.created_at,
              guest_access_expires_at = fixture_time.created_at + interval '30 days',
              updated_at = clock_timestamp()
          FROM fixture_time
          WHERE order_row.id = ${orderId}::uuid
        `);
      } finally {
        await transaction.execute(
          sql`ALTER TABLE orders.order_header ENABLE TRIGGER order_header_protect_update`,
        );
      }
    });
  }

  beforeAll(async () => {
    for (const key of pathaoEnvironmentKeys) {
      previousPathaoEnvironment.set(key, process.env[key]);
    }
    Object.assign(process.env, {
      PATHAO_CLIENT_ID: "pathao-test-client",
      PATHAO_CLIENT_SECRET: "pathao-test-secret",
      PATHAO_USERNAME: "pathao-test@example.invalid",
      PATHAO_PASSWORD: "test-only-password",
      PATHAO_WEBHOOK_SECRET: "pathao-test-webhook-secret",
    });
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({
      bodyParser: false,
      logger: ["error"],
      cookies: { secret: deriveCartCookieSigningSecret() },
    });
    configureApp(app);
    await app.init();
    database = app.get(DatabaseService);
    const bootstrap = await account("order-superadmin");
    staff = await account("order-staff");
    secondStaff = await account("order-staff-second");
    customer = await account("order-customer");
    const access = app.get(AccessService);
    await access.bootstrapSuperadmin(bootstrap.id, {
      reason: "Order E2E bootstrap",
    });
    await access.changeRole(bootstrap, staff.id, "staff", "grant", {
      reason: "COD order review E2E operator",
    });
    await access.changeRole(bootstrap, secondStaff.id, "staff", "grant", {
      reason: "COD dispatch concurrency E2E operator",
    });
    const geographyResponse = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/geography`)
      .expect(200);
    geography = geographyResponse.body as BangladeshGeography;
    dhaka = geography.locations.find(
      (location) =>
        location.level === "district" && location.name === "ঢাকা জেলা",
    )!;
    dhakaDivision = geography.locations.find(
      (location) => location.id === dhaka.parentId,
    )!;
    if (!dhaka || !dhakaDivision)
      throw new Error("Dhaka geography fixture is missing.");
  });

  beforeEach(async () => {
    vi.unstubAllGlobals();
    const throttlerPrefix = process.env.THROTTLER_REDIS_KEY_PREFIX;
    if (!throttlerPrefix) {
      throw new Error("The E2E throttler prefix is missing.");
    }
    const redis = getRedisClient();
    let cursor = "0";
    do {
      const [nextCursor, keys] = await redis.scan(
        cursor,
        "MATCH",
        `{${throttlerPrefix}*`,
        "COUNT",
        100,
      );
      cursor = nextCursor;
      if (keys.length > 0) await redis.del(...keys);
    } while (cursor !== "0");
    await database.db.delete(pathaoApiToken);
    const date = bangladeshBusinessDate();
    await database.db
      .update(deliveryTariff)
      .set({ effectiveFrom: date, effectiveTo: null })
      .where(eq(deliveryTariff.version, "AARAJ_DELIVERY_2026_10_07_V1"));
    const tomorrow = new Date(`${date}T12:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const tomorrowDate = tomorrow.toISOString().slice(0, 10);
    await database.db
      .update(deliveryTariff)
      .set({ effectiveFrom: tomorrowDate, effectiveTo: null })
      .where(
        eq(
          deliveryTariff.version,
          `AARAJ_DELIVERY_${date.replaceAll("-", "_")}_V2`,
        ),
      );
  });

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of previousPathaoEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [key, value] of previousOrderPiiEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function useAvailableOrderPiiTestKeys(): void {
    const originalKeyring = process.env.ORDER_PII_KEYRING?.trim();
    const originalConfiguration = originalKeyring
      ? (JSON.parse(originalKeyring) as {
          activeKeyId: string;
          keys: Record<string, string>;
        })
      : null;
    const legacyKey =
      originalConfiguration?.keys.legacy ??
      process.env.ORDER_PII_ENCRYPTION_KEY;
    if (!legacyKey) throw new Error("The legacy Order PII key is missing.");
    process.env.ORDER_PII_KEYRING = JSON.stringify({
      activeKeyId: originalConfiguration?.activeKeyId ?? "legacy",
      keys: {
        ...originalConfiguration?.keys,
        legacy: legacyKey,
        ...Object.fromEntries(retainedOrderPiiKeys),
      },
    });
    delete process.env.ORDER_PII_ENCRYPTION_KEY;
  }

  it("captures an abandoned guest checkout and converts it once into a confirmed Order", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const save = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", cart.cookie)
      .send({
        recipientName: "Draft Recipient",
        phone: "01712345678",
        doorstepDetails: "House 12",
      })
      .expect(201);
    const draftId = save.body.id as string;
    expect(save.body.version).toBe(1);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}`)
      .expect(401);
    const hidden = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(
      hidden.body.rows.some((row: { id: string }) => row.id === draftId),
    ).toBe(false);
    await database.db
      .update(checkoutDraft)
      .set({ lastCustomerActivityAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(checkoutDraft.id, draftId));
    const listed = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(
      listed.body.rows.some((row: { id: string }) => row.id === draftId),
    ).toBe(true);
    const detail = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(detail.body.phone).toBe("+8801712345678");
    const interest = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/call-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "interested", expectedVersion: detail.body.version })
      .expect(201);
    const address = checkoutBody(randomUUID()).address;
    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ address, expectedVersion: interest.body.version })
      .expect(201);
    const orderInput = {
      address,
      expectedVersion: interest.body.version,
      acceptedTotalBdt: preview.body.totalBdt,
      previewFingerprint: preview.body.fingerprint,
      customerAgreed: true,
    };
    const created = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/create-order`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send(orderInput)
      .expect(201);
    const stored = await orderById(created.body.id as string);
    expect(stored?.status).toBe("confirmed");
    expect(stored?.fulfillmentStatus).toBe("awaiting_dispatch");
    expect(stored?.sourceDraftId).toBe(draftId);
    expect((await stockFor(variantId)).quantityReserved).toBe(1);
    const replay = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/create-order`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send(orderInput)
      .expect(201);
    expect(replay.body.id).toBe(created.body.id);
    const [remaining] = await database.db
      .select()
      .from(checkoutDraft)
      .where(eq(checkoutDraft.id, draftId));
    expect(remaining).toBeUndefined();
  });

  it("enforces fixed colors, one shared size, and independent component selections", async () => {
    const combo = await createComboFixture();
    const categorySlug = `combo-facets-${randomUUID()}`;
    const [comboCategory] = await database.db
      .insert(catalogCategory)
      .values({ name: "Combo facet test", slug: categorySlug })
      .returning({ id: catalogCategory.id });
    if (!comboCategory)
      throw new Error("Could not create combo test category.");
    await database.db
      .update(catalogProduct)
      .set({ categoryId: comboCategory.id })
      .where(eq(catalogProduct.id, combo.productId));
    const fixed = await configureComboMode(
      combo.productId,
      "fixed_combo",
      combo.componentProductIds,
    );
    expect(fixed.body).toMatchObject({
      selectionMode: "fixed_combo",
      revision: 2,
    });
    const comboFacetPage = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/catalog/products?category=${categorySlug}`)
      .expect(200);
    expect(comboFacetPage.body.filters).toMatchObject({
      colors: ["Blue"],
      sizes: ["M"],
      priceRange: { minPriceBdt: 1200, maxPriceBdt: 1200 },
    });
    const unavailableComboColor = await request(app.getHttpServer())
      .get(
        `${API_V1_BASE_PATH}/catalog/products?category=${categorySlug}&color=Red`,
      )
      .expect(200);
    expect(unavailableComboColor.body.products).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: combo.productId }),
      ]),
    );
    const fixedSelections = comboSelectionsFor(
      fixed.body.components,
      combo.variants,
    );
    const fixedCart = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: fixed.body.revision,
        selections: fixedSelections,
        quantity: 1,
      })
      .expect(201);
    const cartCookie = setCookieHeaders(fixedCart.headers).find((value) =>
      value.startsWith(`${cartCookieName}=`),
    );
    if (!cartCookie) throw new Error("Combo cart did not issue its cookie.");
    const cookie = cartCookie.split(";")[0]!;
    const fixedRedVariants = combo.variants.map((variant) =>
      variant.productId === combo.componentProductIds[1]
        ? combo.redVariants.find(
            ({ productId }) => productId === variant.productId,
          )!
        : variant,
    );
    const wrongFixedColor = comboSelectionsFor(
      fixed.body.components,
      fixedRedVariants,
    );
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .send({
        revision: fixedCart.body.revision,
        productId: combo.productId,
        comboRevision: fixed.body.revision,
        selections: wrongFixedColor,
        quantity: 1,
      })
      .expect(422);

    const mixColors = await configureComboMode(
      combo.productId,
      "mix_colors_one_size",
      combo.componentProductIds,
    );
    const mixedColorVariants = combo.variants.map((variant) =>
      variant.productId === combo.componentProductIds[1]
        ? combo.redVariants.find(
            ({ productId }) => productId === variant.productId,
          )!
        : variant,
    );
    const mixedColors = comboSelectionsFor(
      mixColors.body.components,
      mixedColorVariants,
    );
    const mixColorsCart = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: mixColors.body.revision,
        selections: mixedColors,
        quantity: 1,
      })
      .expect(201);
    const mixColorsCookie = setCookieHeaders(mixColorsCart.headers).find(
      (value) => value.startsWith(`${cartCookieName}=`),
    );
    if (!mixColorsCookie)
      throw new Error("Combo cart did not issue its cookie.");
    const mismatchedSizeVariants = combo.variants.map((variant) =>
      variant.productId === combo.componentProductIds[1]
        ? combo.differentSizeVariants.find(
            ({ productId }) => productId === variant.productId,
          )!
        : variant,
    );
    const mismatchedSizes = comboSelectionsFor(
      mixColors.body.components,
      mismatchedSizeVariants,
    );
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .set("Cookie", mixColorsCookie.split(";")[0]!)
      .send({
        revision: mixColorsCart.body.revision,
        productId: combo.productId,
        comboRevision: mixColors.body.revision,
        selections: mismatchedSizes,
        quantity: 1,
      })
      .expect(422);

    const mixSizes = await configureComboMode(
      combo.productId,
      "mix_sizes_and_colors",
      combo.componentProductIds,
    );
    const independentSizes = comboSelectionsFor(
      mixSizes.body.components,
      mismatchedSizeVariants,
    );
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: mixSizes.body.revision,
        selections: independentSizes,
        quantity: 1,
      })
      .expect(201);
  });

  it("picks the configured count from a product pool and enforces repeated-item stock", async () => {
    const combo = await createComboFixture(1, 2, "mix_sizes_and_colors");
    expect(combo.components).toHaveLength(3);
    expect(combo.itemCount).toBe(2);

    const components = combo.components as Array<{
      id: string;
      productId: string;
    }>;
    const firstComponent = components[0]!;
    const secondComponent = components[1]!;
    const firstVariant = combo.variants.find(
      ({ productId }) => productId === firstComponent.productId,
    )!;
    const secondVariant = combo.variants.find(
      ({ productId }) => productId === secondComponent.productId,
    )!;

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: 1,
        selections: [
          { componentId: firstComponent.id, variantId: firstVariant.id },
          { componentId: firstComponent.id, variantId: firstVariant.id },
        ],
        quantity: 1,
      })
      .expect(422);

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: 1,
        selections: [
          { componentId: firstComponent.id, variantId: firstVariant.id },
          { componentId: secondComponent.id, variantId: secondVariant.id },
        ],
        quantity: 2,
      })
      .expect(422);

    const valid = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: 1,
        selections: [
          { componentId: firstComponent.id, variantId: firstVariant.id },
          { componentId: secondComponent.id, variantId: secondVariant.id },
        ],
        quantity: 1,
      })
      .expect(201);
    expect(valid.body.combos[0]).toMatchObject({
      productId: combo.productId,
      selections: [
        {
          componentId: firstComponent.id,
          selectionIndex: 0,
          variantId: firstVariant.id,
        },
        {
          componentId: secondComponent.id,
          selectionIndex: 1,
          variantId: secondVariant.id,
        },
      ],
    });
  });

  it("orders multiple combo sets with repeated variants and prices partial quantities correctly", async () => {
    const combo = await createComboFixture(4, 3, "mix_sizes_and_colors");
    const components = combo.components as Array<{
      id: string;
      productId: string;
    }>;
    const repeatedComponent = components[0]!;
    const otherComponent = components[1]!;
    const repeatedVariant = combo.variants.find(
      ({ productId }) => productId === repeatedComponent.productId,
    )!;
    const otherVariant = combo.variants.find(
      ({ productId }) => productId === otherComponent.productId,
    )!;
    const selections = [
      { componentId: repeatedComponent.id, variantId: repeatedVariant.id },
      { componentId: repeatedComponent.id, variantId: repeatedVariant.id },
      { componentId: otherComponent.id, variantId: otherVariant.id },
    ];
    const cartResponse = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: 1,
        selections,
        quantity: 2,
      })
      .expect(201);
    const cartCookie = setCookieHeaders(cartResponse.headers).find((value) =>
      value.startsWith(`${cartCookieName}=`),
    );
    if (!cartCookie) throw new Error("Combo cart did not issue its cookie.");
    const cookie = cartCookie.split(";")[0]!;
    expect(cartResponse.body.combos[0]).toMatchObject({
      quantity: 2,
      selections: selections.map((selection, selectionIndex) => ({
        ...selection,
        selectionIndex,
      })),
    });

    const quoteResponse = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/quotes`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .send(destinationRef())
      .expect(201);
    expect(quoteResponse.body.comboGroups[0]).toMatchObject({
      productId: combo.productId,
      quantity: 2,
      unitPriceBdt: combo.priceBdt,
      grossAmountBdt: combo.priceBdt * 2,
    });
    expect(quoteResponse.body.lines).toHaveLength(3);

    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cookie, key);
    const created = await placeOrder(
      checkoutCookie,
      checkoutBody(quoteResponse.body.id),
      key,
    ).expect(201);
    expect((await stockFor(repeatedVariant.id)).quantityReserved).toBe(4);
    expect((await stockFor(otherVariant.id)).quantityReserved).toBe(2);
    const [group] = await database.db
      .select()
      .from(orderComboGroup)
      .where(eq(orderComboGroup.orderId, created.body.id as string));
    if (!group) throw new Error("The combo order group was not saved.");
    await confirmOrder(created.body.id as string);
    const discounted = await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${created.body.id}/discount`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        manualDiscountBdt: 150,
        expectedManualDiscountBdt: 0,
        reason: "Customer requested a phone discount on the Combo",
      })
      .expect(200);
    expect(discounted.body).toMatchObject({
      canEditDiscount: true,
      manualDiscountBdt: 150,
    });
    const discountedOrder = await orderById(created.body.id as string);
    expect(discountedOrder!.totalBdt).toBe(
      combo.priceBdt * 2 + discountedOrder!.deliveryAmountBdt - 150,
    );
    await dispatchOrder(created.body.id as string, staff.cookie).expect(201);
    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${created.body.id}/fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        outcome: "partially_delivered",
        reason: "Only part of the two-set Combo order was received.",
      })
      .expect(201);

    const selectionsInOrder = group.selections as Array<{
      componentId: string;
      selectionIndex: number;
      unitPriceBdt: number;
    }>;
    const partial = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${created.body.id}/combo-fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        groupId: group.id,
        outcome: "incomplete",
        reason: "Received one of the first item and both of the second.",
        acceptedComponents: [
          {
            componentId: selectionsInOrder[0]!.componentId,
            selectionIndex: 0,
            quantity: 1,
          },
          {
            componentId: selectionsInOrder[1]!.componentId,
            selectionIndex: 1,
            quantity: 2,
          },
        ],
      })
      .expect(201);
    const acceptedIndividualPrice =
      selectionsInOrder[0]!.unitPriceBdt +
      selectionsInOrder[1]!.unitPriceBdt * 2;
    const savedOrder = await orderById(created.body.id as string);
    expect(partial.body.comboGroups[0].deliveryOutcome).toBe("incomplete");
    // The discount is scaled to the accepted share, rounded half up.
    const merchandise = savedOrder!.merchandiseGrossBdt;
    const acceptedDiscount = Math.floor(
      (150 * Math.min(acceptedIndividualPrice, merchandise) +
        Math.floor(merchandise / 2)) /
        merchandise,
    );
    expect(acceptedDiscount).toBeLessThan(150);
    expect(partial.body.codAmountDueBdt).toBe(
      acceptedIndividualPrice +
        savedOrder!.deliveryAmountBdt -
        acceptedDiscount,
    );
  });

  it("reconciles a Combo on an Order whose regular items were only partly accepted", async () => {
    const combo = await createComboFixture(4, 3, "mix_sizes_and_colors");
    const regularVariant = await createVariant(5, 300);
    const comboCart = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: 1,
        selections: combo.componentSelections,
        quantity: 1,
      })
      .expect(201);
    const cookie = setCookieHeaders(comboCart.headers)
      .find((value) => value.startsWith(`${cartCookieName}=`))!
      .split(";")[0]!;
    await request(app.getHttpServer())
      .put(`${API_V1_BASE_PATH}/cart/lines/${regularVariant}`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .send({ revision: comboCart.body.revision, quantity: 2 })
      .expect(200);
    const quote = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/quotes`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .send(destinationRef())
      .expect(201);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cookie, key);
    const created = await placeOrder(
      checkoutCookie,
      checkoutBody(quote.body.id),
      key,
    ).expect(201);
    const orderId = created.body.id as string;
    await confirmOrder(orderId);
    await dispatchOrder(orderId, staff.cookie).expect(201);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${orderId}/fulfillment-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        outcome: "partially_delivered",
        reason: "The customer kept one of the two regular items.",
        acceptedItems: [{ variantId: regularVariant, quantity: 1 }],
      })
      .expect(201);
    const [group] = await database.db
      .select()
      .from(orderComboGroup)
      .where(eq(orderComboGroup.orderId, orderId));
    const selections = group!.selections as Array<{
      componentId: string;
      selectionIndex: number;
      unitPriceBdt: number;
    }>;
    const reconciled = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${orderId}/combo-fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        groupId: group!.id,
        outcome: "incomplete",
        reason: "Only the first Combo item was received.",
        acceptedComponents: [
          {
            componentId: selections[0]!.componentId,
            selectionIndex: 0,
            quantity: 1,
          },
        ],
      })
      .expect(201);
    const saved = await orderById(orderId);
    expect(reconciled.body.codAmountDueBdt).toBe(
      300 + selections[0]!.unitPriceBdt + saved!.deliveryAmountBdt,
    );

    // The order review sends kept regular items with every outcome, including
    // a later return, and staff can correct the kept quantity there.
    const returned = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${orderId}/fulfillment-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        outcome: "returned",
        reason: "The courier returned the Combo; both regular items were kept.",
        acceptedItems: [{ variantId: regularVariant, quantity: 2 }],
      })
      .expect(201);
    expect(returned.body.codAmountDueBdt).toBe(
      600 + selections[0]!.unitPriceBdt + saved!.deliveryAmountBdt,
    );
  });

  it("allows only one competing checkout to reserve the final units of a Combo", async () => {
    const combo = await createComboFixture(1, 3, "mix_sizes_and_colors");
    const makeCart = async () => {
      const response = await request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/cart/combos`)
        .set("Origin", origin)
        .send({
          revision: 0,
          productId: combo.productId,
          comboRevision: 1,
          selections: combo.componentSelections,
          quantity: 1,
        })
        .expect(201);
      const cartCookie = setCookieHeaders(response.headers).find((value) =>
        value.startsWith(`${cartCookieName}=`),
      );
      if (!cartCookie) throw new Error("Combo cart did not issue its cookie.");
      return cartCookie.split(";")[0]!;
    };
    const [firstCart, secondCart] = await Promise.all([makeCart(), makeCart()]);
    const [firstQuote, secondQuote] = await Promise.all([
      createQuote(firstCart),
      createQuote(secondCart),
    ]);
    const firstKey = randomUUID();
    const secondKey = randomUUID();
    const [firstCookie, secondCookie] = await Promise.all([
      prepareGuestCheckout(firstCart, firstKey),
      prepareGuestCheckout(secondCart, secondKey),
    ]);

    const [first, second] = await Promise.all([
      placeOrder(firstCookie, checkoutBody(firstQuote.id), firstKey),
      placeOrder(secondCookie, checkoutBody(secondQuote.id), secondKey),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    for (const variantId of combo.variantIds) {
      expect((await stockFor(variantId)).quantityReserved).toBe(1);
    }
    const savedOrders = await database.db
      .select()
      .from(customerOrder)
      .where(inArray(customerOrder.quoteId, [firstQuote.id, secondQuote.id]));
    expect(savedOrders).toHaveLength(1);
  });

  async function addGuestCombo(
    cart: GuestCart,
    productId: string,
    selections: ReadonlyArray<{ componentId: string; variantId: string }>,
    quantity = 1,
  ) {
    const response = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .set("Cookie", cart.cookie)
      .send({
        revision: cart.revision,
        productId,
        comboRevision: 1,
        selections,
        quantity,
      })
      .expect(201);
    const setCookie = setCookieHeaders(response.headers).find((value) =>
      value.startsWith(`${cartCookieName}=`),
    );
    if (setCookie) cart.cookie = setCookie.split(";")[0]!;
    cart.revision = response.body.revision as number;
  }

  it("checks out more than fifty combo lines and more than ten units of one variant", async () => {
    const combo = await createComboFixture(30, 3, "mix_sizes_and_colors");
    const sharedVariantId = combo.componentSelections[0]!.variantId;
    const choices = [
      combo.variants,
      combo.redVariants,
      combo.differentSizeVariants,
    ];
    const configurations = choices
      .flatMap((first) =>
        choices.flatMap((second) =>
          choices.map((third) => [first, second, third]),
        ),
      )
      .slice(0, 17);
    const cart = await newGuestCart([sharedVariantId], 10);
    for (const configuration of configurations) {
      await addGuestCombo(
        cart,
        combo.productId,
        combo.components.map((component, index) => ({
          componentId: component.id,
          variantId: configuration[index]!.find(
            ({ productId }) => productId === component.productId,
          )!.id,
        })),
      );
    }
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const cookie = await prepareGuestCheckout(cart.cookie, key);

    const response = await placeOrder(
      cookie,
      checkoutBody(quote.id),
      key,
    ).expect(201);

    expect(
      await database.db
        .select()
        .from(customerOrderLine)
        .where(eq(customerOrderLine.orderId, response.body.id as string)),
    ).toHaveLength(52);
    expect((await stockFor(sharedVariantId)).quantityReserved).toBe(19);
  });

  it("places parallel guest and staff Orders for one variant beyond the database pool size", async () => {
    const variantId = await createVariant(20);
    const guests = [];
    for (let index = 0; index < 8; index += 1) {
      const cart = await newGuestCart([variantId]);
      const quote = await createQuote(cart.cookie);
      const key = randomUUID();
      const cookie = await prepareGuestCheckout(cart.cookie, key);
      guests.push({ cookie, quoteId: quote.id, key });
    }
    const manualInput = {
      customerId: null,
      address: checkoutBody(randomUUID()).address,
      lines: [{ variantId, quantity: 1 }],
      combos: [],
    };
    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send(manualInput)
      .expect(200);

    const responses = await Promise.all([
      ...guests.map(({ cookie, quoteId, key }) =>
        placeOrder(cookie, checkoutBody(quoteId), key),
      ),
      ...Array.from({ length: 4 }, () =>
        request(app.getHttpServer())
          .post(`${API_V1_BASE_PATH}/orders/manage/manual`)
          .set("Origin", origin)
          .set("Cookie", staff.cookie)
          .set("Idempotency-Key", randomUUID())
          .send({
            ...manualInput,
            acceptedTotalBdt: preview.body.totalBdt,
            previewFingerprint: preview.body.fingerprint,
            customerAgreed: true,
          }),
      ),
    ]);

    expect(responses.map(({ status }) => status)).toEqual(
      Array<number>(12).fill(201),
    );
    expect((await stockFor(variantId)).quantityReserved).toBe(12);
  });

  it("rejects checkout when a Combo configuration changes after it entered the cart", async () => {
    const combo = await createComboFixture(2, 3, "mix_sizes_and_colors");
    const cartResponse = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: 1,
        selections: combo.componentSelections,
        quantity: 1,
      })
      .expect(201);
    const cartCookie = setCookieHeaders(cartResponse.headers).find((value) =>
      value.startsWith(`${cartCookieName}=`),
    );
    if (!cartCookie) throw new Error("Combo cart did not issue its cookie.");
    const cookie = cartCookie.split(";")[0]!;
    const management = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/catalog/combos/manage/${combo.productId}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    const comboEtag = management.headers.etag;
    if (!comboEtag)
      throw new Error("Combo configuration did not return an ETag.");
    const configuration = management.body;
    await request(app.getHttpServer())
      .put(`${API_V1_BASE_PATH}/catalog/combos/manage/${combo.productId}`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("If-Match", comboEtag)
      .send({
        selectionMode: configuration.selectionMode,
        itemCount: configuration.itemCount,
        price: { amountBdt: configuration.price.amountBdt + 100 },
        components: configuration.components.map(
          ({
            productId,
            fixedColor,
          }: {
            productId: string;
            fixedColor: string | null;
          }) => ({
            productId,
            fixedColor,
          }),
        ),
      })
      .expect(200);

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/quotes`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .send(destinationRef())
      .expect(422);
    for (const variantId of combo.variantIds) {
      expect((await stockFor(variantId)).quantityReserved).toBe(0);
    }
  });

  it("rejects checkout when a source product is unpublished after a Combo enters the cart", async () => {
    const combo = await createComboFixture(2, 3, "mix_sizes_and_colors");
    const cartResponse = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: 1,
        selections: combo.componentSelections,
        quantity: 1,
      })
      .expect(201);
    const cartCookie = setCookieHeaders(cartResponse.headers).find((value) =>
      value.startsWith(`${cartCookieName}=`),
    );
    if (!cartCookie) throw new Error("Combo cart did not issue its cookie.");
    const cookie = cartCookie.split(";")[0]!;
    const sourceProductId = combo.componentProductIds[0]!;
    const source = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/catalog/products/manage/${sourceProductId}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    const sourceEtag = source.headers.etag;
    if (!sourceEtag) throw new Error("Source product did not return an ETag.");
    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/catalog/products/${sourceProductId}`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("If-Match", sourceEtag)
      .send({ isPublished: false })
      .expect(200);

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/quotes`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .send(destinationRef())
      .expect(422);
    for (const variantId of combo.variantIds) {
      expect((await stockFor(variantId)).quantityReserved).toBe(0);
    }
  });

  it("keeps combo groups intact through abandoned checkout preview and staff assisted order creation", async () => {
    const combo = await createComboFixture();
    const cart = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: 1,
        selections: combo.componentSelections,
        quantity: 1,
      })
      .expect(201);
    const cartCookie = setCookieHeaders(cart.headers).find((value) =>
      value.startsWith(`${cartCookieName}=`),
    );
    if (!cartCookie) throw new Error("Combo cart did not issue its cookie.");
    const saved = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", cartCookie.split(";")[0]!)
      .send({
        recipientName: "Combo draft recipient",
        phone: "01712345678",
        doorstepDetails: "House 12",
      })
      .expect(201);
    const draftId = saved.body.id as string;
    await database.db
      .update(checkoutDraft)
      .set({ lastCustomerActivityAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(checkoutDraft.id, draftId));
    const detail = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(detail.body.items).toHaveLength(1);
    expect(detail.body.items[0]).toMatchObject({
      kind: "combo",
      productId: combo.productId,
      productName: "Three piece E2E combo",
      quantity: 1,
    });
    const interest = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/call-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "interested", expectedVersion: detail.body.version })
      .expect(201);
    const address = checkoutBody(randomUUID()).address;
    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ address, expectedVersion: interest.body.version })
      .expect(201);
    expect(preview.body.comboGroups).toHaveLength(1);
    expect(preview.body.lines).toHaveLength(3);
    expect(preview.body.merchandiseGrossBdt).toBe(combo.priceBdt);
    const created = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/create-order`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        address,
        expectedVersion: interest.body.version,
        acceptedTotalBdt: preview.body.totalBdt,
        previewFingerprint: preview.body.fingerprint,
        customerAgreed: true,
      })
      .expect(201);
    expect(created.body.fulfillmentStatus).toBe("awaiting_dispatch");
    const stored = await orderById(created.body.id as string);
    expect(stored?.sourceDraftId).toBe(draftId);
    expect(stored?.merchandiseGrossBdt).toBe(combo.priceBdt);
    expect(
      await database.db
        .select()
        .from(customerOrderLine)
        .where(eq(customerOrderLine.orderId, created.body.id as string)),
    ).toHaveLength(3);
    for (const variantId of combo.variantIds) {
      expect((await stockFor(variantId)).quantityReserved).toBe(1);
    }
  });

  it("creates a staff-linked account Order only after the current total is accepted and replays safely", async () => {
    const variantId = await createVariant(2, 250);
    const accountSearch = await request(app.getHttpServer())
      .get(
        `${API_V1_BASE_PATH}/customers/manage/accounts?search=order-customer`,
      )
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(accountSearch.body.rows).toContainEqual({
      id: customer.id,
      name: "order-customer",
      email: expect.stringMatching(/^order-customer-/),
    });
    const input = {
      customerId: customer.id,
      address: checkoutBody(randomUUID()).address,
      lines: [{ variantId, quantity: 1 }],
      combos: [],
    };
    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send(input)
      .expect(200);
    expect(preview.body.lines[0]).toMatchObject({
      variantId,
      unitPriceBdt: 250,
      quantity: 1,
    });

    await database.db
      .update(catalogProductVariant)
      .set({ priceBdt: 300 })
      .where(eq(catalogProductVariant.id, variantId));
    const idempotencyKey = randomUUID();
    const staleCreate = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", idempotencyKey)
      .send({
        ...input,
        acceptedTotalBdt: preview.body.totalBdt,
        previewFingerprint: preview.body.fingerprint,
        customerAgreed: true,
      })
      .expect(409);
    expect(staleCreate.body.errorCode).toBe("MANUAL_ORDER_PREVIEW_CHANGED");
    expect((await stockFor(variantId)).quantityReserved).toBe(0);

    const currentPreview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send(input)
      .expect(200);
    expect(currentPreview.body.totalBdt).toBe(preview.body.totalBdt + 50);
    const createInput = {
      ...input,
      acceptedTotalBdt: currentPreview.body.totalBdt,
      previewFingerprint: currentPreview.body.fingerprint,
      customerAgreed: true,
    };
    const created = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", idempotencyKey)
      .send(createInput)
      .expect(201);
    expect(created.body).toMatchObject({
      totalBdt: currentPreview.body.totalBdt,
      status: "confirmed",
      fulfillmentStatus: "awaiting_dispatch",
      replayed: false,
      guestAccessExpiresAt: null,
    });
    const stored = await orderById(created.body.id as string);
    expect(stored).toMatchObject({
      customerId: customer.id,
      guestCartHash: null,
      sourceDraftId: null,
      createdByStaffId: staff.id,
      cartRevision: 0,
    });
    expect((await stockFor(variantId)).quantityReserved).toBe(1);

    const replayed = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", idempotencyKey)
      .send(createInput)
      .expect(201);
    expect(replayed.body.id).toBe(created.body.id);
    expect(replayed.body.replayed).toBe(true);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", idempotencyKey)
      .send({
        ...createInput,
        address: {
          ...input.address,
          doorstepDetails: "Changed delivery address",
        },
      })
      .expect(409);
    expect((await stockFor(variantId)).quantityReserved).toBe(1);
  });

  it("protects manual Order preview with the existing staff permission and origin checks", async () => {
    const variantId = await createVariant(1);
    const input = {
      customerId: null,
      address: checkoutBody(randomUUID()).address,
      lines: [{ variantId, quantity: 1 }],
      combos: [],
    };
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Origin", origin)
      .set("Cookie", customer.cookie)
      .send(input)
      .expect(403);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Cookie", staff.cookie)
      .send(input)
      .expect(403);
    expect((await stockFor(variantId)).quantityReserved).toBe(0);
  });

  it("creates a staff-managed guest combo Order and reserves its selected variants", async () => {
    const combo = await createComboFixture(2, 3, "mix_sizes_and_colors");
    const input = {
      customerId: null,
      address: checkoutBody(randomUUID()).address,
      lines: [],
      combos: [
        {
          lineId: randomUUID(),
          productId: combo.productId,
          comboRevision: 1,
          quantity: 1,
          selections: combo.componentSelections,
        },
      ],
    };
    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send(input)
      .expect(200);
    expect(preview.body.comboGroups).toHaveLength(1);
    expect(preview.body.merchandiseGrossBdt).toBe(combo.priceBdt);

    const created = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send({
        ...input,
        acceptedTotalBdt: preview.body.totalBdt,
        previewFingerprint: preview.body.fingerprint,
        customerAgreed: true,
      })
      .expect(201);
    const stored = await orderById(created.body.id as string);
    expect(stored).toMatchObject({
      customerId: null,
      guestCartHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      guestAccessTokenHash: null,
      guestAccessExpiresAt: null,
      sourceDraftId: null,
      createdByStaffId: staff.id,
      status: "confirmed",
      fulfillmentStatus: "awaiting_dispatch",
    });
    expect(
      await database.db
        .select()
        .from(orderComboGroup)
        .where(eq(orderComboGroup.orderId, created.body.id as string)),
    ).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(customerOrderLine)
        .where(eq(customerOrderLine.orderId, created.body.id as string)),
    ).toHaveLength(3);
    for (const variantId of combo.variantIds) {
      expect((await stockFor(variantId)).quantityReserved).toBe(1);
    }
  });

  it("creates a staff Order with a manual discount in its confirmed COD total", async () => {
    const variantId = await createVariant(5, 1000);
    const input = {
      customerId: null,
      address: checkoutBody(randomUUID()).address,
      lines: [{ variantId, quantity: 2 }],
      combos: [],
      manualDiscountBdt: 300,
    };
    const createManual = (body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/orders/manage/manual`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .set("Idempotency-Key", randomUUID())
        .send(body);

    const tooLarge = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ ...input, manualDiscountBdt: 2001 })
      .expect(422);
    expect(tooLarge.body.errorCode).toBe("ORDER_DISCOUNT_EXCEEDS_MERCHANDISE");

    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send(input)
      .expect(200);
    expect(preview.body).toMatchObject({
      merchandiseGrossBdt: 2000,
      manualDiscountBdt: 300,
      totalBdt: 2000 + preview.body.deliveryAmountBdt - 300,
    });

    const undiscounted = await createManual({
      ...input,
      acceptedTotalBdt: preview.body.totalBdt + 300,
      previewFingerprint: preview.body.fingerprint,
      customerAgreed: true,
    }).expect(409);
    expect(undiscounted.body.errorCode).toBe("MANUAL_ORDER_PREVIEW_CHANGED");
    expect((await stockFor(variantId)).quantityReserved).toBe(0);

    const created = await createManual({
      ...input,
      acceptedTotalBdt: preview.body.totalBdt,
      previewFingerprint: preview.body.fingerprint,
      customerAgreed: true,
    }).expect(201);
    expect(created.body).toMatchObject({
      totalBdt: preview.body.totalBdt,
      codAmountDueBdt: preview.body.totalBdt,
    });
    expect(await orderById(created.body.id as string)).toMatchObject({
      merchandiseGrossBdt: 2000,
      manualDiscountBdt: 300,
      totalBdt: preview.body.totalBdt,
      codAmountDueBdt: preview.body.totalBdt,
    });
    expect((await stockFor(variantId)).quantityReserved).toBe(2);
  });

  async function createManualComboOrder(
    combo: Awaited<ReturnType<typeof createComboFixture>>,
    selections: ReadonlyArray<{ componentId: string; variantId: string }>,
  ): Promise<string> {
    const input = {
      customerId: null,
      address: checkoutBody(randomUUID()).address,
      lines: [],
      combos: [
        {
          lineId: randomUUID(),
          productId: combo.productId,
          comboRevision: 1,
          quantity: 1,
          selections,
        },
      ],
    };
    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send(input)
      .expect(200);
    const created = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send({
        ...input,
        acceptedTotalBdt: preview.body.totalBdt,
        previewFingerprint: preview.body.fingerprint,
        customerAgreed: true,
      })
      .expect(201);
    return created.body.id as string;
  }

  type OrderItems = {
    lines: { variantId: string; quantity: number }[];
    combos: {
      lineId: string;
      productId: string;
      comboRevision: number;
      quantity: number;
      selections: { componentId: string; variantId: string }[];
    }[];
  };

  async function managedOrder(orderId: string) {
    const response = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage/${orderId}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    return response.body;
  }

  function orderItems(order: Order): OrderItems {
    return {
      lines: order.lines
        .filter(({ comboGroupId }) => comboGroupId === null)
        .map(({ variantId, quantity }) => ({ variantId, quantity })),
      combos: order.comboGroups.map((group) => ({
        lineId: group.id,
        productId: group.productId,
        comboRevision: group.comboRevision,
        quantity: group.quantity,
        selections: group.selections.map(({ componentId, variantId }) => ({
          componentId,
          variantId,
        })),
      })),
    };
  }

  function saveItems(
    order: Order & { updatedAt: string | null },
    items: OrderItems,
    expectedTotalBdt: number,
  ) {
    return request(app.getHttpServer())
      .put(`${API_V1_BASE_PATH}/orders/manage/${order.id}/items`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ ...items, expectedUpdatedAt: order.updatedAt, expectedTotalBdt });
  }

  it("changes combo items, quantity, and the combo itself while moving stock", async () => {
    const combo = await createComboFixture(2, 3, "mix_colors_one_size");
    const otherCombo = await createComboFixture(2, 3, "mix_sizes_and_colors");
    const fixed = await configureComboMode(
      otherCombo.productId,
      "fixed_combo",
      otherCombo.componentProductIds,
    );
    const orderId = await createManualComboOrder(
      combo,
      combo.componentSelections,
    );
    const before = await managedOrder(orderId);
    expect(before.canEditItems).toBe(true);
    const items = orderItems(before);

    const mixedSizes = structuredClone(items);
    mixedSizes.combos[0]!.selections = [
      combo.differentSizeSelections[0]!,
      ...combo.componentSelections.slice(1),
    ];
    const mismatch = await saveItems(
      before,
      mixedSizes,
      before.totalBdt,
    ).expect(422);
    expect(mismatch.body.errorCode).toBe("COMBO_SIZE_MISMATCH");

    const resizedItems = structuredClone(items);
    resizedItems.combos[0]!.selections = combo.differentSizeSelections;
    const resized = await saveItems(
      before,
      resizedItems,
      before.totalBdt,
    ).expect(200);
    for (const { variantId } of combo.componentSelections) {
      expect((await stockFor(variantId)).quantityReserved).toBe(0);
    }
    for (const { variantId } of combo.differentSizeSelections) {
      expect((await stockFor(variantId)).quantityReserved).toBe(1);
    }
    const stale = await saveItems(before, items, before.totalBdt).expect(409);
    expect(stale.body.errorCode).toBe("ORDER_ITEMS_CHANGED");

    const doubledItems = orderItems(resized.body);
    doubledItems.combos[0]!.quantity = 2;
    const doubled = await saveItems(
      resized.body,
      doubledItems,
      resized.body.totalBdt + combo.priceBdt,
    ).expect(200);
    expect(doubled.body.comboGroups[0].grossAmountBdt).toBe(combo.priceBdt * 2);
    for (const { variantId } of combo.differentSizeSelections) {
      expect((await stockFor(variantId)).quantityReserved).toBe(2);
    }

    const switchedItems = orderItems(doubled.body);
    switchedItems.combos[0] = {
      lineId: switchedItems.combos[0]!.lineId,
      productId: otherCombo.productId,
      comboRevision: fixed.body.revision,
      quantity: 1,
      selections: comboSelectionsFor(
        fixed.body.components,
        otherCombo.variants,
      ),
    };
    const switched = await saveItems(
      doubled.body,
      switchedItems,
      before.totalBdt - combo.priceBdt + otherCombo.priceBdt,
    ).expect(200);
    expect(switched.body.comboGroups).toHaveLength(1);
    expect(switched.body.comboGroups[0]).toMatchObject({
      productId: otherCombo.productId,
      selectionMode: "fixed_combo",
      quantity: 1,
    });
    expect(switched.body.lines).toHaveLength(3);
    for (const { variantId } of combo.differentSizeSelections) {
      expect((await stockFor(variantId)).quantityReserved).toBe(0);
    }
    for (const variantId of otherCombo.variantIds) {
      expect((await stockFor(variantId)).quantityReserved).toBe(1);
    }
  });

  it("adds and removes single items and combos on the same Order", async () => {
    const combo = await createComboFixture(2, 3, "mix_sizes_and_colors");
    const shared = combo.componentSelections[0]!.variantId;
    const sharedPriceBdt = combo.variants.find(
      ({ id }) => id === shared,
    )!.priceBdt!;
    const orderId = await createManualComboOrder(
      combo,
      combo.componentSelections,
    );
    const before = await managedOrder(orderId);
    const single = await createVariant(3, 400);

    const addedItems = orderItems(before);
    addedItems.lines.push(
      { variantId: single, quantity: 2 },
      { variantId: shared, quantity: 1 },
    );
    const added = await saveItems(
      before,
      addedItems,
      before.totalBdt + 800 + sharedPriceBdt,
    ).expect(200);
    expect((await stockFor(single)).quantityReserved).toBe(2);
    expect((await stockFor(shared)).quantityReserved).toBe(2);

    const overstocked = orderItems(added.body);
    overstocked.combos[0]!.quantity = 2;
    await saveItems(
      added.body,
      overstocked,
      added.body.totalBdt + combo.priceBdt,
    ).expect(409);
    expect((await stockFor(shared)).quantityReserved).toBe(2);

    const withoutCombo = await saveItems(
      added.body,
      { ...orderItems(added.body), combos: [] },
      added.body.totalBdt - combo.priceBdt,
    ).expect(200);
    expect(withoutCombo.body.comboGroups).toHaveLength(0);
    expect(withoutCombo.body.lines).toHaveLength(2);
    expect((await stockFor(shared)).quantityReserved).toBe(1);

    const comboAgain = orderItems(withoutCombo.body);
    comboAgain.lines = [];
    comboAgain.combos = [
      {
        lineId: before.comboGroups[0].id,
        productId: combo.productId,
        comboRevision: 1,
        quantity: 1,
        selections: combo.redSelections,
      },
    ];
    const restored = await saveItems(
      withoutCombo.body,
      comboAgain,
      before.totalBdt,
    ).expect(200);
    expect(restored.body.lines).toHaveLength(3);
    expect((await stockFor(single)).quantityReserved).toBe(0);
    expect((await stockFor(shared)).quantityReserved).toBe(0);
  });

  it("keeps an Order editable after its saved products leave the catalog", async () => {
    const combo = await createComboFixture(2, 3, "mix_sizes_and_colors");
    const orderId = await createManualComboOrder(
      combo,
      combo.componentSelections,
    );
    const single = await createVariant(3, 400);
    const before = await managedOrder(orderId);
    const items = orderItems(before);
    items.lines.push({ variantId: single, quantity: 2 });
    const added = await saveItems(before, items, before.totalBdt + 800).expect(
      200,
    );
    await database.db
      .update(catalogProduct)
      .set({ isPublished: false })
      .where(eq(catalogProduct.id, combo.productId));
    await database.db
      .update(catalogProductVariant)
      .set({ isActive: false })
      .where(eq(catalogProductVariant.id, single));

    const increase = orderItems(added.body);
    increase.lines[0]!.quantity = 3;
    const blocked = await saveItems(
      added.body,
      increase,
      added.body.totalBdt + 400,
    ).expect(422);
    expect(blocked.body.errorCode).toBe("ORDER_ITEM_VARIANT_UNAVAILABLE");

    const decrease = orderItems(added.body);
    decrease.lines[0]!.quantity = 1;
    const reduced = await saveItems(
      added.body,
      decrease,
      added.body.totalBdt - 400,
    ).expect(200);
    expect(reduced.body.comboGroups).toHaveLength(1);
    expect((await stockFor(single)).quantityReserved).toBe(1);
  });

  it("blocks item edits after a Pathao claim and when a discount would exceed the items", async () => {
    const combo = await createComboFixture(3, 3, "mix_sizes_and_colors");
    const orderId = await createManualComboOrder(
      combo,
      combo.componentSelections,
    );
    const single = await createVariant(2, 100);
    const before = await managedOrder(orderId);
    const discounted = await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${orderId}/discount`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        manualDiscountBdt: 500,
        expectedManualDiscountBdt: 0,
        reason: "Loyal customer",
      })
      .expect(200);
    const cheaper = await saveItems(
      discounted.body,
      { lines: [{ variantId: single, quantity: 1 }], combos: [] },
      before.totalBdt,
    ).expect(409);
    expect(cheaper.body.errorCode).toBe("ORDER_DISCOUNT_EXCEEDS_MERCHANDISE");
    const wrongTotal = await saveItems(
      discounted.body,
      {
        ...orderItems(discounted.body),
        lines: [{ variantId: single, quantity: 1 }],
      },
      discounted.body.totalBdt,
    ).expect(409);
    expect(wrongTotal.body.errorCode).toBe("ORDER_ITEMS_TOTAL_CHANGED");
    expect((await stockFor(single)).quantityReserved).toBe(0);

    await database.db.insert(orderPathaoBookingClaim).values({
      orderId,
      commandId: randomUUID(),
      requestFingerprint: "a".repeat(64),
      status: "booked",
    });
    const booked = await managedOrder(orderId);
    expect(booked.canEditItems).toBe(false);
    const blocked = await saveItems(
      booked,
      orderItems(booked),
      booked.totalBdt,
    ).expect(409);
    expect(blocked.body.errorCode).toBe(
      "ORDER_PATHAO_BOOKING_BLOCKS_ITEM_EDIT",
    );
  });

  it("prices a combo once, reserves its real variants, and charges accepted partial items individually", async () => {
    const combo = await createComboFixture();
    const cart = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/combos`)
      .set("Origin", origin)
      .send({
        revision: 0,
        productId: combo.productId,
        comboRevision: 1,
        selections: combo.componentSelections,
        quantity: 1,
      })
      .expect(201);
    const cartCookie = setCookieHeaders(cart.headers).find((value) =>
      value.startsWith(`${cartCookieName}=`),
    );
    if (!cartCookie) throw new Error("Combo cart did not issue its cookie.");
    const baseCookie = cartCookie.split(";")[0]!;
    expect(cart.body.combos).toHaveLength(1);
    expect(cart.body.lines).toEqual([]);
    const standaloneVariantId = await createVariant(4, 250);
    const mixedCart = await request(app.getHttpServer())
      .put(`${API_V1_BASE_PATH}/cart/lines/${standaloneVariantId}`)
      .set("Origin", origin)
      .set("Cookie", baseCookie)
      .send({ revision: cart.body.revision, quantity: 1 })
      .expect(200);
    const refreshedCartCookie = setCookieHeaders(mixedCart.headers).find(
      (value) => value.startsWith(`${cartCookieName}=`),
    );
    const cookie = refreshedCartCookie
      ? refreshedCartCookie.split(";")[0]!
      : baseCookie;

    const quoteResponse = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/quotes`)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .send(destinationRef())
      .expect(201);
    expect(quoteResponse.body.comboGroups).toHaveLength(1);
    expect(quoteResponse.body.comboGroups[0]).toMatchObject({
      productId: combo.productId,
      quantity: 1,
      unitPriceBdt: combo.priceBdt,
      grossAmountBdt: combo.priceBdt,
    });
    expect(quoteResponse.body.lines).toHaveLength(4);
    expect(
      quoteResponse.body.lines.filter(
        (line: { comboGroupId: string | null }) =>
          line.comboGroupId === quoteResponse.body.comboGroups[0].groupId,
      ),
    ).toHaveLength(3);
    expect(
      quoteResponse.body.lines.some(
        (line: { comboGroupId: string | null }) => line.comboGroupId === null,
      ),
    ).toBe(true);

    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cookie, key);
    const created = await placeOrder(
      checkoutCookie,
      checkoutBody(quoteResponse.body.id),
      key,
    ).expect(201);
    const order = await orderById(created.body.id as string);
    expect(order?.merchandiseGrossBdt).toBe(combo.priceBdt + 250);
    expect(order?.totalBdt).toBe(quoteResponse.body.totalBdt);
    const orderLines = await database.db
      .select()
      .from(customerOrderLine)
      .where(eq(customerOrderLine.orderId, created.body.id as string));
    expect(orderLines).toHaveLength(4);
    for (const variantId of combo.variantIds) {
      expect((await stockFor(variantId)).quantityReserved).toBe(1);
    }
    expect((await stockFor(standaloneVariantId)).quantityReserved).toBe(1);
    const [group] = await database.db
      .select()
      .from(orderComboGroup)
      .where(eq(orderComboGroup.orderId, created.body.id as string));
    if (!group) throw new Error("The combo order group was not saved.");
    const acceptedSelections = combo.componentSelections
      .map((selection, selectionIndex) => {
        const variant = combo.variants.find(
          ({ id }) => id === selection.variantId,
        );
        if (!variant || variant.priceBdt === null) {
          throw new Error("A combo selection needs a saved individual price.");
        }
        return { ...selection, selectionIndex, priceBdt: variant.priceBdt };
      })
      .sort((left, right) => right.priceBdt - left.priceBdt)
      .slice(0, 2);

    await confirmOrder(created.body.id as string);
    await dispatchOrder(created.body.id as string, staff.cookie).expect(201);
    const delivery = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${created.body.id}/fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        outcome: "partially_delivered",
        reason: "Customer accepted two of the three combo items.",
      })
      .expect(201);
    expect(delivery.body.codAmountDueBdt).toBeGreaterThan(0);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${created.body.id}/collection`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        collectedAmountBdt: delivery.body.codAmountDueBdt,
        reason: "Collection must wait until the Combo outcome is final",
      })
      .expect(409);
    const partial = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${created.body.id}/combo-fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        groupId: group.id,
        outcome: "incomplete",
        reason: "Customer accepted two items; one item was unavailable.",
        acceptedComponents: acceptedSelections.map(
          ({ componentId, selectionIndex }) => ({
            componentId,
            selectionIndex,
            quantity: 1,
          }),
        ),
      })
      .expect(201);
    expect(partial.body.comboGroups[0].deliveryOutcome).toBe("incomplete");
    const acceptedSelectionIndexes = new Set(
      acceptedSelections.map(({ selectionIndex }) => selectionIndex),
    );
    const acceptedIndividualPrice = (
      group.selections as Array<{
        selectionIndex: number;
        unitPriceBdt: number;
      }>
    )
      .filter(({ selectionIndex }) =>
        acceptedSelectionIndexes.has(selectionIndex),
      )
      .reduce((total, selection) => total + selection.unitPriceBdt, 0);
    expect(partial.body.codAmountDueBdt).toBe(
      acceptedIndividualPrice +
        250 +
        order!.deliveryAmountBdt -
        order!.manualDiscountBdt,
    );
    expect(partial.body.codAmountDueBdt).toBeGreaterThan(order!.totalBdt);

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${created.body.id}/collection`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        collectedAmountBdt: partial.body.codAmountDueBdt,
        reason: "Collection must wait until the Combo outcome is final",
      })
      .expect(409);

    const returned = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${created.body.id}/fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        outcome: "returned",
        reason: "Remaining parcel returned to sender",
      })
      .expect(201);
    expect(returned.body.fulfillmentStatus).toBe("returned");

    const finalComboOutcome = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${created.body.id}/combo-fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        groupId: group.id,
        outcome: "declined",
        reason: "Customer kept the received items and declined the remainder",
        acceptedComponents: combo.componentSelections
          .slice(0, 2)
          .map(({ componentId }, selectionIndex) => ({
            componentId,
            selectionIndex,
            quantity: 1,
          })),
      })
      .expect(201);
    expect(finalComboOutcome.body.comboGroups[0].deliveryOutcome).toBe(
      "declined",
    );

    const collection = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${created.body.id}/collection`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        collectedAmountBdt: finalComboOutcome.body.codAmountDueBdt,
        reason: "COD verified after final Combo outcome",
      })
      .expect(201);
    expect(collection.body.collectionStatus).toBe("collected");
  });

  it("lists abandoned checkouts by most recent customer activity first", async () => {
    const variantId = await createVariant();
    const draftIds: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const cart = await newGuestCart([variantId]);
      const saved = await request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/checkout-drafts`)
        .set("Origin", origin)
        .set("Cookie", cart.cookie)
        .send({
          recipientName: `Draft Sort ${index}`,
          phone: `0171234567${index}`,
          doorstepDetails: "House 12",
        })
        .expect(201);
      draftIds.push(saved.body.id as string);
    }

    const now = Date.now();
    for (const [index, id] of draftIds.entries()) {
      await database.db
        .update(checkoutDraft)
        .set({ lastCustomerActivityAt: new Date(now - (13 - index) * 60_000) })
        .where(eq(checkoutDraft.id, id));
    }

    const listed = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Cookie", staff.cookie)
      .expect(200);

    expect(listed.body.rows.map((row: { id: string }) => row.id)).toEqual([
      draftIds[2],
      draftIds[1],
      draftIds[0],
    ]);
  });

  it("removes an abandoned draft when the customer places the regular Order", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const saved = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", cart.cookie)
      .send({
        phone: "01712345678",
        recipientName: "Regular buyer",
        doorstepDetails: "House 12",
      })
      .expect(201);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    await placeOrder(checkoutCookie, checkoutBody(quote.id), key).expect(201);
    const [remaining] = await database.db
      .select()
      .from(checkoutDraft)
      .where(eq(checkoutDraft.id, saved.body.id as string));
    expect(remaining).toBeUndefined();
    const lateSave = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", cart.cookie)
      .send({
        phone: "01712345678",
        recipientName: "Regular buyer",
        doorstepDetails: "House 12",
      })
      .expect(201);
    expect(lateSave.body).toEqual({});
    const [resurrected] = await database.db
      .select()
      .from(checkoutDraft)
      .where(eq(checkoutDraft.id, saved.body.id as string));
    expect(resurrected).toBeUndefined();
  });

  it("suppresses abandoned checkouts for a number after a do-not-contact request", async () => {
    const variantId = await createVariant(2);
    const first = await newGuestCart([variantId]);
    const saved = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", first.cookie)
      .send({
        phone: "01812345678",
        recipientName: "Wrong number",
        doorstepDetails: "",
      })
      .expect(201);
    await database.db
      .update(checkoutDraft)
      .set({ lastCustomerActivityAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(checkoutDraft.id, saved.body.id as string));
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${saved.body.id}/call-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "do_not_contact", expectedVersion: saved.body.version })
      .expect(201);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/checkout-drafts/${saved.body.id}`)
      .set("Cookie", staff.cookie)
      .expect(404);
    const second = await newGuestCart([variantId]);
    const blocked = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", second.cookie)
      .send({
        phone: "01812345678",
        recipientName: "New attempt",
        doorstepDetails: "",
      })
      .expect(201);
    expect(blocked.body).toEqual({});
  });

  it("rejects staff conversion when the price changes after the customer agrees", async () => {
    const variantId = await createVariant(2, 250);
    const cart = await newGuestCart([variantId]);
    const saved = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", cart.cookie)
      .send({
        phone: "01912345678",
        recipientName: "Price check",
        doorstepDetails: "House 12",
      })
      .expect(201);
    const id = saved.body.id as string;
    await database.db
      .update(checkoutDraft)
      .set({ lastCustomerActivityAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(checkoutDraft.id, id));
    const interest = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${id}/call-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "interested", expectedVersion: saved.body.version })
      .expect(201);
    const address = checkoutBody(randomUUID()).address;
    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${id}/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ address, expectedVersion: interest.body.version })
      .expect(201);
    await database.db
      .update(catalogProductVariant)
      .set({ priceBdt: 300 })
      .where(eq(catalogProductVariant.id, variantId));
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${id}/create-order`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        address,
        expectedVersion: interest.body.version,
        acceptedTotalBdt: preview.body.totalBdt,
        previewFingerprint: preview.body.fingerprint,
        customerAgreed: true,
      })
      .expect(409);
    expect((await stockFor(variantId)).quantityReserved).toBe(0);
    const [draft] = await database.db
      .select()
      .from(checkoutDraft)
      .where(eq(checkoutDraft.id, id));
    expect(draft).toBeDefined();
  });

  it("hides a guest draft after the guest cart is merged into an account", async () => {
    const variantId = await createVariant(2);
    const mergeCustomer = await account("checkout-draft-merge-customer");
    const guest = await newGuestCart([variantId]);
    const saved = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", guest.cookie)
      .send({
        phone: "01612345678",
        recipientName: "Merged guest",
        doorstepDetails: "",
      })
      .expect(201);
    const [draft] = await database.db
      .select()
      .from(checkoutDraft)
      .where(eq(checkoutDraft.id, saved.body.id as string));
    expect(draft?.guestCartHash).toBeTruthy();
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/cart/merge`)
      .set("Origin", origin)
      .set("Cookie", `${mergeCustomer.cookie}; ${guest.cookie}`)
      .expect(201);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/checkout-drafts/${saved.body.id}`)
      .set("Cookie", staff.cookie)
      .expect(404);
  });

  it("converts a draft once under concurrent staff requests when guest Redis cleanup fails", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const saved = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", cart.cookie)
      .send({
        phone: "01512345678",
        recipientName: "Concurrent guest",
        doorstepDetails: "",
      })
      .expect(201);
    const draftId = saved.body.id as string;
    const [draft] = await database.db
      .select()
      .from(checkoutDraft)
      .where(eq(checkoutDraft.id, draftId));
    await database.db
      .update(checkoutDraft)
      .set({ lastCustomerActivityAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(checkoutDraft.id, draftId));
    const interest = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/call-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "interested", expectedVersion: saved.body.version })
      .expect(201);
    const address = checkoutBody(randomUUID()).address;
    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ address, expectedVersion: interest.body.version })
      .expect(201);
    const orderInput = {
      address,
      expectedVersion: interest.body.version,
      acceptedTotalBdt: preview.body.totalBdt,
      previewFingerprint: preview.body.fingerprint,
      customerAgreed: true,
    };
    const cartService = app.get(CartService);
    const cleanup = vi
      .spyOn(cartService, "clearGuestCartAfterCheckout")
      .mockResolvedValueOnce("unavailable");
    const [first, second] = await Promise.all([
      request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/create-order`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send(orderInput),
      request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/create-order`)
        .set("Origin", origin)
        .set("Cookie", secondStaff.cookie)
        .send(orderInput),
    ]);
    cleanup.mockRestore();
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.id).toBe(second.body.id);
    expect((await stockFor(variantId)).quantityReserved).toBe(1);
    const [draftAfterConversion] = await database.db
      .select()
      .from(checkoutDraft)
      .where(eq(checkoutDraft.id, draftId));
    expect(draftAfterConversion).toBeUndefined();
    const [receipt] = await database.db
      .select()
      .from(guestCartRevisionReceipt)
      .where(
        and(
          eq(guestCartRevisionReceipt.guestCartHash, draft!.guestCartHash!),
          eq(guestCartRevisionReceipt.guestRevision, draft!.cartRevision),
        ),
      );
    expect(receipt).toBeDefined();
  });

  it("allows either customer checkout or staff conversion to win, but creates only one Order", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const saved = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", cart.cookie)
      .send({
        phone: "01412345678",
        recipientName: "Checkout race",
        doorstepDetails: "House 12",
      })
      .expect(201);
    const draftId = saved.body.id as string;
    const [draft] = await database.db
      .select()
      .from(checkoutDraft)
      .where(eq(checkoutDraft.id, draftId));
    await database.db
      .update(checkoutDraft)
      .set({ lastCustomerActivityAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(checkoutDraft.id, draftId));
    const interest = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/call-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "interested", expectedVersion: saved.body.version })
      .expect(201);
    const address = checkoutBody(randomUUID()).address;
    const preview = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ address, expectedVersion: interest.body.version })
      .expect(201);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const [staffResult, customerResult] = await Promise.all([
      request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/checkout-drafts/${draftId}/create-order`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({
          address,
          expectedVersion: interest.body.version,
          acceptedTotalBdt: preview.body.totalBdt,
          previewFingerprint: preview.body.fingerprint,
          customerAgreed: true,
        }),
      placeOrder(checkoutCookie, checkoutBody(quote.id), key),
    ]);
    expect(
      [staffResult.status, customerResult.status].sort(
        (left, right) => left - right,
      ),
    ).toEqual([201, 409]);
    const [savedOrder] = await database.db
      .select()
      .from(customerOrder)
      .where(
        and(
          eq(customerOrder.guestCartHash, draft!.guestCartHash!),
          eq(customerOrder.cartRevision, draft!.cartRevision),
        ),
      );
    expect(savedOrder).toBeDefined();
    expect((await stockFor(variantId)).quantityReserved).toBe(1);
  });

  it("stores a normalized address snapshot while keeping checkout retries idempotent", async () => {
    const legacyKey =
      process.env.ORDER_PII_ENCRYPTION_KEY ??
      (
        JSON.parse(process.env.ORDER_PII_KEYRING ?? "{}") as {
          keys?: Record<string, string>;
        }
      ).keys?.legacy;
    expect(legacyKey).toBeTruthy();
    delete process.env.ORDER_PII_ENCRYPTION_KEY;
    const orderPiiKeys = {
      legacy: legacyKey!,
      rotation_a: randomBytes(32).toString("base64url"),
      rotation_b: randomBytes(32).toString("base64url"),
    };
    for (const [keyId, key] of Object.entries(orderPiiKeys)) {
      retainedOrderPiiKeys.set(keyId, key);
    }
    process.env.ORDER_PII_KEYRING = JSON.stringify({
      activeKeyId: "rotation_a",
      keys: orderPiiKeys,
    });

    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const response = await placeOrder(
      checkoutCookie,
      checkoutBody(quote.id),
      key,
    ).expect(201);
    expect(response.body).toMatchObject({
      reference: expect.stringMatching(/^ORD-[0-9]{3}-[0-9]{5}$/),
      status: "pending",
      paymentMethod: "cod",
      collectionStatus: "uncollected",
      fulfillmentStatus: "not_started",
      codAmountDueBdt: quote.totalBdt,
      replayed: false,
    });
    expect(response.body).not.toHaveProperty("serviceability");
    expect(JSON.stringify(response.body)).not.toContain("01712345678");
    const cookieValue = setCookieHeaders(response.headers).find((value) =>
      value.startsWith(`aaraj_order_${response.body.id}=`),
    );
    expect(cookieValue).toContain("HttpOnly");
    expect(cookieValue?.toLowerCase()).toContain("samesite=lax");
    expect(cookieValue).toContain(`/api/v1/orders/${response.body.id}`);
    const guestCookie = cookieValue!.split(";")[0]!;
    expect(setCookieHeaders(response.headers)).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`aaraj_order_attempt_${key}=`),
      ]),
    );
    const stored = await orderById(response.body.id);
    expect(stored?.guestAccessTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored?.addressSnapshot).toMatchObject({
      version: 3,
      keyId: "rotation_a",
    });
    expect(JSON.stringify(stored?.addressSnapshot)).not.toContain(
      "E2E Recipient",
    );
    expect(
      decryptOrderAddressSnapshot(response.body.id, stored?.addressSnapshot),
    ).toMatchObject({
      recipientName: "E2E Recipient",
      phone: "+8801712345678",
    });
    const [expiry] = await database.db
      .select({
        days: sql<number>`extract(epoch from (${customerOrder.guestAccessExpiresAt} - ${customerOrder.createdAt})) / 86400`,
      })
      .from(customerOrder)
      .where(eq(customerOrder.id, response.body.id));
    expect(Number(expiry?.days)).toBe(30);
    expect(await stockFor(variantId)).toEqual({
      variantId,
      quantityOnHand: 2,
      quantityReserved: 1,
      updatedAt: expect.any(Date),
    });
    const reservation = await database.db
      .select()
      .from(inventoryStockReservation)
      .where(eq(inventoryStockReservation.id, stored!.reservationId));
    expect(reservation[0]?.status).toBe("held");
    const privateOrder = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${response.body.id}`)
      .set("Cookie", guestCookie)
      .expect(200);
    expect(privateOrder.body.address).toMatchObject({
      recipientName: "E2E Recipient",
      phone: "+8801712345678",
    });

    process.env.ORDER_PII_KEYRING = JSON.stringify({
      activeKeyId: "rotation_b",
      keys: orderPiiKeys,
    });
    const rotatedPrivateOrder = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${response.body.id}`)
      .set("Cookie", guestCookie)
      .expect(200);
    expect(rotatedPrivateOrder.body.address).toMatchObject({
      recipientName: "E2E Recipient",
      phone: "+8801712345678",
    });
    const rotatedReplay = await placeOrder(
      checkoutCookie,
      checkoutBody(quote.id),
      key,
    ).expect(201);
    expect(rotatedReplay.body).toMatchObject({
      id: response.body.id,
      replayed: true,
    });

    const rotatedVariantId = await createVariant(1);
    const rotatedCart = await newGuestCart([rotatedVariantId]);
    const rotatedQuote = await createQuote(rotatedCart.cookie);
    const rotatedKey = randomUUID();
    const rotatedCheckoutCookie = await prepareGuestCheckout(
      rotatedCart.cookie,
      rotatedKey,
    );
    const rotatedOrder = await placeOrder(
      rotatedCheckoutCookie,
      checkoutBody(rotatedQuote.id),
      rotatedKey,
    ).expect(201);
    const rotatedStored = await orderById(rotatedOrder.body.id);
    expect(rotatedStored?.addressSnapshot).toMatchObject({
      version: 3,
      keyId: "rotation_b",
    });
    expect(
      decryptOrderAddressSnapshot(
        rotatedOrder.body.id,
        rotatedStored?.addressSnapshot,
      ),
    ).toMatchObject({
      recipientName: "E2E Recipient",
      phone: "+8801712345678",
    });

    expect(
      setCookieHeaders(response.headers).find((value) =>
        value.startsWith(`aaraj_order_attempt_${key}=`),
      ),
    ).toMatch(new RegExp(`^aaraj_order_attempt_${key}=;`));
    const replay = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/checkout/replay`)
      .set("Origin", origin)
      .set("Cookie", checkoutCookie)
      .set("Idempotency-Key", key)
      .expect(200);
    expect(replay.body).toMatchObject({ id: response.body.id, replayed: true });
    expect((await stockFor(variantId)).quantityReserved).toBe(1);
  });

  it("creates an authenticated Order owned by the signed-in customer", async () => {
    const variantId = await createVariant(1);
    await addCustomerLines([variantId]);
    const quote = await createQuote(customer.cookie);
    const response = await placeOrder(
      customer.cookie,
      checkoutBody(quote.id),
    ).expect(201);
    expect(setCookieHeaders(response.headers)).not.toEqual(
      expect.arrayContaining([expect.stringContaining("aaraj_order_")]),
    );
    expect((await orderById(response.body.id))?.customerId).toBe(customer.id);
    expect((await stockFor(variantId)).quantityReserved).toBe(1);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${response.body.id}`)
      .set("Cookie", customer.cookie)
      .expect(200);
  });

  it("builds the customer directory from placed orders without merging guest contacts", async () => {
    useAvailableOrderPiiTestKeys();
    const buyer = await account("directory-buyer");
    for (const recipientName of [
      "Directory Receiver One",
      "Directory Receiver Two",
    ]) {
      const variantId = await createVariant(1);
      const currentCart = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/cart`)
        .set("Cookie", buyer.cookie)
        .expect(200);
      await request(app.getHttpServer())
        .put(`${API_V1_BASE_PATH}/cart/lines/${variantId}`)
        .set("Origin", origin)
        .set("Cookie", buyer.cookie)
        .send({ revision: currentCart.body.revision, quantity: 1 })
        .expect(200);
      const quote = await createQuote(buyer.cookie);
      await placeOrder(
        buyer.cookie,
        checkoutBody(quote.id, {
          recipientName,
          phone: "01711112222",
        }),
      ).expect(201);
    }

    const guestOne = await createGuestOrder(1, {
      recipientName: "Shared Phone Guest One",
      phone: "01799887766",
    });
    const guestTwo = await createGuestOrder(1, {
      recipientName: "Shared Phone Guest Two",
      phone: "01799887766",
    });

    const unplacedCart = await newGuestCart([await createVariant(1)]);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/checkout-drafts`)
      .set("Origin", origin)
      .set("Cookie", unplacedCart.cookie)
      .send({
        recipientName: "Unplaced Directory Contact",
        phone: "01733334444",
        doorstepDetails: "House 12, Road 5",
      })
      .expect(201);

    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/customers/manage`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/customers/manage`)
      .set("Cookie", customer.cookie)
      .expect(403);

    const directoryResults = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/customers/manage?limit=3`)
      .set("Cookie", staff.cookie)
      .expect(200);
    const accountRow = directoryResults.body.rows.find(
      (row: { id: string }) => row.id === `account_${buyer.id}`,
    );
    expect(accountRow).toMatchObject({
      identityType: "account",
      orderCount: 2,
      latestRecipientPhone: "+8801711112222",
    });

    const matchingGuests = directoryResults.body.rows.filter(
      (row: { id: string }) =>
        row.id === `guest_${guestOne.id}` || row.id === `guest_${guestTwo.id}`,
    );
    expect(matchingGuests).toHaveLength(2);
    expect(
      matchingGuests.map((row: { orderCount: number }) => row.orderCount),
    ).toEqual([1, 1]);

    const managedAccountOrders = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage`)
      .set("Cookie", staff.cookie)
      .query({ limit: 10, search: "01711112222" })
      .expect(200);
    expect(managedAccountOrders.body.rows).toHaveLength(2);
    expect(
      managedAccountOrders.body.rows.map(
        (row: { customerCompletedOrderCount: number }) =>
          row.customerCompletedOrderCount,
      ),
    ).toEqual([0, 0]);

    const managedGuestOrders = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage`)
      .set("Cookie", staff.cookie)
      .query({ limit: 10, search: "01799887766" })
      .expect(200);
    expect(managedGuestOrders.body.rows).toHaveLength(2);
    expect(
      managedGuestOrders.body.rows.map(
        (row: { customerCompletedOrderCount: number }) =>
          row.customerCompletedOrderCount,
      ),
    ).toEqual([0, 0]);

    const recipientSearch = await request(app.getHttpServer())
      .get(
        `${API_V1_BASE_PATH}/customers/manage?search=Directory%20Receiver%20Two`,
      )
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(
      recipientSearch.body.rows.map((row: { id: string }) => row.id),
    ).toEqual([`account_${buyer.id}`]);

    const substringSearch = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/customers/manage?search=Receiver%20Two`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(substringSearch.body.rows).toEqual([]);

    const phoneSearch = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/customers/manage?search=01799887766`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(
      phoneSearch.body.rows.map((row: { id: string }) => row.id).sort(),
    ).toEqual([`guest_${guestOne.id}`, `guest_${guestTwo.id}`].sort());

    const accountOrders = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/customers/manage/account_${buyer.id}/orders`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(accountOrders.body.rows).toHaveLength(2);
    await request(app.getHttpServer())
      .get(
        `${API_V1_BASE_PATH}/customers/manage/account_${buyer.id}/orders?limit=2&offset=2`,
      )
      .set("Cookie", staff.cookie)
      .expect(200)
      .expect(({ body }) => expect(body.rows).toEqual([]));
    const guestOrders = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/customers/manage/guest_${guestOne.id}/orders`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(guestOrders.body.rows).toHaveLength(1);

    expect(
      directoryResults.body.rows.some(
        (row: { latestRecipientName: string }) =>
          row.latestRecipientName === "Unplaced Directory Contact",
      ),
    ).toBe(false);
  });

  it("serializes competing checkouts for the final unit so one wins", async () => {
    const variantId = await createVariant(1);
    const firstCart = await newGuestCart([variantId]);
    const secondCart = await newGuestCart([variantId]);
    const firstQuote = await createQuote(firstCart.cookie);
    const secondQuote = await createQuote(secondCart.cookie);
    const firstKey = randomUUID();
    const secondKey = randomUUID();
    const firstCookie = await prepareGuestCheckout(firstCart.cookie, firstKey);
    const secondCookie = await prepareGuestCheckout(
      secondCart.cookie,
      secondKey,
    );
    const [first, second] = await Promise.all([
      placeOrder(firstCookie, checkoutBody(firstQuote.id), firstKey),
      placeOrder(secondCookie, checkoutBody(secondQuote.id), secondKey),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    expect((await stockFor(variantId)).quantityReserved).toBe(1);
    const acceptedCount = await database.db
      .select({ count: sql<number>`count(*)` })
      .from(customerOrder)
      .where(inArray(customerOrder.quoteId, [firstQuote.id, secondQuote.id]));
    expect(Number(acceptedCount[0]?.count)).toBe(1);
  });

  it("rolls back every line and the Order if any variant lacks stock", async () => {
    const availableVariant = await createVariant(1);
    const shortVariant = await createVariant(1);
    const cart = await newGuestCart([availableVariant, shortVariant]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);

    await database.db
      .update(inventoryStockBalance)
      .set({ quantityReserved: 1 })
      .where(eq(inventoryStockBalance.variantId, shortVariant));

    await placeOrder(checkoutCookie, checkoutBody(quote.id), key).expect(409);
    expect((await stockFor(availableVariant)).quantityReserved).toBe(0);
    expect((await stockFor(shortVariant)).quantityReserved).toBe(1);
    expect(
      await database.db
        .select()
        .from(customerOrder)
        .where(eq(customerOrder.quoteId, quote.id)),
    ).toHaveLength(0);
  });

  it("returns one Order for repeated idempotent submissions and conflicts on changed payload", async () => {
    const variantId = await createVariant(3);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const input = checkoutBody(quote.id);
    const [first, duplicate] = await Promise.all([
      placeOrder(checkoutCookie, input, key),
      placeOrder(checkoutCookie, input, key),
    ]);
    expect(first.status).toBe(201);
    expect(duplicate.status).toBe(201);
    expect(first.body.id).toBe(duplicate.body.id);
    expect(
      [first.body.replayed, duplicate.body.replayed].sort(
        (a, b) => Number(a) - Number(b),
      ),
    ).toEqual([false, true]);
    expect((await stockFor(variantId)).quantityReserved).toBe(1);
    await placeOrder(
      checkoutCookie,
      checkoutBody(quote.id, {
        doorstepDetails: "House 14, Road 6, near the lake",
      }),
      key,
    ).expect(409);
    expect(
      await database.db
        .select()
        .from(orderIdempotency)
        .where(eq(orderIdempotency.orderId, first.body.id)),
    ).toHaveLength(1);
  });

  it("rolls back stock reservation when the annual Order reference limit is reached", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const year = Number(bangladeshBusinessDate().slice(0, 4));
    const [priorCounter] = await database.db
      .select()
      .from(orderReferenceCounter)
      .where(eq(orderReferenceCounter.year, year));
    try {
      await database.db
        .insert(orderReferenceCounter)
        .values({ year, lastNumber: 99_999 })
        .onConflictDoUpdate({
          target: orderReferenceCounter.year,
          set: { lastNumber: 99_999 },
        });

      const response = await placeOrder(
        checkoutCookie,
        checkoutBody(quote.id),
        key,
      ).expect(503);
      expect(response.body.errorCode).toBe("ORDER_REFERENCE_CAPACITY_REACHED");
      expect(await stockFor(variantId)).toMatchObject({
        quantityOnHand: 2,
        quantityReserved: 0,
      });
      expect(
        await database.db
          .select()
          .from(customerOrder)
          .where(eq(customerOrder.quoteId, quote.id)),
      ).toHaveLength(0);
      const [counter] = await database.db
        .select()
        .from(orderReferenceCounter)
        .where(eq(orderReferenceCounter.year, year));
      expect(counter?.lastNumber).toBe(99_999);
    } finally {
      if (priorCounter) {
        await database.db
          .update(orderReferenceCounter)
          .set({ lastNumber: priorCounter.lastNumber })
          .where(eq(orderReferenceCounter.year, year));
      } else {
        await database.db
          .delete(orderReferenceCounter)
          .where(eq(orderReferenceCounter.year, year));
      }
    }
  });

  it("rejects stale, expired and cart-changed quotes without reserving stock", async () => {
    const staleVariant = await createVariant(2);
    const staleCart = await newGuestCart([staleVariant]);
    const staleQuote = await createQuote(staleCart.cookie);
    const staleKey = randomUUID();
    const staleCookie = await prepareGuestCheckout(staleCart.cookie, staleKey);
    await database.db
      .update(catalogProductVariant)
      .set({ priceBdt: 999 })
      .where(eq(catalogProductVariant.id, staleVariant));
    await placeOrder(staleCookie, checkoutBody(staleQuote.id), staleKey).expect(
      409,
    );
    expect((await stockFor(staleVariant)).quantityReserved).toBe(0);

    const expiredVariant = await createVariant(2);
    const expiredCart = await newGuestCart([expiredVariant]);
    const expiredQuote = await createQuote(expiredCart.cookie);
    const expiredKey = randomUUID();
    const expiredCookie = await prepareGuestCheckout(
      expiredCart.cookie,
      expiredKey,
    );
    const [sourceQuote] = await database.db
      .select()
      .from(quoteSnapshot)
      .where(eq(quoteSnapshot.id, expiredQuote.id));
    if (!sourceQuote) throw new Error("Quote fixture is missing.");
    const { id: _sourceQuoteId, ...expiredSnapshot } = sourceQuote;
    const expiredCreatedAt = new Date(Date.now() - 16 * 60 * 1000);
    const [pastQuote] = await database.db
      .insert(quoteSnapshot)
      .values({
        ...expiredSnapshot,
        createdAt: expiredCreatedAt,
        expiresAt: new Date(expiredCreatedAt.getTime() + 15 * 60 * 1000),
      })
      .returning({ id: quoteSnapshot.id });
    if (!pastQuote)
      throw new Error("Expired quote fixture could not be created.");
    await placeOrder(
      expiredCookie,
      checkoutBody(pastQuote.id),
      expiredKey,
    ).expect(409);
    expect((await stockFor(expiredVariant)).quantityReserved).toBe(0);

    const changedVariant = await createVariant(2);
    const changedCart = await newGuestCart([changedVariant]);
    const changedQuote = await createQuote(changedCart.cookie);
    const changedKey = randomUUID();
    const changedCookie = await prepareGuestCheckout(
      changedCart.cookie,
      changedKey,
    );
    await request(app.getHttpServer())
      .put(`${API_V1_BASE_PATH}/cart/lines/${changedVariant}`)
      .set("Origin", origin)
      .set("Cookie", changedCart.cookie)
      .send({ revision: changedCart.revision, quantity: 2 })
      .expect(200);
    await placeOrder(
      changedCookie,
      checkoutBody(changedQuote.id),
      changedKey,
    ).expect(409);
    expect((await stockFor(changedVariant)).quantityReserved).toBe(0);
  });

  it("rechecks the newest quote at the order transaction boundary", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const quoteService = app.get(QuoteService);
    const getCurrentForCheckout =
      quoteService.getCurrentForCheckout.bind(quoteService);
    const preflight = vi
      .spyOn(quoteService, "getCurrentForCheckout")
      .mockImplementationOnce(async (...args) => {
        const current = await getCurrentForCheckout(...args);
        await createQuote(cart.cookie);
        return current;
      });

    try {
      const response = await placeOrder(
        checkoutCookie,
        checkoutBody(quote.id),
        key,
      ).expect(409);
      expect(response.body.errorCode).toBe("QUOTE_STALE");
      expect((await stockFor(variantId)).quantityReserved).toBe(0);
      expect(
        await database.db
          .select()
          .from(customerOrder)
          .where(eq(customerOrder.quoteId, quote.id)),
      ).toHaveLength(0);
    } finally {
      preflight.mockRestore();
    }
  });

  it("rejects a guest cart change between checkout preflight and commit", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const quoteService = app.get(QuoteService);
    const lockAndValidate =
      quoteService.lockAndValidateForOrderCheckout.bind(quoteService);
    const finalValidation = vi
      .spyOn(quoteService, "lockAndValidateForOrderCheckout")
      .mockImplementationOnce(async (...args) => {
        await request(app.getHttpServer())
          .put(`${API_V1_BASE_PATH}/cart/lines/${variantId}`)
          .set("Origin", origin)
          .set("Cookie", cart.cookie)
          .send({ revision: cart.revision, quantity: 2 })
          .expect(200);
        return lockAndValidate(...args);
      });

    try {
      const response = await placeOrder(
        checkoutCookie,
        checkoutBody(quote.id),
        key,
      ).expect(409);
      expect(response.body.errorCode).toBe("CART_REVISION_STALE");
      expect((await stockFor(variantId)).quantityReserved).toBe(0);
      expect(
        await database.db
          .select()
          .from(customerOrder)
          .where(eq(customerOrder.quoteId, quote.id)),
      ).toHaveLength(0);
    } finally {
      finalValidation.mockRestore();
    }
  });

  it("rechecks delivery pricing at the order transaction boundary", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const [snapshot] = await database.db
      .select({
        tariffVersion: quoteSnapshot.deliveryTariffVersion,
        geographyVersion: quoteSnapshot.geographyVersion,
        districtId: quoteSnapshot.districtId,
      })
      .from(quoteSnapshot)
      .where(eq(quoteSnapshot.id, quote.id));
    if (!snapshot) throw new Error("Quote fixture is missing.");
    const [districtRate] = await database.db
      .select()
      .from(deliveryTariffDistrict)
      .where(
        and(
          eq(deliveryTariffDistrict.tariffVersion, snapshot.tariffVersion),
          eq(
            deliveryTariffDistrict.geographyVersion,
            snapshot.geographyVersion,
          ),
          eq(deliveryTariffDistrict.districtId, snapshot.districtId),
        ),
      );
    if (!districtRate) throw new Error("Delivery rate fixture is missing.");

    const quoteService = app.get(QuoteService);
    const getCurrentForCheckout =
      quoteService.getCurrentForCheckout.bind(quoteService);
    const preflight = vi
      .spyOn(quoteService, "getCurrentForCheckout")
      .mockImplementationOnce(async (...args) => {
        const current = await getCurrentForCheckout(...args);
        await database.db
          .update(deliveryTariffDistrict)
          .set({ feeBdt: districtRate.feeBdt + 1 })
          .where(
            and(
              eq(
                deliveryTariffDistrict.tariffVersion,
                districtRate.tariffVersion,
              ),
              eq(
                deliveryTariffDistrict.geographyVersion,
                districtRate.geographyVersion,
              ),
              eq(deliveryTariffDistrict.districtId, districtRate.districtId),
            ),
          );
        return current;
      });

    try {
      const response = await placeOrder(
        checkoutCookie,
        checkoutBody(quote.id),
        key,
      ).expect(409);
      expect(response.body.errorCode).toBe("QUOTE_STALE");
      expect((await stockFor(variantId)).quantityReserved).toBe(0);
      expect(
        await database.db
          .select()
          .from(customerOrder)
          .where(eq(customerOrder.quoteId, quote.id)),
      ).toHaveLength(0);
    } finally {
      preflight.mockRestore();
      await database.db
        .update(deliveryTariffDistrict)
        .set({ feeBdt: districtRate.feeBdt })
        .where(
          and(
            eq(
              deliveryTariffDistrict.tariffVersion,
              districtRate.tariffVersion,
            ),
            eq(
              deliveryTariffDistrict.geographyVersion,
              districtRate.geographyVersion,
            ),
            eq(deliveryTariffDistrict.districtId, districtRate.districtId),
          ),
        );
    }
  });

  it("retries durable guest cart cleanup on idempotent checkout replay", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const redis = getRedisClient();
    const originalEval = redis.eval.bind(redis);
    const guestCartKeyPrefix =
      process.env.CART_REDIS_KEY_PREFIX?.trim() || "aaraj:cart:guest:";
    let injectedFailure = false;
    const cleanupFailure = vi
      .spyOn(redis, "eval")
      .mockImplementation((...args) => {
        const keyArgument = args[2];
        if (
          !injectedFailure &&
          typeof keyArgument === "string" &&
          keyArgument.startsWith(guestCartKeyPrefix)
        ) {
          injectedFailure = true;
          return Promise.reject(new Error("Injected guest-cart Redis outage"));
        }
        return originalEval(...args);
      });

    try {
      const interrupted = await placeOrder(
        checkoutCookie,
        checkoutBody(quote.id),
        key,
      ).expect(503);
      expect(interrupted.body.errorCode).toBe("ORDER_CART_CLEANUP_PENDING");
      const created = await database.db
        .select()
        .from(customerOrder)
        .where(eq(customerOrder.quoteId, quote.id));
      expect(created).toHaveLength(1);
      expect((await stockFor(variantId)).quantityReserved).toBe(1);

      const replay = await placeOrder(
        checkoutCookie,
        checkoutBody(quote.id),
        key,
      ).expect(201);
      expect(replay.body).toMatchObject({ id: created[0]?.id, replayed: true });
      expect((await stockFor(variantId)).quantityReserved).toBe(1);
      const clearedCart = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/cart`)
        .set("Cookie", cart.cookie)
        .expect(200);
      expect(clearedCart.body.lines).toEqual([]);
    } finally {
      cleanupFailure.mockRestore();
    }
  });

  it("rejects invalid Bangladesh addresses and geography without creating an Order", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const invalidPhoneKey = randomUUID();
    const invalidPhoneCookie = await prepareGuestCheckout(
      cart.cookie,
      invalidPhoneKey,
    );
    await placeOrder(
      invalidPhoneCookie,
      checkoutBody(quote.id, { phone: "1234567" }),
      invalidPhoneKey,
    ).expect(422);
    const invalidGeographyKey = randomUUID();
    const invalidGeographyCookie = await prepareGuestCheckout(
      cart.cookie,
      invalidGeographyKey,
    );
    await placeOrder(
      invalidGeographyCookie,
      checkoutBody(quote.id, { districtId: randomUUID() }),
      invalidGeographyKey,
    ).expect(400);
    expect(
      await database.db
        .select()
        .from(customerOrder)
        .where(eq(customerOrder.quoteId, quote.id)),
    ).toHaveLength(0);
    expect((await stockFor(variantId)).quantityReserved).toBe(0);
  });

  it("hides guest Orders from other owners and denies access without the order cookie", async () => {
    const variantId = await createVariant(1);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const created = await placeOrder(
      checkoutCookie,
      checkoutBody(quote.id),
      key,
    ).expect(201);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${created.body.id}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${created.body.id}`)
      .set("Cookie", customer.cookie)
      .expect(404);
  });

  it("does not recreate or recover guest access after its credential is lost", async () => {
    const variantId = await createVariant(1);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    await placeOrder(checkoutCookie, checkoutBody(quote.id), key).expect(201);

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/checkout-access`)
      .set("Origin", origin)
      .set("Cookie", cart.cookie)
      .set("Idempotency-Key", key)
      .expect(409)
      .expect(({ body }) => {
        expect(body.errorCode).toBe("ORDER_ACCESS_UNAVAILABLE");
      });
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/checkout/replay`)
      .set("Origin", origin)
      .set("Cookie", cart.cookie)
      .set("Idempotency-Key", key)
      .expect(409)
      .expect(({ body }) => {
        expect(body.errorCode).toBe("ORDER_ACCESS_UNAVAILABLE");
      });
  });

  it("keeps Order prices immutable after Catalog price changes and never consumes stock on creation", async () => {
    const variantId = await createVariant(2, 333);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const created = await placeOrder(
      checkoutCookie,
      checkoutBody(quote.id),
      key,
    ).expect(201);
    await database.db
      .update(catalogProductVariant)
      .set({ priceBdt: 777 })
      .where(eq(catalogProductVariant.id, variantId));
    const cookieValue = setCookieHeaders(created.headers)
      .find((value) => value.startsWith(`aaraj_order_${created.body.id}=`))!
      .split(";")[0]!;
    const privateOrder = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${created.body.id}`)
      .set("Cookie", cookieValue)
      .expect(200);
    expect(privateOrder.body.lines[0].unitPriceBdt).toBe(333);
    expect(privateOrder.body.lines[0].compareAtPriceBdt).toBe(1333);
    expect(privateOrder.body.totalBdt).toBe(quote.totalBdt);
    expect((await stockFor(variantId)).quantityOnHand).toBe(2);
    expect((await stockFor(variantId)).quantityReserved).toBe(1);
    expect(privateOrder.body.collectionStatus).toBe("uncollected");
    expect(privateOrder.body.fulfillmentStatus).toBe("not_started");
  });

  it("uses the status PATCH to cancel a pending order and releases stock", async () => {
    const variantId = await createVariant(2);
    const cart = await newGuestCart([variantId]);
    const quote = await createQuote(cart.cookie);
    const key = randomUUID();
    const checkoutCookie = await prepareGuestCheckout(cart.cookie, key);
    const created = await placeOrder(
      checkoutCookie,
      checkoutBody(quote.id),
      key,
    ).expect(201);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage`)
      .set("Cookie", customer.cookie)
      .expect(403);
    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${created.body.id}/status`)
      .set("Origin", origin)
      .set("Cookie", customer.cookie)
      .send({ status: "confirmed" })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${created.body.id}/status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        status: "cancelled",
        reason: "Courier does not cover area",
      })
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe("cancelled");
        expect(body.fulfillmentStatus).toBe("cancelled");
        expect(body.cancellationReason).toBe("staff_cancelled");
        expect(body.cancelledAt).toBeTruthy();
      });
    expect((await stockFor(variantId)).quantityReserved).toBe(0);
  });

  it("manages pending orders and holds through one audited PATCH flow", async () => {
    const fixture = await createGuestOrder();
    const statusUrl = `${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`;

    await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", customer.cookie)
      .send({ status: "on_hold" })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "rejected", reason: "The old status is unsupported" })
      .expect(400);

    const heldPending = await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "on_hold", reason: "Customer asked us to call tomorrow" })
      .expect(200);
    expect(heldPending.body).toMatchObject({
      status: "on_hold",
      fulfillmentStatus: "not_started",
    });
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);

    const confirmed = await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "confirmed", reason: "Customer confirmed by phone" })
      .expect(200);
    expect(confirmed.body).toMatchObject({
      status: "confirmed",
      fulfillmentStatus: "awaiting_dispatch",
    });

    const heldConfirmed = await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        status: "on_hold",
        reason: "Customer asked us to pause dispatch",
      })
      .expect(200);
    expect(heldConfirmed.body.status).toBe("on_hold");
    expect(heldConfirmed.body.fulfillmentStatus).toBe("awaiting_dispatch");

    const resumed = await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "confirmed", reason: "Customer reconfirmed by phone" })
      .expect(200);
    expect(resumed.body.status).toBe("confirmed");
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
  });

  it("returns an unbooked confirmed Order to pending and blocks it after a Pathao claim", async () => {
    const fixture = await createGuestOrder(1);
    await confirmOrder(fixture.id);
    const statusUrl = `${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`;
    const confirmed = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(confirmed.body.availableStatusActions).toContain("pending");

    const pending = await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        status: "pending",
        reason: "Customer requested a callback before reconfirming",
      })
      .expect(200);
    expect(pending.body).toMatchObject({
      status: "pending",
      fulfillmentStatus: "not_started",
      cancellationReason: null,
    });
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);

    const [audit] = await database.db
      .select({ reason: auditEvent.reason, metadata: auditEvent.metadata })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.subjectId, fixture.id),
          eq(auditEvent.eventType, "commerce.cod_order_returned_to_pending"),
        ),
      );
    expect(audit).toMatchObject({
      reason: "Customer requested a callback before reconfirming",
      metadata: { previousStatus: "confirmed", status: "pending" },
    });

    await confirmOrder(fixture.id);
    await database.db.insert(orderPathaoBookingClaim).values({
      orderId: fixture.id,
      commandId: randomUUID(),
      requestFingerprint: "c".repeat(64),
      status: "booked",
    });
    const claimed = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(claimed.body.availableStatusActions).not.toContain("pending");

    const blocked = await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "pending", reason: "Must stay locked after booking" })
      .expect(409);
    expect(blocked.body.errorCode).toBe(
      "ORDER_PATHAO_BOOKING_REQUIRES_RECONCILIATION",
    );
    expect((await orderById(fixture.id))?.status).toBe("confirmed");
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
  });

  it("adds a zero-priced catalog item to a pending Order and reserves its stock", async () => {
    const fixture = await createGuestOrder(4);
    const freeVariantId = await createVariant(3, 0);
    const before = await managedOrder(fixture.id);
    const items = orderItems(before);
    items.lines.push({ variantId: freeVariantId, quantity: 1 });
    const response = await saveItems(before, items, before.totalBdt).expect(
      200,
    );

    expect(response.body).toMatchObject({
      status: "pending",
      canEditItems: true,
      merchandiseGrossBdt: before.merchandiseGrossBdt,
      totalBdt: before.totalBdt,
      codAmountDueBdt: before.codAmountDueBdt,
    });
    expect(response.body.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          variantId: freeVariantId,
          quantity: 1,
          unitPriceBdt: 0,
          grossAmountBdt: 0,
        }),
      ]),
    );
    expect((await stockFor(freeVariantId)).quantityReserved).toBe(1);
  });

  it("updates and removes a manual discount while keeping COD, customer details, stock, and audit in sync", async () => {
    const fixture = await createGuestOrder(4);
    const before = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    const merchandiseGrossBdt = before.body.merchandiseGrossBdt as number;
    const deliveryAmountBdt = before.body.delivery.grossAmountBdt as number;
    const initialStock = await stockFor(fixture.variantId);
    expect(before.body).toMatchObject({
      manualDiscountBdt: 0,
      totalBdt: merchandiseGrossBdt + deliveryAmountBdt,
      codAmountDueBdt: merchandiseGrossBdt + deliveryAmountBdt,
      canEditDiscount: true,
    });

    const applied = await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/discount`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        manualDiscountBdt: 100,
        expectedManualDiscountBdt: 0,
        reason: "Customer requested a phone discount",
      })
      .expect(200);
    expect(applied.body).toMatchObject({
      manualDiscountBdt: 100,
      totalBdt: merchandiseGrossBdt + deliveryAmountBdt - 100,
      codAmountDueBdt: merchandiseGrossBdt + deliveryAmountBdt - 100,
      canEditDiscount: true,
    });
    expect((await orderById(fixture.id))?.manualDiscountBdt).toBe(100);
    expect(await stockFor(fixture.variantId)).toEqual(initialStock);

    const customerOrder = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${fixture.id}`)
      .set("Cookie", fixture.cookie)
      .expect(200);
    expect(customerOrder.body).toMatchObject({
      manualDiscountBdt: 100,
      totalBdt: applied.body.totalBdt,
      codAmountDueBdt: applied.body.codAmountDueBdt,
    });

    const [discountAudit] = await database.db
      .select({
        actorId: auditEvent.actorId,
        reason: auditEvent.reason,
        metadata: auditEvent.metadata,
      })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.subjectId, fixture.id),
          eq(
            auditEvent.eventType,
            "commerce.cod_order_manual_discount_updated",
          ),
        ),
      );
    expect(discountAudit).toMatchObject({
      actorId: staff.id,
      reason: "Customer requested a phone discount",
      metadata: {
        previousManualDiscountBdt: 0,
        manualDiscountBdt: 100,
        previousTotalBdt: merchandiseGrossBdt + deliveryAmountBdt,
        totalBdt: merchandiseGrossBdt + deliveryAmountBdt - 100,
      },
    });

    const staleUpdate = await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/discount`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        manualDiscountBdt: 150,
        expectedManualDiscountBdt: 0,
        reason: "Customer requested another discount",
      })
      .expect(409);
    expect(staleUpdate.body.errorCode).toBe("ORDER_DISCOUNT_CHANGED");

    const removed = await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/discount`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        manualDiscountBdt: 0,
        expectedManualDiscountBdt: 100,
        reason: "Customer discount request withdrawn",
      })
      .expect(200);
    expect(removed.body).toMatchObject({
      manualDiscountBdt: 0,
      totalBdt: merchandiseGrossBdt + deliveryAmountBdt,
      codAmountDueBdt: merchandiseGrossBdt + deliveryAmountBdt,
    });
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
  });

  it("rejects discounts above the subtotal and blocks edits after a Pathao booking", async () => {
    const fixture = await createGuestOrder(4);
    const before = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    const excessiveDiscount = await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/discount`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        manualDiscountBdt: before.body.merchandiseGrossBdt + 1,
        expectedManualDiscountBdt: 0,
        reason: "Invalid over-subtotal discount",
      })
      .expect(422);
    expect(excessiveDiscount.body.errorCode).toBe(
      "ORDER_DISCOUNT_EXCEEDS_MERCHANDISE",
    );

    await confirmOrder(fixture.id);
    await database.db.insert(orderPathaoBookingClaim).values({
      orderId: fixture.id,
      commandId: randomUUID(),
      requestFingerprint: "b".repeat(64),
      status: "booked",
    });
    const booked = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(booked.body.canEditDiscount).toBe(false);
    const blocked = await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/discount`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        manualDiscountBdt: 100,
        expectedManualDiscountBdt: 0,
        reason: "Too late to update the COD amount",
      })
      .expect(409);
    expect(blocked.body.errorCode).toBe(
      "ORDER_PATHAO_BOOKING_BLOCKS_DISCOUNT_EDIT",
    );
    expect((await orderById(fixture.id))?.manualDiscountBdt).toBe(0);
  });

  it("removes an Order line, releases its stock, updates COD, and preserves an audit snapshot", async () => {
    const fixture = await createGuestOrder(4);
    const removedVariantId = await createVariant(2, 500);
    const before = await managedOrder(fixture.id);
    const items = orderItems(before);
    items.lines.push({ variantId: removedVariantId, quantity: 1 });
    const added = await saveItems(before, items, before.totalBdt + 500).expect(
      200,
    );
    expect((await stockFor(removedVariantId)).quantityReserved).toBe(1);

    const removed = await saveItems(
      added.body,
      orderItems(before),
      before.totalBdt,
    ).expect(200);
    expect(removed.body.lines).toHaveLength(1);
    expect(removed.body.codAmountDueBdt).toBe(before.totalBdt);
    expect((await stockFor(removedVariantId)).quantityReserved).toBe(0);
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);

    const audits = await database.db
      .select({ metadata: auditEvent.metadata })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.subjectId, fixture.id),
          eq(auditEvent.eventType, "commerce.cod_order_items_updated"),
        ),
      )
      .orderBy(auditEvent.occurredAt);
    expect(audits).toHaveLength(2);
    expect(audits[1]!.metadata).toMatchObject({
      previousItems: expect.arrayContaining([
        expect.objectContaining({
          variantId: removedVariantId,
          quantity: 1,
          grossAmountBdt: 500,
        }),
      ]),
    });
  });

  it("raises and lowers the only Order line at its saved price but never empties the Order", async () => {
    const fixture = await createGuestOrder(4);
    const before = await managedOrder(fixture.id);
    const unitPriceBdt = before.lines[0].unitPriceBdt as number;
    await database.db
      .update(catalogProductVariant)
      .set({ priceBdt: unitPriceBdt + 100 })
      .where(eq(catalogProductVariant.id, fixture.variantId));

    const raised = await saveItems(
      before,
      { lines: [{ variantId: fixture.variantId, quantity: 3 }], combos: [] },
      before.totalBdt + unitPriceBdt * 2,
    ).expect(200);
    expect(raised.body.lines[0]).toMatchObject({ quantity: 3, unitPriceBdt });
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(3);

    const lowered = await saveItems(
      raised.body,
      orderItems(before),
      before.totalBdt,
    ).expect(200);
    expect(lowered.body.lines[0]).toMatchObject({ quantity: 1, unitPriceBdt });
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);

    const empty = await saveItems(
      lowered.body,
      { lines: [], combos: [] },
      before.totalBdt,
    ).expect(409);
    expect(empty.body.errorCode).toBe("ORDER_LAST_ITEM");
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
  });

  it("rejects zero-priced item changes that do not match the held reservation", async () => {
    const fixture = await createGuestOrder();
    const freeVariantId = await createVariant(2, 0);

    let mutationError: unknown;
    try {
      await database.db.transaction(async (transaction) => {
        await transaction.insert(customerOrderLine).values({
          orderId: fixture.id,
          variantId: freeVariantId,
          quantity: 1,
          unitPriceBdt: 0,
          grossAmountBdt: 0,
          productSnapshot: {
            productName: "Free E2E product",
            color: "Blue",
            sizeLabel: "M",
          },
        });
        await transaction
          .update(customerOrder)
          .set({ updatedAt: sql`clock_timestamp()` })
          .where(eq(customerOrder.id, fixture.id));
      });
    } catch (error) {
      mutationError = error;
    }
    expect(mutationError).toBeInstanceOf(Error);
    expect((mutationError as Error).cause).toMatchObject({
      message: expect.stringContaining(
        "Order item lines must match the held stock reservation",
      ),
    });

    const lines = await database.db
      .select()
      .from(customerOrderLine)
      .where(eq(customerOrderLine.orderId, fixture.id));
    expect(lines).toHaveLength(1);
    expect((await stockFor(freeVariantId)).quantityReserved).toBe(0);
  });

  it("records no answer without releasing the order reservation", async () => {
    const fixture = await createGuestOrder();
    const statusUrl = `${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`;
    const initialDetail = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(initialDetail.body.availableStatusActions).toContain("no_answer");

    const noAnswer = await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "no_answer" })
      .expect(200);
    expect(noAnswer.body).toMatchObject({
      status: "no_answer",
      fulfillmentStatus: "not_started",
    });
    expect(noAnswer.body.availableStatusActions).toEqual(
      expect.arrayContaining(["confirmed", "on_hold", "cancelled"]),
    );
    expect(noAnswer.body.availableStatusActions).not.toContain("no_answer");
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);

    const [reservation] = await database.db
      .select({ status: inventoryStockReservation.status })
      .from(inventoryStockReservation)
      .where(eq(inventoryStockReservation.id, fixture.reservationId));
    expect(reservation?.status).toBe("held");

    await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "no_answer" })
      .expect(200);
    const noAnswerAudits = await database.db
      .select({ id: auditEvent.id })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.subjectId, fixture.id),
          eq(auditEvent.eventType, "commerce.cod_order_no_answer"),
        ),
      );
    expect(noAnswerAudits).toHaveLength(1);

    const confirmed = await request(app.getHttpServer())
      .patch(statusUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "confirmed" })
      .expect(200);
    expect(confirmed.body.status).toBe("confirmed");
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
  });

  it("filters the management list by order status", async () => {
    const older = await createGuestOrder();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const newer = await createGuestOrder();
    for (const fixture of [older, newer]) {
      await request(app.getHttpServer())
        .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({ status: "on_hold" })
        .expect(200);
    }

    const response = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage`)
      .set("Cookie", staff.cookie)
      .query({ status: "on_hold" });
    expect(response.status, JSON.stringify(response.body)).toBe(200);

    const orderIds = response.body.rows.map((row: { id: string }) => row.id);
    expect(orderIds).toEqual(expect.arrayContaining([older.id, newer.id]));
    expect(response.body.rows).toHaveLength(2);

    const noAnswer = await createGuestOrder();
    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${noAnswer.id}/status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "no_answer" })
      .expect(200);

    const noAnswerResponse = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage`)
      .set("Cookie", staff.cookie)
      .query({ status: "no_answer" })
      .expect(200);
    expect(
      noAnswerResponse.body.rows.map((row: { id: string }) => row.id),
    ).toEqual([noAnswer.id]);
  });

  it("paginates managed Orders with reference search and stable ordering", async () => {
    useAvailableOrderPiiTestKeys();
    const fixture = await createGuestOrder();
    const sourceOrder = await orderById(fixture.id);
    if (!sourceOrder) throw new Error("Order pagination fixture is missing.");
    const sourceAddressResponse = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${fixture.id}`)
      .set("Cookie", fixture.cookie)
      .expect(200);
    const sourceAddress = sourceAddressResponse.body.address as OrderAddress;
    const [sourceQuote] = await database.db
      .select()
      .from(quoteSnapshot)
      .where(eq(quoteSnapshot.id, sourceOrder.quoteId));
    if (!sourceQuote) throw new Error("Order quote fixture is missing.");

    const idPrefix = randomUUID().slice(0, 23);
    const referencePrefix = randomBytes(4).toString("hex").toUpperCase();
    const synthetic = Array.from({ length: 56 }, (_, index) => ({
      id: `${idPrefix}-${(index + 1).toString(16).padStart(12, "0")}`,
      quoteId: randomUUID(),
      reservationId: randomUUID(),
      reference: `AA-${referencePrefix}${(index + 1)
        .toString(16)
        .toUpperCase()
        .padStart(4, "0")}`,
    }));

    try {
      await database.db
        .insert(quoteSnapshot)
        .values(
          synthetic.map(({ quoteId }) => ({ ...sourceQuote, id: quoteId })),
        );
      await database.db.insert(inventoryStockReservation).values(
        synthetic.map(({ reservationId }) => ({
          id: reservationId,
          status: "held" as const,
        })),
      );
      await database.db.insert(customerOrder).values(
        synthetic.map(({ id, quoteId, reservationId, reference }) => ({
          ...sourceOrder,
          id,
          quoteId,
          reservationId,
          reference,
          addressSnapshot: encryptOrderAddressSnapshot(id, sourceAddress),
          addressSearchTokens: orderAddressSearchTokens(sourceAddress),
        })),
      );

      const search = `AA-${referencePrefix}`;
      const expectedIds = synthetic
        .map(({ id }) => id)
        .sort()
        .reverse();
      const firstPage = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query({ limit: 50, offset: 0, search })
        .expect(200);
      expect(firstPage.body).toMatchObject({
        limit: 50,
        offset: 0,
        hasMore: true,
        nextOffset: 50,
      });
      expect(firstPage.body.rows.map((row: { id: string }) => row.id)).toEqual(
        expectedIds.slice(0, 50),
      );
      expect(firstPage.body.rows[0]).toMatchObject({
        deliveryProvider: sourceOrder.deliveryProvider,
        codAmountDueBdt: sourceOrder.codAmountDueBdt,
      });

      const secondPage = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query({ limit: 50, offset: 50, search })
        .expect(200);
      expect(secondPage.body).toMatchObject({
        limit: 50,
        offset: 50,
        hasMore: false,
        nextOffset: null,
      });
      expect(secondPage.body.rows.map((row: { id: string }) => row.id)).toEqual(
        expectedIds.slice(50),
      );

      const repeatedFirstPage = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query({ limit: 50, offset: 0, search })
        .expect(200);
      expect(
        repeatedFirstPage.body.rows.map((row: { id: string }) => row.id),
      ).toEqual(expectedIds.slice(0, 50));

      await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query({ search: "AA-DEADBEEF" })
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({ hasMore: false, nextOffset: null });
          expect(body.rows).toHaveLength(0);
        });

      const namePrefix = sourceAddress.recipientName.slice(0, 5);
      const nameMatches = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query({ limit: 100, search: namePrefix })
        .expect(200);
      const nameMatchIds = new Set(
        nameMatches.body.rows.map((row: { id: string }) => row.id),
      );
      expect(synthetic.some(({ id }) => nameMatchIds.has(id))).toBe(true);

      const nameSubstring = sourceAddress.recipientName.slice(1, 9);
      const substringMatches = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query({ limit: 100, search: nameSubstring })
        .expect(200);
      expect(
        substringMatches.body.rows.some(({ id }: { id: string }) =>
          synthetic.some((order) => order.id === id),
        ),
      ).toBe(false);

      const phoneMatches = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query({ limit: 100, search: "0171" })
        .expect(200);
      expect(
        phoneMatches.body.rows.some(({ id }: { id: string }) =>
          synthetic.some((order) => order.id === id),
        ),
      ).toBe(true);
      const phoneSubstringMatches = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query({ limit: 100, search: "71234" })
        .expect(200);
      expect(
        phoneSubstringMatches.body.rows.some(({ id }: { id: string }) =>
          synthetic.some((order) => order.id === id),
        ),
      ).toBe(false);

      await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query({ search: "E" })
        .expect(400);
    } finally {
      await database.db.delete(customerOrder).where(
        inArray(
          customerOrder.id,
          synthetic.map(({ id }) => id),
        ),
      );
      await database.db.delete(inventoryStockReservation).where(
        inArray(
          inventoryStockReservation.id,
          synthetic.map(({ reservationId }) => reservationId),
        ),
      );
    }
  });

  it("serves authorized dashboard metrics from the Order API", async () => {
    const fixture = await createGuestOrder();
    const savedOrder = await orderById(fixture.id);
    if (!savedOrder) throw new Error("Dashboard Order fixture is missing.");

    const response = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/dashboard/overview?range=7d`)
      .set("Cookie", staff.cookie)
      .expect(200);

    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toMatchObject({
      range: "7d",
      timezone: "Asia/Dhaka",
      summary: {
        ordersPlaced: expect.any(Number),
        orderValueBdt: expect.any(Number),
      },
    });
    expect(response.body.summary.ordersPlaced).toBeGreaterThan(0);
    expect(response.body.summary.orderValueBdt).toBeGreaterThanOrEqual(
      savedOrder.codAmountDueBdt,
    );
    expect(response.body.daily).toHaveLength(7);
    expect(
      response.body.daily.find(
        (day: { date: string }) => day.date === response.body.through,
      )?.ordersPlaced,
    ).toBeGreaterThan(0);
    expect(response.body.topProducts.length).toBeGreaterThan(0);

    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/dashboard/overview`)
      .set("Cookie", customer.cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/dashboard/overview?range=365d`)
      .set("Cookie", staff.cookie)
      .expect(400);
  });

  it("filters managed Orders by fulfillment status", async () => {
    const awaitingDispatch = await createGuestOrder();
    const awaitingReview = await createGuestOrder();
    await confirmOrder(awaitingDispatch.id);

    const response = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/manage`)
      .set("Cookie", staff.cookie)
      .query({ fulfillmentStatus: "awaiting_dispatch" })
      .expect(200);

    expect(response.body.rows.map((row: { id: string }) => row.id)).toContain(
      awaitingDispatch.id,
    );
    expect(
      response.body.rows.map((row: { id: string }) => row.id),
    ).not.toContain(awaitingReview.id);
  });

  it("cancels a confirmed undispatched Order and releases its reservation atomically", async () => {
    const fixture = await createGuestOrder();
    await confirmOrder(fixture.id);

    const response = await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        status: "cancelled",
        reason: "Customer confirmed cancellation by phone",
      })
      .expect(200);

    expect(response.body).toMatchObject({
      status: "cancelled",
      fulfillmentStatus: "cancelled",
      cancellationReason: "staff_cancelled",
    });
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(0);
    const [reservation] = await database.db
      .select({ status: inventoryStockReservation.status })
      .from(inventoryStockReservation)
      .where(eq(inventoryStockReservation.id, fixture.reservationId));
    expect(reservation?.status).toBe("released");
    const [cancellationAudit] = await database.db
      .select({ id: auditEvent.id })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.subjectId, fixture.id),
          eq(
            auditEvent.eventType,
            "commerce.cod_order_cancelled_before_dispatch",
          ),
        ),
      );
    expect(cancellationAudit).toBeDefined();
  });

  it("records delivery outcomes and COD collection through guarded transitions", async () => {
    const fixture = await createGuestOrder();
    await confirmOrder(fixture.id);
    await dispatchOrder(fixture.id, staff.cookie).expect(201);

    const delivery = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${fixture.id}/fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "delivered", reason: "Delivery receipt verified" })
      .expect(201);
    expect(delivery.body.fulfillmentStatus).toBe("delivered");
    expect(delivery.body.collectionStatus).toBe("uncollected");

    const stored = await orderById(fixture.id);
    if (!stored) throw new Error("Delivered Order fixture is missing.");
    const discrepancy = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/collection`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        collectedAmountBdt: stored.codAmountDueBdt - 1,
        reason: "Courier receipt differs by BDT 1",
      })
      .expect(201);
    expect(discrepancy.body).toMatchObject({
      collectionStatus: "discrepancy",
      collectedAmountBdt: stored.codAmountDueBdt - 1,
    });

    const reconciled = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/collection`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        collectedAmountBdt: stored.codAmountDueBdt,
        reason: "Corrected against signed delivery receipt",
      })
      .expect(201);
    expect(reconciled.body).toMatchObject({
      collectionStatus: "collected",
      collectedAmountBdt: stored.codAmountDueBdt,
    });
  });

  it("routes partial delivery amounts through staff COD discrepancy review", async () => {
    const fixture = await createGuestOrder();
    await confirmOrder(fixture.id);
    await dispatchOrder(fixture.id, staff.cookie).expect(201);

    const partialDelivery = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${fixture.id}/fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        outcome: "partially_delivered",
        reason: "Courier receipt confirms a partial delivery",
      })
      .expect(201);
    expect(partialDelivery.body).toMatchObject({
      fulfillmentStatus: "partially_delivered",
      collectionStatus: "uncollected",
    });

    const order = await orderById(fixture.id);
    if (!order) throw new Error("Partial-delivery Order fixture is missing.");
    expect(order.fulfillmentOutcomeReason).toBe(
      "Courier receipt confirms a partial delivery",
    );
    const collection = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/collection`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        collectedAmountBdt: order.codAmountDueBdt - 1,
        reason: "Partial delivery amount verified against courier receipt",
      })
      .expect(201);
    expect(collection.body).toMatchObject({
      fulfillmentStatus: "partially_delivered",
      collectionStatus: "discrepancy",
      collectedAmountBdt: order.codAmountDueBdt - 1,
    });
    const reconciledOrder = await orderById(fixture.id);
    expect(reconciledOrder?.collectionReason).toBe(
      "Partial delivery amount verified against courier receipt",
    );
  });

  it("rejects invalid managed Order list query parameters", async () => {
    for (const query of [
      { limit: 0 },
      { offset: 100_001 },
      { search: "x".repeat(121) },
      { fulfillmentStatus: "unknown" },
    ]) {
      await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .set("Cookie", staff.cookie)
        .query(query)
        .expect(400);
    }
  });

  it("dispatches a confirmed COD Order and consumes its held reservation exactly once", async () => {
    const fixture = await createGuestOrder(2);
    const before = await stockFor(fixture.variantId);
    expect(before.quantityOnHand - before.quantityReserved).toBe(1);
    const original = await orderById(fixture.id);

    await dispatchOrder(fixture.id, staff.cookie).expect(409);
    await dispatchOrder(fixture.id, customer.cookie).expect(403);
    await confirmOrder(fixture.id);

    const commandId = randomUUID();
    const input = {
      deliveryOperator: "AARAJ Dispatch Desk",
      handoffReference: "HANDOFF-TEST-01",
    };
    const dispatched = await dispatchOrder(
      fixture.id,
      staff.cookie,
      commandId,
      input,
    ).expect(201);
    expect(dispatched.body).toMatchObject({
      id: fixture.id,
      status: "confirmed",
      fulfillmentStatus: "dispatched",
      paymentMethod: "cod",
      collectionStatus: "uncollected",
      codAmountDueBdt: original?.codAmountDueBdt,
      courierHandoff: {
        deliveryOperator: input.deliveryOperator,
        handoffReference: input.handoffReference,
        pickedUpAt: expect.any(String),
      },
    });
    expect(
      Date.parse(dispatched.body.courierHandoff.pickedUpAt),
    ).toBeLessThanOrEqual(Date.now());

    const after = await stockFor(fixture.variantId);
    expect(after.quantityOnHand).toBe(before.quantityOnHand - 1);
    expect(after.quantityReserved).toBe(before.quantityReserved - 1);
    expect(after.quantityOnHand - after.quantityReserved).toBe(
      before.quantityOnHand - before.quantityReserved,
    );
    const [reservation] = await database.db
      .select()
      .from(inventoryStockReservation)
      .where(eq(inventoryStockReservation.id, fixture.reservationId));
    expect(reservation?.status).toBe("consumed");
    const commands = await database.db
      .select()
      .from(inventoryReservationCommand)
      .where(
        eq(inventoryReservationCommand.reservationId, fixture.reservationId),
      );
    expect(commands.filter(({ operation }) => operation === "consume")).toEqual(
      [expect.objectContaining({ commandId, operation: "consume" })],
    );

    const visible = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${fixture.id}`)
      .set("Cookie", fixture.cookie)
      .expect(200);
    expect(visible.body).toMatchObject({
      fulfillmentStatus: "dispatched",
      collectionStatus: "uncollected",
      codAmountDueBdt: original?.codAmountDueBdt,
      courierHandoff: {
        deliveryOperator: input.deliveryOperator,
        handoffReference: input.handoffReference,
      },
    });

    await dispatchOrder(fixture.id, secondStaff.cookie, commandId, input)
      .expect(201)
      .expect(({ body }) =>
        expect(body.courierHandoff).toEqual(dispatched.body.courierHandoff),
      );
    await dispatchOrder(fixture.id, staff.cookie, commandId, {
      ...input,
      handoffReference: "CHANGED-REFERENCE",
    }).expect(409);
    await dispatchOrder(fixture.id, staff.cookie, commandId, {
      ...input,
      deliveryProvider: "pathao",
    }).expect(409);
    await dispatchOrder(fixture.id, staff.cookie, randomUUID(), input).expect(
      409,
    );
    expect((await stockFor(fixture.variantId)).quantityOnHand).toBe(
      before.quantityOnHand - 1,
    );
    const afterOrder = await orderById(fixture.id);
    expect(afterOrder).toMatchObject({
      addressSnapshot: original?.addressSnapshot,
      guestAccessTokenHash: original?.guestAccessTokenHash,
      guestAccessExpiresAt: original?.guestAccessExpiresAt,
      merchandiseGrossBdt: original?.merchandiseGrossBdt,
      deliveryAmountBdt: original?.deliveryAmountBdt,
      totalBdt: original?.totalBdt,
      codAmountDueBdt: original?.codAmountDueBdt,
      deliverySnapshot: original?.deliverySnapshot,
    });
    const transitions = await database.db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.subjectId, fixture.id));
    const dispatchEvents = transitions.filter(
      ({ eventType }) => eventType === "commerce.cod_order_dispatched",
    );
    expect(dispatchEvents).toHaveLength(1);
    expect(dispatchEvents[0]).toMatchObject({
      actorType: "user",
      actorId: staff.id,
      metadata: { commandId, reservationId: fixture.reservationId },
    });
  });

  function recordPayment(
    order: { id: string; payments: unknown[] },
    payment: {
      kind?: "advance" | "refund";
      amountBdt: number;
      method?: string;
      reference?: string | null;
    },
  ) {
    return request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${order.id}/payments`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        kind: "advance",
        method: "bkash",
        reference: null,
        expectedPaymentCount: order.payments.length,
        ...payment,
      });
  }

  function removePayment(orderId: string, paymentId: string) {
    return request(app.getHttpServer())
      .delete(
        `${API_V1_BASE_PATH}/orders/manage/${orderId}/payments/${paymentId}`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie);
  }

  it("takes a part advance off the COD and has Pathao collect only the balance", async () => {
    const fixture = await createGuestOrder(4);
    const reference = `TRX${randomUUID().slice(0, 8)}`;
    const before = await managedOrder(fixture.id);
    expect(before).toMatchObject({
      advancePaidBdt: 0,
      amountPayableBdt: before.totalBdt,
      canRecordAdvance: true,
      payments: [],
    });

    const tooMuch = await recordPayment(before, {
      amountBdt: before.totalBdt + 1,
    }).expect(422);
    expect(tooMuch.body.errorCode).toBe("ORDER_ADVANCE_EXCEEDS_DUE");
    const paid = await recordPayment(before, {
      amountBdt: 100,
      reference,
    }).expect(201);
    expect(paid.body).toMatchObject({
      totalBdt: before.totalBdt,
      advancePaidBdt: 100,
      codAmountDueBdt: before.totalBdt - 100,
      refundableBdt: 100,
      payments: [
        { kind: "advance", amountBdt: 100, method: "bkash", reference },
      ],
    });
    const doubleClick = await recordPayment(before, { amountBdt: 100 }).expect(
      409,
    );
    expect(doubleClick.body.errorCode).toBe("ORDER_PAYMENTS_CHANGED");

    const other = await managedOrder((await createGuestOrder(1)).id);
    const reused = await recordPayment(other, {
      amountBdt: 100,
      reference: reference.toLowerCase(),
    }).expect(409);
    expect(reused.body.errorCode).toBe("ORDER_PAYMENT_REFERENCE_USED");
    expect((await managedOrder(other.id)).advancePaidBdt).toBe(0);

    const unitPriceBdt = before.lines[0].unitPriceBdt as number;
    const edited = await saveItems(
      paid.body,
      { lines: [{ variantId: fixture.variantId, quantity: 2 }], combos: [] },
      before.totalBdt + unitPriceBdt,
    ).expect(200);
    expect(edited.body.codAmountDueBdt).toBe(
      before.totalBdt + unitPriceBdt - 100,
    );

    await confirmOrder(fixture.id);
    const provider = mockPathaoApi({ orderReference: before.reference });
    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    const booking = provider.requests.find(
      ({ url, method }) =>
        url.endsWith("/aladdin/api/v1/orders") && method === "POST",
    );
    expect(booking?.body).toMatchObject({
      amount_to_collect: edited.body.codAmountDueBdt,
    });
    const booked = await managedOrder(fixture.id);
    expect(booked).toMatchObject({
      canRecordAdvance: false,
      refundableBdt: 0,
    });
    const locked = await recordPayment(booked, { amountBdt: 50 }).expect(409);
    expect(locked.body.errorCode).toBe("ORDER_PATHAO_BOOKING_BLOCKS_PAYMENT");
    await removePayment(fixture.id, booked.payments[0].id).expect(409);
  });

  it("handles a fully prepaid Order through delivery, partial return, and refund", async () => {
    const fixture = await createGuestOrder(4);
    const placed = await managedOrder(fixture.id);
    const order = (
      await saveItems(
        placed,
        { lines: [{ variantId: fixture.variantId, quantity: 2 }], combos: [] },
        placed.totalBdt + placed.lines[0].unitPriceBdt,
      ).expect(200)
    ).body;
    const prepaid = await recordPayment(order, {
      amountBdt: order.totalBdt,
      method: "nagad",
    }).expect(201);
    expect(prepaid.body).toMatchObject({
      codAmountDueBdt: 0,
      canRecordAdvance: false,
    });
    await confirmOrder(fixture.id);
    await dispatchOrder(fixture.id, staff.cookie).expect(201);
    await removePayment(fixture.id, prepaid.body.payments[0].id).expect(409);
    const inTransit = await managedOrder(fixture.id);
    expect(inTransit.refundableBdt).toBe(0);
    await recordPayment(inTransit, { kind: "refund", amountBdt: 1 }).expect(
      422,
    );

    const recordOutcome = (
      outcome: string,
      acceptedItems?: { variantId: string; quantity: number }[],
    ) =>
      request(app.getHttpServer())
        .post(
          `${API_V1_BASE_PATH}/orders/manage/${fixture.id}/fulfillment-outcome`,
        )
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({ outcome, reason: "Verified with the courier", acceptedItems })
        .expect(201);
    await recordOutcome("partially_delivered", [
      { variantId: fixture.variantId, quantity: 1 },
    ]);
    const partial = await managedOrder(fixture.id);
    const keptItemBdt = order.lines[0].unitPriceBdt as number;
    expect(partial).toMatchObject({
      codAmountDueBdt: 0,
      amountPayableBdt: order.totalBdt - keptItemBdt,
      refundableBdt: keptItemBdt,
    });
    const refunded = await recordPayment(partial, {
      kind: "refund",
      amountBdt: keptItemBdt,
    }).expect(201);
    const keptBdt = order.totalBdt - keptItemBdt;
    expect(refunded.body).toMatchObject({
      advancePaidBdt: keptBdt,
      codAmountDueBdt: 0,
      refundableBdt: keptBdt,
    });
    await recordPayment(refunded.body, {
      kind: "refund",
      amountBdt: 10,
    }).expect(201);
    await recordOutcome("returned");
    const returned = await managedOrder(fixture.id);
    expect(returned).toMatchObject({
      codAmountDueBdt: 0,
      refundableBdt: keptBdt - 10,
      exchangeableBdt: 0,
    });
    const settled = await recordPayment(returned, {
      kind: "refund",
      amountBdt: keptBdt - 10,
    }).expect(201);
    expect(settled.body.refundableBdt).toBe(0);
  });

  it("counts a prepaid delivery as a completed customer Order", async () => {
    const fixture = await createGuestOrder(1, { phone: "01798765431" });
    const order = await managedOrder(fixture.id);
    await recordPayment(order, { amountBdt: order.totalBdt }).expect(201);
    await confirmOrder(fixture.id);
    await dispatchOrder(fixture.id, staff.cookie).expect(201);
    const completedCount = async () => {
      const list = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .query({ search: order.reference })
        .set("Cookie", staff.cookie)
        .expect(200);
      expect(list.body.rows[0].advancePaidBdt).toBe(order.totalBdt);
      return list.body.rows[0].customerCompletedOrderCount;
    };
    expect(await completedCount()).toBe(0);
    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${fixture.id}/fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "delivered", reason: "Delivered by the courier" })
      .expect(201);
    expect(await completedCount()).toBe(1);
  });

  it("keeps the advance through cancellation and reopening, then refunds or corrects it", async () => {
    const fixture = await createGuestOrder(2);
    const placed = await managedOrder(fixture.id);
    const paid = await recordPayment(placed, { amountBdt: 120 }).expect(201);
    const setStatus = (status: string) =>
      request(app.getHttpServer())
        .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({ status, reason: "Customer asked for this" })
        .expect(200);
    await setStatus("on_hold");
    const held = await managedOrder(fixture.id);
    const second = await recordPayment(held, { amountBdt: 30 }).expect(201);
    await removePayment(fixture.id, second.body.payments[1].id).expect(200);
    const cancelled = (await setStatus("cancelled")).body;
    expect(cancelled).toMatchObject({
      advancePaidBdt: 120,
      refundableBdt: 120,
      canRecordAdvance: false,
      amountPayableBdt: 0,
    });
    const refunded = await recordPayment(cancelled, {
      kind: "refund",
      amountBdt: 70,
    }).expect(201);
    expect(refunded.body.refundableBdt).toBe(50);
    const overdrawn = await removePayment(
      fixture.id,
      paid.body.payments[0].id,
    ).expect(409);
    expect(overdrawn.body.errorCode).toBe("ORDER_PAYMENT_REFUNDED");
    const reopened = (await setStatus("pending")).body;
    expect(reopened).toMatchObject({
      advancePaidBdt: 50,
      codAmountDueBdt: placed.totalBdt - 50,
    });
  });

  it("corrects the phone and moves the Order to another area with its delivery charge", async () => {
    const fixture = await createGuestOrder(2);
    const placed = await managedOrder(fixture.id);
    const paid = (await recordPayment(placed, { amountBdt: 50 }).expect(201))
      .body;
    const otherDistrict = geography.locations.find(
      ({ id, level }) => level === "district" && id !== dhaka.id,
    )!;
    const rateFilter = eq(deliveryTariffDistrict.districtId, otherDistrict.id);
    const [rate] = await database.db
      .select()
      .from(deliveryTariffDistrict)
      .where(rateFilter);
    const newFeeBdt = placed.delivery.grossAmountBdt + 60;
    await database.db
      .update(deliveryTariffDistrict)
      .set({ feeBdt: newFeeBdt })
      .where(rateFilter);
    const saveAddress = (
      order: { updatedAt: string | null },
      address: object,
      expectedDeliveryAmountBdt: number,
    ) =>
      request(app.getHttpServer())
        .put(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/address`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({
          address: { ...checkoutBody(randomUUID()).address, ...address },
          expectedDeliveryAmountBdt,
          expectedUpdatedAt: order.updatedAt,
        });

    try {
      await request(app.getHttpServer())
        .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({ status: "no_answer" })
        .expect(200);
      const unanswered = await managedOrder(fixture.id);
      expect(unanswered.canEditAddress).toBe(true);
      const phone = "01898765432";
      const corrected = await saveAddress(
        unanswered,
        { phone },
        placed.delivery.grossAmountBdt,
      ).expect(200);
      expect(corrected.body).toMatchObject({
        totalBdt: placed.totalBdt,
        codAmountDueBdt: paid.codAmountDueBdt,
        address: { phone: "+8801898765432" },
      });
      const found = await request(app.getHttpServer())
        .get(`${API_V1_BASE_PATH}/orders/manage`)
        .query({ search: phone })
        .set("Cookie", staff.cookie)
        .expect(200);
      expect(found.body.rows.map(({ id }: { id: string }) => id)).toContain(
        fixture.id,
      );
      const stale = await saveAddress(
        unanswered,
        { phone },
        placed.delivery.grossAmountBdt,
      ).expect(409);
      expect(stale.body.errorCode).toBe("ORDER_ADDRESS_CHANGED");

      const destination = {
        geographyVersion: geography.datasetVersion,
        divisionId: otherDistrict.parentId!,
        districtId: otherDistrict.id,
      };
      const fee = await request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/delivery-fee`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send(destination)
        .expect(200);
      expect(fee.body).toEqual({ deliveryAmountBdt: newFeeBdt });
      const oldFee = await saveAddress(
        corrected.body,
        { phone, ...destination },
        placed.delivery.grossAmountBdt,
      ).expect(409);
      expect(oldFee.body.errorCode).toBe("ORDER_DELIVERY_FEE_CHANGED");
      const moved = await saveAddress(
        corrected.body,
        { phone, ...destination },
        newFeeBdt,
      ).expect(200);
      expect(moved.body).toMatchObject({
        totalBdt: placed.totalBdt + 60,
        codAmountDueBdt: placed.totalBdt + 60 - 50,
        delivery: { grossAmountBdt: newFeeBdt },
        address: { districtId: otherDistrict.id },
      });

      await confirmOrder(fixture.id);
      await dispatchOrder(fixture.id, staff.cookie).expect(201);
      const dispatched = await managedOrder(fixture.id);
      expect(dispatched.canEditAddress).toBe(false);
      const tooLate = await saveAddress(
        dispatched,
        { phone, ...destination },
        newFeeBdt,
      ).expect(409);
      expect(tooLate.body.errorCode).toBe("ORDER_ADDRESS_NOT_EDITABLE");
    } finally {
      await database.db
        .update(deliveryTariffDistrict)
        .set({ feeBdt: rate!.feeBdt })
        .where(rateFilter);
    }
  });

  it("puts items that came back from the courier into stock once", async () => {
    const fixture = await createGuestOrder(5);
    const placed = await managedOrder(fixture.id);
    await saveItems(
      placed,
      { lines: [{ variantId: fixture.variantId, quantity: 3 }], combos: [] },
      placed.totalBdt + 2 * placed.lines[0].unitPriceBdt,
    ).expect(200);
    await confirmOrder(fixture.id);
    await dispatchOrder(fixture.id, staff.cookie).expect(201);
    expect((await managedOrder(fixture.id)).restockableItems).toEqual([]);
    const restock = (quantity: number, expectedRestockedQuantity: number) =>
      request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/restock`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({
          items: [{ variantId: fixture.variantId, quantity }],
          expectedRestockedQuantity,
        });
    await restock(1, 0).expect(422);

    const recordOutcome = (outcome: string, acceptedItems?: object[]) =>
      request(app.getHttpServer())
        .post(
          `${API_V1_BASE_PATH}/orders/manage/${fixture.id}/fulfillment-outcome`,
        )
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({ outcome, reason: "Verified with the courier", acceptedItems })
        .expect(201);
    await recordOutcome("partially_delivered", [
      { variantId: fixture.variantId, quantity: 1 },
    ]);
    expect((await managedOrder(fixture.id)).restockableItems).toMatchObject([
      { variantId: fixture.variantId, quantity: 3, returnedQuantity: 2 },
    ]);
    expect((await stockFor(fixture.variantId)).quantityOnHand).toBe(2);

    const restocked = await restock(2, 0).expect(201);
    expect(restocked.body).toMatchObject({
      restockedQuantity: 2,
      restockableItems: [{ quantity: 1, returnedQuantity: 0 }],
    });
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 4,
      quantityReserved: 0,
    });
    const doubleClick = await restock(1, 0).expect(409);
    expect(doubleClick.body.errorCode).toBe("ORDER_RESTOCK_CHANGED");
    await restock(2, 2).expect(422);

    await recordOutcome("returned");
    const returned = await restock(1, 2).expect(201);
    expect(returned.body.restockableItems).toEqual([]);
    expect((await stockFor(fixture.variantId)).quantityOnHand).toBe(5);
  });

  function createStaffOrder(
    variantId: string,
    preview: { totalBdt: number; fingerprint: string },
    extra: object,
  ) {
    return request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send({
        ...staffOrderInput(variantId),
        acceptedTotalBdt: preview.totalBdt,
        previewFingerprint: preview.fingerprint,
        customerAgreed: true,
        ...extra,
      });
  }

  function staffOrderInput(variantId: string) {
    return {
      customerId: null,
      address: checkoutBody(randomUUID()).address,
      lines: [{ variantId, quantity: 1 }],
      combos: [],
    };
  }

  function previewStaffOrder(variantId: string, extra: object = {}) {
    return request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/manual/preview`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ ...staffOrderInput(variantId), ...extra });
  }

  async function deliverOrder(orderId: string) {
    const { status } = await managedOrder(orderId);
    if (status !== "confirmed") await confirmOrder(orderId);
    await dispatchOrder(orderId, staff.cookie).expect(201);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${orderId}/fulfillment-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "delivered", reason: "Delivered by the courier" })
      .expect(201);
    return managedOrder(orderId);
  }

  it("refunds a delivered Order and never more than the customer paid", async () => {
    const fixture = await createGuestOrder(2);
    const placed = await managedOrder(fixture.id);
    expect(placed).toMatchObject({ refundableBdt: 0, exchangeableBdt: 0 });
    await recordPayment(placed, { amountBdt: 100 }).expect(201);
    const delivered = await deliverOrder(fixture.id);
    expect(delivered).toMatchObject({
      refundableBdt: placed.totalBdt,
      exchangeableBdt: placed.totalBdt,
    });
    await recordPayment(delivered, {
      kind: "refund",
      amountBdt: placed.totalBdt + 1,
    }).expect(422);
    const refunded = await recordPayment(delivered, {
      kind: "refund",
      amountBdt: placed.totalBdt - 30,
      reference: "REFUND-TRX-1",
    }).expect(201);
    expect(refunded.body).toMatchObject({
      advancePaidBdt: 100,
      codAmountDueBdt: placed.totalBdt - 100,
      refundableBdt: 30,
    });
    const repeated = await recordPayment(delivered, {
      kind: "refund",
      amountBdt: 30,
    }).expect(409);
    expect(repeated.body.errorCode).toBe("ORDER_PAYMENTS_CHANGED");
    const refund = refunded.body.payments[1];
    expect(refund).toMatchObject({ kind: "return_refund", canRemove: true });
    expect(refunded.body.payments[0].canRemove).toBe(false);
    const corrected = await removePayment(fixture.id, refund.id).expect(200);
    expect(corrected.body.refundableBdt).toBe(placed.totalBdt);
  });

  it("sends an exchange with the returned item's value taken off the new Order", async () => {
    const fixture = await createGuestOrder(2);
    const placed = await managedOrder(fixture.id);
    const creditBdt = placed.merchandiseGrossBdt as number;
    const variantId = await createVariant(3, creditBdt);
    const preview = (await previewStaffOrder(variantId).expect(200)).body;
    const exchange = { orderId: fixture.id, creditBdt };
    const early = await createStaffOrder(variantId, preview, {
      exchange,
    }).expect(422);
    expect(early.body.errorCode).toBe("ORDER_REFUND_EXCEEDS_PAID");
    expect((await stockFor(variantId)).quantityReserved).toBe(0);

    await deliverOrder(fixture.id);
    const created = await createStaffOrder(variantId, preview, {
      exchange,
    }).expect(201);
    expect(created.body.codAmountDueBdt).toBe(preview.deliveryAmountBdt);
    const replacement = await managedOrder(created.body.id);
    expect(replacement.payments).toMatchObject([
      {
        kind: "advance",
        method: "exchange",
        amountBdt: creditBdt,
        reference: placed.reference,
        canRemove: false,
      },
    ]);
    const original = await managedOrder(fixture.id);
    expect(original).toMatchObject({
      exchangeableBdt: placed.totalBdt - creditBdt,
      payments: [
        {
          kind: "return_refund",
          method: "exchange",
          reference: created.body.reference,
        },
      ],
    });
    await removePayment(fixture.id, original.payments[0].id).expect(409);
    await removePayment(replacement.id, replacement.payments[0].id).expect(409);
    const again = await previewStaffOrder(variantId).expect(200);
    await createStaffOrder(variantId, again.body, { exchange }).expect(422);
  });

  it("gives free delivery on new and existing Orders and can charge it again", async () => {
    const variantId = await createVariant(3, 1000);
    const charged = (await previewStaffOrder(variantId).expect(200)).body;
    const free = (
      await previewStaffOrder(variantId, { freeDelivery: true }).expect(200)
    ).body;
    expect(free).toMatchObject({ deliveryAmountBdt: 0, totalBdt: 1000 });
    await previewStaffOrder(variantId, {
      freeDelivery: true,
      manualDiscountBdt: 1000,
    }).expect(422);
    const created = await createStaffOrder(variantId, free, {
      freeDelivery: true,
    }).expect(201);
    expect(created.body.codAmountDueBdt).toBe(1000);

    const setFreeDelivery = async (freeDelivery: boolean) =>
      request(app.getHttpServer())
        .patch(
          `${API_V1_BASE_PATH}/orders/manage/${created.body.id}/free-delivery`,
        )
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({
          freeDelivery,
          expectedUpdatedAt: (await managedOrder(created.body.id)).updatedAt,
        });
    const order = await managedOrder(created.body.id);
    expect(order.delivery).toMatchObject({
      grossAmountBdt: 0,
      waivedAmountBdt: charged.deliveryAmountBdt,
    });
    const recharged = await setFreeDelivery(false);
    expect(recharged.status).toBe(200);
    expect(recharged.body).toMatchObject({
      totalBdt: charged.totalBdt,
      codAmountDueBdt: charged.totalBdt,
      delivery: {
        grossAmountBdt: charged.deliveryAmountBdt,
        waivedAmountBdt: null,
      },
    });
    const waived = await setFreeDelivery(true);
    expect(waived.body).toMatchObject({
      totalBdt: 1000,
      codAmountDueBdt: 1000,
    });
    const moved = await request(app.getHttpServer())
      .put(`${API_V1_BASE_PATH}/orders/manage/${created.body.id}/address`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        address: staffOrderInput(variantId).address,
        expectedDeliveryAmountBdt: 0,
        expectedUpdatedAt: waived.body.updatedAt,
      })
      .expect(200);
    expect(moved.body.totalBdt).toBe(1000);
    const delivered = await deliverOrder(created.body.id);
    expect(delivered.codAmountDueBdt).toBe(1000);
    expect((await setFreeDelivery(false)).status).toBe(409);
  });

  it("warns staff about other open Orders and past returns for the same phone", async () => {
    const phone = "01555123987";
    const first = await createGuestOrder(1, { phone });
    const second = await createGuestOrder(1, { phone });
    const detail = await managedOrder(second.id);
    const firstReference = (await managedOrder(first.id)).reference;
    expect(detail.customerHistory).toEqual({
      deliveredCount: 0,
      returnedCount: 0,
      cancelledCount: 0,
      openOrders: [{ id: first.id, reference: firstReference }],
    });
    const listed = async () =>
      (
        await request(app.getHttpServer())
          .get(`${API_V1_BASE_PATH}/orders/manage`)
          .query({ search: detail.reference })
          .set("Cookie", staff.cookie)
          .expect(200)
      ).body.rows[0].customerOpenOrderCount;
    expect(await listed()).toBe(2);

    await confirmOrder(first.id);
    await dispatchOrder(first.id, staff.cookie).expect(201);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/manage/${first.id}/fulfillment-outcome`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "returned", reason: "Customer refused the parcel" })
      .expect(201);
    expect((await managedOrder(second.id)).customerHistory).toMatchObject({
      returnedCount: 1,
      openOrders: [],
    });
    expect(await listed()).toBe(1);
    const preview = await previewStaffOrder(await createVariant(1), {
      address: { ...checkoutBody(randomUUID()).address, phone },
    }).expect(200);
    expect(preview.body.customerHistory).toMatchObject({
      returnedCount: 1,
      openOrders: [{ id: second.id }],
    });
  });

  it("counts advances and refunds on the dashboard without counting exchange credit", async () => {
    const summary = async () =>
      (
        await request(app.getHttpServer())
          .get(`${API_V1_BASE_PATH}/dashboard/overview`)
          .query({ range: "7d" })
          .set("Cookie", staff.cookie)
          .expect(200)
      ).body.summary;
    const before = await summary();
    const fixture = await createGuestOrder(2);
    const placed = await managedOrder(fixture.id);
    await recordPayment(placed, { amountBdt: placed.totalBdt }).expect(201);
    const paid = await summary();
    expect(paid.orderValueBdt - before.orderValueBdt).toBe(placed.totalBdt);
    expect(paid.advanceReceivedBdt - before.advanceReceivedBdt).toBe(
      placed.totalBdt,
    );

    const delivered = await deliverOrder(fixture.id);
    await recordPayment(delivered, { kind: "refund", amountBdt: 10 }).expect(
      201,
    );
    const creditBdt = 50;
    const variantId = await createVariant(2, 500);
    const preview = (await previewStaffOrder(variantId).expect(200)).body;
    await createStaffOrder(variantId, preview, {
      exchange: { orderId: fixture.id, creditBdt },
    }).expect(201);
    const after = await summary();
    expect(after.refundedBdt - before.refundedBdt).toBe(10);
    expect(after.advanceReceivedBdt).toBe(paid.advanceReceivedBdt);
    expect(after.orderValueBdt - paid.orderValueBdt).toBe(
      preview.totalBdt - 10 - creditBdt,
    );
  });

  it("records an advance while creating a staff Order", async () => {
    const variantId = await createVariant(3, 1000);
    const input = {
      customerId: null,
      address: checkoutBody(randomUUID()).address,
      lines: [{ variantId, quantity: 1 }],
      combos: [],
    };
    const post = (path: string, body: object) =>
      request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/orders/manage/${path}`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .set("Idempotency-Key", randomUUID())
        .send(body);
    const preview = await post("manual/preview", input).expect(200);
    const create = (amountBdt: number) =>
      post("manual", {
        ...input,
        acceptedTotalBdt: preview.body.totalBdt,
        previewFingerprint: preview.body.fingerprint,
        customerAgreed: true,
        advance: { amountBdt, method: "bkash", reference: null },
      });
    await create(preview.body.totalBdt + 1).expect(422);
    expect((await stockFor(variantId)).quantityReserved).toBe(0);
    const created = await create(400).expect(201);
    expect(created.body.codAmountDueBdt).toBe(preview.body.totalBdt - 400);
    expect(await managedOrder(created.body.id as string)).toMatchObject({
      totalBdt: preview.body.totalBdt,
      advancePaidBdt: 400,
      codAmountDueBdt: preview.body.totalBdt - 400,
      payments: [{ kind: "advance", amountBdt: 400 }],
    });
  });

  it("records failed, partial, full, and returned deliveries for regular items", async () => {
    const recordOutcome = async (
      orderId: string,
      outcome: string,
      acceptedItems?: { variantId: string; quantity: number }[],
    ) => {
      const response = await request(app.getHttpServer())
        .post(
          `${API_V1_BASE_PATH}/orders/manage/${orderId}/fulfillment-outcome`,
        )
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({ outcome, reason: "Verified with the courier", acceptedItems })
        .expect(201);
      return response.body;
    };
    const createDispatchedOrder = async () => {
      const fixture = await createGuestOrder(4);
      const placed = await managedOrder(fixture.id);
      const order = await saveItems(
        placed,
        { lines: [{ variantId: fixture.variantId, quantity: 2 }], combos: [] },
        placed.totalBdt + placed.lines[0].unitPriceBdt,
      ).expect(200);
      await request(app.getHttpServer())
        .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/discount`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({
          manualDiscountBdt: 100,
          expectedManualDiscountBdt: 0,
          reason: "Loyal customer",
        })
        .expect(200);
      await confirmOrder(fixture.id);
      await dispatchOrder(fixture.id, staff.cookie).expect(201);
      return { ...fixture, totalBdt: order.body.totalBdt - 100 };
    };

    const order = await createDispatchedOrder();
    expect(await recordOutcome(order.id, "delivery_failed")).toMatchObject({
      fulfillmentStatus: "delivery_failed",
      codAmountDueBdt: 0,
    });
    expect(
      await recordOutcome(order.id, "partially_delivered", [
        { variantId: order.variantId, quantity: 1 },
      ]),
    ).toMatchObject({ codAmountDueBdt: order.totalBdt - 250 + 50 });
    expect(await recordOutcome(order.id, "delivered")).toMatchObject({
      codAmountDueBdt: order.totalBdt,
    });

    const returned = await createDispatchedOrder();
    expect(await recordOutcome(returned.id, "returned")).toMatchObject({
      fulfillmentStatus: "returned",
      codAmountDueBdt: 0,
    });
  });

  it("serializes two staff dispatches to one inventory consumption", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const input = {
      deliveryOperator: "AARAJ Dispatch Desk",
      handoffReference: "RACE-TEST-01",
    };
    const [first, second] = await Promise.all([
      dispatchOrder(fixture.id, staff.cookie, randomUUID(), input),
      dispatchOrder(fixture.id, secondStaff.cookie, randomUUID(), input),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    expect(await stockFor(fixture.variantId)).toEqual({
      variantId: fixture.variantId,
      quantityOnHand: 1,
      quantityReserved: 0,
      updatedAt: expect.any(Date),
    });
    const [stored] = await database.db
      .select()
      .from(customerOrder)
      .where(eq(customerOrder.id, fixture.id));
    expect(stored?.fulfillmentStatus).toBe("dispatched");
  });

  it("rolls back Inventory consumption and Order state when the dispatch audit cannot be written", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const audit = app.get(AuditService);
    const appendAudit = audit.append.bind(audit);
    const append = vi
      .spyOn(audit, "append")
      .mockImplementation(async (transaction, event) => {
        if (event.eventType === "commerce.cod_order_dispatched") {
          throw new Error("Injected dispatch audit failure.");
        }
        return appendAudit(transaction, event);
      });
    const before = await stockFor(fixture.variantId);
    try {
      await dispatchOrder(fixture.id, staff.cookie).expect(500);
    } finally {
      append.mockRestore();
    }
    const order = await orderById(fixture.id);
    expect(order?.fulfillmentStatus).toBe("awaiting_dispatch");
    expect(order?.dispatchCommandId).toBeNull();
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: before.quantityOnHand,
      quantityReserved: before.quantityReserved,
    });
    const [reservation] = await database.db
      .select()
      .from(inventoryStockReservation)
      .where(eq(inventoryStockReservation.id, fixture.reservationId));
    expect(reservation?.status).toBe("held");
    const commands = await database.db
      .select()
      .from(inventoryReservationCommand)
      .where(
        eq(inventoryReservationCommand.reservationId, fixture.reservationId),
      );
    expect(
      commands.filter(({ operation }) => operation === "consume"),
    ).toHaveLength(0);
  });

  it("lets the database reject dispatch without the matching consumed reservation", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const before = await stockFor(fixture.variantId);
    let transitionError: unknown;
    try {
      await database.db
        .update(customerOrder)
        .set({
          fulfillmentStatus: "dispatched",
          deliveryProvider: "manual",
          dispatchCommandId: randomUUID(),
          dispatchRequestFingerprint: "a".repeat(64),
          deliveryOperator: "AARAJ Dispatch Desk",
          dispatchedBy: staff.id,
          dispatchedAt: sql`clock_timestamp()`,
        })
        .where(eq(customerOrder.id, fixture.id));
    } catch (error) {
      transitionError = error;
    }
    expect(transitionError).toMatchObject({
      cause: {
        message: expect.stringContaining(
          "The Order reservation must be consumed before dispatch",
        ),
      },
    });
    expect((await orderById(fixture.id))?.fulfillmentStatus).toBe(
      "awaiting_dispatch",
    );
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: before.quantityOnHand,
      quantityReserved: before.quantityReserved,
    });
  });

  it("authenticates Pathao webhook handshakes and bounds webhook bodies", async () => {
    const webhookPath = `${API_V1_BASE_PATH}/delivery/pathao/webhook`;
    const verifySignature = vi.spyOn(
      app.get(PathaoService),
      "verifyWebhookSignature",
    );
    const valid = await request(app.getHttpServer())
      .post(webhookPath)
      .set("Content-Type", "application/json")
      .set("Origin", "https://courier.pathao.example")
      .set("Sec-Fetch-Site", "cross-site")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({ event: "webhook_integration" });
    expect(valid.status, JSON.stringify(valid.body)).toBe(202);
    expect(verifySignature).toHaveBeenCalledWith("pathao-test-webhook-secret");
    expect(valid.headers["x-pathao-merchant-webhook-integration-secret"]).toBe(
      "f3992ecc-59da-4cbe-a049-a13da2018d51",
    );
    expect(valid.body).toEqual({ handshake: true, duplicate: false });

    await request(app.getHttpServer())
      .post(webhookPath)
      .set("Content-Type", "application/json")
      .set("Origin", "https://courier.pathao.example")
      .set("Sec-Fetch-Site", "cross-site")
      .set("X-PATHAO-Signature", "wrong-secret")
      .send({ event: "webhook_integration" })
      .expect(401);

    await request(app.getHttpServer())
      .post(webhookPath)
      .set("Content-Type", "text/plain")
      .set("Origin", "https://courier.pathao.example")
      .set("Sec-Fetch-Site", "cross-site")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send('{"event":"webhook_integration"}')
      .expect(400);

    await request(app.getHttpServer())
      .post(webhookPath)
      .set("Content-Type", "application/json")
      .set("Origin", "https://courier.pathao.example")
      .set("Sec-Fetch-Site", "cross-site")
      .send('{"event":')
      .expect(400);

    await request(app.getHttpServer())
      .post(webhookPath)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({ event: "", store_id: "not-an-integer" })
      .expect(422);

    await request(app.getHttpServer())
      .post(webhookPath)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({ event: "order.updated", filler: "x".repeat(34_000) })
      .expect(413);

    await request(app.getHttpServer())
      .put(webhookPath)
      .set("Origin", "https://courier.pathao.example")
      .set("Sec-Fetch-Site", "cross-site")
      .send({ event: "webhook_integration" })
      .expect(403);

    await request(app.getHttpServer())
      .post(`${webhookPath}/unexpected`)
      .set("Origin", "https://courier.pathao.example")
      .set("Sec-Fetch-Site", "cross-site")
      .send({ event: "webhook_integration" })
      .expect(403);
  });

  it("blocks dispatch during Pathao booking, attaches an early webhook, and allows the confirmed Pathao handoff", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao race Order fixture is missing.");
    let startCreate!: () => void;
    let releaseCreate!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      startCreate = resolve;
    });
    const createResponseGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const consignmentId = "PATHAO-EARLY-WEBHOOK-01";
    const provider = mockPathaoApi({
      orderReference: order.reference,
      consignmentId,
      createOrderStarted: startCreate,
      waitBeforeCreateOrderResponse: createResponseGate,
    });
    const bookingRequest = request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .then((response) => response);

    await createStarted;
    const assignment = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(assignment.body.claimStatus).toBe("submitting");
    await dispatchOrder(fixture.id, staff.cookie).expect(409);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.created",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T00:30:00Z",
        store_id: 101,
      })
      .expect(202);
    const [earlyEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, consignmentId));
    expect(earlyEvent).toMatchObject({
      bookingId: null,
      processingState: "unmatched",
    });

    releaseCreate();
    const booked = await bookingRequest;
    expect(booked.status).toBe(201);
    expect(booked.body).toMatchObject({ status: "booked", consignmentId });
    const [attachedEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, consignmentId));
    expect(attachedEvent).toMatchObject({
      bookingId: expect.any(String),
      processingState: "pending",
      lastErrorCode: null,
    });
    await app.get(PathaoService).processPendingWebhooks();
    const [verifiedEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, consignmentId));
    expect(verifiedEvent?.processingState).toBe("verified");

    const dispatched = await dispatchOrder(
      fixture.id,
      staff.cookie,
      randomUUID(),
      {
        deliveryProvider: "pathao",
        deliveryOperator: "AARAJ Dispatch Desk",
        handoffReference: "PATHAO-HANDOFF-01",
      },
    ).expect(201);
    expect(dispatched.body.courierHandoff.deliveryProvider).toBe("pathao");
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 0,
    });
    expect(
      provider.requests.filter(
        ({ url, method }) =>
          url.endsWith("/aladdin/api/v1/orders") && method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("rejects Pathao booking after a manual dispatch has consumed the reservation", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const provider = mockPathaoApi();
    await dispatchOrder(fixture.id, staff.cookie).expect(201);
    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(409);
    expect(
      provider.requests.filter(
        ({ url, method }) =>
          url.endsWith("/aladdin/api/v1/orders") && method === "POST",
      ),
    ).toHaveLength(0);
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 0,
    });
  });

  it("unlocks Order edits and rebooking only after Pathao confirms pre-pickup cancellation", async () => {
    const fixture = await createGuestOrder(4);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order)
      throw new Error("Pathao cancellation Order fixture is missing.");
    const addedVariantId = await createVariant(2, 500);
    const before = await managedOrder(fixture.id);
    const items = orderItems(before);
    items.lines.push({ variantId: addedVariantId, quantity: 1 });
    const added = await saveItems(before, items, before.totalBdt + 500).expect(
      200,
    );

    const provider = mockPathaoApi({ orderReference: order.reference });
    const managementPath = `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`;
    const firstBooking = await request(app.getHttpServer())
      .post(`${managementPath}/book`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    const firstConsignmentId = firstBooking.body.consignmentId as string;

    await saveItems(added.body, orderItems(before), before.totalBdt).expect(
      409,
    );

    provider.state.infoStatus = "pickup-cancelled";
    const cancelled = await request(app.getHttpServer())
      .post(`${managementPath}/sync-status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send()
      .expect(200);
    expect(cancelled.body).toMatchObject({
      status: "cancelled",
      trackingProgress: "cancelled",
      consignmentId: firstConsignmentId,
    });

    const removal = await saveItems(
      await managedOrder(fixture.id),
      orderItems(before),
      before.totalBdt,
    ).expect(200);
    expect(removal.body.lines).toHaveLength(1);
    expect((await stockFor(addedVariantId)).quantityReserved).toBe(0);

    const rebooked = await request(app.getHttpServer())
      .post(`${managementPath}/book`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    expect(rebooked.body).toMatchObject({
      status: "booked",
    });
    const secondConsignmentId = rebooked.body.consignmentId as string;

    const bookings = await database.db
      .select({
        status: pathaoBooking.status,
        consignmentId: pathaoBooking.consignmentId,
      })
      .from(pathaoBooking)
      .where(eq(pathaoBooking.orderId, fixture.id))
      .orderBy(asc(pathaoBooking.createdAt), asc(pathaoBooking.id));
    expect(bookings).toEqual([
      { status: "cancelled", consignmentId: firstConsignmentId },
      { status: "booked", consignmentId: secondConsignmentId },
    ]);
    await expect(
      app.get(PathaoService).getManagementBookingSummaries([fixture.id]),
    ).resolves.toEqual([
      {
        orderId: fixture.id,
        status: "booked",
        trackingProgress: "booked",
        consignmentId: secondConsignmentId,
      },
    ]);
    expect(
      provider.requests.filter(
        ({ url, method }) =>
          url.endsWith("/aladdin/api/v1/orders") && method === "POST",
      ),
    ).toHaveLength(2);
  });

  it("releases a Pathao booking claim from the verified pickup-cancelled webhook", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order)
      throw new Error("Pathao webhook cancellation Order fixture is missing.");
    const provider = mockPathaoApi({ orderReference: order.reference });
    const managementPath = `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`;

    const booking = await request(app.getHttpServer())
      .post(`${managementPath}/book`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    const consignmentId = booking.body.consignmentId as string;
    provider.state.infoStatus = "pickup-cancelled";

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.pickup-cancelled",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T01:00:00Z",
        store_id: 101,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();

    const management = await request(app.getHttpServer())
      .get(managementPath)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(management.body).toMatchObject({
      booking: {
        status: "cancelled",
        trackingProgress: "cancelled",
        consignmentId,
      },
      claimStatus: null,
    });

    const cancelledOrder = await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "cancelled", reason: "Customer cancelled before pickup" })
      .expect(200);
    expect(cancelledOrder.body.status).toBe("cancelled");
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(0);
  });

  async function createEarlyPathaoHandoff() {
    const fixture = await createGuestOrder(1);
    await confirmOrder(fixture.id);
    const order = (await orderById(fixture.id))!;
    const provider = mockPathaoApi({ orderReference: order.reference });
    const managementPath = `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`;
    const manage = (action: "book" | "sync-status") =>
      request(app.getHttpServer())
        .post(`${managementPath}/${action}`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .set("Idempotency-Key", randomUUID())
        .send();
    const recordPickup = (consignmentId: string) =>
      dispatchOrder(fixture.id, staff.cookie, randomUUID(), {
        deliveryProvider: "pathao",
        deliveryOperator: "Pathao Courier",
        handoffReference: consignmentId,
      });
    const booking = await manage("book").expect(201);
    const consignmentId = booking.body.consignmentId as string;
    await recordPickup(consignmentId).expect(201);
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 0,
      quantityReserved: 0,
    });
    const sendCancellation = () =>
      request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
        .set("Content-Type", "application/json")
        .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
        .send({
          event: "order.pickup-cancelled",
          consignment_id: consignmentId,
          merchant_order_id: order.reference,
          timestamp: "2026-10-10T01:00:00Z",
          store_id: 101,
        })
        .expect(202);
    return { fixture, manage, provider, recordPickup, sendCancellation };
  }

  it("undoes an early Pathao handoff when a sync confirms the pickup was cancelled", async () => {
    const { fixture, manage, provider, recordPickup, sendCancellation } =
      await createEarlyPathaoHandoff();
    await sendCancellation();
    const inboxRow = and(
      eq(pathaoWebhookInbox.eventName, "order.pickup-cancelled"),
      eq(
        pathaoWebhookInbox.merchantOrderId,
        (await orderById(fixture.id))!.reference,
      ),
    );
    const [linkedBooking] = await database.db
      .select({ id: pathaoBooking.id })
      .from(pathaoBooking)
      .where(eq(pathaoBooking.orderId, fixture.id));
    await database.db
      .update(pathaoWebhookInbox)
      .set({
        bookingId: linkedBooking!.id,
        processingState: "reconciliation_required",
        lastErrorCode: "PATHAO_CANCELLATION_AFTER_DISPATCH_BLOCKED",
      })
      .where(inboxRow);

    provider.state.infoStatus = "pickup-cancelled";
    const synced = await manage("sync-status").expect(200);
    expect(synced.body.status).toBe("cancelled");
    const restored = await managedOrder(fixture.id);
    expect(restored).toMatchObject({
      status: "confirmed",
      fulfillmentStatus: "awaiting_dispatch",
      courierHandoff: null,
      canEditItems: true,
    });
    expect(restored.availableStatusActions).toContain("cancelled");
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 1,
    });
    await app.get(PathaoService).processPendingWebhooks();
    const [event] = await database.db
      .select({ state: pathaoWebhookInbox.processingState })
      .from(pathaoWebhookInbox)
      .where(inboxRow);
    expect(event?.state).toBe("verified");

    provider.state.infoStatus = "pending";
    const rebooked = await manage("book").expect(201);
    await recordPickup(rebooked.body.consignmentId as string).expect(201);
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 0,
      quantityReserved: 0,
    });
  });

  it("undoes an early Pathao handoff from the pickup-cancelled webhook", async () => {
    const { fixture, provider, sendCancellation } =
      await createEarlyPathaoHandoff();
    provider.state.infoStatus = "pickup-cancelled";
    await sendCancellation();
    await app.get(PathaoService).processPendingWebhooks();

    expect(await orderById(fixture.id)).toMatchObject({
      fulfillmentStatus: "awaiting_dispatch",
      deliveryProvider: null,
      dispatchedAt: null,
    });
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 1,
    });
  });

  it("keeps a Pathao handoff locked after pickup or a recorded outcome", async () => {
    const picked = await createEarlyPathaoHandoff();
    picked.provider.state.infoStatus = "picked";
    await picked.manage("sync-status").expect(200);
    picked.provider.state.infoStatus = "pickup-cancelled";
    const afterPickup = await picked.manage("sync-status").expect(409);
    expect(afterPickup.body.errorCode).toBe(
      "PATHAO_CANCELLATION_AFTER_PICKUP_BLOCKED",
    );

    const failed = await createEarlyPathaoHandoff();
    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${failed.fixture.id}/fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "delivery_failed", reason: "Customer unreachable" })
      .expect(201);
    failed.provider.state.infoStatus = "pickup-cancelled";
    const afterOutcome = await failed.manage("sync-status").expect(409);
    expect(afterOutcome.body.errorCode).toBe(
      "PATHAO_CANCELLATION_AFTER_DISPATCH_BLOCKED",
    );
    for (const { fixture } of [picked, failed]) {
      expect(await stockFor(fixture.variantId)).toMatchObject({
        quantityOnHand: 0,
        quantityReserved: 0,
      });
    }
  });

  it("keeps Order changes blocked when Pathao reports the parcel in transit", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao in-transit Order fixture is missing.");
    const provider = mockPathaoApi({ orderReference: order.reference });
    const managementPath = `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`;
    const booking = await request(app.getHttpServer())
      .post(`${managementPath}/book`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    const consignmentId = booking.body.consignmentId as string;
    provider.state.infoStatus = "in-transit";

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.in-transit",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T01:00:00Z",
        store_id: 101,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();

    provider.state.infoStatus = "pickup-cancelled";
    await request(app.getHttpServer())
      .post(`${managementPath}/sync-status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send()
      .expect(409);
    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "cancelled", reason: "Customer requested cancellation" })
      .expect(409);

    const management = await request(app.getHttpServer())
      .get(managementPath)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(management.body).toMatchObject({
      booking: { status: "booked", trackingProgress: "in_transit" },
      claimStatus: "booked",
    });
    expect((await orderById(fixture.id))?.status).toBe("confirmed");
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
  });

  it("shows Pathao pickup failure without calling it an order hold", async () => {
    const fixture = await createGuestOrder(1);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao pickup failure fixture is missing.");
    const provider = mockPathaoApi({ orderReference: order.reference });
    const booking = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    provider.state.infoStatus = "pickup-failed";

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.pickup-failed",
        consignment_id: booking.body.consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T01:00:00Z",
        store_id: 101,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();

    const summaries = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/orders`)
      .set("Cookie", staff.cookie)
      .query({ orderIds: fixture.id })
      .expect(200);
    expect(summaries.body[0]).toMatchObject({
      trackingProgress: "pickup_failed",
    });
    const tracking = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/tracking/lookup`)
      .set("Origin", origin)
      .send({ reference: order.reference, phone: "01712345678" })
      .expect(200);
    expect(tracking.body.trackingProgress).toBe("pickup_failed");
    expect(tracking.body.timeline.at(-1)).toMatchObject({
      trackingProgress: "pickup_failed",
    });
    expect((await orderById(fixture.id))?.status).toBe("confirmed");
  });

  it("verifies Pickup_On_Hold from Order Info for webhooks and manual sync", async () => {
    const fixture = await createGuestOrder(1);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao on-hold Order fixture is missing.");
    const provider = mockPathaoApi({ orderReference: order.reference });
    const managementPath = `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`;
    const booking = await request(app.getHttpServer())
      .post(`${managementPath}/book`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    const consignmentId = booking.body.consignmentId as string;
    provider.state.infoStatus = "Pickup_On_Hold";

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.on-hold",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T01:00:00Z",
        store_id: 101,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();

    const [webhook] = await database.db
      .select({
        processingState: pathaoWebhookInbox.processingState,
        providerOrderStatus: pathaoWebhookInbox.providerOrderStatus,
      })
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, consignmentId));
    expect(webhook).toEqual({
      processingState: "verified",
      providerOrderStatus: "Pickup_On_Hold",
    });

    const synced = await request(app.getHttpServer())
      .post(`${managementPath}/sync-status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send()
      .expect(200);
    expect(synced.body).toMatchObject({
      status: "booked",
      trackingProgress: "on_hold",
      consignmentId,
    });
    const [savedBooking] = await database.db
      .select({
        trackingProgress: pathaoBooking.trackingProgress,
        providerOrderStatus: pathaoBooking.providerOrderStatus,
      })
      .from(pathaoBooking)
      .where(eq(pathaoBooking.orderId, fixture.id));
    expect(savedBooking).toEqual({
      trackingProgress: "on_hold",
      providerOrderStatus: "Pickup_On_Hold",
    });

    const summaries = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/orders`)
      .set("Cookie", staff.cookie)
      .query({ orderIds: fixture.id })
      .expect(200);
    expect(summaries.body[0]).toMatchObject({
      status: "booked",
      trackingProgress: "on_hold",
      consignmentId,
    });
    expect((await orderById(fixture.id))?.status).toBe("confirmed");
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);

    provider.state.infoStatus = "pickup-cancelled";
    const cancelled = await request(app.getHttpServer())
      .post(`${managementPath}/sync-status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send()
      .expect(200);
    expect(cancelled.body).toMatchObject({
      status: "cancelled",
      trackingProgress: "cancelled",
      consignmentId,
    });
    const rebooked = await request(app.getHttpServer())
      .post(`${managementPath}/book`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    expect(rebooked.body).toMatchObject({ status: "booked" });
    expect(rebooked.body.consignmentId).not.toBe(consignmentId);
  });

  it("resets a Pathao booking on hold so the Order can be booked again", async () => {
    const fixture = await createGuestOrder(1);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao reset Order fixture is missing.");
    const provider = mockPathaoApi({ orderReference: order.reference });
    const managementPath = `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`;
    const post = (action: string) =>
      request(app.getHttpServer())
        .post(`${managementPath}/${action}`)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .set("Idempotency-Key", randomUUID())
        .send();

    const oldConsignmentId = (await post("book").expect(201)).body
      .consignmentId as string;
    provider.state.infoStatus = "Pickup_On_Hold";
    await post("sync-status").expect(200);

    const reset = await post("reset").expect(200);
    expect(reset.body).toMatchObject({
      status: "cancelled",
      consignmentId: oldConsignmentId,
    });
    const rebooked = await post("book").expect(201);
    expect(rebooked.body.consignmentId).not.toBe(oldConsignmentId);

    const management = await request(app.getHttpServer())
      .get(managementPath)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(management.body.booking.consignmentId).toBe(
      rebooked.body.consignmentId,
    );
    expect(management.body.history).toMatchObject([
      { status: "cancelled", consignmentId: oldConsignmentId },
    ]);

    provider.state.infoStatus = "in-transit";
    await post("sync-status").expect(200);
    await post("reset").expect(409);

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.in-transit",
        consignment_id: oldConsignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T01:00:00Z",
        store_id: 101,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();
    const [webhook] = await database.db
      .select({ processingState: pathaoWebhookInbox.processingState })
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, oldConsignmentId));
    expect(webhook?.processingState).toBe("reconciliation_required");
  });

  it("books with the active default store and derives package data from the Order", async () => {
    const fixture = await createGuestOrder(2, {
      instructions: "Call from the gate\nUse the east entrance",
    });
    await confirmOrder(fixture.id);
    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/discount`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({
        manualDiscountBdt: 100,
        expectedManualDiscountBdt: 0,
        reason: "Customer agreed to a phone discount",
      })
      .expect(200);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao booking Order fixture is missing.");
    expect(order.manualDiscountBdt).toBe(100);
    const provider = mockPathaoApi({
      orderReference: order.reference,
      consignmentId: "PATHAO-TEST-0001",
    });

    const bookingUrl = `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`;
    const [firstBooking, competingBooking] = await Promise.all([
      request(app.getHttpServer())
        .post(bookingUrl)
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .set("Idempotency-Key", randomUUID())
        .send(),
      request(app.getHttpServer())
        .post(bookingUrl)
        .set("Origin", origin)
        .set("Cookie", secondStaff.cookie)
        .set("Idempotency-Key", randomUUID())
        .send(),
    ]);
    expect(
      [firstBooking.status, competingBooking.status].sort(
        (left, right) => left - right,
      ),
    ).toEqual([201, 409]);
    const booking =
      firstBooking.status === 201 ? firstBooking : competingBooking;
    expect(booking.body).toMatchObject({
      orderId: fixture.id,
      source: "api",
      status: "booked",
      consignmentId: "PATHAO-TEST-0001",
      deliveryFeeBdt: 83.46,
    });
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityReserved: 1,
      quantityOnHand: 2,
    });
    expect((await stockFor(fixture.variantId)).quantityOnHand).toBe(2);

    const createRequests = provider.requests.filter(
      ({ url, method }) =>
        url.endsWith("/aladdin/api/v1/orders") && method === "POST",
    );
    expect(createRequests).toHaveLength(1);
    const createRequest = createRequests[0];
    expect(createRequest?.body).toMatchObject({
      store_id: 101,
      merchant_order_id: order.reference,
      recipient_name: "E2E Recipient",
      recipient_phone: "01712345678",
      special_instruction: "Call from the gate Use the east entrance",
      delivery_type: 48,
      item_type: 2,
      item_quantity: 1,
      item_weight: 0.5,
      amount_to_collect: order.codAmountDueBdt,
    });
    expect(createRequest?.body).not.toHaveProperty("recipient_city");
    expect(createRequest?.body).not.toHaveProperty("recipient_zone");
    expect(createRequest?.body).not.toHaveProperty("recipient_area");
    expect(createRequest?.body).not.toHaveProperty("item_description");

    const longInstruction = "x".repeat(201);
    const longInstructionFixture = await createGuestOrder(2, {
      instructions: longInstruction,
    });
    await confirmOrder(longInstructionFixture.id);
    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${longInstructionFixture.id}/book`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    const longInstructionRequest = provider.requests.find(
      ({ url, method, body }) =>
        url.endsWith("/aladdin/api/v1/orders") &&
        method === "POST" &&
        body?.special_instruction === longInstruction,
    );
    expect(longInstructionRequest?.body?.special_instruction).toBe(
      longInstruction,
    );
    expect(
      provider.requests.filter(
        ({ url, method }) =>
          url.endsWith("/aladdin/api/v1/orders") && method === "POST",
      ),
    ).toHaveLength(2);

    const duplicateWebhook = {
      event: "order.picked",
      consignment_id: "PATHAO-TEST-0001",
      merchant_order_id: order.reference,
      timestamp: "2026-10-10T01:00:00Z",
      updated_at: "2026-10-10 07:00:00",
      store_id: 101,
    };
    const [firstAcceptance, secondAcceptance] = await Promise.all([
      request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
        .set("Content-Type", "application/json")
        .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
        .send(duplicateWebhook)
        .expect(202),
      request(app.getHttpServer())
        .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
        .set("Content-Type", "application/json")
        .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
        .send(duplicateWebhook)
        .expect(202),
    ]);
    expect(
      [firstAcceptance.body.duplicate, secondAcceptance.body.duplicate].sort(
        (left, right) => Number(left) - Number(right),
      ),
    ).toEqual([false, true]);
    const [persistedEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, "PATHAO-TEST-0001"));
    expect(persistedEvent?.processingState).toBe("pending");

    provider.state.infoStatus = "picked";
    await Promise.all([
      app.get(PathaoService).processPendingWebhooks(),
      app.get(PathaoService).processPendingWebhooks(),
    ]);
    const [preDispatchEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(
        and(
          eq(pathaoWebhookInbox.consignmentId, "PATHAO-TEST-0001"),
          eq(pathaoWebhookInbox.eventName, "order.picked"),
        ),
      );
    expect(preDispatchEvent).toMatchObject({
      processingState: "verified",
      providerOrderStatus: "picked",
      lastErrorCode: null,
    });
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
    expect((await stockFor(fixture.variantId)).quantityOnHand).toBe(2);

    const dispatch = await dispatchOrder(
      fixture.id,
      staff.cookie,
      randomUUID(),
      {
        deliveryProvider: "pathao",
        deliveryOperator: "AARAJ Dispatch Desk",
      },
    ).expect(201);
    expect(dispatch.body).toMatchObject({
      fulfillmentStatus: "dispatched",
      collectionStatus: "uncollected",
      codAmountDueBdt: order.codAmountDueBdt,
    });
    expect((await stockFor(fixture.variantId)).quantityOnHand).toBe(1);
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(0);

    provider.state.infoStatus = "in-transit";
    provider.state.infoUnavailable = true;
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.in-transit",
        consignment_id: "PATHAO-TEST-0001",
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T02:00:00Z",
        store_id: 101,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();
    const [retryingEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(
        and(
          eq(pathaoWebhookInbox.consignmentId, "PATHAO-TEST-0001"),
          eq(pathaoWebhookInbox.eventName, "order.in-transit"),
        ),
      );
    expect(retryingEvent).toMatchObject({
      processingState: "retry",
      lastErrorCode: "PATHAO_HTTP_503",
    });
    provider.state.infoUnavailable = false;
    await database.db
      .update(pathaoWebhookInbox)
      .set({ nextAttemptAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(pathaoWebhookInbox.id, retryingEvent!.id));
    await app.get(PathaoService).processPendingWebhooks();

    provider.state.infoStatus = "in-transit";
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.picked",
        consignment_id: "PATHAO-TEST-0001",
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T02:30:00Z",
        store_id: 101,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();
    const [staleEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(
        and(
          eq(pathaoWebhookInbox.consignmentId, "PATHAO-TEST-0001"),
          eq(pathaoWebhookInbox.eventName, "order.picked"),
        ),
      )
      .orderBy(desc(pathaoWebhookInbox.receivedAt))
      .limit(1);
    expect(staleEvent).toMatchObject({
      processingState: "verified",
      providerOrderStatus: "in-transit",
      lastErrorCode: null,
    });
    const [trackingAfterStaleEvent] = await database.db
      .select({ trackingProgress: pathaoBooking.trackingProgress })
      .from(pathaoBooking)
      .where(eq(pathaoBooking.orderId, fixture.id));
    expect(trackingAfterStaleEvent?.trackingProgress).toBe("in_transit");

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.returned",
        consignment_id: "PATHAO-TEST-0001",
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T02:45:00Z",
        store_id: 101,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();
    const beforeProviderReturn = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/orders/tracking/lookup`)
      .set("Origin", origin)
      .send({ reference: order.reference, phone: "01712345678" })
      .expect(200);
    expect(beforeProviderReturn.body.trackingProgress).toBe("in_transit");
    expect(beforeProviderReturn.body.timeline).not.toContainEqual(
      expect.objectContaining({ trackingProgress: "returning" }),
    );

    provider.state.infoStatus = "returned-to-merchant";
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.returned-to-merchant",
        consignment_id: "PATHAO-TEST-0001",
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T03:00:00Z",
        store_id: 101,
        return_consignment_id: "PATHAO-RETURN-0001",
        return_type: "return",
        reason: "Customer refused delivery",
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();

    const [returnEvent] = await database.db
      .select({ normalizedPayload: pathaoWebhookInbox.normalizedPayload })
      .from(pathaoWebhookInbox)
      .where(
        and(
          eq(pathaoWebhookInbox.consignmentId, "PATHAO-TEST-0001"),
          eq(pathaoWebhookInbox.eventName, "order.returned-to-merchant"),
        ),
      );
    expect(returnEvent?.normalizedPayload).toMatchObject({
      returnConsignmentId: "PATHAO-RETURN-0001",
      returnType: "return",
      reason: "Customer refused delivery",
    });

    const customerTracking = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${fixture.id}/tracking`)
      .set("Cookie", fixture.cookie)
      .expect(200);
    expect(customerTracking.headers["cache-control"]).toContain("no-store");
    expect(customerTracking.body).toMatchObject({
      booking: {
        consignmentId: "PATHAO-TEST-0001",
        trackingProgress: "returned",
      },
      observations: expect.arrayContaining([
        expect.objectContaining({ event: "order.in-transit" }),
        expect.objectContaining({ event: "order.returned-to-merchant" }),
      ]),
    });
    expect(customerTracking.body).not.toHaveProperty("providerOrderStatus");
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${fixture.id}/tracking`)
      .set("Cookie", customer.cookie)
      .expect(404);
    const customerOrderResponse = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${fixture.id}`)
      .set("Cookie", fixture.cookie)
      .expect(200);
    expect(customerOrderResponse.body.collectionStatus).toBe("uncollected");
    expect(customerOrderResponse.body.codAmountDueBdt).toBe(
      order.codAmountDueBdt,
    );
    expect((await stockFor(fixture.variantId)).quantityOnHand).toBe(1);
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(0);
  });

  it("routes an expired webhook lease at the retry limit to Delivery Issues", async () => {
    const fixture = await createGuestOrder(1);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao retry Order fixture is missing.");
    const consignmentId = `PATHAO-EXHAUSTED-${randomUUID().slice(0, 8).toUpperCase()}`;
    const provider = mockPathaoApi({
      orderReference: order.reference,
      consignmentId,
    });

    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.in-transit",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T06:00:00Z",
        store_id: 101,
      })
      .expect(202);

    const [event] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, consignmentId));
    if (!event) throw new Error("Pathao webhook fixture is missing.");
    await database.db
      .update(pathaoWebhookInbox)
      .set({
        processingState: "processing",
        attemptCount: 8,
        processingLeaseOwner: randomUUID(),
        processingLeaseExpiresAt: sql`clock_timestamp() - interval '1 second'`,
        lastErrorCode: null,
      })
      .where(eq(pathaoWebhookInbox.id, event.id));

    const infoPath = `/aladdin/api/v1/orders/${consignmentId}/info`;
    const infoRequestsBefore = provider.requests.filter(({ url }) =>
      url.endsWith(infoPath),
    ).length;
    await app.get(PathaoService).processPendingWebhooks();

    const [exhaustedEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.id, event.id));
    expect(exhaustedEvent).toMatchObject({
      processingState: "reconciliation_required",
      attemptCount: 8,
      lastErrorCode: "PATHAO_WEBHOOK_ATTEMPTS_EXHAUSTED",
    });
    expect(
      provider.requests.filter(({ url }) => url.endsWith(infoPath)),
    ).toHaveLength(infoRequestsBefore);

    const issues = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/issues`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(issues.body.issues).toContainEqual(
      expect.objectContaining({
        id: event.id,
        orderId: fixture.id,
        errorCode: "PATHAO_WEBHOOK_ATTEMPTS_EXHAUSTED",
        status: "reconciliation_required",
      }),
    );
  });

  it("keeps delivered and paid courier observations separate from COD collection and Inventory", async () => {
    const fixture = await createGuestOrder(1);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao delivery Order fixture is missing.");
    const consignmentId = `PATHAO-DELIVERED-${randomUUID().slice(0, 8).toUpperCase()}`;
    const provider = mockPathaoApi({
      orderReference: order.reference,
      consignmentId,
    });

    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    await dispatchOrder(fixture.id, staff.cookie, randomUUID(), {
      deliveryProvider: "pathao",
      deliveryOperator: "AARAJ Dispatch Desk",
    }).expect(201);

    provider.state.infoStatus = "delivered";
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.delivered",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T06:00:00Z",
        store_id: 101,
        collected_amount: order.codAmountDueBdt,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.paid",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T06:01:00Z",
        store_id: 101,
        collected_amount: order.codAmountDueBdt,
      })
      .expect(202);
    await app.get(PathaoService).processPendingWebhooks();

    const customerOrderResponse = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${fixture.id}`)
      .set("Cookie", fixture.cookie)
      .expect(200);
    expect(customerOrderResponse.body).toMatchObject({
      status: "confirmed",
      fulfillmentStatus: "dispatched",
      collectionStatus: "uncollected",
      codAmountDueBdt: order.codAmountDueBdt,
      totalBdt: order.totalBdt,
    });
    expect((await stockFor(fixture.variantId)).quantityOnHand).toBe(0);
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(0);
    const staffBookingDetails = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(staffBookingDetails.body.observations).toContainEqual(
      expect.objectContaining({
        event: "order.delivered",
        providerCollectedAmount: order.codAmountDueBdt,
      }),
    );
    const customerTracking = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${fixture.id}/tracking`)
      .set("Cookie", fixture.cookie)
      .expect(200);
    expect(customerTracking.body.observations[0]).not.toHaveProperty(
      "providerCollectedAmount",
    );
    const providerObservations = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, consignmentId));
    expect(providerObservations).toHaveLength(2);
    expect(
      providerObservations.every(
        (observation) => observation.processingState === "verified",
      ),
    ).toBe(true);
    expect(
      providerObservations.find(
        (observation) => observation.eventName === "order.paid",
      )?.providerCollectedAmountBdt,
    ).toBe(order.codAmountDueBdt);
  });

  it("quarantines mismatched stores, consignment IDs, and unknown events without changing Order or stock", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao mismatch Order fixture is missing.");
    const consignmentId = `PATHAO-MISMATCH-${randomUUID().slice(0, 8).toUpperCase()}`;
    const provider = mockPathaoApi({
      orderReference: order.reference,
      consignmentId,
    });

    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.in-transit",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T07:00:00Z",
        store_id: 202,
      })
      .expect(202);
    provider.state.infoStatus = "in-transit";
    await app.get(PathaoService).processPendingWebhooks();
    const [mismatchedStore] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, consignmentId));
    expect(mismatchedStore).toMatchObject({
      processingState: "reconciliation_required",
      lastErrorCode: "PATHAO_ORDER_IDENTITY_MISMATCH",
    });

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.in-transit",
        consignment_id: `${consignmentId}-WRONG`,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T07:01:00Z",
        store_id: 101,
      })
      .expect(202);
    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.unknown-delivery-outcome",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T07:02:00Z",
        store_id: 101,
      })
      .expect(202);

    const booking = await app
      .get(PathaoService)
      .getManagementBooking(fixture.id);
    expect(booking).toMatchObject({
      status: "booked",
      trackingProgress: "booked",
    });
    expect((await orderById(fixture.id))?.collectionStatus).toBe("uncollected");
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 2,
      quantityReserved: 1,
    });
    const issues = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/issues`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(issues.body.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          orderId: fixture.id,
          orderReference: order.reference,
          consignmentId,
          merchantOrderId: order.reference,
          storeId: 202,
          providerStatus: "in-transit",
          errorCode: "PATHAO_ORDER_IDENTITY_MISMATCH",
        }),
        expect.objectContaining({
          consignmentId: `${consignmentId}-WRONG`,
          status: "unmatched",
        }),
        expect.objectContaining({
          event: "order.unknown-delivery-outcome",
          status: "reconciliation_required",
        }),
      ]),
    );
    const managementPath = `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`;
    provider.state.infoStatus = "delivered";
    await request(app.getHttpServer())
      .post(`${managementPath}/sync-status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send()
      .expect(200);

    const summaries = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/orders`)
      .set("Cookie", staff.cookie)
      .query({ orderIds: fixture.id })
      .expect(200);
    expect(summaries.body).toContainEqual(
      expect.objectContaining({
        orderId: fixture.id,
        status: "booked",
        trackingProgress: "delivered",
        consignmentId,
      }),
    );
    expect(summaries.body[0]).not.toHaveProperty("hasUnresolvedWebhookIssue");

    const remainingIssues = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/issues`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(remainingIssues.body.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          orderId: fixture.id,
          consignmentId,
          errorCode: "PATHAO_ORDER_IDENTITY_MISMATCH",
          status: "reconciliation_required",
        }),
      ]),
    );

    const [issue] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, consignmentId));
    if (!issue) throw new Error("Linked Pathao issue fixture is missing.");
    const resolveUrl = `${API_V1_BASE_PATH}/delivery/pathao/manage/webhooks/${issue.id}/resolve`;
    const recheckCommandId = randomUUID();
    const recheckBody = {
      action: "recheck",
      reason: "Recheck the identity against Pathao after operator review",
    };
    await request(app.getHttpServer())
      .post(resolveUrl)
      .set("Origin", origin)
      .set("Cookie", customer.cookie)
      .set("Idempotency-Key", randomUUID())
      .send(recheckBody)
      .expect(403);
    const rechecked = await request(app.getHttpServer())
      .post(resolveUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", recheckCommandId)
      .send(recheckBody)
      .expect(201);
    expect(rechecked.body).toEqual({
      eventId: issue.id,
      action: "recheck",
      status: "pending",
    });
    await request(app.getHttpServer())
      .post(resolveUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", recheckCommandId)
      .send(recheckBody)
      .expect(201);
    await request(app.getHttpServer())
      .post(resolveUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", recheckCommandId)
      .send({ ...recheckBody, reason: "Different reason for same command" })
      .expect(409);
    expect(
      await database.db
        .select()
        .from(pathaoWebhookResolution)
        .where(eq(pathaoWebhookResolution.commandId, recheckCommandId)),
    ).toHaveLength(1);

    await app.get(PathaoService).processPendingWebhooks();
    const [recheckedEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.id, issue.id));
    expect(recheckedEvent).toMatchObject({
      processingState: "reconciliation_required",
      attemptCount: 1,
    });
    const acknowledgeCommandId = randomUUID();
    const acknowledgeBody = {
      action: "acknowledge_no_change",
      reason: "Merchant panel confirms no tracking change is appropriate",
      verifiedInPathaoPanel: true,
    };
    const acknowledged = await request(app.getHttpServer())
      .post(resolveUrl)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", acknowledgeCommandId)
      .send(acknowledgeBody)
      .expect(201);
    expect(acknowledged.body).toEqual({
      eventId: issue.id,
      action: "acknowledge_no_change",
      status: "ignored",
    });
    const [terminalEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.id, issue.id));
    expect(terminalEvent?.processingState).toBe("ignored");
    const resolutionAudits = await database.db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.subjectId, fixture.id));
    expect(
      resolutionAudits.filter(
        (event) => event.eventType === "commerce.pathao_webhook_issue_resolved",
      ),
    ).toHaveLength(2);
    expect((await orderById(fixture.id))?.collectionStatus).toBe("uncollected");
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 2,
      quantityReserved: 1,
    });
  });

  it("does not blindly retry an ambiguous create and supports guarded staff reconciliation", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order)
      throw new Error("Pathao reconciliation Order fixture is missing.");
    const provider = mockPathaoApi({
      orderReference: order.reference,
      createOrderFails: true,
    });
    const commandId = randomUUID();
    const url = `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`;
    const uncertain = await request(app.getHttpServer())
      .post(url)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", commandId)
      .send()
      .expect(201);
    expect(uncertain.body).toMatchObject({
      status: "outcome_unknown",
      lastErrorCode: "PATHAO_NETWORK_UNAVAILABLE",
    });
    const claim = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(claim.body.claimStatus).toBe("outcome_unknown");
    const replay = await request(app.getHttpServer())
      .post(url)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", commandId)
      .send()
      .expect(201);
    expect(replay.body.status).toBe("outcome_unknown");
    expect(
      provider.requests.filter(
        ({ url: requestUrl, method }) =>
          requestUrl.endsWith("/aladdin/api/v1/orders") && method === "POST",
      ),
    ).toHaveLength(1);
    await dispatchOrder(fixture.id, staff.cookie).expect(409);
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);

    const reconciled = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/reconcile`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send({
        consignmentId: "PATHAO-TEST-AMBIG-01",
        reason: "Verified the consignment against the Pathao Merchant Panel",
        verifiedInPathaoPanel: true,
      })
      .expect(201);
    expect(reconciled.body).toMatchObject({
      status: "booked",
      deliveryType: 48,
      consignmentId: "PATHAO-TEST-AMBIG-01",
      reconciliationReason:
        "Verified the consignment against the Pathao Merchant Panel",
      reconciledAt: expect.any(String),
    });
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
    const dispatched = await dispatchOrder(
      fixture.id,
      staff.cookie,
      randomUUID(),
      {
        deliveryProvider: "pathao",
        deliveryOperator: "AARAJ Dispatch Desk",
      },
    ).expect(201);
    expect(dispatched.body.courierHandoff.deliveryProvider).toBe("pathao");
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 0,
    });
    const auditEvents = await database.db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.subjectId, fixture.id));
    expect(
      auditEvents.filter(
        (event) =>
          event.eventType === "commerce.pathao_booking_manually_reconciled",
      ),
    ).toHaveLength(1);
  });

  it("reconciles a verified manually created consignment without matching webhook references automatically", async () => {
    const fixture = await createGuestOrder(1);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Manual Pathao Order fixture is missing.");
    const provider = mockPathaoApi({ orderReference: order.reference });
    const webhook = await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.created",
        consignment_id: "PATHAO-TEST-MANUAL-01",
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T04:00:00Z",
        store_id: 101,
      })
      .expect(202);
    expect(webhook.body).toMatchObject({
      handshake: false,
      duplicate: false,
    });
    const issues = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/issues`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(issues.body.issues).toContainEqual(
      expect.objectContaining({
        orderId: null,
        consignmentId: "PATHAO-TEST-MANUAL-01",
        status: "unmatched",
      }),
    );

    provider.state.infoUnavailable = true;
    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/reconcile`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send({
        consignmentId: "PATHAO-TEST-MANUAL-01",
        reason: "Checking the manual consignment in the Pathao Merchant Panel",
        verifiedInPathaoPanel: true,
      })
      .expect(503);
    const unresolvedClaim = await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}`)
      .set("Cookie", staff.cookie)
      .expect(200);
    expect(unresolvedClaim.body).toMatchObject({
      booking: null,
      claimStatus: "reconciliation_required",
    });
    await dispatchOrder(fixture.id, staff.cookie).expect(409);
    provider.state.infoUnavailable = false;

    const reconciliationCommandId = randomUUID();
    const reconciliationBody = {
      consignmentId: "PATHAO-TEST-MANUAL-01",
      reason: "Verified the manual consignment in the Pathao Merchant Panel",
      verifiedInPathaoPanel: true,
    };
    const result = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/reconcile`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", reconciliationCommandId)
      .send(reconciliationBody)
      .expect(201);
    expect(result.body).toMatchObject({
      source: "manual",
      status: "booked",
      deliveryType: null,
    });
    const [stored] = await database.db
      .select()
      .from(pathaoBooking)
      .where(eq(pathaoBooking.orderId, fixture.id));
    const [attachedEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, "PATHAO-TEST-MANUAL-01"));
    expect(stored?.id).toBe(attachedEvent?.bookingId);
    expect(attachedEvent?.processingState).toBe("pending");
    await app.get(PathaoService).processPendingWebhooks();
    const [verifiedEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, "PATHAO-TEST-MANUAL-01"));
    expect(verifiedEvent?.processingState).toBe("verified");
    await database.db
      .update(pathaoWebhookInbox)
      .set({
        bookingId: null,
        processingState: "unmatched",
        processedAt: null,
      })
      .where(eq(pathaoWebhookInbox.id, verifiedEvent!.id));
    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/reconcile`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", reconciliationCommandId)
      .send(reconciliationBody)
      .expect(201);
    const [replayedEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.id, verifiedEvent!.id));
    expect(replayedEvent).toMatchObject({
      bookingId: stored?.id,
      processingState: "pending",
    });
    await app.get(PathaoService).processPendingWebhooks();
    const [reverifiedEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.id, verifiedEvent!.id));
    expect(reverifiedEvent?.processingState).toBe("verified");
    expect(
      provider.requests.some(
        ({ url, method }) =>
          url.endsWith("/aladdin/api/v1/orders") && method === "POST",
      ),
    ).toBe(false);
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
  });

  it("recovers a crashed booking and expired webhook lease in a fresh API process", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    if (!order) throw new Error("Pathao recovery Order fixture is missing.");

    const interruptedFixture = await createGuestOrder(1);
    const interruptedOrder = await orderById(interruptedFixture.id);
    if (!interruptedOrder)
      throw new Error("Interrupted Pathao booking Order fixture is missing.");
    const interruptedId = randomUUID();
    const interruptedCommandId = randomUUID();
    await database.db.insert(pathaoBooking).values({
      id: interruptedId,
      orderId: interruptedFixture.id,
      environment: "live",
      storeId: 101,
      deliveryType: 48,
      parcelQuantity: 1,
      parcelWeightKg: 0.5,
      merchantOrderId: interruptedOrder.reference,
      commandId: interruptedCommandId,
      requestFingerprint: "a".repeat(64),
      status: "submitting",
      submittedAt: sql`clock_timestamp() - interval '1 minute'`,
      createdBy: staff.id,
    });

    const consignmentId = `PATHAO-RESTART-${randomUUID().slice(0, 8).toUpperCase()}`;
    const provider = mockPathaoApi({
      orderReference: order.reference,
      consignmentId,
      createOrderFails: false,
    });
    const booked = await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/book`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .set("Idempotency-Key", randomUUID())
      .send()
      .expect(201);
    expect(booked.body.consignmentId).toBe(consignmentId);
    await dispatchOrder(fixture.id, staff.cookie, randomUUID(), {
      deliveryProvider: "pathao",
      deliveryOperator: "AARAJ Dispatch Desk",
    }).expect(201);

    await request(app.getHttpServer())
      .post(`${API_V1_BASE_PATH}/delivery/pathao/webhook`)
      .set("Content-Type", "application/json")
      .set("X-PATHAO-Signature", "pathao-test-webhook-secret")
      .send({
        event: "order.in-transit",
        consignment_id: consignmentId,
        merchant_order_id: order.reference,
        timestamp: "2026-10-10T05:00:00Z",
        store_id: 101,
      })
      .expect(202);
    const [inboxEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.consignmentId, consignmentId));
    if (!inboxEvent) throw new Error("Pathao webhook fixture was not saved.");
    await database.db
      .update(pathaoWebhookInbox)
      .set({
        processingState: "processing",
        processingLeaseOwner: randomUUID(),
        processingLeaseExpiresAt: sql`clock_timestamp() - interval '1 second'`,
      })
      .where(eq(pathaoWebhookInbox.id, inboxEvent.id));

    const { stdout } = await execFileAsync(
      process.execPath,
      [
        fileURLToPath(
          new URL("./pathao-recovery-process.mjs", import.meta.url),
        ),
        order.reference,
        "in-transit",
      ],
      { env: process.env, timeout: 20_000 },
    );
    expect(JSON.parse(stdout.trim())).toEqual({
      expiredBookings: 1,
      processedWebhooks: 1,
    });

    const [recoveredBooking] = await database.db
      .select()
      .from(pathaoBooking)
      .where(eq(pathaoBooking.id, interruptedId));
    expect(recoveredBooking).toMatchObject({
      status: "outcome_unknown",
      lastErrorCode: "PATHAO_BOOKING_PROCESS_INTERRUPTED",
    });
    await dispatchOrder(interruptedFixture.id, staff.cookie).expect(409);
    const [recoveredEvent] = await database.db
      .select()
      .from(pathaoWebhookInbox)
      .where(eq(pathaoWebhookInbox.id, inboxEvent.id));
    expect(recoveredEvent?.processingState).toBe("verified");
    expect(recoveredEvent?.attemptCount).toBe(1);
    expect((await stockFor(fixture.variantId)).quantityOnHand).toBe(1);
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(0);
    const auditRows = await database.db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.subjectId, interruptedFixture.id));
    expect(
      auditRows.some(
        (event) => event.eventType === "commerce.pathao_booking_interrupted",
      ),
    ).toBe(true);
    expect(
      provider.requests.filter(
        ({ url, method }) =>
          url.endsWith("/aladdin/api/v1/orders") && method === "POST",
      ),
    ).toHaveLength(1);
    expect((await stockFor(interruptedFixture.variantId)).quantityOnHand).toBe(
      1,
    );
    expect(
      (await stockFor(interruptedFixture.variantId)).quantityReserved,
    ).toBe(1);
  });

  it("releases only a stale claim with no durable Pathao request row", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    await database.db.insert(orderPathaoBookingClaim).values({
      orderId: fixture.id,
      commandId: randomUUID(),
      requestFingerprint: "b".repeat(64),
      status: "submitting",
      createdAt: sql`clock_timestamp() - interval '1 minute'`,
      updatedAt: sql`clock_timestamp() - interval '1 minute'`,
    });
    expect(await app.get(PathaoService).expireInterruptedBookings()).toBe(0);
    const claims = await database.db
      .select()
      .from(orderPathaoBookingClaim)
      .where(eq(orderPathaoBookingClaim.orderId, fixture.id));
    expect(claims).toHaveLength(0);
    await dispatchOrder(fixture.id, staff.cookie).expect(201);
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 0,
    });
  });

  it("reuses one access token across concurrent calls and recovers an expired refresh token once", async () => {
    const provider = mockPathaoApi({ rejectRefresh: true });
    const tokenService = app.get(PathaoTokenService);
    const [first, second] = await Promise.all([
      tokenService.getAccessToken(),
      tokenService.getAccessToken(),
    ]);
    expect(first.accessToken).toBe(second.accessToken);
    expect(provider.state.tokenGrants).toEqual(["password"]);
    await database.db
      .update(pathaoApiToken)
      .set({ accessExpiresAt: sql`clock_timestamp() - interval '1 second'` });
    await tokenService.getAccessToken();
    expect(provider.state.tokenGrants).toEqual([
      "password",
      "refresh_token",
      "password",
    ]);
  });

  it("fails closed when both refresh and configured merchant credentials are rejected", async () => {
    const provider = mockPathaoApi({
      rejectRefresh: true,
      rejectPasswordAfterFirst: true,
    });
    const tokenService = app.get(PathaoTokenService);
    await tokenService.getAccessToken();
    await database.db
      .update(pathaoApiToken)
      .set({ accessExpiresAt: sql`clock_timestamp() - interval '1 second'` });
    let error: unknown;
    try {
      await tokenService.getAccessToken();
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      response: { errorCode: "PATHAO_HTTP_401" },
    });
    expect(JSON.stringify(error)).not.toContain("test-only-password");
    expect(provider.state.tokenGrants).toEqual([
      "password",
      "refresh_token",
      "password",
    ]);
  });

  it("replays a committed dispatch from a fresh API process after the caller loses its response", async () => {
    const fixture = await createGuestOrder(2);
    await confirmOrder(fixture.id);
    const commandId = randomUUID();
    const input = {
      deliveryOperator: "AARAJ Dispatch Desk",
      handoffReference: "RESTART-TEST-01",
    };
    const committed = await dispatchOrder(
      fixture.id,
      staff.cookie,
      commandId,
      input,
    ).expect(201);

    const { stdout } = await execFileAsync(
      process.execPath,
      [
        fileURLToPath(new URL("./order-dispatch-process.mjs", import.meta.url)),
        fixture.id,
        staff.id,
        commandId,
        Buffer.from(JSON.stringify(input)).toString("base64url"),
      ],
      { env: process.env, timeout: 20_000 },
    );
    expect(JSON.parse(stdout.trim())).toMatchObject({
      id: fixture.id,
      fulfillmentStatus: "dispatched",
      courierHandoff: committed.body.courierHandoff,
    });
    expect(await stockFor(fixture.variantId)).toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 0,
    });
  });

  it("does not dispatch cancelled or pending-review Orders", async () => {
    const cancelledFixture = await createGuestOrder(2);
    const [cancellation, concurrentDispatch] = await Promise.all([
      request(app.getHttpServer())
        .patch(
          `${API_V1_BASE_PATH}/orders/manage/${cancelledFixture.id}/status`,
        )
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .send({
          status: "cancelled",
          reason: "Destination not served",
        }),
      dispatchOrder(cancelledFixture.id, staff.cookie),
    ]);
    expect(cancellation.status).toBe(200);
    expect(concurrentDispatch.status).toBe(409);
    expect((await stockFor(cancelledFixture.variantId)).quantityOnHand).toBe(2);
    expect((await stockFor(cancelledFixture.variantId)).quantityReserved).toBe(
      0,
    );

    const pendingFixture = await createGuestOrder(2);
    const pendingDispatch = await dispatchOrder(
      pendingFixture.id,
      staff.cookie,
    );
    expect(pendingDispatch.status).toBe(409);
    expect((await orderById(pendingFixture.id))?.status).toBe("pending");
    expect((await stockFor(pendingFixture.variantId)).quantityOnHand).toBe(2);
    expect((await stockFor(pendingFixture.variantId)).quantityReserved).toBe(1);
  });

  it("uses separate guest Order cookies for multiple Orders and never extends access on reads", async () => {
    const variantId = await createVariant(3);
    const cart = await newGuestCart([variantId]);
    const firstQuote = await createQuote(cart.cookie);
    const firstKey = randomUUID();
    const firstCheckoutCookie = await prepareGuestCheckout(
      cart.cookie,
      firstKey,
    );
    const first = await placeOrder(
      firstCheckoutCookie,
      checkoutBody(firstQuote.id),
      firstKey,
    ).expect(201);
    const firstCookie = setCookieHeaders(first.headers)
      .find((value) => value.startsWith(`aaraj_order_${first.body.id}=`))!
      .split(";")[0]!;
    const secondCart = await newGuestCart([variantId]);
    const secondQuote = await createQuote(secondCart.cookie);
    const secondKey = randomUUID();
    const secondCheckoutCookie = await prepareGuestCheckout(
      secondCart.cookie,
      secondKey,
    );
    const second = await placeOrder(
      secondCheckoutCookie,
      checkoutBody(secondQuote.id),
      secondKey,
    ).expect(201);
    const secondCookie = setCookieHeaders(second.headers)
      .find((value) => value.startsWith(`aaraj_order_${second.body.id}=`))!
      .split(";")[0]!;
    expect(first.body.id).not.toBe(second.body.id);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${first.body.id}`)
      .set("Cookie", firstCookie)
      .expect(200);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${second.body.id}`)
      .set("Cookie", secondCookie)
      .expect(200);
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${second.body.id}`)
      .set("Cookie", firstCookie)
      .expect(404);
    const expiresBefore = (await orderById(
      first.body.id,
    ))!.guestAccessExpiresAt!.getTime();
    await request(app.getHttpServer())
      .get(`${API_V1_BASE_PATH}/orders/${first.body.id}`)
      .set("Cookie", firstCookie)
      .expect(200);
    expect(
      (await orderById(first.body.id))!.guestAccessExpiresAt!.getTime(),
    ).toBe(expiresBefore);
  });

  it("allows staff to review an old pending order and keeps stock reserved", async () => {
    const fixture = await createGuestOrder();
    await setOrderAge(fixture.id, 365 * 24);

    const stillPending = await orderById(fixture.id);
    expect(stillPending?.status).toBe("pending");
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);

    const reviewed = await app
      .get(OrdersService)
      .updateManualStatus(fixture.id, staff.id, {
        status: "confirmed",
        reason: "Customer confirmed and destination can be served",
      });

    expect(reviewed.status).toBe("confirmed");
    expect(reviewed.cancellationReason).toBeNull();
    expect((await stockFor(fixture.variantId)).quantityReserved).toBe(1);
  });

  it("counts daily briefing Orders from Dhaka midnight", async () => {
    const dashboard = app.get(DashboardService);
    const ordersToday = async () =>
      (await dashboard.getDailyBriefing()).ordersPlacedToday;
    const midnight = sql`(now() AT TIME ZONE 'Asia/Dhaka')::date::timestamp AT TIME ZONE 'Asia/Dhaka'`;
    const before = await ordersToday();
    const atMidnight = await createGuestOrder();
    const beforeMidnight = await createGuestOrder();
    const cancelled = await createGuestOrder();
    expect(await ordersToday()).toBe(before + 3);

    await setOrderCreatedAt(atMidnight.id, midnight);
    expect(await ordersToday()).toBe(before + 3);
    await setOrderCreatedAt(
      beforeMidnight.id,
      sql`${midnight} - interval '1 millisecond'`,
    );
    expect(await ordersToday()).toBe(before + 2);

    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${cancelled.id}/status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "cancelled", reason: "Customer changed their mind" })
      .expect(200);
    expect(await ordersToday()).toBe(before + 2);
    expect((await dashboard.getOverview("7d")).daily.at(-1)?.ordersPlaced).toBe(
      before + 2,
    );
  });

  it("counts only confirmed Orders that can start a new Pathao booking in the daily briefing", async () => {
    const dashboard = app.get(DashboardService);
    const awaitingBooking = async () =>
      (await dashboard.getDailyBriefing()).awaitingPathaoBooking;
    const before = await awaitingBooking();
    const fixture = await createGuestOrder();
    expect(await awaitingBooking()).toBe(before);
    await confirmOrder(fixture.id);
    expect(await awaitingBooking()).toBe(before + 1);

    for (const status of [
      "submitting",
      "booked",
      "outcome_unknown",
      "reconciliation_required",
    ] as const) {
      await database.db.insert(orderPathaoBookingClaim).values({
        orderId: fixture.id,
        commandId: randomUUID(),
        requestFingerprint: "d".repeat(64),
        status,
      });
      expect(await awaitingBooking(), status).toBe(before);
      await database.db
        .delete(orderPathaoBookingClaim)
        .where(eq(orderPathaoBookingClaim.orderId, fixture.id));
      expect(await awaitingBooking()).toBe(before + 1);
    }

    const order = await orderById(fixture.id);
    const bookingId = randomUUID();
    await database.db.insert(pathaoBooking).values({
      id: bookingId,
      orderId: fixture.id,
      environment: "live",
      storeId: 101,
      deliveryType: 48,
      parcelQuantity: 1,
      parcelWeightKg: 0.5,
      merchantOrderId: order!.reference,
      commandId: randomUUID(),
      requestFingerprint: "d".repeat(64),
      status: "outcome_unknown",
      createdBy: staff.id,
    });
    expect(await awaitingBooking()).toBe(before);
    await database.db
      .delete(pathaoBooking)
      .where(eq(pathaoBooking.id, bookingId));

    await request(app.getHttpServer())
      .patch(`${API_V1_BASE_PATH}/orders/manage/${fixture.id}/status`)
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ status: "on_hold", reason: "Customer asked to wait" })
      .expect(200);
    expect(await awaitingBooking()).toBe(before);
  });

  it("counts eligible Pathao bookings in the daily briefing only for Orders placed today", async () => {
    const dashboard = app.get(DashboardService);
    const before = await dashboard.getDailyBriefing();
    const expectAdded = async (count: number) =>
      expect(await dashboard.getDailyBriefing()).toMatchObject({
        ordersPlacedToday: before.ordersPlacedToday + count,
        awaitingPathaoBooking: before.awaitingPathaoBooking + count,
      });
    const yesterday = await createGuestOrder();
    const today = await createGuestOrder();
    await confirmOrder(yesterday.id);
    await confirmOrder(today.id);
    await expectAdded(2);

    const midnight = sql`(now() AT TIME ZONE 'Asia/Dhaka')::date::timestamp AT TIME ZONE 'Asia/Dhaka'`;
    await setOrderCreatedAt(
      yesterday.id,
      sql`${midnight} - interval '1 millisecond'`,
    );
    await setOrderCreatedAt(today.id, midnight);
    await expectAdded(1);
    for (const { id } of [yesterday, today]) {
      expect(await orderById(id)).toMatchObject({
        status: "confirmed",
        fulfillmentStatus: "awaiting_dispatch",
      });
    }

    await setOrderCreatedAt(
      today.id,
      sql`${midnight} - interval '1 millisecond'`,
    );
    await expectAdded(0);
  });

  it("returns a reset Pathao booking to the daily briefing count", async () => {
    const dashboard = app.get(DashboardService);
    const awaitingBooking = async () =>
      (await dashboard.getDailyBriefing()).awaitingPathaoBooking;
    const before = await awaitingBooking();
    const fixture = await createGuestOrder();
    await confirmOrder(fixture.id);
    const order = await orderById(fixture.id);
    mockPathaoApi({ orderReference: order!.reference });
    const post = (action: string) =>
      request(app.getHttpServer())
        .post(
          `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${fixture.id}/${action}`,
        )
        .set("Origin", origin)
        .set("Cookie", staff.cookie)
        .set("Idempotency-Key", randomUUID())
        .send();

    expect(await awaitingBooking()).toBe(before + 1);
    await post("book").expect(201);
    expect(await awaitingBooking()).toBe(before);
    await post("reset").expect(200);
    expect(await awaitingBooking()).toBe(before + 1);
    await post("book").expect(201);
    expect(await awaitingBooking()).toBe(before);
  });

  it("counts a Pathao-cancelled pickup in the daily briefing only when Admin allows a new booking", async () => {
    const dashboard = app.get(DashboardService);
    const awaitingBooking = async () =>
      (await dashboard.getDailyBriefing()).awaitingPathaoBooking;
    const trackHandoff = async () => {
      const before = await awaitingBooking();
      const handoff = await createEarlyPathaoHandoff();
      const expectBookable = async (bookable: boolean) => {
        const order = await managedOrder(handoff.fixture.id);
        const { body: pathao } = await request(app.getHttpServer())
          .get(
            `${API_V1_BASE_PATH}/delivery/pathao/manage/orders/${handoff.fixture.id}`,
          )
          .set("Cookie", staff.cookie)
          .expect(200);
        const adminAllowsBooking =
          order.status === "confirmed" &&
          order.fulfillmentStatus === "awaiting_dispatch" &&
          (!pathao.booking || pathao.booking.status === "cancelled") &&
          !pathao.claimStatus;
        expect(adminAllowsBooking).toBe(bookable);
        expect(await awaitingBooking()).toBe(before + Number(bookable));
        if (!bookable) await handoff.manage("book").expect(409);
      };
      await expectBookable(false);
      return { ...handoff, expectBookable };
    };

    const synced = await trackHandoff();
    synced.provider.state.infoStatus = "pickup-cancelled";
    await synced.manage("sync-status").expect(200);
    await synced.expectBookable(true);
    synced.provider.state.infoStatus = "pending";
    await synced.manage("book").expect(201);
    await synced.expectBookable(false);

    const notified = await trackHandoff();
    notified.provider.state.infoStatus = "pickup-cancelled";
    await notified.sendCancellation();
    await notified.expectBookable(false);
    await app.get(PathaoService).processPendingWebhooks();
    await notified.expectBookable(true);
    notified.provider.state.infoStatus = "pending";
    await notified.manage("book").expect(201);
    await notified.expectBookable(false);

    const picked = await trackHandoff();
    picked.provider.state.infoStatus = "picked";
    await picked.manage("sync-status").expect(200);
    picked.provider.state.infoStatus = "pickup-cancelled";
    await picked.manage("sync-status").expect(409);
    await picked.expectBookable(false);

    const failed = await trackHandoff();
    await request(app.getHttpServer())
      .post(
        `${API_V1_BASE_PATH}/orders/manage/${failed.fixture.id}/fulfillment-outcome`,
      )
      .set("Origin", origin)
      .set("Cookie", staff.cookie)
      .send({ outcome: "delivery_failed", reason: "Customer unreachable" })
      .expect(201);
    failed.provider.state.infoStatus = "pickup-cancelled";
    await failed.manage("sync-status").expect(409);
    await failed.expectBookable(false);
  });

  it("runs the daily briefing with a login that cannot write or read customer details", async () => {
    const fixture = await createGuestOrder();
    await confirmOrder(fixture.id);
    const roleSql = await readFile(
      new URL(
        "../../../infrastructure/production/host/briefing-role.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const rolePassword = randomUUID();
    const admin = getPostgresPool();
    let briefingPool: Pool | undefined;
    try {
      await admin.query(roleSql);
      await admin.query(`ALTER ROLE aaraj_briefing PASSWORD '${rolePassword}'`);

      const expected = await app.get(DashboardService).getDailyBriefing();
      expect(expected.ordersPlacedToday).toBeGreaterThan(0);
      expect(expected.awaitingPathaoBooking).toBeGreaterThan(0);
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          fileURLToPath(
            new URL("../dist/dashboard/daily-briefing.js", import.meta.url),
          ),
        ],
        {
          env: {
            ...process.env,
            POSTGRES_USER: "aaraj_briefing",
            POSTGRES_PASSWORD: rolePassword,
          },
          timeout: 20_000,
        },
      );
      expect(stdout).toContain(
        `Orders placed today: ${expected.ordersPlacedToday}\n`,
      );
      expect(stdout).toContain(
        `Today’s orders still awaiting Pathao booking: ${expected.awaitingPathaoBooking}\n`,
      );

      const columns = await admin.query<{ name: string }>(`
        SELECT format('%s.%s.%s', n.nspname, c.relname, a.attname) AS name
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND a.attnum > 0 AND NOT a.attisdropped
          AND has_column_privilege('aaraj_briefing', c.oid, a.attnum, 'SELECT')
        ORDER BY name
      `);
      expect(columns.rows.map(({ name }) => name)).toEqual([
        "delivery.pathao_booking.order_id",
        "delivery.pathao_booking.status",
        "orders.order_header.created_at",
        "orders.order_header.fulfillment_status",
        "orders.order_header.id",
        "orders.order_header.status",
        "orders.pathao_booking_claim.order_id",
      ]);
      const writes = await admin.query(`
        SELECT n.nspname, c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND CASE
            WHEN c.relkind = 'S' THEN
              has_sequence_privilege('aaraj_briefing', c.oid, 'USAGE, UPDATE')
            WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
              has_table_privilege('aaraj_briefing', c.oid, 'DELETE, TRUNCATE, TRIGGER')
              OR has_any_column_privilege('aaraj_briefing', c.oid, 'INSERT, UPDATE, REFERENCES')
            ELSE false
          END
      `);
      expect(writes.rows).toEqual([]);
      const elevated = await admin.query(`
        SELECT 1 FROM pg_roles
        WHERE rolname = 'aaraj_briefing'
          AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        UNION ALL
        SELECT 1 FROM pg_auth_members WHERE member = 'aaraj_briefing'::regrole
        UNION ALL
        SELECT 1 FROM pg_namespace
        WHERE has_schema_privilege('aaraj_briefing', oid, 'CREATE')
        UNION ALL
        SELECT 1 FROM pg_proc p
        WHERE p.prosecdef
          AND has_schema_privilege('aaraj_briefing', p.pronamespace, 'USAGE')
          AND has_function_privilege('aaraj_briefing', p.oid, 'EXECUTE')
      `);
      expect(elevated.rows).toEqual([]);

      briefingPool = new Pool({
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT),
        database: process.env.POSTGRES_DB,
        user: "aaraj_briefing",
        password: rolePassword,
        max: 1,
      });
      for (const statement of [
        "SELECT address_snapshot FROM orders.order_header",
        "SELECT address_search_tokens FROM orders.order_header",
        "SELECT customer_id FROM orders.order_header",
        "SELECT * FROM orders.order_header",
        "SELECT form_ciphertext FROM orders.checkout_draft",
        "SELECT name, email FROM identity.user",
        "UPDATE orders.order_header SET status = 'cancelled'",
        "INSERT INTO orders.pathao_booking_claim (order_id) VALUES (gen_random_uuid())",
        "DELETE FROM orders.pathao_booking_claim",
        "UPDATE delivery.pathao_booking SET status = 'cancelled'",
        "UPDATE inventory.stock_balance SET quantity_on_hand = 0",
        "DELETE FROM cart.customer_cart_line",
        "CREATE TABLE orders.briefing_probe (id integer)",
      ]) {
        await expect(
          briefingPool.query(statement),
          statement,
        ).rejects.toMatchObject({ code: "42501" });
      }
    } finally {
      await briefingPool?.end();
      const role = await admin.query(
        "SELECT 1 FROM pg_roles WHERE rolname = 'aaraj_briefing'",
      );
      if (role.rowCount) {
        await admin.query(
          "DROP OWNED BY aaraj_briefing; DROP ROLE aaraj_briefing",
        );
      }
    }
  });
});

function setCookieHeaders(headers: Record<string, unknown>): string[] {
  const value = headers["set-cookie"];
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  return typeof value === "string" ? [value] : [];
}
