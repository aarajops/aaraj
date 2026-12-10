import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { AuthorizationService } from "@nestjs/authorization";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt, not, or, sql } from "drizzle-orm";
import {
  CatalogMediaDerivativesSchema,
  CatalogMediaSchema,
  MAX_CATALOG_PRODUCT_MEDIA,
  type CatalogMediaDerivatives,
  type CatalogMediaRendition,
  type CatalogMedia,
  type CatalogMediaDeleteInput,
  type CatalogProductMediaOrderInput,
  type CatalogMediaUploadInput,
  type CatalogProductMediaList,
} from "@aaraj/contracts";
import { AuditService } from "../../platform/audit/audit.service.js";
import type { AccessPrincipal } from "../../platform/authorization/permissions.service.js";
import { DatabaseService } from "../../platform/database/database.service.js";
import {
  catalogProduct,
  catalogProductMedia,
  catalogProductVariant,
} from "../catalog-schema.js";
import { CatalogPolicy } from "../catalog.policy.js";
import { R2Storage, type CatalogMediaObjectPrefix } from "./r2-storage.js";
import { getCurrentRequestId } from "../../platform/request-context.js";
import {
  InvalidCatalogImageError,
  processCatalogImage,
} from "./catalog-image-processor.js";
import {
  validateCatalogImageUpload,
  type CatalogMediaUploadFile,
} from "./catalog-image-upload.js";
export type { CatalogMediaUploadFile } from "./catalog-image-upload.js";

interface UploadRecord {
  id: string;
  commandId: string;
  productId: string;
  variantId: string | null;
  objectKey: string;
  contentType: string;
  sizeBytes: number;
  sourceSha256: string;
  derivatives: CatalogMediaDerivatives;
  altText: string;
  reason: string | null;
  deletionReason: string | null;
  sortOrder: number;
  status: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const STALE_UPLOAD_DELETION_REASON =
  "Expired non-published media upload after 30 days.";

@Injectable()
export class CatalogMediaService {
  private readonly logger = new Logger(CatalogMediaService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly storage: R2Storage,
  ) {}

  async listForManagement(
    actor: AccessPrincipal,
    productId: string,
  ): Promise<CatalogProductMediaList> {
    await this.authorization.authorize(CatalogPolicy, "manage", actor);
    const [product] = await this.database.db
      .select({ id: catalogProduct.id })
      .from(catalogProduct)
      .where(eq(catalogProduct.id, productId))
      .limit(1);
    if (!product) throw new NotFoundException("Product not found.");

    const rows = await this.database.db
      .select()
      .from(catalogProductMedia)
      .where(
        and(
          eq(catalogProductMedia.productId, productId),
          not(eq(catalogProductMedia.status, "deleted")),
        ),
      )
      .orderBy(asc(catalogProductMedia.sortOrder));
    return { media: rows.map(toCatalogMedia) };
  }

  async reorder(
    actor: AccessPrincipal,
    productId: string,
    input: CatalogProductMediaOrderInput,
  ): Promise<CatalogProductMediaList> {
    const media = await this.database.db.transaction(async (transaction) => {
      await this.authorization.authorize(
        CatalogPolicy,
        "manage",
        actor,
        transaction,
      );

      const [product] = await transaction
        .select({ id: catalogProduct.id })
        .from(catalogProduct)
        .where(eq(catalogProduct.id, productId))
        .for("update")
        .limit(1);
      if (!product) throw new NotFoundException("Product not found.");

      const existingRows = await transaction
        .select()
        .from(catalogProductMedia)
        .where(eq(catalogProductMedia.productId, productId))
        .orderBy(
          asc(catalogProductMedia.sortOrder),
          asc(catalogProductMedia.id),
        )
        .for("update");
      const reorderableRows = existingRows.filter(
        ({ status }) => status !== "deleted",
      );
      const currentIds = reorderableRows.map(({ id }) => id);
      if (
        currentIds.length !== input.mediaIds.length ||
        input.mediaIds.some((id) => !currentIds.includes(id))
      ) {
        throw new ConflictException(
          "Product images changed. Refresh the list and try again.",
        );
      }

      if (input.mediaIds.every((id, index) => id === currentIds[index])) {
        return reorderableRows;
      }

      const temporaryOffset =
        Math.max(...existingRows.map(({ sortOrder }) => sortOrder)) + 1;
      const updatedAt = new Date();
      await transaction
        .update(catalogProductMedia)
        .set({
          sortOrder: sql`${catalogProductMedia.sortOrder} + ${temporaryOffset}`,
          updatedAt,
        })
        .where(
          and(
            eq(catalogProductMedia.productId, productId),
            not(eq(catalogProductMedia.status, "deleted")),
          ),
        );

      const availableOrders = reorderableRows.map(({ sortOrder }) => sortOrder);
      const sortOrderCases = sql.join(
        input.mediaIds.map((mediaId, index) => {
          const sortOrder = availableOrders[index];
          if (sortOrder === undefined) {
            throw new Error("A product media order is missing its sort slot.");
          }
          return sql`when ${catalogProductMedia.id} = ${mediaId} then ${sortOrder}`;
        }),
        sql` `,
      );
      await transaction
        .update(catalogProductMedia)
        .set({
          sortOrder: sql`case ${sortOrderCases} else ${catalogProductMedia.sortOrder} end`,
          updatedAt,
        })
        .where(
          and(
            eq(catalogProductMedia.productId, productId),
            not(eq(catalogProductMedia.status, "deleted")),
          ),
        );

      await this.audit.append(transaction, {
        actorType: "user",
        actorId: actor.id,
        eventType: "catalog.media_reordered",
        subjectType: "catalog_product",
        subjectId: productId,
        metadata: { mediaIds: input.mediaIds },
      });

      return transaction
        .select()
        .from(catalogProductMedia)
        .where(
          and(
            eq(catalogProductMedia.productId, productId),
            not(eq(catalogProductMedia.status, "deleted")),
          ),
        )
        .orderBy(
          asc(catalogProductMedia.sortOrder),
          asc(catalogProductMedia.id),
        );
    });

    return { media: media.map(toCatalogMedia) };
  }

  async upload(
    actor: AccessPrincipal,
    productId: string,
    input: CatalogMediaUploadInput,
    file: CatalogMediaUploadFile | undefined,
  ): Promise<CatalogMedia> {
    const image = await validateCatalogImageUpload(file);
    const sourceSha256 = createHash("sha256")
      .update(image.buffer)
      .digest("hex");
    const variantId = input.variantId || null;

    const record = await this.database.db.transaction(async (transaction) => {
      await this.authorization.authorize(
        CatalogPolicy,
        "manage",
        actor,
        transaction,
      );

      const [existing] = await transaction
        .select()
        .from(catalogProductMedia)
        .where(eq(catalogProductMedia.commandId, input.commandId))
        .for("update")
        .limit(1);
      if (existing) {
        assertSameUpload(existing, {
          productId,
          variantId,
          contentType: image.contentType,
          sizeBytes: image.buffer.byteLength,
          sourceSha256,
          altText: input.altText,
          ...(input.reason ? { reason: input.reason } : {}),
        });
        if (existing.status === "ready" || existing.status === "rejected") {
          return existing;
        }
        if (existing.status === "deleting" || existing.status === "deleted") {
          throw new ConflictException(
            "This upload command has already been removed.",
          );
        }
        return existing;
      }

      const [product] = await transaction
        .select({ id: catalogProduct.id })
        .from(catalogProduct)
        .where(eq(catalogProduct.id, productId))
        .for("update")
        .limit(1);
      if (!product) throw new NotFoundException("Product not found.");

      const [mediaCount] = await transaction
        .select({ count: sql<number>`count(*)::int` })
        .from(catalogProductMedia)
        .where(
          and(
            eq(catalogProductMedia.productId, productId),
            not(eq(catalogProductMedia.status, "deleted")),
          ),
        );
      if ((mediaCount?.count ?? 0) >= MAX_CATALOG_PRODUCT_MEDIA) {
        throw new ConflictException(
          `A product can have at most ${MAX_CATALOG_PRODUCT_MEDIA} images.`,
        );
      }

      if (variantId) {
        const [variant] = await transaction
          .select({ id: catalogProductVariant.id })
          .from(catalogProductVariant)
          .where(
            and(
              eq(catalogProductVariant.id, variantId),
              eq(catalogProductVariant.productId, productId),
              eq(catalogProductVariant.isActive, true),
            ),
          )
          .limit(1);
        if (!variant)
          throw new BadRequestException(
            "Select an active variant that belongs to this product.",
          );
      }

      const [order] = await transaction
        .select({
          next: sql<number>`coalesce(max(${catalogProductMedia.sortOrder}), -1) + 1`,
        })
        .from(catalogProductMedia)
        .where(eq(catalogProductMedia.productId, productId));
      const id = randomUUID();
      const now = new Date();
      const [created] = await transaction
        .insert(catalogProductMedia)
        .values({
          id,
          commandId: input.commandId,
          productId,
          variantId,
          objectKey: quarantineObjectKey(id),
          contentType: image.contentType,
          sizeBytes: image.buffer.byteLength,
          sourceSha256,
          altText: input.altText,
          reason: input.reason ?? null,
          sortOrder: order?.next ?? 0,
          status: "uploading",
          createdBy: actor.id,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: catalogProductMedia.commandId })
        .returning();
      if (!created) {
        const [raced] = await transaction
          .select()
          .from(catalogProductMedia)
          .where(eq(catalogProductMedia.commandId, input.commandId))
          .limit(1);
        if (!raced) throw new Error("Catalog media insert returned no row.");
        assertSameUpload(raced, {
          productId,
          variantId,
          contentType: image.contentType,
          sizeBytes: image.buffer.byteLength,
          sourceSha256,
          altText: input.altText,
          ...(input.reason ? { reason: input.reason } : {}),
        });
        if (raced.status === "ready" || raced.status === "rejected") {
          return raced;
        }
        if (raced.status === "deleting" || raced.status === "deleted") {
          throw new ConflictException(
            "This upload command has already been removed.",
          );
        }
        return raced;
      }

      await this.audit.append(transaction, {
        actorType: "user",
        actorId: actor.id,
        eventType: "catalog.media_upload_started",
        subjectType: "catalog_product_media",
        subjectId: created.id,
        reason: input.reason,
        metadata: {
          productId,
          variantId,
          contentType: image.contentType,
          sizeBytes: image.buffer.byteLength,
        },
      });
      return created;
    });

    if (record.status === "ready" || record.status === "rejected") {
      return toCatalogMedia(record);
    }

    try {
      await this.storage.putQuarantinedObject({
        key: record.objectKey,
        body: image.buffer,
        contentType: image.contentType,
        sha256: sourceSha256,
      });
    } catch (error: unknown) {
      this.logStorageFailure("put", record.id, error);
      throw mediaStorageUnavailable();
    }

    const completed = await this.database.db.transaction(
      async (transaction) => {
        await this.authorization.authorize(
          CatalogPolicy,
          "manage",
          actor,
          transaction,
        );
        const [current] = await transaction
          .select()
          .from(catalogProductMedia)
          .where(eq(catalogProductMedia.id, record.id))
          .for("update")
          .limit(1);
        if (!current) throw new NotFoundException("Catalog media not found.");
        if (current.status === "ready" || current.status === "rejected") {
          return current;
        }
        if (
          current.status !== "uploading" &&
          current.status !== "quarantined" &&
          current.status !== "processing"
        ) {
          throw new ConflictException(
            "This upload is no longer available for completion.",
          );
        }
        if (current.status !== "uploading") return current;

        const [updated] = await transaction
          .update(catalogProductMedia)
          .set({ status: "quarantined", updatedAt: new Date() })
          .where(eq(catalogProductMedia.id, current.id))
          .returning();
        if (!updated) throw new Error("Catalog media update returned no row.");
        await this.audit.append(transaction, {
          actorType: "user",
          actorId: actor.id,
          eventType: "catalog.media_quarantined",
          subjectType: "catalog_product_media",
          subjectId: updated.id,
          reason: input.reason,
          metadata: {
            productId,
            variantId: updated.variantId,
            contentType: image.contentType,
            sizeBytes: image.buffer.byteLength,
          },
        });
        return updated;
      },
    );
    if (completed.status === "ready" || completed.status === "rejected") {
      return toCatalogMedia(completed);
    }
    return toCatalogMedia(
      await this.processAndPublish(actor, completed, image.buffer),
    );
  }

  async retryPendingUpload(
    actor: AccessPrincipal,
    productId: string,
    mediaId: string,
  ): Promise<CatalogMedia> {
    const record = await this.database.db.transaction(async (transaction) => {
      await this.authorization.authorize(
        CatalogPolicy,
        "manage",
        actor,
        transaction,
      );
      const [current] = await transaction
        .select()
        .from(catalogProductMedia)
        .where(
          and(
            eq(catalogProductMedia.id, mediaId),
            eq(catalogProductMedia.productId, productId),
          ),
        )
        .for("update")
        .limit(1);
      if (!current) throw new NotFoundException("Catalog media not found.");
      if (current.status === "ready" || current.status === "rejected") {
        return current;
      }
      if (
        current.status !== "uploading" &&
        current.status !== "quarantined" &&
        current.status !== "processing"
      ) {
        throw new ConflictException(
          "This catalog media item cannot be retried in its current state.",
        );
      }
      return current;
    });
    if (record.status === "ready" || record.status === "rejected") {
      return toCatalogMedia(record);
    }

    let source: Buffer;
    try {
      source = await this.storage.getQuarantinedObject({
        key: record.objectKey,
        sha256: record.sourceSha256,
        sizeBytes: record.sizeBytes,
      });
    } catch (error: unknown) {
      this.logStorageFailure("get", record.id, error);
      throw new ConflictException({
        statusCode: 409,
        message:
          "The saved upload source is unavailable. Choose the original file to recover this upload.",
        errorCode: "CATALOG_MEDIA_SOURCE_UNAVAILABLE",
      });
    }

    const resumable = await this.database.db.transaction(
      async (transaction) => {
        await this.authorization.authorize(
          CatalogPolicy,
          "manage",
          actor,
          transaction,
        );
        const [current] = await transaction
          .select()
          .from(catalogProductMedia)
          .where(eq(catalogProductMedia.id, mediaId))
          .for("update")
          .limit(1);
        if (!current) throw new NotFoundException("Catalog media not found.");
        if (current.status === "ready" || current.status === "rejected") {
          return current;
        }
        if (current.status === "uploading") {
          const [updated] = await transaction
            .update(catalogProductMedia)
            .set({ status: "quarantined", updatedAt: new Date() })
            .where(eq(catalogProductMedia.id, current.id))
            .returning();
          if (!updated)
            throw new Error("Catalog media recovery returned no row.");
          await this.audit.append(transaction, {
            actorType: "user",
            actorId: actor.id,
            eventType: "catalog.media_quarantined",
            subjectType: "catalog_product_media",
            subjectId: updated.id,
            reason: updated.reason ?? undefined,
            metadata: { productId, recoveredFromStoredSource: true },
          });
          return updated;
        }
        return current;
      },
    );
    if (resumable.status === "ready" || resumable.status === "rejected") {
      return toCatalogMedia(resumable);
    }
    return toCatalogMedia(
      await this.processAndPublish(actor, resumable, source),
    );
  }

  async cleanupStaleUploads(cutoff: Date, batchSize: number): Promise<number> {
    const claimed = await this.database.db.transaction(async (transaction) => {
      const rows = await transaction
        .select()
        .from(catalogProductMedia)
        .where(
          or(
            and(
              inArray(catalogProductMedia.status, [
                "uploading",
                "quarantined",
                "processing",
                "rejected",
              ]),
              lt(catalogProductMedia.updatedAt, cutoff),
            ),
            eq(catalogProductMedia.status, "deleting"),
          ),
        )
        .orderBy(asc(catalogProductMedia.updatedAt))
        .for("update", { skipLocked: true })
        .limit(batchSize);
      if (!rows.length) return [];
      const [newlyClaimed, alreadyClaimed] = [
        rows.filter(({ status }) => status !== "deleting"),
        rows.filter(({ status }) => status === "deleting"),
      ];
      const marked = newlyClaimed.length
        ? await transaction
            .update(catalogProductMedia)
            .set({
              status: "deleting",
              deletionReason: STALE_UPLOAD_DELETION_REASON,
              updatedAt: new Date(),
            })
            .where(
              inArray(
                catalogProductMedia.id,
                newlyClaimed.map(({ id }) => id),
              ),
            )
            .returning()
        : [];
      return [...alreadyClaimed, ...marked];
    });

    let deletedCount = 0;
    for (const record of claimed) {
      try {
        await this.storage.deleteMediaObjects(
          await this.getMediaObjectKeys(record),
        );
      } catch (error: unknown) {
        this.logStorageFailure("delete", record.id, error);
        try {
          await this.database.db
            .update(catalogProductMedia)
            .set({ updatedAt: new Date() })
            .where(
              and(
                eq(catalogProductMedia.id, record.id),
                eq(catalogProductMedia.status, "deleting"),
              ),
            );
        } catch {
          this.logger.error("Could not reschedule catalog media deletion", {
            event: "catalog.media_cleanup_retry_schedule_failed",
            mediaId: record.id,
          });
        }
        continue;
      }

      await this.database.db.transaction(async (transaction) => {
        const [current] = await transaction
          .select()
          .from(catalogProductMedia)
          .where(eq(catalogProductMedia.id, record.id))
          .for("update")
          .limit(1);
        if (!current || current.status !== "deleting") return;
        const [deleted] = await transaction
          .update(catalogProductMedia)
          .set({ status: "deleted", updatedAt: new Date() })
          .where(eq(catalogProductMedia.id, current.id))
          .returning();
        if (!deleted) throw new Error("Catalog media cleanup returned no row.");
        const expired = deleted.deletionReason === STALE_UPLOAD_DELETION_REASON;
        await this.audit.append(transaction, {
          actorType: "service",
          eventType: expired
            ? "catalog.media_expired"
            : "catalog.media_deleted",
          subjectType: "catalog_product_media",
          subjectId: deleted.id,
          ...(deleted.deletionReason ? { reason: deleted.deletionReason } : {}),
          metadata: {
            productId: deleted.productId,
            ...(deleted.variantId ? { variantId: deleted.variantId } : {}),
            completedBy: "catalog_media_cleanup_worker",
          },
        });
        deletedCount += 1;
      });
    }
    return deletedCount;
  }

  async cleanupOrphanedMediaObjects(input: {
    cutoff: Date;
    prefix: CatalogMediaObjectPrefix;
    continuationToken?: string;
    batchSize: number;
  }): Promise<{
    scanned: number;
    deleted: number;
    nextContinuationToken?: string;
  }> {
    const page = await this.storage.listCatalogMediaObjectsPage({
      prefix: input.prefix,
      ...(input.continuationToken
        ? { continuationToken: input.continuationToken }
        : {}),
      maxKeys: input.batchSize,
    });
    const expiredObjects = page.objects.flatMap((object) => {
      const id = catalogMediaIdFromObjectKey(object.key);
      return id &&
        object.lastModified &&
        object.lastModified.getTime() < input.cutoff.getTime()
        ? [{ ...object, mediaId: id }]
        : [];
    });

    if (!expiredObjects.length) {
      return {
        scanned: page.objects.length,
        deleted: 0,
        ...(page.nextContinuationToken
          ? { nextContinuationToken: page.nextContinuationToken }
          : {}),
      };
    }

    const mediaIds = [...new Set(expiredObjects.map(({ mediaId }) => mediaId))];
    const records = await this.database.db
      .select({
        id: catalogProductMedia.id,
        status: catalogProductMedia.status,
      })
      .from(catalogProductMedia)
      .where(inArray(catalogProductMedia.id, mediaIds));
    const retainedMediaIds = new Set(
      records.filter(({ status }) => status !== "deleted").map(({ id }) => id),
    );
    const orphanObjects = expiredObjects.filter(
      ({ mediaId }) => !retainedMediaIds.has(mediaId),
    );
    if (orphanObjects.length) {
      await this.storage.deleteMediaObjects(
        orphanObjects.map(({ key }) => key),
      );
      const objectsByMediaId = new Map<string, number>();
      for (const { mediaId } of orphanObjects) {
        objectsByMediaId.set(mediaId, (objectsByMediaId.get(mediaId) ?? 0) + 1);
      }
      for (const [mediaId, objectCount] of objectsByMediaId) {
        try {
          await this.database.db.transaction((transaction) =>
            this.audit.append(transaction, {
              actorType: "service",
              eventType: "catalog.media_orphan_objects_deleted",
              subjectType: "catalog_product_media",
              subjectId: mediaId,
              reason:
                "Removed untracked media objects after the 30-day retention period.",
              metadata: { objectCount, storagePrefix: input.prefix },
            }),
          );
        } catch (error: unknown) {
          this.logger.error("Could not audit orphaned catalog media cleanup", {
            event: "catalog.media_orphan_cleanup_audit_failed",
            mediaId,
            errorName: error instanceof Error ? error.name : "unknown",
          });
        }
      }
    }

    return {
      scanned: page.objects.length,
      deleted: orphanObjects.length,
      ...(page.nextContinuationToken
        ? { nextContinuationToken: page.nextContinuationToken }
        : {}),
    };
  }

  async getPublishedDerivative(
    mediaId: string,
    rendition: CatalogMediaRendition,
    sha256: string,
  ): Promise<{ body: Buffer; sizeBytes: number }> {
    const [row] = await this.database.db
      .select({
        media: catalogProductMedia,
        isPublished: catalogProduct.isPublished,
      })
      .from(catalogProductMedia)
      .innerJoin(
        catalogProduct,
        eq(catalogProduct.id, catalogProductMedia.productId),
      )
      .leftJoin(
        catalogProductVariant,
        eq(catalogProductVariant.id, catalogProductMedia.variantId),
      )
      .where(
        and(
          eq(catalogProductMedia.id, mediaId),
          eq(catalogProductMedia.status, "ready"),
          eq(catalogProduct.isPublished, true),
          or(
            isNull(catalogProductMedia.variantId),
            eq(catalogProductVariant.isActive, true),
          ),
        ),
      )
      .limit(1);
    if (!row || !row.isPublished) {
      throw new NotFoundException("Catalog media not found.");
    }

    const parsed = CatalogMediaDerivativesSchema.safeParse(
      row.media.derivatives,
    );
    if (!parsed.success) {
      this.logger.error("Catalog media derivative manifest is invalid", {
        event: "catalog.media_manifest_invalid",
        mediaId,
      });
      throw mediaStorageUnavailable();
    }
    const derivative = parsed.data.find(
      (item) => item.rendition === rendition && item.sha256 === sha256,
    );
    if (!derivative) throw new NotFoundException("Catalog media not found.");

    try {
      const body = await this.storage.getPublishedDerivative({
        key: derivativeObjectKey(mediaId, derivative.sha256),
        sha256: derivative.sha256,
        sizeBytes: derivative.sizeBytes,
      });
      return { body, sizeBytes: derivative.sizeBytes };
    } catch (error: unknown) {
      this.logStorageFailure("get", mediaId, error);
      throw mediaStorageUnavailable();
    }
  }

  async getManagementPreview(
    actor: AccessPrincipal,
    productId: string,
    mediaId: string,
  ): Promise<Buffer> {
    await this.authorization.authorize(CatalogPolicy, "manage", actor);
    const [media] = await this.database.db
      .select({ derivatives: catalogProductMedia.derivatives })
      .from(catalogProductMedia)
      .where(
        and(
          eq(catalogProductMedia.id, mediaId),
          eq(catalogProductMedia.productId, productId),
          eq(catalogProductMedia.status, "ready"),
        ),
      )
      .limit(1);
    if (!media) throw new NotFoundException("Catalog media not found.");

    const parsed = CatalogMediaDerivativesSchema.safeParse(media.derivatives);
    if (!parsed.success) {
      this.logger.error("Catalog media derivative manifest is invalid", {
        event: "catalog.media_manifest_invalid",
        mediaId,
      });
      throw mediaStorageUnavailable();
    }
    const preview = parsed.data.find(({ rendition }) => rendition === "card");
    if (!preview) throw new NotFoundException("Catalog media not found.");

    try {
      return await this.storage.getPublishedDerivative({
        key: derivativeObjectKey(mediaId, preview.sha256),
        sha256: preview.sha256,
        sizeBytes: preview.sizeBytes,
      });
    } catch (error: unknown) {
      this.logStorageFailure("get", mediaId, error);
      throw mediaStorageUnavailable();
    }
  }

  private async processAndPublish(
    actor: AccessPrincipal,
    record: UploadRecord,
    source: Buffer,
  ): Promise<UploadRecord> {
    const claimed = await this.database.db.transaction(async (transaction) => {
      await this.authorization.authorize(
        CatalogPolicy,
        "manage",
        actor,
        transaction,
      );
      const [current] = await transaction
        .select()
        .from(catalogProductMedia)
        .where(eq(catalogProductMedia.id, record.id))
        .for("update")
        .limit(1);
      if (!current) throw new NotFoundException("Catalog media not found.");
      if (current.status === "ready" || current.status === "rejected") {
        return current;
      }
      if (current.status !== "quarantined" && current.status !== "processing") {
        throw new ConflictException(
          "This catalog media item cannot be processed in its current state.",
        );
      }
      const [processingRecord] = await transaction
        .update(catalogProductMedia)
        .set({ status: "processing", updatedAt: new Date() })
        .where(eq(catalogProductMedia.id, current.id))
        .returning();
      if (!processingRecord)
        throw new Error("Catalog media claim returned no row.");
      await this.audit.append(transaction, {
        actorType: "user",
        actorId: actor.id,
        eventType: "catalog.media_processing_started",
        subjectType: "catalog_product_media",
        subjectId: current.id,
        reason: current.reason ?? undefined,
        metadata: { productId: current.productId },
      });
      return processingRecord;
    });
    if (claimed.status === "ready" || claimed.status === "rejected") {
      return claimed;
    }

    let processed: Awaited<ReturnType<typeof processCatalogImage>>;
    try {
      processed = await processCatalogImage(
        source,
        record.contentType as CatalogMedia["contentType"],
      );
    } catch (error: unknown) {
      if (!(error instanceof InvalidCatalogImageError)) throw error;
      return this.markRejected(actor, record);
    }

    const derivatives = CatalogMediaDerivativesSchema.parse(
      processed.derivatives.map(({ metadata }) => metadata),
    );
    const manifest = await this.database.db.transaction(async (transaction) => {
      await this.authorization.authorize(
        CatalogPolicy,
        "manage",
        actor,
        transaction,
      );
      const [current] = await transaction
        .select()
        .from(catalogProductMedia)
        .where(eq(catalogProductMedia.id, record.id))
        .for("update")
        .limit(1);
      if (!current) throw new NotFoundException("Catalog media not found.");
      if (current.status === "ready") return current;
      if (current.status !== "processing") {
        throw new ConflictException(
          "This catalog media item changed while it was being processed.",
        );
      }
      const [updated] = await transaction
        .update(catalogProductMedia)
        .set({ derivatives, updatedAt: new Date() })
        .where(eq(catalogProductMedia.id, current.id))
        .returning();
      if (!updated)
        throw new Error("Catalog media manifest update returned no row.");
      return updated;
    });
    if (manifest.status === "ready") return manifest;

    try {
      const writtenKeys = new Set<string>();
      for (const item of processed.derivatives) {
        const key = derivativeObjectKey(record.id, item.metadata.sha256);
        if (writtenKeys.has(key)) continue;
        writtenKeys.add(key);
        await this.storage.putDerivativeObject({
          key,
          body: item.body,
          sha256: item.metadata.sha256,
        });
      }
    } catch (error: unknown) {
      this.logStorageFailure("put-derivative", record.id, error);
      throw mediaStorageUnavailable();
    }

    return this.database.db.transaction(async (transaction) => {
      await this.authorization.authorize(
        CatalogPolicy,
        "manage",
        actor,
        transaction,
      );
      const [current] = await transaction
        .select()
        .from(catalogProductMedia)
        .where(eq(catalogProductMedia.id, record.id))
        .for("update")
        .limit(1);
      if (!current) throw new NotFoundException("Catalog media not found.");
      if (current.status === "ready") return current;
      if (current.status !== "processing") {
        throw new ConflictException(
          "This catalog media item changed while it was being processed.",
        );
      }
      const [ready] = await transaction
        .update(catalogProductMedia)
        .set({ status: "ready", updatedAt: new Date() })
        .where(eq(catalogProductMedia.id, current.id))
        .returning();
      if (!ready) throw new Error("Catalog media publication returned no row.");
      await this.audit.append(transaction, {
        actorType: "user",
        actorId: actor.id,
        eventType: "catalog.media_ready",
        subjectType: "catalog_product_media",
        subjectId: ready.id,
        reason: ready.reason ?? undefined,
        metadata: {
          productId: ready.productId,
          renditionCount: derivatives.length,
          sourceSha256: ready.sourceSha256,
        },
      });
      return ready;
    });
  }

  private async markRejected(
    actor: AccessPrincipal,
    record: UploadRecord,
  ): Promise<UploadRecord> {
    return this.database.db.transaction(async (transaction) => {
      await this.authorization.authorize(
        CatalogPolicy,
        "manage",
        actor,
        transaction,
      );
      const [current] = await transaction
        .select()
        .from(catalogProductMedia)
        .where(eq(catalogProductMedia.id, record.id))
        .for("update")
        .limit(1);
      if (!current) throw new NotFoundException("Catalog media not found.");
      if (current.status === "rejected") return current;
      if (current.status !== "processing") {
        throw new ConflictException(
          "This catalog media item changed while it was being processed.",
        );
      }
      const [rejected] = await transaction
        .update(catalogProductMedia)
        .set({ derivatives: [], status: "rejected", updatedAt: new Date() })
        .where(eq(catalogProductMedia.id, current.id))
        .returning();
      if (!rejected)
        throw new Error("Catalog media rejection returned no row.");
      await this.audit.append(transaction, {
        actorType: "user",
        actorId: actor.id,
        eventType: "catalog.media_rejected",
        subjectType: "catalog_product_media",
        subjectId: rejected.id,
        reason: rejected.reason ?? undefined,
        metadata: {
          productId: rejected.productId,
          rejectionCode: "IMAGE_DECODE_FAILED",
        },
      });
      return rejected;
    });
  }

  async delete(
    actor: AccessPrincipal,
    productId: string,
    mediaId: string,
    input: CatalogMediaDeleteInput,
  ): Promise<void> {
    const record = await this.database.db.transaction(async (transaction) => {
      await this.authorization.authorize(
        CatalogPolicy,
        "manage",
        actor,
        transaction,
      );
      const [product] = await transaction
        .select({ isPublished: catalogProduct.isPublished })
        .from(catalogProduct)
        .where(eq(catalogProduct.id, productId))
        .for("update")
        .limit(1);
      if (!product) throw new NotFoundException("Product not found.");
      const [current] = await transaction
        .select()
        .from(catalogProductMedia)
        .where(
          and(
            eq(catalogProductMedia.id, mediaId),
            eq(catalogProductMedia.productId, productId),
          ),
        )
        .for("update")
        .limit(1);
      if (!current) throw new NotFoundException("Catalog media not found.");
      if (current.status === "deleted") return current;
      if (current.status === "deleting") return current;
      if (current.status === "uploading" || current.status === "processing") {
        throw new ConflictException(
          "Finish or retry image processing before deleting this media item.",
        );
      }

      if (product.isPublished && current.status === "ready") {
        const activeVariants = await transaction
          .select({ id: catalogProductVariant.id })
          .from(catalogProductVariant)
          .where(
            and(
              eq(catalogProductVariant.productId, productId),
              eq(catalogProductVariant.isActive, true),
            ),
          );
        const activeVariantIds = activeVariants.map(({ id }) => id);
        const currentIsPublic =
          current.variantId === null ||
          activeVariantIds.includes(current.variantId);
        if (currentIsPublic) {
          const retainedMediaCondition = activeVariantIds.length
            ? or(
                isNull(catalogProductMedia.variantId),
                inArray(catalogProductMedia.variantId, activeVariantIds),
              )
            : isNull(catalogProductMedia.variantId);
          const [retainedImage] = await transaction
            .select({ id: catalogProductMedia.id })
            .from(catalogProductMedia)
            .where(
              and(
                eq(catalogProductMedia.productId, productId),
                eq(catalogProductMedia.status, "ready"),
                not(eq(catalogProductMedia.id, current.id)),
                retainedMediaCondition,
              ),
            )
            .limit(1);
          if (!retainedImage) {
            throw new ConflictException(
              "A published product must keep at least one ready image. Unpublish it before deleting its last image.",
            );
          }
        }
      }

      const [deleting] = await transaction
        .update(catalogProductMedia)
        .set({
          status: "deleting",
          deletionReason: input.reason ?? null,
          updatedAt: new Date(),
        })
        .where(eq(catalogProductMedia.id, current.id))
        .returning();
      if (!deleting) throw new Error("Catalog media update returned no row.");
      await this.audit.append(transaction, {
        actorType: "user",
        actorId: actor.id,
        eventType: "catalog.media_deletion_started",
        subjectType: "catalog_product_media",
        subjectId: deleting.id,
        reason: input.reason,
        metadata: { productId, variantId: deleting.variantId },
      });
      return deleting;
    });

    if (record.status === "deleted") return;
    try {
      await this.storage.deleteMediaObjects(
        await this.getMediaObjectKeys(record),
      );
    } catch (error: unknown) {
      this.logStorageFailure("delete", record.id, error);
      throw mediaStorageUnavailable();
    }

    await this.database.db.transaction(async (transaction) => {
      await this.authorization.authorize(
        CatalogPolicy,
        "manage",
        actor,
        transaction,
      );
      const [current] = await transaction
        .select()
        .from(catalogProductMedia)
        .where(eq(catalogProductMedia.id, record.id))
        .for("update")
        .limit(1);
      if (!current || current.status === "deleted") return;
      if (current.status !== "deleting") {
        throw new ConflictException(
          "This catalog media item changed while it was being deleted.",
        );
      }
      const [deleted] = await transaction
        .update(catalogProductMedia)
        .set({ status: "deleted", updatedAt: new Date() })
        .where(eq(catalogProductMedia.id, current.id))
        .returning();
      if (!deleted) throw new Error("Catalog media update returned no row.");
      await this.audit.append(transaction, {
        actorType: "user",
        actorId: actor.id,
        eventType: "catalog.media_deleted",
        subjectType: "catalog_product_media",
        subjectId: deleted.id,
        reason: deleted.deletionReason ?? input.reason,
        metadata: { productId, variantId: deleted.variantId },
      });
    });
  }

  private logStorageFailure(
    operation: "put" | "put-derivative" | "get" | "delete",
    mediaId: string,
    error: unknown,
  ): void {
    const requestId = getCurrentRequestId();
    this.logger.error("Catalog media storage request failed", {
      event: "catalog.media_storage_failed",
      operation,
      mediaId,
      errorName: error instanceof Error ? error.name : "unknown",
      ...(requestId ? { requestId } : {}),
    });
  }

  private async getMediaObjectKeys(record: UploadRecord): Promise<string[]> {
    const derivatives = CatalogMediaDerivativesSchema.safeParse(
      record.derivatives,
    );
    if (!derivatives.success) {
      this.logger.error("Catalog media has an invalid derivative manifest", {
        event: "catalog.media_cleanup_manifest_invalid",
        mediaId: record.id,
      });
      return this.storage.listCatalogMediaObjectsForId(record.id);
    }
    return [
      ...new Set([
        record.objectKey,
        ...derivatives.data.map(({ sha256 }) =>
          derivativeObjectKey(record.id, sha256),
        ),
      ]),
    ];
  }
}

function assertSameUpload(
  existing: UploadRecord,
  next: {
    productId: string;
    variantId: string | null;
    contentType: CatalogMedia["contentType"];
    sizeBytes: number;
    sourceSha256: string;
    altText: string;
    reason?: string;
  },
): void {
  if (
    existing.productId !== next.productId ||
    existing.variantId !== next.variantId ||
    existing.contentType !== next.contentType ||
    existing.sizeBytes !== next.sizeBytes ||
    existing.sourceSha256 !== next.sourceSha256 ||
    existing.altText !== next.altText ||
    (next.reason !== undefined && existing.reason !== next.reason)
  ) {
    throw new ConflictException(
      "This upload command was already used for different content.",
    );
  }
}

function quarantineObjectKey(mediaId: string): string {
  return `quarantine/${mediaId}/source`;
}

function catalogMediaIdFromObjectKey(key: string): string | undefined {
  const match =
    /^(?:quarantine\/|published\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(?:source|[0-9a-f]{64}\.webp)$/i.exec(
      key,
    );
  return match?.[1];
}

export function derivativeObjectKey(mediaId: string, sha256: string): string {
  return `published/${mediaId}/${sha256}.webp`;
}

function toCatalogMedia(record: UploadRecord): CatalogMedia {
  return CatalogMediaSchema.parse({
    id: record.id,
    commandId: record.commandId,
    productId: record.productId,
    variantId: record.variantId,
    altText: record.altText,
    reason: record.reason,
    deletionReason: record.deletionReason,
    contentType: record.contentType,
    sizeBytes: record.sizeBytes,
    sortOrder: record.sortOrder,
    status: record.status,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  });
}

function mediaStorageUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    statusCode: 503,
    message: "Catalog media storage is temporarily unavailable.",
    errorCode: "CATALOG_MEDIA_STORAGE_UNAVAILABLE",
  });
}
