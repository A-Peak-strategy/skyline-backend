-- AlterTable
ALTER TABLE `GoodsReceipt` ADD COLUMN `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `deliveryNoteReference` VARCHAR(191) NULL,
    ADD COLUMN `idempotencyKey` VARCHAR(191) NULL,
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `postedAt` DATETIME(3) NULL,
    ADD COLUMN `receivedById` INTEGER NULL,
    ADD COLUMN `requestHash` VARCHAR(64) NULL,
    ADD COLUMN `supplierInvoiceReference` VARCHAR(191) NULL,
    ADD COLUMN `warehouseId` INTEGER NULL;

-- AlterTable
ALTER TABLE `PurchaseOrder` ADD COLUMN `confirmedAt` DATETIME(3) NULL,
    ADD COLUMN `confirmedById` INTEGER NULL,
    ADD COLUMN `createdById` INTEGER NULL,
    ADD COLUMN `currency` VARCHAR(3) NOT NULL DEFAULT 'LKR',
    ADD COLUMN `expectedDeliveryDate` DATETIME(3) NULL,
    ADD COLUMN `internalRemarks` TEXT NULL,
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `orderDate` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `supplierReference` VARCHAR(191) NULL,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `warehouseId` INTEGER NULL;

-- AlterTable
ALTER TABLE `PurchaseOrderItem` ADD COLUMN `productNameSnapshot` VARCHAR(191) NULL,
    ADD COLUMN `receivedQuantity` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `skuSnapshot` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Supplier` ADD COLUMN `address` VARCHAR(191) NULL,
    ADD COLUMN `alternatePhone` VARCHAR(191) NULL,
    ADD COLUMN `city` VARCHAR(191) NULL,
    ADD COLUMN `code` VARCHAR(191) NULL,
    ADD COLUMN `contactPerson` VARCHAR(191) NULL,
    ADD COLUMN `country` VARCHAR(191) NULL,
    ADD COLUMN `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `isActive` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `paymentTerms` VARCHAR(191) NULL,
    ADD COLUMN `taxReference` VARCHAR(191) NULL,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX `GoodsReceipt_idempotencyKey_key` ON `GoodsReceipt`(`idempotencyKey`);

-- CreateIndex
CREATE INDEX `GoodsReceipt_purchaseOrderId_receivedAt_idx` ON `GoodsReceipt`(`purchaseOrderId`, `receivedAt`);

-- CreateIndex
CREATE UNIQUE INDEX `GoodsReceiptItem_receiptId_purchaseOrderItemId_key` ON `GoodsReceiptItem`(`receiptId`, `purchaseOrderItemId`);

-- CreateIndex
CREATE INDEX `PurchaseOrder_supplierId_status_orderDate_idx` ON `PurchaseOrder`(`supplierId`, `status`, `orderDate`);

-- CreateIndex
CREATE UNIQUE INDEX `PurchaseOrderItem_purchaseOrderId_productId_key` ON `PurchaseOrderItem`(`purchaseOrderId`, `productId`);

-- CreateIndex
CREATE UNIQUE INDEX `Supplier_code_key` ON `Supplier`(`code`);

-- CreateIndex
CREATE INDEX `Supplier_name_idx` ON `Supplier`(`name`);

-- AddForeignKey
ALTER TABLE `PurchaseOrder` ADD CONSTRAINT `PurchaseOrder_warehouseId_fkey` FOREIGN KEY (`warehouseId`) REFERENCES `Warehouse`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PurchaseOrder` ADD CONSTRAINT `PurchaseOrder_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PurchaseOrder` ADD CONSTRAINT `PurchaseOrder_confirmedById_fkey` FOREIGN KEY (`confirmedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GoodsReceipt` ADD CONSTRAINT `GoodsReceipt_warehouseId_fkey` FOREIGN KEY (`warehouseId`) REFERENCES `Warehouse`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GoodsReceipt` ADD CONSTRAINT `GoodsReceipt_receivedById_fkey` FOREIGN KEY (`receivedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

