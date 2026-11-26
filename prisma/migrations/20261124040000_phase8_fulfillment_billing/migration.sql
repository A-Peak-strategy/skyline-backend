-- AlterTable
ALTER TABLE `customerpayment` ADD COLUMN `balanceAfter` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `idempotencyKey` VARCHAR(191) NULL,
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `receivedById` INTEGER NULL,
    ADD COLUMN `reference` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `inventoryreservation` ADD COLUMN `consumedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `salesinvoice` ADD COLUMN `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `currency` VARCHAR(3) NOT NULL DEFAULT 'LKR',
    ADD COLUMN `customerSnapshot` JSON NULL,
    ADD COLUMN `fulfillmentKey` VARCHAR(191) NULL,
    ADD COLUMN `issuedById` INTEGER NULL,
    ADD COLUMN `paidAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `paymentStatus` ENUM('UNPAID', 'PARTIALLY_PAID', 'PAID') NOT NULL DEFAULT 'UNPAID',
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- AlterTable
ALTER TABLE `salesinvoiceitem` ADD COLUMN `lineTotal` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `productNameSnapshot` VARCHAR(191) NULL,
    ADD COLUMN `skuSnapshot` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `salesorder` ADD COLUMN `fulfilledAt` DATETIME(3) NULL,
    ADD COLUMN `fulfilledById` INTEGER NULL;

-- CreateIndex
CREATE UNIQUE INDEX `CustomerPayment_idempotencyKey_key` ON `CustomerPayment`(`idempotencyKey`);

-- CreateIndex
CREATE INDEX `CustomerPayment_invoiceId_paidAt_idx` ON `CustomerPayment`(`invoiceId`, `paidAt`);

-- CreateIndex
CREATE UNIQUE INDEX `SalesInvoice_fulfillmentKey_key` ON `SalesInvoice`(`fulfillmentKey`);

-- CreateIndex
CREATE INDEX `SalesInvoice_customerId_paymentStatus_postedAt_idx` ON `SalesInvoice`(`customerId`, `paymentStatus`, `postedAt`);

-- CreateIndex
CREATE UNIQUE INDEX `SalesInvoice_salesOrderId_key` ON `SalesInvoice`(`salesOrderId`);

-- AddForeignKey
ALTER TABLE `SalesOrder` ADD CONSTRAINT `SalesOrder_fulfilledById_fkey` FOREIGN KEY (`fulfilledById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SalesInvoice` ADD CONSTRAINT `SalesInvoice_issuedById_fkey` FOREIGN KEY (`issuedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CustomerPayment` ADD CONSTRAINT `CustomerPayment_receivedById_fkey` FOREIGN KEY (`receivedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
