-- A purchase-order line cannot carry more received units than ordered units.
ALTER TABLE `PurchaseOrderItem`
  ADD CONSTRAINT `PurchaseOrderItem_received_quantity_chk`
  CHECK (`receivedQuantity` >= 0 AND `receivedQuantity` <= `quantity`);
