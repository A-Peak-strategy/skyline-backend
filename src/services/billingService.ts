import { Prisma } from "@prisma/client";
import { prisma } from "../prismaClient";
import { issueReservedSalesLineInTransaction, lockProduct, mainWarehouse, runInventoryTransaction } from "./inventoryService";
import { nextDocumentNumber } from "./purchasingService";
import { invoiceFinancials } from "./returnsService";

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal;
function fail(message: string, status = 400): never { throw Object.assign(new Error(message), { status }); }
export const billingId = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fail("Invalid identifier");
const key = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9:_-]{8,100}$/.test(value) ? value : fail("Invalid idempotency key");
const optional = (value: unknown, max = 191) => value == null || value === "" ? null : typeof value === "string" && value.trim().length <= max ? value.trim() : fail("Invalid text");
const amount = (value: unknown) => { const raw = String(value); if (!/^\d+(\.\d{1,2})?$/.test(raw)) fail("Payment amount must use LKR with at most two decimals"); const result = new D(raw); if (result.lte(0) || result.greaterThan("9999999999999999.99")) fail("Invalid payment amount"); return result; };
const money = (value: Prisma.Decimal) => value.toDecimalPlaces(2, D.ROUND_HALF_UP);
const audit = (tx: Tx, actorId: number, action: string, entityType: string, entityId: number, detail: object = {}) => tx.auditLog.create({ data: { actorId, action, entityType, entityId: String(entityId), detail } });
const pageOf = (query: any) => { const page = Number(query.page || 1), pageSize = Number(query.pageSize || 25); if (!Number.isInteger(page) || page < 1 || page > 10000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fail("Invalid pagination"); return { page, pageSize, skip: (page - 1) * pageSize }; };
const invoiceInclude = { salesOrder: { select: { id: true, number: true, channel: true, fulfilledAt: true, notes: true } }, customer: { select: { id: true, name: true, code: true } }, issuedBy: { select: { id: true, firstName: true, lastName: true } }, items: { include: { product: { select: { name: true, sku: true } } }, orderBy: { id: "asc" as const } }, payments: { include: { receivedBy: { select: { id: true, firstName: true, lastName: true } } }, orderBy: { id: "asc" as const } }, creditNotes: { where: { status: "POSTED" as const }, select: { id: true, number: true, amount: true } }, refunds: { select: { id: true, number: true, amount: true } } };
const paymentMap = (payment: any) => ({ id: payment.id, number: payment.number, invoiceId: payment.invoiceId, amount: payment.amount.toString(), method: payment.method, reference: payment.reference, notes: payment.notes, paidAt: payment.paidAt, createdAt: payment.createdAt, balanceAfter: payment.balanceAfter.toString(), receivedBy: payment.receivedBy });
function invoiceMap(invoice: any) {
  const credits = invoice.creditNotes.reduce((sum: Prisma.Decimal, x: any) => sum.add(x.amount), new D(0));
  const refunded = invoice.refunds.reduce((sum: Prisma.Decimal, x: any) => sum.add(x.amount), new D(0));
  const netTotal = D.max(new D(0), invoice.total.sub(credits));
  const netPayments = D.max(new D(0), invoice.paidAmount.sub(refunded));
  return { id: invoice.id, number: invoice.number, salesOrderId: invoice.salesOrderId, salesOrder: invoice.salesOrder, customerId: invoice.customerId, customer: invoice.customer, customerSnapshot: invoice.customerSnapshot, issuedBy: invoice.issuedBy, status: invoice.status, paymentStatus: invoice.paymentStatus, currency: invoice.currency, postedAt: invoice.postedAt, createdAt: invoice.createdAt, updatedAt: invoice.updatedAt, total: invoice.total.toString(), creditAmount: credits.toString(), netInvoiceTotal: netTotal.toString(), paidAmount: invoice.paidAmount.toString(), refundAmount: refunded.toString(), netPayments: netPayments.toString(), outstanding: D.max(new D(0), netTotal.sub(netPayments)).toString(), refundableExcess: D.max(new D(0), netPayments.sub(netTotal)).toString(), creditNotes: invoice.creditNotes.map((x: any) => ({ ...x, amount: x.amount.toString() })), refunds: invoice.refunds.map((x: any) => ({ ...x, amount: x.amount.toString() })), items: invoice.items.map((line: any) => ({ id: line.id, productId: line.productId, productName: line.productNameSnapshot || line.product.name, sku: line.skuSnapshot || line.product.sku, quantity: line.quantity, unitPrice: line.unitPrice.toString(), lineTotal: line.lineTotal.toString() })), payments: invoice.payments.map(paymentMap) };
}
async function detail(tx: Tx | typeof prisma, invoiceId: number): Promise<any> { const invoice = await tx.salesInvoice.findUnique({ where: { id: invoiceId }, include: invoiceInclude }); return invoice ? invoiceMap(invoice) : fail("Invoice not found", 404); }
export const getInvoice = (invoiceId: number) => detail(prisma, invoiceId);

export async function fulfillSalesOrder(salesOrderId: number, rawKey: unknown, actorId: number) {
  const fulfillmentKey = key(rawKey);
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM SalesOrder WHERE id = ${salesOrderId} FOR UPDATE`;
    const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId }, include: { items: true, customer: true } });
    if (!order) fail("Sales order not found", 404);
    const prior = await tx.salesInvoice.findUnique({ where: { salesOrderId } });
    if (prior) { if (prior.fulfillmentKey !== fulfillmentKey) fail("Sales order was already fulfilled using another key", 409); return { ...(await detail(tx, prior.id)), replayed: true }; }
    if (order.status !== "APPROVED" || !order.items.length || !order.customerId) fail("Only a confirmed, reserved order can be fulfilled", 409);
    const other = await tx.salesInvoice.findUnique({ where: { fulfillmentKey } }); if (other) fail("Fulfillment key belongs to another order", 409);
    const warehouse = await mainWarehouse(tx);
    const lines = [...order.items].sort((a, b) => a.productId - b.productId);
    for (const line of lines) { const product = await lockProduct(tx, line.productId); if (!product.inventoryTrackingEnabled) fail(`Inventory tracking is disabled for ${product.name}`, 409); }
    const reservations = await tx.inventoryReservation.findMany({ where: { sourceType: "SALES_ORDER_ITEM", sourceId: { in: lines.map((line) => String(line.id)) } } });
    const byLine = new Map(reservations.map((reservation) => [reservation.sourceId, reservation]));
    for (const line of lines) { const reservation = byLine.get(String(line.id)); if (!reservation || reservation.productId !== line.productId || reservation.quantity !== line.quantity || reservation.warehouseId !== warehouse.id || reservation.channel !== order.channel || reservation.releasedAt || reservation.consumedAt) fail("Sales order reservations are incomplete or already consumed", 409); }
    const invoiceDate = new Date();
    const number = await nextDocumentNumber(tx, `INV-${invoiceDate.getUTCFullYear()}`);
    const total = lines.reduce((sum, line) => sum.add(money(line.unitPrice.mul(line.quantity))), new D(0));
    const invoice = await tx.salesInvoice.create({ data: { number, salesOrderId, customerId: order.customerId, status: "POSTED", postedAt: invoiceDate, fulfillmentKey, issuedById: actorId, customerSnapshot: order.customerSnapshot || { name: order.customer?.name, code: order.customer?.code, email: order.customer?.email, phone: order.customer?.phone, billingAddress: order.customer?.billingAddress }, currency: "LKR", total, paidAmount: new D(0), paymentStatus: "UNPAID" } });
    for (const line of lines) {
      const reservation = byLine.get(String(line.id))!;
      const cost = await issueReservedSalesLineInTransaction(tx, { reservation, salesOrderItemId: line.id, actorId, channel: order.channel, warehouseId: warehouse.id });
      await tx.salesInvoiceItem.create({ data: { invoiceId: invoice.id, salesOrderItemId: line.id, productId: line.productId, productNameSnapshot: line.productNameSnapshot, skuSnapshot: line.skuSnapshot, quantity: line.quantity, unitPrice: line.unitPrice, lineTotal: money(line.unitPrice.mul(line.quantity)), unitCost: cost.unitCost } });
    }
    await tx.salesOrder.update({ where: { id: salesOrderId }, data: { status: "POSTED", fulfilledAt: invoiceDate, fulfilledById: actorId } });
    await audit(tx, actorId, "sales_order.fulfilled", "SalesOrder", salesOrderId, { invoiceId: invoice.id, number: invoice.number, itemCount: lines.length });
    await audit(tx, actorId, "sales_invoice.issued", "SalesInvoice", invoice.id, { salesOrderId, total: total.toString() });
    return { ...(await detail(tx, invoice.id)), replayed: false };
  });
}

export async function listInvoices(query: any) {
  const p = pageOf(query), search = optional(query.search, 100), customerId = query.customerId ? billingId(query.customerId) : undefined;
  const paymentStatus = query.paymentStatus ? String(query.paymentStatus) : undefined;
  if (paymentStatus && !["UNPAID", "PARTIALLY_PAID", "PAID"].includes(paymentStatus)) fail("Invalid payment status");
  const from = query.from ? new Date(String(query.from)) : undefined, to = query.to ? new Date(String(query.to)) : undefined;
  if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) fail("Invalid date filter");
  if (to) to.setUTCHours(23, 59, 59, 999);
  const where: Prisma.SalesInvoiceWhereInput = { status: "POSTED", ...(customerId ? { customerId } : {}), ...(paymentStatus ? { paymentStatus: paymentStatus as any } : {}), ...(from || to ? { postedAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}), ...(search ? { OR: [{ number: { contains: search } }, { salesOrder: { number: { contains: search } } }, { customer: { name: { contains: search } } }] } : {}) };
  const [rows, total] = await Promise.all([prisma.salesInvoice.findMany({ where, include: invoiceInclude, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.salesInvoice.count({ where })]);
  return { items: rows.map(invoiceMap), total, page: p.page, pageSize: p.pageSize };
}

export async function getInvoiceCost(invoiceId: number) {
  const invoice = await prisma.salesInvoice.findUnique({ where: { id: invoiceId }, include: { items: true } }); if (!invoice || invoice.status !== "POSTED") fail("Invoice not found", 404);
  const cogs = invoice.items.reduce((sum, line) => sum.add(line.unitCost.mul(line.quantity)), new D(0));
  return { invoiceId, cogs: cogs.toString(), grossProfit: invoice.total.sub(cogs).toString(), items: invoice.items.map((line) => ({ invoiceItemId: line.id, productId: line.productId, quantity: line.quantity, unitCost: line.unitCost.toString(), totalCost: line.unitCost.mul(line.quantity).toString() })) };
}

export async function recordPayment(invoiceId: number, body: any, actorId: number) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((field) => !["amount", "method", "reference", "notes", "paidAt", "idempotencyKey"].includes(field))) fail("Invalid payment request");
  const paymentAmount = amount(body.amount), method = body.method, reference = optional(body.reference, 191), notes = optional(body.notes, 5000), idempotencyKey = key(body.idempotencyKey);
  if (!["CASH", "BANK_TRANSFER", "CARD", "OTHER"].includes(method)) fail("Invalid payment method");
  if ((method === "BANK_TRANSFER" || method === "CARD") && !reference) fail("Payment reference is required for bank or card records");
  const paidAt = body.paidAt == null || body.paidAt === "" ? new Date() : new Date(String(body.paidAt));
  if (Number.isNaN(paidAt.getTime()) || paidAt.getTime() > Date.now() + 60000) fail("Invalid payment date");
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM SalesInvoice WHERE id = ${invoiceId} FOR UPDATE`;
    const invoice = await tx.salesInvoice.findUnique({ where: { id: invoiceId } }); if (!invoice || invoice.status !== "POSTED") fail("Issued invoice not found", 404);
    const previous = await tx.customerPayment.findUnique({ where: { idempotencyKey }, include: { receivedBy: { select: { id: true, firstName: true, lastName: true } } } });
    if (previous) { if (previous.invoiceId !== invoiceId || !previous.amount.equals(paymentAmount) || previous.method !== method || previous.reference !== reference || previous.notes !== notes || (body.paidAt != null && previous.paidAt.getTime() !== paidAt.getTime())) fail("Payment key belongs to another request", 409); return { ...paymentMap(previous), replayed: true }; }
    const financial = await invoiceFinancials(tx, invoiceId);
    const outstanding = financial.outstanding;
    if (outstanding.lte(0) || paymentAmount.gt(outstanding)) fail("Payment exceeds outstanding invoice balance", 409);
    const nextPaid = invoice.paidAmount.add(paymentAmount), balanceAfter = outstanding.sub(paymentAmount);
    const number = await nextDocumentNumber(tx, `RCPT-${paidAt.getUTCFullYear()}`);
    const payment = await tx.customerPayment.create({ data: { number, invoiceId, amount: paymentAmount, method, reference, notes, idempotencyKey, paidAt, receivedById: actorId, balanceAfter }, include: { receivedBy: { select: { id: true, firstName: true, lastName: true } } } });
    await tx.salesInvoice.update({ where: { id: invoiceId }, data: { paidAmount: nextPaid, paymentStatus: balanceAfter.eq(0) ? "PAID" : "PARTIALLY_PAID" } });
    await audit(tx, actorId, "customer_payment.recorded", "CustomerPayment", payment.id, { invoiceId, amount: paymentAmount.toString(), method, receipt: number });
    return { ...paymentMap(payment), replayed: false };
  });
}
export async function getPayment(paymentId: number) {
  const payment = await prisma.customerPayment.findUnique({ where: { id: paymentId }, include: { invoice: { include: { salesOrder: { select: { number: true } } } }, receivedBy: { select: { id: true, firstName: true, lastName: true } } } });
  if (!payment) fail("Payment not found", 404);
  return { ...paymentMap(payment), invoice: { id: payment.invoice.id, number: payment.invoice.number, customerSnapshot: payment.invoice.customerSnapshot, salesOrder: payment.invoice.salesOrder } };
}
export async function listInvoicePayments(invoiceId: number) { const invoice = await prisma.salesInvoice.findUnique({ where: { id: invoiceId }, select: { id: true } }); if (!invoice) fail("Invoice not found", 404); return prisma.customerPayment.findMany({ where: { invoiceId }, include: { receivedBy: { select: { id: true, firstName: true, lastName: true } } }, orderBy: { id: "asc" } }).then((rows) => rows.map(paymentMap)); }

export async function billingOverview() {
  const [statuses, invoices, payments, credits, refunds] = await Promise.all([prisma.salesInvoice.groupBy({ by: ["paymentStatus"], where: { status: "POSTED" }, _count: { _all: true } }), prisma.salesInvoice.findMany({ where: { status: "POSTED" }, select: { total: true, paidAmount: true, creditNotes: { where: { status: "POSTED" }, select: { amount: true } }, refunds: { select: { amount: true } } } }), prisma.customerPayment.aggregate({ _sum: { amount: true } }), prisma.creditNote.aggregate({ where: { status: "POSTED" }, _sum: { amount: true } }), prisma.customerRefund.aggregate({ _sum: { amount: true } })]);
  const totalInvoiced = invoices.reduce((sum, row) => sum.add(row.total), new D(0));
  const outstanding = invoices.reduce((sum, row) => { const credit = row.creditNotes.reduce((n, x) => n.add(x.amount), new D(0)); const refunded = row.refunds.reduce((n, x) => n.add(x.amount), new D(0)); return sum.add(D.max(new D(0), row.total.sub(credit).sub(row.paidAmount.sub(refunded)))); }, new D(0));
  return { invoiceStatuses: Object.fromEntries(statuses.map((row) => [row.paymentStatus, row._count._all])), issuedInvoices: statuses.reduce((sum, row) => sum + row._count._all, 0), totalInvoiced: totalInvoiced.toString(), totalRecordedPayments: (payments._sum.amount || new D(0)).toString(), totalCreditNotes: (credits._sum.amount || new D(0)).toString(), totalRefunds: (refunds._sum.amount || new D(0)).toString(), outstanding: outstanding.toString() };
}
