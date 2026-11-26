require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const db = new PrismaClient();
async function main() {
  const url = new URL(process.env.DATABASE_URL);
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') throw new Error('Unexpected database host');
  if (url.pathname.slice(1) !== 'auto_parts_db') throw new Error('Unexpected database name');
  const counts = await Promise.all(['supplier','purchaseOrder','purchaseOrderItem','goodsReceipt','goodsReceiptItem','product','user','order','inventoryBalance','stockMovement'].map(async (model) => [model, await db[model].count()]));
  const duplicateLines = await db.$queryRawUnsafe('SELECT purchaseOrderId, productId, COUNT(*) AS n FROM PurchaseOrderItem GROUP BY purchaseOrderId, productId HAVING COUNT(*) > 1');
  const duplicateReceiptLines = await db.$queryRawUnsafe('SELECT receiptId, purchaseOrderItemId, COUNT(*) AS n FROM GoodsReceiptItem WHERE purchaseOrderItemId IS NOT NULL GROUP BY receiptId, purchaseOrderItemId HAVING COUNT(*) > 1');
  console.log(JSON.stringify({ host: url.hostname, port: url.port || '3306', database: url.pathname.slice(1), counts: Object.fromEntries(counts), duplicateLines: duplicateLines.length, duplicateReceiptLines: duplicateReceiptLines.length }));
  if (duplicateLines.length || duplicateReceiptLines.length) process.exitCode = 2;
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => db.$disconnect());
