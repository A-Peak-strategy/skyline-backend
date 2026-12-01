require('dotenv').config();
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const db = new PrismaClient();
const base = process.env.PHASE5_API_URL || 'http://localhost:4000';
async function call(path, method = 'GET', token, body) {
  const response = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, type: response.headers.get('content-type'), body: response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.arrayBuffer() };
}
async function login(email, password) { const result = await call('/api/warehouse/auth/login', 'POST', null, { email, password }); assert.equal(result.status, 200); return result.body.accessToken; }
async function main() {
  assert.equal((await call('/api/warehouse/suppliers')).status, 401);
  const superToken = await login(process.env.WAREHOUSE_SUPER_ADMIN_EMAIL, process.env.WAREHOUSE_SUPER_ADMIN_PASSWORD);
  const adminToken = await login(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  const stamp = Date.now();
  const fixturePassword = `Phase5-test-${stamp}!`;
  const passwordHash = await bcrypt.hash(fixturePassword, 12);
  const testUsers = {};
  for (const role of ['WAREHOUSE_MANAGER', 'WAREHOUSE_CLERK', 'USER']) testUsers[role] = await db.user.create({ data: { firstName: 'Phase5', lastName: role, email: `phase5-http-${role.toLowerCase()}-${stamp}@example.invalid`, password: passwordHash, role } });
  const managerToken = await login(testUsers.WAREHOUSE_MANAGER.email, fixturePassword);
  const clerkToken = await login(testUsers.WAREHOUSE_CLERK.email, fixturePassword);
  assert.equal((await call('/api/warehouse/auth/login', 'POST', null, { email: testUsers.USER.email, password: fixturePassword })).status, 401);
  assert.equal((await call('/api/warehouse/suppliers', 'GET', managerToken)).status, 200);
  assert.equal((await call('/api/warehouse/suppliers', 'POST', managerToken, {})).status, 400);
  assert.equal((await call('/api/warehouse/goods-receipts', 'POST', clerkToken, {})).status, 403);
  assert.equal((await call('/api/warehouse/suppliers', 'GET', clerkToken)).status, 403);
  const managerInventory = await call('/api/warehouse/inventory/summary', 'GET', managerToken);
  assert.equal(managerInventory.status, 200); assert.equal(managerInventory.body.inventoryValue, undefined);
  const superInventory = await call('/api/warehouse/inventory/summary', 'GET', superToken);
  assert.equal(superInventory.status, 200); assert.equal(typeof superInventory.body.inventoryValue, 'string');
  assert.equal((await call('/api/warehouse/suppliers', 'GET', adminToken)).status, 403);
  assert.equal((await call('/api/warehouse/purchase-orders', 'GET', adminToken)).status, 403);
  assert.equal((await call('/api/warehouse/goods-receipts', 'GET', adminToken)).status, 403);
  const suppliers = await call('/api/warehouse/suppliers', 'GET', superToken); assert.equal(suppliers.status, 200); assert(Array.isArray(suppliers.body.items));
  const overview = await call('/api/warehouse/purchasing/overview', 'GET', superToken); assert.equal(overview.status, 200); assert.equal(typeof overview.body.outstandingQuantity, 'number');
  const po = await db.purchaseOrder.findFirst({ where: { number: { startsWith: 'PO-' } }, orderBy: { id: 'desc' } }); assert(po);
  const detail = await call(`/api/warehouse/purchase-orders/${po.id}`, 'GET', superToken); assert.equal(detail.status, 200); assert(Array.isArray(detail.body.items));
  const pdf = await call(`/api/warehouse/purchase-orders/${po.id}/pdf`, 'GET', superToken); assert.equal(pdf.status, 200); assert(pdf.type.includes('application/pdf')); assert(Buffer.from(pdf.body).subarray(0, 4).toString() === '%PDF');
  assert.equal((await call(`/api/warehouse/purchase-orders/${po.id}/pdf`, 'GET', adminToken)).status, 403);
  const publicProduct = await call('/api/products'); assert.equal(publicProduct.status, 200);
  const legacyLogin = await call('/api/users/login', 'POST', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }); assert.equal(legacyLogin.status, 200);
  console.log(JSON.stringify({ status: 'PASS', anonymous: 401, legacyAdminPurchasing: 403, managerPurchasing: 200, clerkPurchasing: 403, userWarehouseLogin: 401, managerFinanceRedacted: true, supplierList: 200, overview: 200, poDetail: 200, securePdf: 200, publicCatalog: 200, legacyAdminLogin: 200 }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
