import { Prisma, QuotationStatus, SalesChannel } from "@prisma/client";
import { prisma } from "../prismaClient";
import { lockProduct, mainWarehouse, reserveSalesLineInTransaction, releaseSalesLineInTransaction, runInventoryTransaction } from "./inventoryService";
import { nextDocumentNumber } from "./purchasingService";
import { billingOverview } from "./billingService";

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal;
function fail(message: string, status = 400): never { throw Object.assign(new Error(message), { status }); }
const id = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fail("Invalid identifier");
const required = (value: unknown, max = 191) => typeof value === "string" && value.trim().length > 0 && value.trim().length <= max ? value.trim() : fail("Required text is missing or too long");
const optional = (value: unknown, max = 191) => value == null || value === "" ? null : typeof value === "string" && value.trim().length <= max ? value.trim() : fail("Invalid text");
const date = (value: unknown) => { if (value == null || value === "") return null; const parsed = new Date(String(value)); return Number.isNaN(parsed.getTime()) ? fail("Invalid date") : parsed; };
const quantity = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2147483647 ? value : fail("Quantity must be a positive integer");
const price = (value: unknown) => { const raw = String(value); if (!/^\d+(\.\d{1,4})?$/.test(raw)) fail("Invalid selling price"); const amount = new D(raw); if (amount.lte(0) || amount.greaterThan("99999999999999.9999")) fail("Invalid selling price"); return amount; };
const money = (value: Prisma.Decimal) => value.toDecimalPlaces(4, D.ROUND_HALF_UP);
const pageOf = (query: any) => { const page = Number(query.page || 1), pageSize = Number(query.pageSize || 25); if (!Number.isInteger(page) || page < 1 || page > 10000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fail("Invalid pagination"); return { page, pageSize, skip: (page - 1) * pageSize }; };
const only = (value: unknown, fields: string[]) => { if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((field) => !fields.includes(field))) fail("Unsupported or invalid field"); };
const audit = (tx: Tx, actorId: number, action: string, entityType: string, entityId: number, detail: object = {}) => tx.auditLog.create({ data: { actorId, action, entityType, entityId: String(entityId), detail } });
const customerSnapshot = (customer: any) => ({ name: customer.name, code: customer.code, kind: customer.kind, email: customer.email, phone: customer.phone, billingAddress: customer.billingAddress, deliveryAddress: customer.deliveryAddress });

function customerFields(body: any, create: boolean) {
  only(body, create ? ["name", "code", "kind", "email", "phone", "billingAddress", "deliveryAddress", "vehicleNotes", "notes"] : ["name", "kind", "email", "phone", "billingAddress", "deliveryAddress", "vehicleNotes", "notes", "isActive"]);
  if (!create && !Object.keys(body).length) fail("No customer changes supplied");
  const data: any = {};
  if (create || body.name !== undefined) data.name = required(body.name);
  if (create || body.kind !== undefined) { const kind = body.kind || "INDIVIDUAL"; if (!["INDIVIDUAL", "BUSINESS"].includes(kind)) fail("Invalid customer type"); data.kind = kind; }
  if (create && body.code !== undefined && body.code !== "") { const code = required(body.code, 40).toUpperCase(); if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)) fail("Invalid customer code"); data.code = code; }
  for (const field of ["email", "phone", "billingAddress", "deliveryAddress", "vehicleNotes", "notes"]) if (create || body[field] !== undefined) data[field] = optional(body[field], ["notes", "vehicleNotes"].includes(field) ? 5000 : 191);
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) fail("Invalid customer email");
  if (data.phone && !/^[+\d\s().-]{5,50}$/.test(data.phone)) fail("Invalid customer phone");
  if (!create && body.isActive !== undefined) { if (typeof body.isActive !== "boolean") fail("Invalid customer status"); data.isActive = body.isActive; }
  return data;
}
async function duplicateCustomer(tx: Tx, data: any, excludeId?: number) {
  if (!data.name || (!data.email && !data.phone)) return;
  const found = await tx.customer.findFirst({ where: { name: data.name, ...(excludeId ? { id: { not: excludeId } } : {}), OR: [...(data.email ? [{ email: data.email }] : []), ...(data.phone ? [{ phone: data.phone }] : [])] } });
  if (found) fail("Customer with matching name and contact already exists", 409);
}
export async function createCustomer(body: any, actorId: number) {
  const data = customerFields(body, true);
  return runInventoryTransaction(async (tx) => {
    await duplicateCustomer(tx, data);
    if (!data.code) data.code = await nextDocumentNumber(tx, `CUS-${new Date().getUTCFullYear()}`);
    const customer = await tx.customer.create({ data });
    await audit(tx, actorId, "customer.created", "Customer", customer.id, { code: customer.code });
    return customer;
  });
}
export async function updateCustomer(customerId: number, body: any, actorId: number) {
  const data = customerFields(body, false);
  return runInventoryTransaction(async (tx) => {
    const existing = await tx.customer.findUnique({ where: { id: customerId } }); if (!existing) fail("Customer not found", 404);
    await duplicateCustomer(tx, { name: data.name ?? existing.name, email: data.email === undefined ? existing.email : data.email, phone: data.phone === undefined ? existing.phone : data.phone }, customerId);
    const customer = await tx.customer.update({ where: { id: customerId }, data });
    await audit(tx, actorId, "customer.updated", "Customer", customerId, { fields: Object.keys(data) });
    return customer;
  });
}
export async function listCustomers(query: any) {
  const p = pageOf(query), search = optional(query.search, 100), active = query.active;
  if (active && !["true", "false"].includes(String(active))) fail("Invalid status filter");
  const where: Prisma.CustomerWhereInput = { ...(active ? { isActive: active === "true" } : {}), ...(search ? { OR: [{ name: { contains: search } }, { code: { contains: search } }, { email: { contains: search } }, { phone: { contains: search } }] } : {}) };
  const [items, total] = await Promise.all([prisma.customer.findMany({ where, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.customer.count({ where })]);
  return { items, total, page: p.page, pageSize: p.pageSize };
}
export async function getCustomer(customerId: number) {
  const customer = await prisma.customer.findUnique({ where: { id: customerId }, include: { quotations: { select: { id: true, number: true, status: true, createdAt: true }, orderBy: { id: "desc" }, take: 30 }, salesOrders: { select: { id: true, number: true, status: true, channel: true, createdAt: true }, orderBy: { id: "desc" }, take: 30 } } });
  return customer || fail("Customer not found", 404);
}

type DraftLine = { productId: number; quantity: number; unitPrice: Prisma.Decimal | null };
function parseLines(raw: unknown): DraftLine[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100) fail("Document requires 1 to 100 product lines");
  const lines = raw.map((line: any) => { only(line, ["productId", "quantity", "unitPrice"]); return { productId: id(line.productId), quantity: quantity(line.quantity), unitPrice: line.unitPrice == null || line.unitPrice === "" ? null : price(line.unitPrice) }; });
  if (new Set(lines.map((line) => line.productId)).size !== lines.length) fail("Duplicate product lines are not allowed");
  return lines;
}
async function pricedLines(tx: Tx, lines: DraftLine[], canOverride: boolean, previous: Map<number, Prisma.Decimal> = new Map()) {
  const products = await tx.product.findMany({ where: { id: { in: lines.map((line) => line.productId) } }, select: { id: true, name: true, sku: true, price: true } });
  if (products.length !== lines.length) fail("Product not found", 404);
  const byId = new Map(products.map((product) => [product.id, product]));
  return lines.map((line) => {
    const product = byId.get(line.productId)!; const unitPrice = line.unitPrice || product.price;
    if (!canOverride && !unitPrice.equals(product.price) && !previous.get(product.id)?.equals(unitPrice)) fail("Only SUPER_ADMIN may override the current selling price", 403);
    return { productId: product.id, quantity: line.quantity, unitPrice, productNameSnapshot: product.name, skuSnapshot: product.sku };
  });
}
const quoteInclude = { customer: true, createdBy: { select: { id: true, firstName: true, lastName: true } }, items: { include: { product: { select: { name: true, sku: true } } }, orderBy: { id: "asc" as const } }, salesOrders: { select: { id: true, number: true, status: true } } };
function quoteMap(quote: any) {
  const items = quote.items.map((line: any) => ({ id: line.id, productId: line.productId, productName: line.productNameSnapshot || line.product.name, sku: line.skuSnapshot || line.product.sku, quantity: line.quantity, unitPrice: line.unitPrice.toString(), lineTotal: money(line.unitPrice.mul(line.quantity)).toString() }));
  return { id: quote.id, number: quote.number, customerId: quote.customerId, customer: quote.customer, customerSnapshot: quote.customerSnapshot, status: quote.status, expired: !!quote.expiresAt && quote.expiresAt < new Date() && quote.status === "ISSUED", issueDate: quote.issueDate, expiresAt: quote.expiresAt, issuedAt: quote.issuedAt, notes: quote.notes, terms: quote.terms, createdAt: quote.createdAt, updatedAt: quote.updatedAt, createdBy: quote.createdBy, items, salesOrders: quote.salesOrders, total: items.reduce((sum: Prisma.Decimal, line: any) => sum.add(line.lineTotal), new D(0)).toString() };
}
async function quoteDetail(tx: Tx | typeof prisma, quotationId: number): Promise<any> { const quote = await tx.quotation.findUnique({ where: { id: quotationId }, include: quoteInclude }); return quote ? quoteMap(quote) : fail("Quotation not found", 404); }
export async function getQuotation(quotationId: number) { return quoteDetail(prisma, quotationId); }
export async function listQuotations(query: any) {
  const p = pageOf(query), search = optional(query.search, 100), customerId = query.customerId ? id(query.customerId) : undefined;
  const status = query.status ? String(query.status) as QuotationStatus : undefined; if (status && !Object.values(QuotationStatus).includes(status)) fail("Invalid quotation status");
  const where: Prisma.QuotationWhereInput = { ...(status ? { status } : {}), ...(customerId ? { customerId } : {}), ...(search ? { OR: [{ number: { contains: search } }, { customer: { name: { contains: search } } }] } : {}) };
  const [rows, total] = await Promise.all([prisma.quotation.findMany({ where, include: quoteInclude, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.quotation.count({ where })]);
  return { items: rows.map(quoteMap), total, page: p.page, pageSize: p.pageSize };
}
export async function createQuotation(body: any, actorId: number, canOverride: boolean) {
  only(body, ["customerId", "expiresAt", "notes", "terms", "items"]);
  const customerId = id(body.customerId), lines = parseLines(body.items), expiresAt = date(body.expiresAt);
  return runInventoryTransaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: customerId } }); if (!customer?.isActive) fail("Customer is inactive or missing", 409);
    const priced = await pricedLines(tx, lines, canOverride);
    const number = await nextDocumentNumber(tx, `QT-${new Date().getUTCFullYear()}`);
    const quote = await tx.quotation.create({ data: { number, customerId, expiresAt, notes: optional(body.notes, 5000), terms: optional(body.terms, 5000), createdById: actorId, items: { create: priced } } });
    await audit(tx, actorId, "quotation.created", "Quotation", quote.id, { number });
    return quoteDetail(tx, quote.id);
  });
}
export async function updateQuotation(quotationId: number, body: any, actorId: number, canOverride: boolean) {
  only(body, ["customerId", "expiresAt", "notes", "terms", "items"]); if (!Object.keys(body).length) fail("No quotation changes supplied");
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Quotation WHERE id = ${quotationId} FOR UPDATE`;
    const existing = await tx.quotation.findUnique({ where: { id: quotationId }, include: { items: true } }); if (!existing) fail("Quotation not found", 404);
    if (existing.status !== "DRAFT") fail("Only draft quotations can be edited", 409);
    const customerId = body.customerId === undefined ? existing.customerId : id(body.customerId);
    if (!customerId) fail("Customer is required");
    const customer = await tx.customer.findUnique({ where: { id: customerId } }); if (!customer?.isActive) fail("Customer is inactive or missing", 409);
    const lines = body.items === undefined ? null : parseLines(body.items);
    const priced = lines ? await pricedLines(tx, lines, canOverride, new Map(existing.items.map((line) => [line.productId, line.unitPrice]))) : null;
    if (priced) await tx.quotationItem.deleteMany({ where: { quotationId } });
    await tx.quotation.update({ where: { id: quotationId }, data: { customerId, ...(body.expiresAt !== undefined ? { expiresAt: date(body.expiresAt) } : {}), ...(body.notes !== undefined ? { notes: optional(body.notes, 5000) } : {}), ...(body.terms !== undefined ? { terms: optional(body.terms, 5000) } : {}), ...(priced ? { items: { create: priced } } : {}) } });
    await audit(tx, actorId, "quotation.updated", "Quotation", quotationId);
    return quoteDetail(tx, quotationId);
  });
}
export async function transitionQuotation(quotationId: number, action: "issue" | "accept" | "reject" | "cancel", actorId: number) {
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Quotation WHERE id = ${quotationId} FOR UPDATE`;
    const quote = await tx.quotation.findUnique({ where: { id: quotationId }, include: { items: true, customer: true } }); if (!quote) fail("Quotation not found", 404);
    if (action === "issue") {
      if (quote.status !== "DRAFT" || !quote.items.length) fail("Only a nonempty draft can be issued", 409);
      if (!quote.customer?.isActive || !quote.expiresAt || quote.expiresAt <= new Date()) fail("Active customer and future expiry are required", 409);
      await tx.quotation.update({ where: { id: quotationId }, data: { status: "ISSUED", issueDate: new Date(), issuedAt: new Date(), customerSnapshot: customerSnapshot(quote.customer) } });
    } else if (action === "accept") {
      if (quote.status !== "ISSUED" || !quote.expiresAt || quote.expiresAt <= new Date()) fail("Only an unexpired issued quotation can be accepted", 409);
      await tx.quotation.update({ where: { id: quotationId }, data: { status: "ACCEPTED" } });
    } else if (action === "reject") {
      if (quote.status !== "ISSUED") fail("Only an issued quotation can be rejected", 409);
      await tx.quotation.update({ where: { id: quotationId }, data: { status: "REJECTED" } });
    } else {
      if (!["DRAFT", "ISSUED", "ACCEPTED"].includes(quote.status)) fail("Quotation cannot be cancelled", 409);
      await tx.quotation.update({ where: { id: quotationId }, data: { status: "CANCELLED" } });
    }
    await audit(tx, actorId, `quotation.${action}`, "Quotation", quotationId, { number: quote.number });
    return quoteDetail(tx, quotationId);
  });
}

const orderInclude = { customer: true, quotation: { select: { id: true, number: true, status: true } }, invoices: { select: { id: true, number: true, paymentStatus: true } }, createdBy: { select: { id: true, firstName: true, lastName: true } }, confirmedBy: { select: { id: true, firstName: true, lastName: true } }, items: { include: { product: { select: { name: true, sku: true } } }, orderBy: { id: "asc" as const } } };
async function orderDetail(tx: Tx | typeof prisma, salesOrderId: number): Promise<any> {
  const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId }, include: orderInclude }); if (!order) fail("Sales order not found", 404);
  const reservations = await tx.inventoryReservation.findMany({ where: { sourceType: "SALES_ORDER_ITEM", sourceId: { in: order.items.map((line) => String(line.id)) } } });
  const byLine = new Map(reservations.map((reservation) => [reservation.sourceId, reservation]));
  const items = order.items.map((line) => { const reservation = byLine.get(String(line.id)); return { id: line.id, productId: line.productId, productName: line.productNameSnapshot || line.product.name, sku: line.skuSnapshot || line.product.sku, quantity: line.quantity, unitPrice: line.unitPrice.toString(), lineTotal: money(line.unitPrice.mul(line.quantity)).toString(), reservation: reservation ? { id: String(reservation.id), quantity: reservation.quantity, channel: reservation.channel, releasedAt: reservation.releasedAt, consumedAt: reservation.consumedAt } : null }; });
  return { id: order.id, number: order.number, customerId: order.customerId, customer: order.customer, customerSnapshot: order.customerSnapshot, quotation: order.quotation, quotationId: order.quotationId, legacyOrderId: order.legacyOrderId, channel: order.channel, status: order.status, orderDate: order.orderDate, notes: order.notes, createdAt: order.createdAt, updatedAt: order.updatedAt, createdBy: order.createdBy, confirmedBy: order.confirmedBy, confirmedAt: order.confirmedAt, fulfilledAt: order.fulfilledAt, invoices: order.invoices, items, total: items.reduce((sum, line) => sum.add(line.lineTotal), new D(0)).toString() };
}
export async function getSalesOrder(salesOrderId: number) { return orderDetail(prisma, salesOrderId); }
export async function listSalesOrders(query: any) {
  const p = pageOf(query), search = optional(query.search, 100), customerId = query.customerId ? id(query.customerId) : undefined;
  const status = query.status ? String(query.status) : undefined; if (status && !["DRAFT", "APPROVED", "POSTED", "CANCELLED"].includes(status)) fail("Invalid sales order status");
  const channel = query.channel ? String(query.channel) as SalesChannel : undefined; if (channel && !["ONLINE", "OFFLINE"].includes(channel)) fail("Invalid sales channel");
  const where: Prisma.SalesOrderWhereInput = { ...(status ? { status: status as any } : {}), ...(channel ? { channel } : {}), ...(customerId ? { customerId } : {}), ...(search ? { OR: [{ number: { contains: search } }, { customer: { name: { contains: search } } }] } : {}) };
  const [rows, total] = await Promise.all([prisma.salesOrder.findMany({ where, select: { id: true }, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.salesOrder.count({ where })]);
  return { items: await Promise.all(rows.map((row) => getSalesOrder(row.id))), total, page: p.page, pageSize: p.pageSize };
}
export async function createSalesOrder(body: any, actorId: number, canOverride: boolean) {
  only(body, ["customerId", "channel", "orderDate", "notes", "items", "legacyOrderId"]);
  const customerId = id(body.customerId), channel = body.channel as SalesChannel;
  if (!["ONLINE", "OFFLINE"].includes(channel)) fail("Invalid sales channel");
  const lines = parseLines(body.items), orderDate = date(body.orderDate) || new Date();
  const legacyOrderId = body.legacyOrderId == null ? null : id(body.legacyOrderId);
  return runInventoryTransaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: customerId } }); if (!customer?.isActive) fail("Customer is inactive or missing", 409);
    if (legacyOrderId && !await tx.order.findUnique({ where: { id: legacyOrderId } })) fail("Legacy enquiry not found", 404);
    const priced = await pricedLines(tx, lines, canOverride);
    const number = await nextDocumentNumber(tx, `SO-${orderDate.getUTCFullYear()}`);
    const order = await tx.salesOrder.create({ data: { number, customerId, channel, orderDate, notes: optional(body.notes, 5000), legacyOrderId, createdById: actorId, customerSnapshot: customerSnapshot(customer), items: { create: priced } } });
    await audit(tx, actorId, "sales_order.created", "SalesOrder", order.id, { number, channel });
    return orderDetail(tx, order.id);
  });
}
export async function updateSalesOrder(salesOrderId: number, body: any, actorId: number, canOverride: boolean) {
  only(body, ["customerId", "channel", "orderDate", "notes", "items"]); if (!Object.keys(body).length) fail("No sales order changes supplied");
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM SalesOrder WHERE id = ${salesOrderId} FOR UPDATE`;
    const existing = await tx.salesOrder.findUnique({ where: { id: salesOrderId }, include: { items: true } }); if (!existing) fail("Sales order not found", 404);
    if (existing.status !== "DRAFT") fail("Only draft sales orders can be edited", 409);
    const customerId = body.customerId === undefined ? existing.customerId : id(body.customerId); if (!customerId) fail("Customer is required");
    const customer = await tx.customer.findUnique({ where: { id: customerId } }); if (!customer?.isActive) fail("Customer is inactive or missing", 409);
    const channel = body.channel === undefined ? existing.channel : body.channel as SalesChannel; if (!["ONLINE", "OFFLINE"].includes(channel)) fail("Invalid sales channel");
    const lines = body.items === undefined ? null : parseLines(body.items);
    const priced = lines ? await pricedLines(tx, lines, canOverride, new Map(existing.items.map((line) => [line.productId, line.unitPrice]))) : null;
    if (priced) await tx.salesOrderItem.deleteMany({ where: { salesOrderId } });
    await tx.salesOrder.update({ where: { id: salesOrderId }, data: { customerId, customerSnapshot: customerSnapshot(customer), channel, ...(body.orderDate !== undefined ? { orderDate: date(body.orderDate) || fail("Order date is required") } : {}), ...(body.notes !== undefined ? { notes: optional(body.notes, 5000) } : {}), ...(priced ? { items: { create: priced } } : {}) } });
    await audit(tx, actorId, "sales_order.updated", "SalesOrder", salesOrderId);
    return orderDetail(tx, salesOrderId);
  });
}
export async function convertQuotation(quotationId: number, body: any, actorId: number) {
  only(body || {}, ["channel", "notes"]);
  const channel = body?.channel as SalesChannel; if (!["ONLINE", "OFFLINE"].includes(channel)) fail("Invalid sales channel");
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Quotation WHERE id = ${quotationId} FOR UPDATE`;
    const quote = await tx.quotation.findUnique({ where: { id: quotationId }, include: { items: true, customer: true } }); if (!quote) fail("Quotation not found", 404);
    const prior = await tx.salesOrder.findUnique({ where: { quotationId } }); if (prior) return { ...(await orderDetail(tx, prior.id)), replayed: true };
    if (quote.status !== "ACCEPTED" || !quote.customer?.isActive || !quote.customerId) fail("Only an accepted quotation for an active customer can convert", 409);
    const orderDate = new Date(), number = await nextDocumentNumber(tx, `SO-${orderDate.getUTCFullYear()}`);
    const order = await tx.salesOrder.create({ data: { number, customerId: quote.customerId, quotationId, channel, orderDate, notes: optional(body?.notes, 5000) ?? quote.notes, createdById: actorId, customerSnapshot: quote.customerSnapshot || customerSnapshot(quote.customer), items: { create: quote.items.map((line) => ({ productId: line.productId, quantity: line.quantity, unitPrice: line.unitPrice, productNameSnapshot: line.productNameSnapshot, skuSnapshot: line.skuSnapshot })) } } });
    await tx.quotation.update({ where: { id: quotationId }, data: { status: "CONVERTED" } });
    await audit(tx, actorId, "quotation.converted", "Quotation", quotationId, { salesOrderId: order.id });
    await audit(tx, actorId, "sales_order.created_from_quotation", "SalesOrder", order.id, { quotationId });
    return { ...(await orderDetail(tx, order.id)), replayed: false };
  });
}
export async function confirmSalesOrder(salesOrderId: number, rawKey: unknown, actorId: number) {
  const confirmationKey = typeof rawKey === "string" && /^[A-Za-z0-9:_-]{8,100}$/.test(rawKey) ? rawKey : fail("Invalid confirmation idempotency key");
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM SalesOrder WHERE id = ${salesOrderId} FOR UPDATE`;
    const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId }, include: { items: true, customer: true } }); if (!order) fail("Sales order not found", 404);
    if (order.status === "APPROVED" && order.confirmationKey === confirmationKey) return { ...(await orderDetail(tx, salesOrderId)), replayed: true };
    if (order.status !== "DRAFT" || !order.items.length || !order.customer?.isActive) fail("Only a nonempty draft for an active customer can be confirmed", 409);
    const keyOwner = await tx.salesOrder.findUnique({ where: { confirmationKey } }); if (keyOwner) fail("Confirmation key belongs to another order", 409);
    const warehouse = await mainWarehouse(tx);
    const products = [];
    for (const productId of [...new Set(order.items.map((line) => line.productId))].sort((a, b) => a - b)) {
      const product = await lockProduct(tx, productId);
      if (!product.inventoryTrackingEnabled) fail(`Activate inventory tracking for ${product.name} before confirmation`, 409);
      if (order.channel === "ONLINE" && (!product.publicationEnabled || product.availabilityStatus !== "AVAILABLE")) fail(`Product ${product.name} is not sellable online`, 409);
      products.push(product);
    }
    for (const line of [...order.items].sort((a, b) => a.productId - b.productId)) await reserveSalesLineInTransaction(tx, { warehouseId: warehouse.id, productId: line.productId, salesOrderItemId: line.id, quantity: line.quantity, channel: order.channel });
    await tx.salesOrder.update({ where: { id: salesOrderId }, data: { status: "APPROVED", confirmedById: actorId, confirmedAt: new Date(), confirmationKey } });
    await audit(tx, actorId, "sales_order.confirmed", "SalesOrder", salesOrderId, { channel: order.channel, itemCount: order.items.length });
    return { ...(await orderDetail(tx, salesOrderId)), replayed: false };
  });
}
export async function cancelSalesOrder(salesOrderId: number, actorId: number) {
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM SalesOrder WHERE id = ${salesOrderId} FOR UPDATE`;
    const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId }, include: { items: true } }); if (!order) fail("Sales order not found", 404);
    if (order.status === "CANCELLED") return { ...(await orderDetail(tx, salesOrderId)), replayed: true };
    if (!["DRAFT", "APPROVED"].includes(order.status)) fail("Sales order cannot be cancelled", 409);
    if (order.status === "APPROVED") {
      const itemIds = order.items.map((line) => String(line.id));
      const reservations = await tx.inventoryReservation.findMany({ where: { sourceType: "SALES_ORDER_ITEM", sourceId: { in: itemIds }, releasedAt: null } });
      if (reservations.length !== order.items.length) fail("Sales reservation history is incomplete", 409);
      for (const productId of [...new Set(order.items.map((line) => line.productId))].sort((a, b) => a - b)) await lockProduct(tx, productId);
      for (const reservation of reservations.sort((a, b) => a.productId - b.productId)) await releaseSalesLineInTransaction(tx, reservation);
    }
    await tx.salesOrder.update({ where: { id: salesOrderId }, data: { status: "CANCELLED" } });
    await audit(tx, actorId, "sales_order.cancelled", "SalesOrder", salesOrderId, { released: order.status === "APPROVED" });
    return { ...(await orderDetail(tx, salesOrderId)), replayed: false };
  });
}
export async function salesOverview() {
  const [quotes, orders, activeReservations, recentOrders, billing] = await Promise.all([prisma.quotation.groupBy({ by: ["status"], _count: { _all: true } }), prisma.salesOrder.groupBy({ by: ["status"], _count: { _all: true } }), prisma.inventoryReservation.aggregate({ where: { sourceType: "SALES_ORDER_ITEM", releasedAt: null, consumedAt: null }, _sum: { quantity: true } }), prisma.salesOrder.findMany({ select: { id: true, number: true, status: true, channel: true, createdAt: true, customer: { select: { name: true } } }, orderBy: { id: "desc" }, take: 5 }), billingOverview()]);
  return { quotations: Object.fromEntries(quotes.map((row) => [row.status, row._count._all])), salesOrders: Object.fromEntries(orders.map((row) => [row.status, row._count._all])), reservedQuantity: activeReservations._sum.quantity || 0, recentOrders, ...billing };
}
export { id as salesId };
