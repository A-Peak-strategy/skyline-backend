-- Preserve the supplier contact shown on confirmed purchase-order documents.
ALTER TABLE `PurchaseOrder` ADD COLUMN `supplierSnapshot` JSON NULL;
