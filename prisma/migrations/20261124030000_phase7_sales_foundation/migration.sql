-- AlterTable
ALTER TABLE `customer` ADD COLUMN `billingAddress` VARCHAR(191) NULL,
    ADD COLUMN `code` VARCHAR(191) NULL,
    ADD COLUMN `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `deliveryAddress` VARCHAR(191) NULL,
    ADD COLUMN `isActive` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `kind` VARCHAR(16) NOT NULL DEFAULT 'INDIVIDUAL',
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `vehicleNotes` TEXT NULL;

-- AlterTable
ALTER TABLE `quotation` ADD COLUMN `createdById` INTEGER NULL,
    ADD COLUMN `customerSnapshot` JSON NULL,
    ADD COLUMN `issueDate` DATETIME(3) NULL,
    ADD COLUMN `issuedAt` DATETIME(3) NULL,
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `terms` TEXT NULL,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    MODIFY `status` ENUM('DRAFT', 'ISSUED', 'ACCEPTED', 'REJECTED', 'CONVERTED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT';

-- AlterTable
ALTER TABLE `quotationitem` ADD COLUMN `productNameSnapshot` VARCHAR(191) NULL,
    ADD COLUMN `skuSnapshot` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `salesorder` ADD COLUMN `confirmationKey` VARCHAR(191) NULL,
    ADD COLUMN `confirmedAt` DATETIME(3) NULL,
    ADD COLUMN `confirmedById` INTEGER NULL,
    ADD COLUMN `createdById` INTEGER NULL,
    ADD COLUMN `customerSnapshot` JSON NULL,
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `orderDate` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- AlterTable
ALTER TABLE `salesorderitem` ADD COLUMN `productNameSnapshot` VARCHAR(191) NULL,
    ADD COLUMN `skuSnapshot` VARCHAR(191) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `Customer_code_key` ON `Customer`(`code`);

-- CreateIndex
CREATE INDEX `Customer_name_idx` ON `Customer`(`name`);

-- CreateIndex
CREATE INDEX `Quotation_customerId_status_createdAt_idx` ON `Quotation`(`customerId`, `status`, `createdAt`);

-- CreateIndex
CREATE UNIQUE INDEX `QuotationItem_quotationId_productId_key` ON `QuotationItem`(`quotationId`, `productId`);

-- CreateIndex
CREATE UNIQUE INDEX `SalesOrder_confirmationKey_key` ON `SalesOrder`(`confirmationKey`);

-- CreateIndex
CREATE INDEX `SalesOrder_customerId_status_orderDate_idx` ON `SalesOrder`(`customerId`, `status`, `orderDate`);

-- CreateIndex
CREATE UNIQUE INDEX `SalesOrder_quotationId_key` ON `SalesOrder`(`quotationId`);

-- CreateIndex
CREATE UNIQUE INDEX `SalesOrderItem_salesOrderId_productId_key` ON `SalesOrderItem`(`salesOrderId`, `productId`);

-- AddForeignKey
ALTER TABLE `Quotation` ADD CONSTRAINT `Quotation_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SalesOrder` ADD CONSTRAINT `SalesOrder_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SalesOrder` ADD CONSTRAINT `SalesOrder_confirmedById_fkey` FOREIGN KEY (`confirmedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

