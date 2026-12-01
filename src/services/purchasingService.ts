import { createHash } from "crypto";
import { DocumentStatus, Prisma } from "@prisma/client";
import { prisma } from "../prismaClient";
import { lockProduct, receiveStockInTransaction, runInventoryTransaction } from "./inventoryService";

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal;
function fail(message: string, status = 400): never { throw Object.assign(new Error(message), { status }); }
const id = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fail("Invalid identifier");
const text = (value: unknown, max = 191) => typeof value === "string" && value.trim().length <= max ? value.trim() : fail("Invalid text value");
const optional = (value: unknown, max = 191) => value == null || value === "" ? null : text(value, max);
const required = (value: unknown, max = 191) => { const result = text(value, max); return result || fail("Required value is missing"); };
const date = (value: unknown) => { if (value == null || value === "") return null; const d = new Date(String(value)); return Number.isNaN(d.getTime()) ? fail("Invalid date") : d; };
const quantity = (value: unknown): number => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2147483647 ? value : fail("Quantity must be a positive integer");
const cost = (value: unknown) => { const raw = String(value); if (!/^\d+(\.\d{1,4})?$/.test(raw)) fail("Invalid unit cost"); const result = new D(raw); if (result.greaterThan("99999999999999.9999")) fail("Unit cost is too large"); return result; };
const amount = (value: Prisma.Decimal) => value.toDecimalPlaces(4, D.ROUND_HALF_UP);
const key = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9:_-]{8,100}$/.test(value) ? value : fail("Invalid idempotency key");
function fieldsOnly(value: unknown, allowed: string[], label: string) { if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((field) => !allowed.includes(field))) fail(`Unsupported ${label} field`); }
const pagination = (query: any) => { const page = Number(query.page || 1), pageSize = Number(query.pageSize || 25); if (!Number.isInteger(page) || page < 1 || page > 10000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fail("Invalid pagination"); return { page, pageSize, skip: (page - 1) * pageSize }; };
const purchaseInclude = { supplier: true, warehouse: true, createdBy: { select: { id: true, firstName: true, lastName: true } }, confirmedBy: { select: { id: true, firstName: true, lastName: true } }, items: { include: { product: { select: { id: true, name: true, sku: true } } }, orderBy: { id: "asc" as const } }, receipts: { select: { id: true, number: true, receivedAt: true, postedAt: true, status: true }, orderBy: { id: "asc" as const } } };

export async function nextDocumentNumber(tx: Tx, prefix: string) {
  await tx.$executeRaw`INSERT INTO DocumentSequence (prefix, nextValue) VALUES (${prefix}, 1) ON DUPLICATE KEY UPDATE prefix = prefix`;
  await tx.$queryRaw`SELECT prefix FROM DocumentSequence WHERE prefix = ${prefix} FOR UPDATE`;
  const row = await tx.documentSequence.findUniqueOrThrow({ where: { prefix } });
  await tx.documentSequence.update({ where: { prefix }, data: { nextValue: { increment: 1 } } });
  return `${prefix}-${row.nextValue.toString().padStart(6, "0")}`;
}
const serialOrder = (order: any) => {
  const items = order.items.map((line: any) => ({ id: line.id, productId: line.productId, productName: line.productNameSnapshot || line.product.name, sku: line.skuSnapshot || line.product.sku, quantity: line.quantity, receivedQuantity: line.receivedQuantity, remainingQuantity: line.quantity - line.receivedQuantity, unitCost: line.unitCost.toString(), lineTotal: amount(line.unitCost.mul(line.quantity)).toString() }));
  return { id: order.id, number: order.number, status: order.status, supplier: order.supplier, supplierSnapshot: order.supplierSnapshot, supplierId: order.supplierId, warehouse: order.warehouse, warehouseId: order.warehouseId, orderDate: order.orderDate, expectedDeliveryDate: order.expectedDeliveryDate, currency: order.currency, supplierReference: order.supplierReference, notes: order.notes, internalRemarks: order.internalRemarks, createdAt: order.createdAt, updatedAt: order.updatedAt, createdBy: order.createdBy, confirmedBy: order.confirmedBy, confirmedAt: order.confirmedAt, items, receipts: order.receipts, orderedQuantity: items.reduce((n: number, x: any) => n + x.quantity, 0), receivedQuantity: items.reduce((n: number, x: any) => n + x.receivedQuantity, 0), total: items.reduce((n: Prisma.Decimal, x: any) => n.add(x.lineTotal), new D(0)).toString() };
};
async function orderDetail(tx: Tx | typeof prisma, orderId: number) { const order = await tx.purchaseOrder.findUnique({ where: { id: orderId }, include: purchaseInclude }); return order ? serialOrder(order) : fail("Purchase order not found", 404); }
function parseLines(raw: unknown) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100) fail("Purchase order needs 1 to 100 lines");
  const lines = raw.map((line: any) => { fieldsOnly(line, ["productId", "quantity", "unitCost"], "purchase line"); return { productId: id(line.productId), quantity: quantity(line.quantity), unitCost: cost(line.unitCost) }; });
  if (new Set(lines.map((line) => line.productId)).size !== lines.length) fail("Duplicate product lines are not allowed");
  return lines;
}
async function resolveProducts(tx: Tx, lines: ReturnType<typeof parseLines>) {
  const products = await tx.product.findMany({ where: { id: { in: lines.map((line) => line.productId) } }, select: { id: true, name: true, sku: true, inventoryTrackingEnabled: true } });
  if (products.length !== lines.length) fail("Product not found", 404);
  if (products.some((p) => !p.inventoryTrackingEnabled || !p.sku)) fail("All purchase products must have active inventory tracking", 409);
  return new Map(products.map((p) => [p.id, p]));
}
async function audit(tx: Tx, actorId: number, action: string, entityType: string, entityId: number, detail?: object) { await tx.auditLog.create({ data: { actorId, action, entityType, entityId: String(entityId), detail: detail || {} } }); }

export async function createSupplier(body: any, actorId: number) {
  fieldsOnly(body, ["name", "code", "contactPerson", "email", "phone", "alternatePhone", "address", "city", "country", "taxReference", "paymentTerms", "notes"], "supplier");
  const name = required(body?.name, 191), code = required(body?.code, 40).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)) fail("Invalid supplier code");
  const email = optional(body?.email); if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("Invalid email");
  const phone = optional(body?.phone, 50), alternatePhone = optional(body?.alternatePhone, 50);
  if ([phone, alternatePhone].some((value) => value && !/^[+\d\s().-]{5,50}$/.test(value))) fail("Invalid phone");
  return runInventoryTransaction(async (tx) => {
    const supplier = await tx.supplier.create({ data: { name, code, contactPerson: optional(body?.contactPerson), email, phone, alternatePhone, address: optional(body?.address), city: optional(body?.city), country: optional(body?.country), taxReference: optional(body?.taxReference), paymentTerms: optional(body?.paymentTerms), notes: optional(body?.notes, 5000) } });
    await audit(tx, actorId, "supplier.created", "Supplier", supplier.id, { code }); return supplier;
  });
}
export async function updateSupplier(supplierId: number, body: any, actorId: number) {
  const allowed = ["name", "contactPerson", "email", "phone", "alternatePhone", "address", "city", "country", "taxReference", "paymentTerms", "notes"];
  if (!body || typeof body !== "object" || Object.keys(body).some((field) => !allowed.includes(field)) || !Object.keys(body).length) fail("Invalid supplier update");
  const data: any = {}; for (const field of Object.keys(body)) data[field] = field === "name" ? required(body[field]) : optional(body[field], field === "notes" ? 5000 : 191);
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) fail("Invalid email");
  for (const field of ["phone", "alternatePhone"]) if (data[field] && !/^[+\d\s().-]{5,50}$/.test(data[field])) fail("Invalid phone");
  return runInventoryTransaction(async (tx) => { const supplier = await tx.supplier.update({ where: { id: supplierId }, data }); await audit(tx, actorId, "supplier.updated", "Supplier", supplierId, { fields: Object.keys(data) }); return supplier; });
}
export async function setSupplierStatus(supplierId: number, active: unknown, actorId: number) {
  if (typeof active !== "boolean") fail("Invalid status");
  return runInventoryTransaction(async (tx) => { await tx.$queryRaw`SELECT id FROM Supplier WHERE id = ${supplierId} FOR UPDATE`; const supplier = await tx.supplier.update({ where: { id: supplierId }, data: { isActive: active as boolean } }); await audit(tx, actorId, active ? "supplier.activated" : "supplier.deactivated", "Supplier", supplierId); return supplier; });
}
export async function listSuppliers(query: any) {
  const p = pagination(query), search = optional(query.search, 100), active = query.active;
  if (active && active !== "true" && active !== "false") fail("Invalid supplier filter");
  const where: Prisma.SupplierWhereInput = { ...(active ? { isActive: active === "true" } : {}), ...(search ? { OR: [{ name: { contains: search } }, { code: { contains: search } }, { email: { contains: search } }] } : {}) };
  const [items, total] = await Promise.all([prisma.supplier.findMany({ where, include: { _count: { select: { purchaseOrders: true } } }, orderBy: { name: "asc" }, skip: p.skip, take: p.pageSize }), prisma.supplier.count({ where })]);
  return { items: items.map(({ _count, ...supplier }) => ({ ...supplier, purchaseOrderCount: _count.purchaseOrders })), total, page: p.page, pageSize: p.pageSize };
}
export async function getSupplier(supplierId: number) { const supplier = await prisma.supplier.findUnique({ where: { id: supplierId }, include: { _count: { select: { purchaseOrders: true, receipts: true } } } }); return supplier || fail("Supplier not found", 404); }

export async function createPurchaseOrder(body: any, actorId: number) {
  fieldsOnly(body, ["supplierId", "warehouseId", "orderDate", "expectedDeliveryDate", "supplierReference", "notes", "internalRemarks", "items"], "purchase order");
  const supplierId = id(body?.supplierId), warehouseId = id(body?.warehouseId), lines = parseLines(body?.items);
  const orderDate = date(body?.orderDate) || new Date(), expectedDeliveryDate = date(body?.expectedDeliveryDate);
  if (expectedDeliveryDate && expectedDeliveryDate < orderDate) fail("Expected delivery date precedes order date");
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Supplier WHERE id = ${supplierId} FOR UPDATE`;
    const supplier = await tx.supplier.findUnique({ where: { id: supplierId } }); if (!supplier?.isActive) fail("Supplier is inactive or missing", 409);
    const warehouse = await tx.warehouse.findUnique({ where: { id: warehouseId } }); if (!warehouse) fail("Warehouse not found", 404);
    const products = await resolveProducts(tx, lines);
    const number = await nextDocumentNumber(tx, `PO-${orderDate.getUTCFullYear()}`);
    const order = await tx.purchaseOrder.create({ data: { number, supplierId, warehouseId, orderDate, expectedDeliveryDate, supplierReference: optional(body?.supplierReference), notes: optional(body?.notes, 5000), internalRemarks: optional(body?.internalRemarks, 5000), createdById: actorId, items: { create: lines.map((line) => ({ productId: line.productId, quantity: line.quantity, unitCost: line.unitCost, skuSnapshot: products.get(line.productId)!.sku, productNameSnapshot: products.get(line.productId)!.name })) } } });
    await audit(tx, actorId, "purchase_order.created", "PurchaseOrder", order.id, { number }); return orderDetail(tx, order.id);
  });
}
export async function updatePurchaseOrder(orderId: number, body: any, actorId: number) {
  const allowed = ["supplierId", "warehouseId", "orderDate", "expectedDeliveryDate", "supplierReference", "notes", "internalRemarks", "items"];
  if (!body || typeof body !== "object" || Object.keys(body).some((field) => !allowed.includes(field)) || !Object.keys(body).length) fail("Invalid purchase order update");
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM PurchaseOrder WHERE id = ${orderId} FOR UPDATE`;
    const existing = await tx.purchaseOrder.findUnique({ where: { id: orderId } }); if (!existing) fail("Purchase order not found", 404);
    if (existing.status !== "DRAFT") fail("Only draft purchase orders can be edited", 409);
    const supplierId = body.supplierId === undefined ? existing.supplierId : id(body.supplierId);
    const warehouseId = body.warehouseId === undefined ? existing.warehouseId : id(body.warehouseId);
    if (!warehouseId || !await tx.warehouse.findUnique({ where: { id: warehouseId } })) fail("Warehouse not found", 404);
    const supplier = await tx.supplier.findUnique({ where: { id: supplierId } }); if (!supplier?.isActive) fail("Supplier is inactive or missing", 409);
    const orderDate = body.orderDate === undefined ? existing.orderDate : date(body.orderDate) || fail("Order date is required");
    const expectedDeliveryDate = body.expectedDeliveryDate === undefined ? existing.expectedDeliveryDate : date(body.expectedDeliveryDate);
    if (expectedDeliveryDate && expectedDeliveryDate < orderDate) fail("Expected delivery date precedes order date");
    const lines = body.items === undefined ? null : parseLines(body.items);
    const products = lines ? await resolveProducts(tx, lines) : null;
    if (lines) await tx.purchaseOrderItem.deleteMany({ where: { purchaseOrderId: orderId } });
    await tx.purchaseOrder.update({ where: { id: orderId }, data: { supplierId, warehouseId, orderDate, expectedDeliveryDate, ...(body.supplierReference !== undefined ? { supplierReference: optional(body.supplierReference) } : {}), ...(body.notes !== undefined ? { notes: optional(body.notes, 5000) } : {}), ...(body.internalRemarks !== undefined ? { internalRemarks: optional(body.internalRemarks, 5000) } : {}), ...(lines ? { items: { create: lines.map((line) => ({ productId: line.productId, quantity: line.quantity, unitCost: line.unitCost, skuSnapshot: products!.get(line.productId)!.sku, productNameSnapshot: products!.get(line.productId)!.name })) } } : {}) } });
    await audit(tx, actorId, "purchase_order.updated", "PurchaseOrder", orderId); return orderDetail(tx, orderId);
  });
}
export async function transitionPurchaseOrder(orderId: number, action: "confirm" | "cancel", actorId: number) {
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM PurchaseOrder WHERE id = ${orderId} FOR UPDATE`;
    const order = await tx.purchaseOrder.findUnique({ where: { id: orderId }, include: { items: true } }); if (!order) fail("Purchase order not found", 404);
    if (action === "confirm") {
      if (order.status !== "DRAFT" || !order.items.length) fail("Only a nonempty draft can be confirmed", 409);
      const supplier = await tx.supplier.findUnique({ where: { id: order.supplierId } }); if (!supplier?.isActive) fail("Supplier is inactive", 409);
      await resolveProducts(tx, order.items.map((line) => ({ productId: line.productId, quantity: line.quantity, unitCost: line.unitCost })));
      await tx.purchaseOrder.update({ where: { id: orderId }, data: { status: "APPROVED", confirmedAt: new Date(), confirmedById: actorId, supplierSnapshot: { name: supplier.name, code: supplier.code, contactPerson: supplier.contactPerson, email: supplier.email, phone: supplier.phone, address: supplier.address, city: supplier.city, country: supplier.country } } });
    } else {
      if (!(["DRAFT", "APPROVED"] as DocumentStatus[]).includes(order.status) || order.items.some((line) => line.receivedQuantity > 0)) fail("Received or cancelled purchase order cannot be cancelled", 409);
      await tx.purchaseOrder.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
    }
    await audit(tx, actorId, `purchase_order.${action === "confirm" ? "confirmed" : "cancelled"}`, "PurchaseOrder", orderId, { number: order.number }); return orderDetail(tx, orderId);
  });
}
export async function getPurchaseOrder(orderId: number) { return orderDetail(prisma, orderId); }
export async function listPurchaseOrders(query: any) {
  const p = pagination(query), search = optional(query.search, 100), supplierId = query.supplierId ? id(query.supplierId) : undefined;
  const status = query.status ? String(query.status) as DocumentStatus : undefined;
  if (status && !Object.values(DocumentStatus).includes(status)) fail("Invalid status");
  const from = date(query.from), to = date(query.to); if (from && to && from > to) fail("Invalid date range");
  const where: Prisma.PurchaseOrderWhereInput = { ...(search ? { OR: [{ number: { contains: search } }, { supplier: { name: { contains: search } } }] } : {}), ...(supplierId ? { supplierId } : {}), ...(status ? { status } : {}), ...(from || to ? { orderDate: { gte: from || undefined, lte: to || undefined } } : {}) };
  const [orders, total] = await Promise.all([prisma.purchaseOrder.findMany({ where, include: purchaseInclude, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.purchaseOrder.count({ where })]);
  return { items: orders.map(serialOrder), total, page: p.page, pageSize: p.pageSize };
}

function parseReceipt(body: any) {
  fieldsOnly(body, ["purchaseOrderId", "idempotencyKey", "items", "receivedAt", "deliveryNoteReference", "supplierInvoiceReference", "notes"], "receipt");
  const purchaseOrderId = id(body?.purchaseOrderId), idempotencyKey = key(body?.idempotencyKey);
  if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > 100) fail("Receipt needs 1 to 100 lines");
  const items: Array<{ purchaseOrderItemId: number; quantity: number; unitCost: string | null }> = body.items.map((line: any) => { fieldsOnly(line, ["purchaseOrderItemId", "quantity", "unitCost"], "receipt line"); return { purchaseOrderItemId: id(line.purchaseOrderItemId), quantity: quantity(line.quantity), unitCost: line.unitCost == null ? null : cost(line.unitCost).toFixed(4) }; }).sort((a: any, b: any) => a.purchaseOrderItemId - b.purchaseOrderItemId);
  if (new Set(items.map((line: any) => line.purchaseOrderItemId)).size !== items.length) fail("Duplicate receipt lines are not allowed");
  const receivedAt = date(body?.receivedAt)?.toISOString() || null;
  const deliveryNoteReference = optional(body?.deliveryNoteReference), supplierInvoiceReference = optional(body?.supplierInvoiceReference), notes = optional(body?.notes, 5000);
  const normalized = { purchaseOrderId, items, receivedAt, deliveryNoteReference, supplierInvoiceReference, notes };
  return { ...normalized, idempotencyKey, requestHash: createHash("sha256").update(JSON.stringify(normalized)).digest("hex") };
}
async function receiptDetail(tx: Tx | typeof prisma, receiptId: number) {
  const receipt = await tx.goodsReceipt.findUnique({ where: { id: receiptId }, include: { supplier: true, warehouse: true, purchaseOrder: { select: { id: true, number: true, status: true } }, receivedBy: { select: { id: true, firstName: true, lastName: true } }, items: { include: { product: { select: { name: true, sku: true } }, purchaseOrderItem: { select: { productNameSnapshot: true, skuSnapshot: true } } } } } });
  if (!receipt) fail("Goods receipt not found", 404);
  return { ...receipt, items: receipt.items.map((line) => ({ ...line, unitCost: line.unitCost.toString(), lineTotal: amount(line.unitCost.mul(line.quantity)).toString() })) };
}
export async function postGoodsReceipt(body: any, actorId: number) {
  const request = parseReceipt(body);
  return runInventoryTransaction(async (tx) => {
    const replay = await tx.goodsReceipt.findUnique({ where: { idempotencyKey: request.idempotencyKey } });
    if (replay) return replay.requestHash === request.requestHash ? { ...(await receiptDetail(tx, replay.id)), replayed: true } : fail("Idempotency key was used for another receipt", 409);
    await tx.$queryRaw`SELECT id FROM PurchaseOrder WHERE id = ${request.purchaseOrderId} FOR UPDATE`;
    const order = await tx.purchaseOrder.findUnique({ where: { id: request.purchaseOrderId }, include: { items: true } });
    if (!order) fail("Purchase order not found", 404);
    if (!(order.status === "APPROVED" || order.status === "PARTIAL") || !order.warehouseId) fail("Purchase order is not open for receiving", 409);
    const byId = new Map(order.items.map((line) => [line.id, line]));
    const lines = request.items.map((line) => { const ordered = byId.get(line.purchaseOrderItemId); if (!ordered) fail("Receipt line is not in purchase order", 409); if (line.quantity > ordered.quantity - ordered.receivedQuantity) fail("Received quantity exceeds remaining quantity", 409); if (line.unitCost && !ordered.unitCost.equals(line.unitCost)) fail("Receipt price differs from confirmed purchase order; an explicit cost variance policy is required", 409); return { ordered, quantity: line.quantity }; });
    for (const productId of [...new Set(lines.map((line) => line.ordered.productId))].sort((a, b) => a - b)) { const product = await lockProduct(tx, productId); if (!product.inventoryTrackingEnabled) fail("Product is not inventory tracked", 409); }
    const postingDate = request.receivedAt ? new Date(request.receivedAt) : new Date();
    const number = await nextDocumentNumber(tx, `GRN-${postingDate.getUTCFullYear()}`);
    const receipt = await tx.goodsReceipt.create({ data: { number, purchaseOrderId: order.id, supplierId: order.supplierId, warehouseId: order.warehouseId, status: "POSTED", receivedAt: postingDate, postedAt: new Date(), receivedById: actorId, deliveryNoteReference: request.deliveryNoteReference, supplierInvoiceReference: request.supplierInvoiceReference, notes: request.notes, idempotencyKey: request.idempotencyKey, requestHash: request.requestHash } });
    for (const line of lines.sort((a, b) => a.ordered.productId - b.ordered.productId)) {
      const item = await tx.goodsReceiptItem.create({ data: { receiptId: receipt.id, purchaseOrderItemId: line.ordered.id, productId: line.ordered.productId, quantity: line.quantity, unitCost: line.ordered.unitCost } });
      await receiveStockInTransaction(tx, { productId: line.ordered.productId, warehouseId: order.warehouseId, quantity: line.quantity, unitCost: line.ordered.unitCost.toString(), sourceId: String(item.id), sourceType: "GOODS_RECEIPT_ITEM", idempotencyKey: `grn:${item.id}:receipt`, actorId }, true);
      await tx.purchaseOrderItem.update({ where: { id: line.ordered.id }, data: { receivedQuantity: { increment: line.quantity } } });
    }
    const received = await tx.purchaseOrderItem.findMany({ where: { purchaseOrderId: order.id } });
    const complete = received.every((line) => line.receivedQuantity === line.quantity);
    await tx.purchaseOrder.update({ where: { id: order.id }, data: { status: complete ? "POSTED" : "PARTIAL" } });
    await audit(tx, actorId, "goods_receipt.posted", "GoodsReceipt", receipt.id, { number, purchaseOrderId: order.id, itemCount: lines.length });
    return { ...(await receiptDetail(tx, receipt.id)), replayed: false };
  });
}
export async function getGoodsReceipt(receiptId: number) { return receiptDetail(prisma, receiptId); }
export async function listGoodsReceipts(query: any) {
  const p = pagination(query), purchaseOrderId = query.purchaseOrderId ? id(query.purchaseOrderId) : undefined;
  const where: Prisma.GoodsReceiptWhereInput = purchaseOrderId ? { purchaseOrderId } : {};
  const [receipts, total] = await Promise.all([prisma.goodsReceipt.findMany({ where, include: { supplier: { select: { id: true, name: true } }, purchaseOrder: { select: { id: true, number: true } }, items: { select: { quantity: true } } }, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.goodsReceipt.count({ where })]);
  return { items: receipts.map(({ items, ...receipt }) => ({ ...receipt, quantity: items.reduce((n, line) => n + line.quantity, 0) })), total, page: p.page, pageSize: p.pageSize };
}
export async function purchasingOverview() {
  const [statuses, activeSuppliers, outstanding, recentReceipts] = await Promise.all([prisma.purchaseOrder.groupBy({ by: ["status"], _count: { _all: true } }), prisma.supplier.count({ where: { isActive: true } }), prisma.purchaseOrderItem.aggregate({ where: { purchaseOrder: { status: { in: ["APPROVED", "PARTIAL"] } } }, _sum: { quantity: true, receivedQuantity: true } }), prisma.goodsReceipt.findMany({ where: { status: "POSTED" }, take: 5, orderBy: { id: "desc" }, select: { id: true, number: true, receivedAt: true, purchaseOrder: { select: { number: true } } } })]);
  return { statuses: Object.fromEntries(statuses.map((row) => [row.status, row._count._all])), activeSuppliers, outstandingQuantity: (outstanding._sum.quantity || 0) - (outstanding._sum.receivedQuantity || 0), recentReceipts };
}
export async function listPurchasingWarehouses() { return { items: await prisma.warehouse.findMany({ select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }) }; }
export { id as purchasingId, pagination as purchasingPagination };
