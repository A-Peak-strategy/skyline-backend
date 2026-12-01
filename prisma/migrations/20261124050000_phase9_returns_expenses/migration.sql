-- AlterTable
ALTER TABLE `CreditNote` ADD COLUMN `issuedAt` DATETIME(3) NULL,
    ADD COLUMN `issuedById` INTEGER NULL,
    ADD COLUMN `reason` TEXT NULL;

-- AlterTable
ALTER TABLE `Expense` ADD COLUMN `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `createdById` INTEGER NULL,
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `number` VARCHAR(191) NOT NULL,
    ADD COLUMN `payee` VARCHAR(191) NULL,
    ADD COLUMN `paymentMethod` VARCHAR(191) NULL,
    ADD COLUMN `postKey` VARCHAR(191) NULL,
    ADD COLUMN `postedAt` DATETIME(3) NULL,
    ADD COLUMN `postedById` INTEGER NULL,
    ADD COLUMN `reference` VARCHAR(191) NULL,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `voidReason` TEXT NULL,
    ADD COLUMN `voidedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `ExpenseCategory` ADD COLUMN `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `description` VARCHAR(191) NULL,
    ADD COLUMN `isActive` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- AlterTable
ALTER TABLE `SalesReturn` ADD COLUMN `approvedAt` DATETIME(3) NULL,
    ADD COLUMN `approvedById` INTEGER NULL,
    ADD COLUMN `createdById` INTEGER NULL,
    ADD COLUMN `customerId` INTEGER NULL,
    ADD COLUMN `postKey` VARCHAR(191) NULL,
    ADD COLUMN `postedAt` DATETIME(3) NULL,
    ADD COLUMN `postedById` INTEGER NULL,
    ADD COLUMN `reason` TEXT NOT NULL,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- AlterTable
ALTER TABLE `SalesReturnItem` ADD COLUMN `condition` VARCHAR(32) NOT NULL DEFAULT 'UNSPECIFIED',
    ADD COLUMN `creditAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `reason` TEXT NULL,
    ADD COLUMN `unitCostSnapshot` DECIMAL(18, 4) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `StockMovement` MODIFY `type` ENUM('OPENING', 'RECEIPT', 'SALE', 'RETURN', 'ADJUSTMENT', 'REVERSAL', 'SUPPLIER_RETURN') NOT NULL;

-- CreateTable
CREATE TABLE `CreditNoteItem` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `creditNoteId` INTEGER NOT NULL,
    `salesReturnItemId` INTEGER NOT NULL,
    `productId` INTEGER NOT NULL,
    `productName` VARCHAR(191) NOT NULL,
    `sku` VARCHAR(191) NULL,
    `quantity` INTEGER NOT NULL,
    `unitPrice` DECIMAL(18, 4) NOT NULL,
    `amount` DECIMAL(18, 2) NOT NULL,

    UNIQUE INDEX `CreditNoteItem_salesReturnItemId_key`(`salesReturnItemId`),
    INDEX `CreditNoteItem_creditNoteId_idx`(`creditNoteId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CustomerRefund` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `number` VARCHAR(191) NOT NULL,
    `invoiceId` INTEGER NOT NULL,
    `creditNoteId` INTEGER NOT NULL,
    `amount` DECIMAL(18, 2) NOT NULL,
    `method` VARCHAR(191) NOT NULL,
    `reference` VARCHAR(191) NULL,
    `notes` TEXT NULL,
    `idempotencyKey` VARCHAR(191) NOT NULL,
    `refundableAfter` DECIMAL(18, 2) NOT NULL,
    `refundedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `recordedById` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CustomerRefund_number_key`(`number`),
    UNIQUE INDEX `CustomerRefund_idempotencyKey_key`(`idempotencyKey`),
    INDEX `CustomerRefund_invoiceId_refundedAt_idx`(`invoiceId`, `refundedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SupplierReturn` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `number` VARCHAR(191) NOT NULL,
    `supplierId` INTEGER NOT NULL,
    `goodsReceiptId` INTEGER NOT NULL,
    `status` ENUM('DRAFT', 'APPROVED', 'PARTIAL', 'POSTED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `reason` TEXT NOT NULL,
    `supplierReference` VARCHAR(191) NULL,
    `postKey` VARCHAR(191) NULL,
    `claimAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    `carryingValue` DECIMAL(18, 4) NOT NULL DEFAULT 0,
    `createdById` INTEGER NOT NULL,
    `postedById` INTEGER NULL,
    `postedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SupplierReturn_number_key`(`number`),
    UNIQUE INDEX `SupplierReturn_postKey_key`(`postKey`),
    INDEX `SupplierReturn_supplierId_status_createdAt_idx`(`supplierId`, `status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SupplierReturnItem` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `supplierReturnId` INTEGER NOT NULL,
    `goodsReceiptItemId` INTEGER NOT NULL,
    `productId` INTEGER NOT NULL,
    `quantity` INTEGER NOT NULL,
    `receiptUnitCost` DECIMAL(18, 4) NOT NULL,
    `issuedUnitCost` DECIMAL(18, 4) NULL,
    `claimAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    `carryingValue` DECIMAL(18, 4) NOT NULL DEFAULT 0,

    INDEX `SupplierReturnItem_goodsReceiptItemId_idx`(`goodsReceiptItemId`),
    UNIQUE INDEX `SupplierReturnItem_supplierReturnId_goodsReceiptItemId_key`(`supplierReturnId`, `goodsReceiptItemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `CreditNote_invoiceId_status_idx` ON `CreditNote`(`invoiceId`, `status`);

-- CreateIndex
CREATE UNIQUE INDEX `Expense_number_key` ON `Expense`(`number`);

-- CreateIndex
CREATE UNIQUE INDEX `Expense_postKey_key` ON `Expense`(`postKey`);

-- CreateIndex
CREATE INDEX `Expense_categoryId_status_incurredAt_idx` ON `Expense`(`categoryId`, `status`, `incurredAt`);

-- CreateIndex
CREATE UNIQUE INDEX `SalesReturn_postKey_key` ON `SalesReturn`(`postKey`);

-- CreateIndex
CREATE INDEX `SalesReturn_invoiceId_status_idx` ON `SalesReturn`(`invoiceId`, `status`);

-- CreateIndex
CREATE UNIQUE INDEX `SalesReturnItem_salesReturnId_invoiceItemId_key` ON `SalesReturnItem`(`salesReturnId`, `invoiceItemId`);

-- AddForeignKey
ALTER TABLE `SalesReturn` ADD CONSTRAINT `SalesReturn_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SalesReturn` ADD CONSTRAINT `SalesReturn_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SalesReturn` ADD CONSTRAINT `SalesReturn_approvedById_fkey` FOREIGN KEY (`approvedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SalesReturn` ADD CONSTRAINT `SalesReturn_postedById_fkey` FOREIGN KEY (`postedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CreditNote` ADD CONSTRAINT `CreditNote_issuedById_fkey` FOREIGN KEY (`issuedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CreditNoteItem` ADD CONSTRAINT `CreditNoteItem_creditNoteId_fkey` FOREIGN KEY (`creditNoteId`) REFERENCES `CreditNote`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CreditNoteItem` ADD CONSTRAINT `CreditNoteItem_salesReturnItemId_fkey` FOREIGN KEY (`salesReturnItemId`) REFERENCES `SalesReturnItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CustomerRefund` ADD CONSTRAINT `CustomerRefund_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `SalesInvoice`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CustomerRefund` ADD CONSTRAINT `CustomerRefund_creditNoteId_fkey` FOREIGN KEY (`creditNoteId`) REFERENCES `CreditNote`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CustomerRefund` ADD CONSTRAINT `CustomerRefund_recordedById_fkey` FOREIGN KEY (`recordedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SupplierReturn` ADD CONSTRAINT `SupplierReturn_supplierId_fkey` FOREIGN KEY (`supplierId`) REFERENCES `Supplier`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SupplierReturn` ADD CONSTRAINT `SupplierReturn_goodsReceiptId_fkey` FOREIGN KEY (`goodsReceiptId`) REFERENCES `GoodsReceipt`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SupplierReturn` ADD CONSTRAINT `SupplierReturn_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SupplierReturn` ADD CONSTRAINT `SupplierReturn_postedById_fkey` FOREIGN KEY (`postedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SupplierReturnItem` ADD CONSTRAINT `SupplierReturnItem_supplierReturnId_fkey` FOREIGN KEY (`supplierReturnId`) REFERENCES `SupplierReturn`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SupplierReturnItem` ADD CONSTRAINT `SupplierReturnItem_goodsReceiptItemId_fkey` FOREIGN KEY (`goodsReceiptItemId`) REFERENCES `GoodsReceiptItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Expense` ADD CONSTRAINT `Expense_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Expense` ADD CONSTRAINT `Expense_postedById_fkey` FOREIGN KEY (`postedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Narrow operational grants. Legacy ADMIN and warehouse clerks receive none.
-- Role definitions must exist before RolePermission rows; the application seed runs after migrations.
INSERT INTO `RoleDefinition` (`code`, `description`) VALUES
  ('SUPER_ADMIN', 'Super Admin'),
  ('WAREHOUSE_MANAGER', 'Warehouse Manager')
ON DUPLICATE KEY UPDATE `code` = `code`;
INSERT INTO `Permission` (`code`, `description`) VALUES
  ('returns.manage', 'Approve and post customer and supplier returns'),
  ('refunds.manage', 'Record customer refunds'),
  ('expenses.manage', 'Manage operating expenses')
ON DUPLICATE KEY UPDATE `code` = `code`;
INSERT INTO `RolePermission` (`roleCode`, `permissionCode`) VALUES
  ('SUPER_ADMIN', 'returns.manage'),
  ('WAREHOUSE_MANAGER', 'returns.manage'),
  ('SUPER_ADMIN', 'refunds.manage'),
  ('SUPER_ADMIN', 'expenses.manage')
ON DUPLICATE KEY UPDATE `permissionCode` = `permissionCode`;
