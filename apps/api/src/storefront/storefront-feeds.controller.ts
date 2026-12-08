import { Controller, Get, Res } from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { Response } from "express";
import { CatalogService } from "../catalog/catalog.service.js";
import { getStorefrontOrigin } from "../platform/config/storefront-origin.js";
import { buildMetaCatalogCsv } from "./meta-catalog-feed.js";
import { StorefrontSettingsService } from "./storefront.service.js";

@Controller("storefront/feeds")
export class StorefrontFeedsController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly settings: StorefrontSettingsService,
  ) {}

  /**
   * Scheduled data feed for Meta Commerce Manager. Any failure must surface
   * as an error response: a partial 200 would make Meta delete missing items.
   * Headers are set only after the feed is built so errors are never cached.
   */
  @Get("meta-catalog.csv")
  @AllowAnonymous()
  async getMetaCatalog(
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    const [products, settings] = await Promise.all([
      this.catalog.listPublishedDetails(),
      this.settings.getPublicSettings(),
    ]);
    const csv = buildMetaCatalogCsv(products, {
      origin: getStorefrontOrigin(),
      brand: settings.siteName,
    });
    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader("Cache-Control", "public, max-age=300");
    return csv;
  }
}
