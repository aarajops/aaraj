import { Module } from "@nestjs/common";
import { AuditModule } from "../platform/audit/audit.module.js";
import { DatabaseModule } from "../platform/database/database.module.js";
import { PlatformAuthorizationModule } from "../platform/authorization/authorization.module.js";
import { StorageModule } from "../platform/storage/storage.module.js";
import { CatalogController } from "./catalog.controller.js";
import { CatalogComboController } from "./catalog-combo.controller.js";
import { CatalogPolicy } from "./catalog.policy.js";
import { CatalogService } from "./catalog.service.js";
import { CatalogComboService } from "./catalog-combo.service.js";
import { CATALOG_INVENTORY_PORT } from "./catalog-inventory.port.js";
import { CATALOG_CART_PORT } from "./catalog-cart.port.js";
import { CatalogInventoryReader } from "./catalog-inventory.reader.js";
import { CategoryController } from "./category.controller.js";
import { CategoryService } from "./category.service.js";
import { SizeGuideController } from "./size-guide.controller.js";
import { SizeGuideService } from "./size-guide.service.js";
import { CatalogMediaManageGuard } from "./media/catalog-media.guard.js";
import { CatalogMediaUploadLifecycleInterceptor } from "./media/catalog-media-upload-lifecycle.interceptor.js";
import { CatalogMediaService } from "./media/catalog-media.service.js";
import { CatalogMediaCleanupWorker } from "./media/catalog-media-cleanup.worker.js";
import { CatalogMediaPublicController } from "./media/catalog-media-public.controller.js";

@Module({
  imports: [
    DatabaseModule,
    AuditModule,
    PlatformAuthorizationModule,
    StorageModule,
  ],
  controllers: [
    CatalogController,
    CatalogComboController,
    CatalogMediaPublicController,
    CategoryController,
    SizeGuideController,
  ],
  providers: [
    CatalogService,
    CatalogComboService,
    CatalogPolicy,
    CategoryService,
    SizeGuideService,
    CatalogMediaManageGuard,
    CatalogMediaUploadLifecycleInterceptor,
    CatalogMediaService,
    CatalogMediaCleanupWorker,
    CatalogInventoryReader,
    {
      provide: CATALOG_INVENTORY_PORT,
      useExisting: CatalogInventoryReader,
    },
    {
      provide: CATALOG_CART_PORT,
      useExisting: CatalogService,
    },
  ],
  exports: [
    CATALOG_INVENTORY_PORT,
    CATALOG_CART_PORT,
    CatalogService,
    CategoryService,
  ],
})
export class CatalogModule {}
