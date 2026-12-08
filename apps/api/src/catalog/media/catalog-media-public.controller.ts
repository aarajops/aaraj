import {
  Controller,
  Get,
  Param,
  Res,
  StandardSchemaValidationPipe,
  UsePipes,
} from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import {
  CatalogMediaRenditionSchema,
  CatalogMediaSha256Schema,
  CatalogProductIdSchema,
} from "@aaraj/contracts";
import type { Response } from "express";
import sharp from "sharp";
import { CatalogMediaService } from "./catalog-media.service.js";

const JPEG_QUALITY = 85;

@Controller("catalog/media")
@UsePipes(StandardSchemaValidationPipe)
export class CatalogMediaPublicController {
  constructor(private readonly catalogMedia: CatalogMediaService) {}

  @Get(":mediaId/:rendition/:sha256.webp")
  @AllowAnonymous()
  async getPublishedImage(
    @Param("mediaId", { schema: CatalogProductIdSchema }) mediaId: string,
    @Param("rendition", { schema: CatalogMediaRenditionSchema })
    rendition: "card" | "detail",
    @Param("sha256", { schema: CatalogMediaSha256Schema }) sha256: string,
    @Res() response: Response,
  ): Promise<void> {
    const image = await this.loadDerivative(
      response,
      mediaId,
      rendition,
      sha256,
    );
    sendImage(response, image.body, "webp", mediaId);
  }

  /**
   * JPEG copy of the detail image for catalog feeds such as Meta's, which
   * accept only JPEG or PNG. Ad crawlers fetch many images in bursts, and the
   * immutable response is converted once and then served from cache.
   */
  @Get(":mediaId/detail/:sha256.jpg")
  @AllowAnonymous()
  @SkipThrottle()
  async getPublishedJpeg(
    @Param("mediaId", { schema: CatalogProductIdSchema }) mediaId: string,
    @Param("sha256", { schema: CatalogMediaSha256Schema }) sha256: string,
    @Res() response: Response,
  ): Promise<void> {
    const image = await this.loadDerivative(
      response,
      mediaId,
      "detail",
      sha256,
    );
    const jpeg = await sharp(image.body)
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: JPEG_QUALITY })
      .toBuffer();
    sendImage(response, jpeg, "jpg", mediaId);
  }

  private async loadDerivative(
    response: Response,
    mediaId: string,
    rendition: "card" | "detail",
    sha256: string,
  ) {
    try {
      return await this.catalogMedia.getPublishedDerivative(
        mediaId,
        rendition,
        sha256,
      );
    } catch (error: unknown) {
      response.setHeader("Cache-Control", "private, no-store");
      throw error;
    }
  }
}

function sendImage(
  response: Response,
  body: Buffer,
  extension: "webp" | "jpg",
  mediaId: string,
): void {
  response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  response.status(200);
  response.setHeader(
    "Content-Type",
    extension === "webp" ? "image/webp" : "image/jpeg",
  );
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Length", String(body.length));
  response.setHeader(
    "Content-Disposition",
    `inline; filename="${mediaId}.${extension}"`,
  );
  response.end(body);
}
