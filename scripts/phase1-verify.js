require('dotenv').config();
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const db = await prisma.$queryRaw`SELECT DATABASE() AS name, VERSION() AS version`;
  assert.equal(db[0].name, 'auto_parts_db');
  const migrations = await prisma.$queryRaw`SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations`;
  assert.equal(migrations.length, 1);
  assert.equal(migrations[0].migration_name, '20261120000000_unified_initial');
  assert.ok(migrations[0].finished_at && !migrations[0].rolled_back_at);
  const models = ['Brand','VehicleModel','Category','Product','ProductFitment','ProductImage','Order','ContactMessage','users','Warehouse','WarehouseBin','InventoryBalance','StockMovement','InventoryReservation','OnlineAllocationEvent','AuditLog','Supplier','PurchaseOrder','PurchaseOrderItem','GoodsReceipt','GoodsReceiptItem','Customer','Quotation','QuotationItem','SalesOrder','SalesOrderItem','SalesInvoice','SalesInvoiceItem','CustomerPayment','SalesReturn','SalesReturnItem','CreditNote','ExpenseCategory','Expense','DocumentSequence','RoleDefinition','Permission','RolePermission','AuthSession','SystemSetting','InventoryAdjustment'];
  const tables = await prisma.$queryRaw`SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`;
  for (const model of models) assert.ok(tables.some((row) => String(row.name).toLowerCase() === model.toLowerCase()), `missing ${model}; returned: ${tables.map((row) => row.name).join(',')}`);
  const constraints = await prisma.$queryRaw`SELECT CONSTRAINT_NAME AS name FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE()`;
  for (const name of ['InventoryBalance_allocation_chk','InventoryReservation_quantity_chk','Product_sku_key','StockMovement_idempotencyKey_key']) {
    assert.ok(constraints.some((row) => row.name === name), `missing ${name}`);
  }
  const main = await prisma.warehouse.findMany({ where: { code: 'MAIN' } });
  assert.equal(main.length, 1);
  const counts = {
    warehouse: await prisma.warehouse.count(),
    roles: await prisma.roleDefinition.count(),
    permissions: await prisma.permission.count(),
    rolePermissions: await prisma.rolePermission.count(),
    settings: await prisma.systemSetting.count(),
    users: await prisma.user.count(),
    products: await prisma.product.count(),
    balances: await prisma.inventoryBalance.count(),
    movements: await prisma.stockMovement.count(),
  };
  assert.equal(counts.roles, 6);
  assert.equal(counts.permissions, 6);
  assert.equal(counts.rolePermissions, 6);
  assert.equal(counts.balances, 0);
  assert.equal(counts.movements, 0);
  console.log(JSON.stringify({ database: db[0].name, version: db[0].version, migration: migrations[0].migration_name, tableCount: tables.length, counts }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
