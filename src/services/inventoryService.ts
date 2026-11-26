import { Prisma, MovementType, Side, InventoryReservation, SalesChannel } from "@prisma/client";
import { prisma } from "../prismaClient";

const D = Prisma.Decimal;
type Tx = Prisma.TransactionClient;
type Balance = { onHand: number; onlineAllocated: number; onlineReserved: number; offlineReserved: number; movingAverageCost: Prisma.Decimal };
export const onlineAvailable = (b: Balance) => b.onlineAllocated - b.onlineReserved;
export const offlineAvailable = (b: Balance) => b.onHand - b.onlineAllocated - b.offlineReserved;
const err = (message: string, status = 400) => Object.assign(new Error(message), { status });
const validId = (n: unknown) => Number.isSafeInteger(n) && (n as number) > 0;
const validQty = (n: unknown, zero = false) => Number.isInteger(n) && (n as number) >= (zero ? 0 : 1) && (n as number) <= 2147483647;
const decimal = (value: unknown) => {
  try {
    if (typeof value !== "string" && typeof value !== "number") throw new Error();
    const text = String(value);
    if (!/^\d+(\.\d{1,4})?$/.test(text)) throw new Error();
    const cost = new D(text);
    if (cost.greaterThan("99999999999999.9999")) throw new Error();
    return cost;
  } catch { throw err("Invalid unit cost"); }
};
const keyOk = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9:_-]{8,100}$/.test(value);
const skuOk = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(value);
const money = (value: Prisma.Decimal) => value.toDecimalPlaces(4, D.ROUND_HALF_UP);
const display = (b: Balance) => ({ onHand: b.onHand, onlineAllocated: b.onlineAllocated, onlineReserved: b.onlineReserved, offlineReserved: b.offlineReserved, onlineAvailable: onlineAvailable(b), offlineAvailable: offlineAvailable(b) });

export async function runInventoryTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 10000 }); }
    catch (error: any) {
      if (attempt === 2 || !["P2034", "P2002"].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
  throw err("Transaction failed", 409);
}
const transaction = runInventoryTransaction;

export async function lockProduct(tx: Tx, productId: number) {
  await tx.$queryRaw`SELECT id FROM Product WHERE id = ${productId} FOR UPDATE`;
  const product = await tx.product.findUnique({ where: { id: productId } });
  if (!product) throw err("Product not found", 404);
  return product;
}
export async function mainWarehouse(tx: Tx) {
  const warehouse = await tx.warehouse.findUnique({ where: { code: "MAIN" } });
  if (!warehouse) throw err("MAIN warehouse is missing", 409);
  return warehouse;
}
export async function lockBalance(tx: Tx, warehouseId: number, productId: number) {
  await tx.$queryRaw`SELECT id FROM InventoryBalance WHERE warehouseId = ${warehouseId} AND productId = ${productId} FOR UPDATE`;
  const balance = await tx.inventoryBalance.findUnique({ where: { warehouseId_productId: { warehouseId, productId } } });
  if (!balance) throw err("Inventory balance is missing", 409);
  return balance;
}
async function prior(tx: Tx, key: string, type: MovementType, productId: number, quantity: number, cost?: Prisma.Decimal | null, reason?: string, sourceId?: string) {
  const movement = await tx.stockMovement.findUnique({ where: { idempotencyKey: key } });
  if (!movement) return false;
  if (movement.type !== type || movement.productId !== productId || movement.quantityDelta !== quantity || (cost && !movement.unitCost.equals(cost)) || (reason !== undefined && movement.reason !== reason.trim()) || (sourceId !== undefined && movement.sourceId !== sourceId)) throw err("Idempotency key was used for another operation", 409);
  return true;
}

export interface OpeningInput { productId: number; sku: string; quantity: number; unitCost: string | number; idempotencyKey: string; actorId: number }
export interface NewTrackedInput {
  name: string; description: string; slug: string; sku: string; price: string | number;
  brandId: number; modelId: number; categoryId: number;
  quantity: number; unitCost: string | number; idempotencyKey: string; actorId: number;
}
export async function createTrackedProduct(input: NewTrackedInput) {
  if (typeof input.name !== "string" || !input.name.trim() || typeof input.description !== "string" || typeof input.slug !== "string" || !/^[a-z0-9-]{2,100}$/.test(input.slug) || !skuOk(input.sku) || !validId(input.brandId) || !validId(input.modelId) || !validId(input.categoryId) || !validQty(input.quantity, true) || !keyOk(input.idempotencyKey)) throw err("Invalid tracked product request");
  const cost = decimal(input.unitCost);
  const price = decimal(input.price);
  if (price.lte(0) || price.decimalPlaces() > 2 || price.greaterThan("99999999.99")) throw err("Invalid selling price");
  return transaction(async (tx) => {
    const existing = await tx.stockMovement.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) {
      const existingProduct = await tx.product.findUnique({ where: { id: existing.productId } });
      if (existing.sourceType !== "TRACKED_PRODUCT_CREATE" || existing.quantityDelta !== input.quantity || !existing.unitCost.equals(cost) || existingProduct?.slug !== input.slug || existingProduct.sku !== input.sku.trim().toUpperCase() || existingProduct.name !== input.name.trim() || existingProduct.description !== input.description.trim() || !existingProduct.price.equals(price) || existingProduct.brandId !== input.brandId || existingProduct.modelId !== input.modelId || existingProduct.categoryId !== input.categoryId) throw err("Idempotency key was used for another operation", 409);
      return { productId: existing.productId, replayed: true };
    }
    const [category, model] = await Promise.all([tx.category.findUnique({ where: { id: input.categoryId } }), tx.vehicleModel.findUnique({ where: { id: input.modelId } })]);
    if (!category || !model || model.brandId !== input.brandId) throw err("Invalid catalogue relationship");
    const warehouse = await mainWarehouse(tx);
    const product = await tx.product.create({ data: {
      name: input.name.trim(), description: input.description.trim(), slug: input.slug, sku: input.sku.trim().toUpperCase(),
      price, brandId: input.brandId, modelId: input.modelId, categoryId: input.categoryId,
      type: category.type, availabilityStatus: "SOLD_OUT", inventoryTrackingEnabled: true, publicationEnabled: false,
      fitments: { create: { side: Side.UNIVERSAL, yearFrom: new Date().getFullYear(), yearTo: new Date().getFullYear() } },
      images: { create: { url: "https://placehold.co/600x400?text=Auto+Part", isPrimary: true } },
    } });
    await tx.inventoryBalance.create({ data: { productId: product.id, warehouseId: warehouse.id, onHand: input.quantity, movingAverageCost: input.quantity ? cost : new D(0) } });
    await tx.stockMovement.create({ data: { productId: product.id, warehouseId: warehouse.id, actorId: input.actorId, type: "OPENING", quantityDelta: input.quantity, unitCost: cost, valueDelta: money(cost.mul(input.quantity)), sourceType: "TRACKED_PRODUCT_CREATE", sourceId: String(product.id), idempotencyKey: input.idempotencyKey } });
    await tx.auditLog.create({ data: { actorId: input.actorId, action: "inventory.product.created", entityType: "Product", entityId: String(product.id), detail: { sku: product.sku, quantity: input.quantity } } });
    return { productId: product.id, sku: product.sku, publicationEnabled: false, onHand: input.quantity, replayed: false };
  });
}
export async function activateTracking(input: OpeningInput) {
  if (!validId(input.productId) || !skuOk(input.sku) || !validQty(input.quantity, true) || !keyOk(input.idempotencyKey)) throw err("Invalid opening stock request");
  const cost = decimal(input.unitCost);
  return transaction(async (tx) => {
    const product = await lockProduct(tx, input.productId);
    const warehouse = await mainWarehouse(tx);
    if (await prior(tx, input.idempotencyKey, "OPENING", product.id, input.quantity, cost)) {
      if (product.sku !== input.sku.trim().toUpperCase()) throw err("Idempotency key was used for another opening", 409);
      const balance = await lockBalance(tx, warehouse.id, product.id);
      return { productId: product.id, sku: product.sku, ...display(balance), movingAverageCost: balance.movingAverageCost.toString(), replayed: true };
    }
    if (product.inventoryTrackingEnabled) throw err("Inventory tracking is already active", 409);
    const sku = input.sku.trim().toUpperCase();
    await tx.product.update({ where: { id: product.id }, data: { sku, inventoryTrackingEnabled: true } });
    const balance = await tx.inventoryBalance.create({ data: { productId: product.id, warehouseId: warehouse.id, onHand: input.quantity, movingAverageCost: input.quantity ? cost : new D(0) } });
    await tx.stockMovement.create({ data: { productId: product.id, warehouseId: warehouse.id, actorId: input.actorId, type: "OPENING", quantityDelta: input.quantity, unitCost: cost, valueDelta: money(cost.mul(input.quantity)), sourceType: "OPENING", sourceId: String(product.id), idempotencyKey: input.idempotencyKey } });
    await tx.auditLog.create({ data: { actorId: input.actorId, action: "inventory.opened", entityType: "Product", entityId: String(product.id), detail: { sku, quantity: input.quantity, unitCost: cost.toString() } } });
    return { productId: product.id, sku, ...display(balance), movingAverageCost: balance.movingAverageCost.toString(), replayed: false };
  });
}

export interface AdjustmentInput { productId: number; quantityDelta: number; reason: string; unitCost?: string | number; idempotencyKey: string; actorId: number }
export async function adjustStock(input: AdjustmentInput) {
  if (!validId(input.productId) || !Number.isInteger(input.quantityDelta) || input.quantityDelta === 0 || Math.abs(input.quantityDelta) > 2147483647 || !keyOk(input.idempotencyKey) || typeof input.reason !== "string" || input.reason.trim().length < 5 || input.reason.length > 191) throw err("Invalid adjustment request");
  const suppliedCost = input.quantityDelta > 0 ? decimal(input.unitCost) : null;
  return transaction(async (tx) => {
    const product = await lockProduct(tx, input.productId);
    if (!product.inventoryTrackingEnabled) throw err("Product is not inventory tracked", 409);
    const warehouse = await mainWarehouse(tx);
    if (await prior(tx, input.idempotencyKey, "ADJUSTMENT", product.id, input.quantityDelta, suppliedCost, input.reason)) {
      const balance = await lockBalance(tx, warehouse.id, product.id);
      return { productId: product.id, ...display(balance), movingAverageCost: balance.movingAverageCost.toString(), replayed: true };
    }
    const balance = await lockBalance(tx, warehouse.id, product.id);
    const next = balance.onHand + input.quantityDelta;
    if (next < 0 || next > 2147483647 || balance.onlineAllocated + balance.offlineReserved > next) throw err("Insufficient unreserved stock", 409);
    const unitCost = suppliedCost || balance.movingAverageCost;
    const nextAverage = input.quantityDelta > 0
      ? money(balance.movingAverageCost.mul(balance.onHand).add(unitCost.mul(input.quantityDelta)).div(next))
      : balance.movingAverageCost;
    const adjustment = await tx.inventoryAdjustment.create({ data: { productId: product.id, warehouseId: warehouse.id, actorId: input.actorId, status: "POSTED", quantityDelta: input.quantityDelta, reason: input.reason.trim(), postedAt: new Date() } });
    const updated = await tx.inventoryBalance.update({ where: { id: balance.id }, data: { onHand: next, movingAverageCost: nextAverage } });
    await tx.stockMovement.create({ data: { productId: product.id, warehouseId: warehouse.id, actorId: input.actorId, type: "ADJUSTMENT", quantityDelta: input.quantityDelta, unitCost, valueDelta: money(unitCost.mul(input.quantityDelta)), reason: input.reason.trim(), sourceType: "INVENTORY_ADJUSTMENT", sourceId: String(adjustment.id), idempotencyKey: input.idempotencyKey } });
    await tx.auditLog.create({ data: { actorId: input.actorId, action: "inventory.adjusted", entityType: "InventoryAdjustment", entityId: String(adjustment.id), detail: { quantityDelta: input.quantityDelta, reason: input.reason.trim() } } });
    return { productId: product.id, adjustmentId: String(adjustment.id), ...display(updated), movingAverageCost: updated.movingAverageCost.toString(), replayed: false };
  });
}

export interface ReceiptStockInput { productId: number; warehouseId?: number; quantity: number; unitCost: string | number; sourceId: string; idempotencyKey: string; actorId: number; sourceType?: string }
export async function receiveStockInTransaction(tx: Tx, input: ReceiptStockInput, productAlreadyLocked = false) {
  if (!validId(input.productId) || !validQty(input.quantity) || !keyOk(input.idempotencyKey) || !/^[A-Za-z0-9:_-]{1,100}$/.test(input.sourceId)) throw err("Invalid receipt");
  const cost = decimal(input.unitCost);
    const product = productAlreadyLocked ? await tx.product.findUnique({ where: { id: input.productId } }) : await lockProduct(tx, input.productId);
    if (!product) throw err("Product not found", 404);
    if (!product.inventoryTrackingEnabled) throw err("Product is not inventory tracked", 409);
    const warehouse = input.warehouseId ? await tx.warehouse.findUnique({ where: { id: input.warehouseId } }) : await mainWarehouse(tx);
    if (!warehouse) throw err("Warehouse not found", 404);
    if (await prior(tx, input.idempotencyKey, "RECEIPT", product.id, input.quantity, cost, undefined, input.sourceId)) return { replayed: true };
    await tx.inventoryBalance.upsert({ where: { warehouseId_productId: { warehouseId: warehouse.id, productId: product.id } }, create: { warehouseId: warehouse.id, productId: product.id }, update: {} });
    const balance = await lockBalance(tx, warehouse.id, product.id);
    const next = balance.onHand + input.quantity;
    if (next > 2147483647) throw err("Quantity overflow", 409);
    const average = money(balance.movingAverageCost.mul(balance.onHand).add(cost.mul(input.quantity)).div(next));
    await tx.inventoryBalance.update({ where: { id: balance.id }, data: { onHand: next, movingAverageCost: average } });
    await tx.stockMovement.create({ data: { productId: product.id, warehouseId: warehouse.id, actorId: input.actorId, type: "RECEIPT", quantityDelta: input.quantity, unitCost: cost, valueDelta: money(cost.mul(input.quantity)), sourceType: input.sourceType || "GOODS_RECEIPT", sourceId: input.sourceId, idempotencyKey: input.idempotencyKey } });
    await tx.auditLog.create({ data: { actorId: input.actorId, action: "inventory.received", entityType: "Product", entityId: String(product.id), detail: { sourceId: input.sourceId, quantity: input.quantity } } });
    return { onHand: next, movingAverageCost: average.toString(), replayed: false };
}
export async function receiveStock(input: ReceiptStockInput) {
  return transaction((tx) => receiveStockInTransaction(tx, input));
}

export interface WebsiteAllocationInput { productId: number; allocatedQuantity: number; publicationEnabled?: boolean; idempotencyKey: string; actorId: number }
export async function setWebsiteAllocation(input: WebsiteAllocationInput) {
  if (!validId(input.productId) || !validQty(input.allocatedQuantity, true) || !keyOk(input.idempotencyKey) ||
    (input.publicationEnabled !== undefined && typeof input.publicationEnabled !== "boolean")) throw err("Invalid website allocation request");
  const reason = JSON.stringify({ allocatedQuantity: input.allocatedQuantity, publicationEnabled: input.publicationEnabled ?? null });
  return transaction(async (tx) => {
    const product = await lockProduct(tx, input.productId);
    if (!product.inventoryTrackingEnabled) throw err("Activate inventory tracking before allocating website stock", 409);
    const warehouse = await mainWarehouse(tx);
    const previous = await tx.onlineAllocationEvent.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (previous && (previous.productId !== product.id || previous.warehouseId !== warehouse.id || previous.reason !== reason)) throw err("Idempotency key was used for another allocation", 409);
    const balance = await lockBalance(tx, warehouse.id, product.id);
    if (previous) return { productId: product.id, publicationEnabled: product.publicationEnabled, availabilityStatus: product.availabilityStatus, ...display(balance), replayed: true };
    if (input.allocatedQuantity < balance.onlineReserved) throw err("Allocation cannot be below existing online reservations", 409);
    if (input.allocatedQuantity + balance.offlineReserved > balance.onHand) throw err("Allocation exceeds available physical stock", 409);
    const updated = await tx.inventoryBalance.update({ where: { id: balance.id }, data: { onlineAllocated: input.allocatedQuantity } });
    const published = input.publicationEnabled === undefined ? product : await tx.product.update({ where: { id: product.id }, data: { publicationEnabled: input.publicationEnabled, ...(input.publicationEnabled ? { availabilityStatus: "AVAILABLE" } : {}) } });
    await tx.onlineAllocationEvent.create({ data: { warehouseId: warehouse.id, productId: product.id, actorId: input.actorId, quantityDelta: input.allocatedQuantity - balance.onlineAllocated, reason, idempotencyKey: input.idempotencyKey } });
    await tx.auditLog.create({ data: { actorId: input.actorId, action: "website_stock.updated", entityType: "Product", entityId: String(product.id), detail: { previousAllocated: balance.onlineAllocated, allocatedQuantity: input.allocatedQuantity, previousPublicationEnabled: product.publicationEnabled, publicationEnabled: published.publicationEnabled } } });
    return { productId: product.id, publicationEnabled: published.publicationEnabled, availabilityStatus: published.availabilityStatus, ...display(updated), replayed: false };
  });
}

// Caller owns the serializable document transaction and locks product IDs in ascending order.
export async function reserveSalesLineInTransaction(tx: Tx, input: { warehouseId: number; productId: number; salesOrderItemId: number; quantity: number; channel: SalesChannel }) {
  if (!validId(input.warehouseId) || !validId(input.productId) || !validId(input.salesOrderItemId) || !validQty(input.quantity)) throw err("Invalid sales reservation");
  const balance = await lockBalance(tx, input.warehouseId, input.productId);
  const available = input.channel === "ONLINE" ? onlineAvailable(balance) : offlineAvailable(balance);
  if (input.quantity > available) throw err(`Insufficient ${input.channel.toLowerCase()} stock for product ${input.productId}`, 409);
  const sourceType = "SALES_ORDER_ITEM", sourceId = String(input.salesOrderItemId);
  if (await tx.inventoryReservation.findUnique({ where: { sourceType_sourceId_productId: { sourceType, sourceId, productId: input.productId } } })) throw err("Sales order line is already reserved", 409);
  const reservation = await tx.inventoryReservation.create({ data: { warehouseId: input.warehouseId, productId: input.productId, sourceType, sourceId, channel: input.channel, quantity: input.quantity } });
  await tx.inventoryBalance.update({ where: { id: balance.id }, data: input.channel === "ONLINE" ? { onlineReserved: { increment: input.quantity } } : { offlineReserved: { increment: input.quantity } } });
  return reservation;
}

export async function releaseSalesLineInTransaction(tx: Tx, reservation: InventoryReservation) {
  if (reservation.releasedAt) return false;
  const balance = await lockBalance(tx, reservation.warehouseId, reservation.productId);
  const reserved = reservation.channel === "ONLINE" ? balance.onlineReserved : balance.offlineReserved;
  if (reserved < reservation.quantity) throw err("Reserved balance is inconsistent", 409);
  await tx.inventoryBalance.update({ where: { id: balance.id }, data: reservation.channel === "ONLINE" ? { onlineReserved: { decrement: reservation.quantity } } : { offlineReserved: { decrement: reservation.quantity } } });
  await tx.inventoryReservation.update({ where: { id: reservation.id }, data: { releasedAt: new Date() } });
  return true;
}

// The caller locks the order and all products in ascending order before posting.
// Existing MovementType.SALE represents the physical SALE_ISSUE event.
export async function issueReservedSalesLineInTransaction(tx: Tx, input: { reservation: InventoryReservation; salesOrderItemId: number; actorId: number; channel: SalesChannel; warehouseId: number }) {
  const { reservation, salesOrderItemId, actorId, channel, warehouseId } = input;
  if (!validId(salesOrderItemId) || !validId(actorId) || reservation.sourceType !== "SALES_ORDER_ITEM" || reservation.sourceId !== String(salesOrderItemId) || reservation.warehouseId !== warehouseId || reservation.channel !== channel || reservation.releasedAt || reservation.consumedAt) throw err("Invalid or consumed sales reservation", 409);
  const balance = await lockBalance(tx, warehouseId, reservation.productId);
  const qty = reservation.quantity;
  if (!validQty(qty) || balance.onHand < qty) throw err("Insufficient physical stock for fulfillment", 409);
  const reserved = channel === "ONLINE" ? balance.onlineReserved : balance.offlineReserved;
  if (reserved < qty || (channel === "ONLINE" && balance.onlineAllocated < qty)) throw err("Reserved inventory balance is inconsistent", 409);
  const nextOnHand = balance.onHand - qty;
  const nextAllocated = balance.onlineAllocated - (channel === "ONLINE" ? qty : 0);
  const nextOnlineReserved = balance.onlineReserved - (channel === "ONLINE" ? qty : 0);
  const nextOfflineReserved = balance.offlineReserved - (channel === "OFFLINE" ? qty : 0);
  if (nextOnHand < nextAllocated + nextOfflineReserved || nextOnlineReserved > nextAllocated) throw err("Fulfillment violates inventory allocation", 409);
  const unitCost = balance.movingAverageCost;
  const totalCost = money(unitCost.mul(qty));
  await tx.inventoryBalance.update({ where: { id: balance.id }, data: { onHand: nextOnHand, onlineAllocated: nextAllocated, onlineReserved: nextOnlineReserved, offlineReserved: nextOfflineReserved } });
  await tx.inventoryReservation.update({ where: { id: reservation.id }, data: { consumedAt: new Date() } });
  await tx.stockMovement.create({ data: { warehouseId, productId: reservation.productId, actorId, type: "SALE", quantityDelta: -qty, unitCost, valueDelta: totalCost.neg(), sourceType: "SALES_ORDER_ITEM", sourceId: String(salesOrderItemId), idempotencyKey: `sale:${salesOrderItemId}:issue` } });
  return { unitCost, totalCost };
}

export async function receiveCustomerReturnLineInTransaction(tx: Tx, input: { productId: number; warehouseId: number; quantity: number; unitCost: Prisma.Decimal; salesReturnItemId: number; actorId: number }) {
  if (!validId(input.productId) || !validId(input.warehouseId) || !validId(input.salesReturnItemId) || !validId(input.actorId) || !validQty(input.quantity) || input.unitCost.lt(0)) throw err("Invalid customer return stock receipt");
  const balance = await lockBalance(tx, input.warehouseId, input.productId);
  const next = balance.onHand + input.quantity;
  if (next > 2147483647) throw err("Quantity overflow", 409);
  const average = money(balance.movingAverageCost.mul(balance.onHand).add(input.unitCost.mul(input.quantity)).div(next));
  await tx.inventoryBalance.update({ where: { id: balance.id }, data: { onHand: next, movingAverageCost: average } });
  await tx.stockMovement.create({ data: { warehouseId: input.warehouseId, productId: input.productId, actorId: input.actorId, type: "RETURN", quantityDelta: input.quantity, unitCost: input.unitCost, valueDelta: money(input.unitCost.mul(input.quantity)), sourceType: "SALES_RETURN_ITEM", sourceId: String(input.salesReturnItemId), idempotencyKey: `return:${input.salesReturnItemId}:restock` } });
  return { onHand: next, movingAverageCost: average };
}

export async function issueSupplierReturnLineInTransaction(tx: Tx, input: { productId: number; warehouseId: number; quantity: number; supplierReturnItemId: number; actorId: number }) {
  if (!validId(input.productId) || !validId(input.warehouseId) || !validId(input.supplierReturnItemId) || !validId(input.actorId) || !validQty(input.quantity)) throw err("Invalid supplier return stock issue");
  const balance = await lockBalance(tx, input.warehouseId, input.productId);
  if (offlineAvailable(balance) < input.quantity) throw err("Insufficient unallocated and unreserved stock for supplier return", 409);
  const next = balance.onHand - input.quantity;
  const unitCost = balance.movingAverageCost;
  const carryingValue = money(unitCost.mul(input.quantity));
  await tx.inventoryBalance.update({ where: { id: balance.id }, data: { onHand: next } });
  await tx.stockMovement.create({ data: { warehouseId: input.warehouseId, productId: input.productId, actorId: input.actorId, type: "SUPPLIER_RETURN", quantityDelta: -input.quantity, unitCost, valueDelta: carryingValue.neg(), sourceType: "SUPPLIER_RETURN_ITEM", sourceId: String(input.supplierReturnItemId), idempotencyKey: `supplier-return:${input.supplierReturnItemId}:issue` } });
  return { unitCost, carryingValue };
}

// Call from a future sales posting transaction. The caller must keep the same
// transaction open through reservation/issue posting to preserve this snapshot.
export async function captureIssueCost(tx: Tx, input: { productId: number; warehouseId: number; quantity: number; channel: "ONLINE" | "OFFLINE" }) {
  if (!validId(input.productId) || !validId(input.warehouseId) || !validQty(input.quantity)) throw err("Invalid issue request");
  await lockProduct(tx, input.productId);
  const balance = await lockBalance(tx, input.warehouseId, input.productId);
  const available = input.channel === "ONLINE" ? onlineAvailable(balance) : offlineAvailable(balance);
  if (input.quantity > available) throw err("Insufficient available stock", 409);
  return { unitCost: balance.movingAverageCost, totalCost: money(balance.movingAverageCost.mul(input.quantity)) };
}

export async function getInventory(productId: number) {
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true, name: true, sku: true, inventoryTrackingEnabled: true, reorderPoint: true, publicationEnabled: true, balances: { include: { warehouse: { select: { code: true } } } } } });
  if (!product) throw err("Product not found", 404);
  return { id: product.id, name: product.name, sku: product.sku, inventoryTrackingEnabled: product.inventoryTrackingEnabled, publicationEnabled: product.publicationEnabled, reorderPoint: product.reorderPoint, balances: product.balances.map((b) => ({ warehouse: b.warehouse.code, ...display(b), movingAverageCost: b.movingAverageCost.toString() })) };
}

export async function reconcile() {
  const balances = await prisma.inventoryBalance.findMany({ include: { product: { select: { sku: true } } } });
  const allMovements = await prisma.stockMovement.findMany();
  const issues: Array<Record<string, unknown>> = [];
  const tracked = await prisma.product.findMany({ where: { inventoryTrackingEnabled: true }, select: { id: true, sku: true } });
  for (const product of tracked) {
    if (!product.sku) issues.push({ productId: product.id, code: "MISSING_SKU" });
    if (!balances.some((b) => b.productId === product.id)) issues.push({ productId: product.id, code: "MISSING_BALANCE" });
  }
  for (const b of balances) {
    const movements = allMovements.filter((m) => m.productId === b.productId && m.warehouseId === b.warehouseId);
    const quantity = movements.reduce((sum, m) => sum + m.quantityDelta, 0);
    const value = movements.reduce((sum, m) => sum.add(m.valueDelta), new D(0));
    if (quantity !== b.onHand) issues.push({ productId: b.productId, code: "QUANTITY_MISMATCH", expected: quantity, actual: b.onHand });
    if (b.onHand < 0 || b.onlineAllocated < 0 || b.onlineReserved < 0 || b.offlineReserved < 0 || onlineAvailable(b) < 0 || offlineAvailable(b) < 0) issues.push({ productId: b.productId, code: "INVALID_ALLOCATION" });
    if (value.sub(b.movingAverageCost.mul(b.onHand)).abs().greaterThan("0.01")) issues.push({ productId: b.productId, code: "VALUATION_MISMATCH" });
    const openings = movements.filter((m) => m.type === "OPENING");
    if (openings.length === 0) issues.push({ productId: b.productId, code: "MISSING_OPENING" });
    if (openings.length > 1) issues.push({ productId: b.productId, code: "DUPLICATE_OPENING" });
    for (const movement of movements.filter((m) => m.sourceType === "INVENTORY_ADJUSTMENT")) {
      const id = /^\d+$/.test(movement.sourceId) ? BigInt(movement.sourceId) : null;
      if (!id || !await prisma.inventoryAdjustment.findUnique({ where: { id } })) issues.push({ productId: b.productId, movementId: String(movement.id), code: "MISSING_SOURCE" });
    }
  }
  for (const movement of allMovements) {
    if (!balances.some((b) => b.productId === movement.productId && b.warehouseId === movement.warehouseId)) issues.push({ productId: movement.productId, movementId: String(movement.id), code: "MOVEMENT_WITHOUT_BALANCE" });
  }
  const duplicateKeys = await prisma.$queryRaw<Array<{ idempotencyKey: string; count: bigint }>>`SELECT idempotencyKey, COUNT(*) AS count FROM StockMovement GROUP BY idempotencyKey HAVING COUNT(*) > 1`;
  for (const item of duplicateKeys) issues.push({ code: "DUPLICATE_MOVEMENT", key: item.idempotencyKey });
  return { checked: balances.length, issues };
}
