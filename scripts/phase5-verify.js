require('dotenv').config();
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const { reconcile } = require('../dist/services/inventoryService');
const db = new PrismaClient();
async function main() {
  const counts = Object.fromEntries(await Promise.all(['supplier','purchaseOrder','purchaseOrderItem','goodsReceipt','goodsReceiptItem','product','user','order','inventoryBalance','stockMovement'].map(async (model) => [model, await db[model].count()])));
  assert(counts.product >= 20 && counts.user >= 27 && counts.order >= 11);
  const orders = await db.purchaseOrder.findMany({ include: { items: { include: { receiptItems: { include: { receipt: true } } } } } });
  for (const po of orders) {
    let complete = true, any = false;
    for (const line of po.items) {
      const received = line.receiptItems.filter((item) => item.receipt.status === 'POSTED').reduce((n, item) => n + item.quantity, 0);
      assert.equal(line.receivedQuantity, received, `PO ${po.number} line ${line.id}`);
      assert(received >= 0 && received <= line.quantity);
      complete &&= received === line.quantity; any ||= received > 0;
    }
    if (po.status === 'POSTED') assert(complete);
    if (po.status === 'PARTIAL') assert(any && !complete);
    if (po.status === 'CANCELLED') assert(!any);
  }
  const receipts = await db.goodsReceipt.findMany({ include: { items: true } });
  for (const receipt of receipts) {
    assert.equal(receipt.status, 'POSTED');
    for (const item of receipt.items) {
      const movements = await db.stockMovement.findMany({ where: { sourceType: 'GOODS_RECEIPT_ITEM', sourceId: String(item.id) } });
      assert.equal(movements.length, 1, `GRN ${receipt.number} line ${item.id}`);
      assert.equal(movements[0].quantityDelta, item.quantity);
      assert.equal(movements[0].productId, item.productId);
      assert(movements[0].unitCost.equals(item.unitCost));
      assert.equal(movements[0].warehouseId, receipt.warehouseId);
    }
  }
  const poNumbers = await db.purchaseOrder.findMany({ select: { number: true } });
  const grnNumbers = await db.goodsReceipt.findMany({ select: { number: true } });
  assert.equal(new Set(poNumbers.map((row) => row.number)).size, poNumbers.length);
  assert.equal(new Set(grnNumbers.map((row) => row.number)).size, grnNumbers.length);
  const checks = await db.$queryRaw`SELECT CONSTRAINT_NAME AS name FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'PurchaseOrderItem_received_quantity_chk'`;
  assert.equal(checks.length, 1);
  const mainWarehouses = await db.warehouse.count({ where: { code: 'MAIN' } }); assert.equal(mainWarehouses, 1);
  const reconciliation = await reconcile();
  assert.equal(reconciliation.issues.length, 0, JSON.stringify(reconciliation.issues));
  console.log(JSON.stringify({ status: 'PASS', counts, checkedPurchaseOrders: orders.length, checkedReceipts: receipts.length, mainWarehouses, receivedQuantityConstraint: true, reconciliationIssues: 0 }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
