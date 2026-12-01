import { Prisma, InvoicePaymentStatus } from "@prisma/client";
import { prisma } from "../prismaClient";
import { issueSupplierReturnLineInTransaction, lockProduct, mainWarehouse, receiveCustomerReturnLineInTransaction, runInventoryTransaction } from "./inventoryService";
import { nextDocumentNumber } from "./purchasingService";

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal;
function fail(message: string, status = 400): never { throw Object.assign(new Error(message), { status }); }
export const returnId = (raw: unknown) => Number.isSafeInteger(Number(raw)) && Number(raw) > 0 ? Number(raw) : fail("Invalid identifier");
const qty = (raw: unknown) => typeof raw === "number" && Number.isInteger(raw) && raw > 0 && raw <= 2147483647 ? raw : fail("Quantity must be a positive integer");
const key = (raw: unknown) => typeof raw === "string" && /^[A-Za-z0-9:_-]{8,100}$/.test(raw) ? raw : fail("Invalid idempotency key");
const required = (raw: unknown, max = 5000) => typeof raw === "string" && raw.trim().length > 0 && raw.trim().length <= max ? raw.trim() : fail("Required text is missing or too long");
const optional = (raw: unknown, max = 191) => raw == null || raw === "" ? null : typeof raw === "string" && raw.trim().length <= max ? raw.trim() : fail("Invalid text");
const amount = (raw: unknown) => { if (!/^\d+(\.\d{1,2})?$/.test(String(raw))) fail("Invalid LKR amount"); const n = new D(String(raw)); return n.gt(0) && n.lte("9999999999999999.99") ? n : fail("Invalid LKR amount"); };
const money = (raw: Prisma.Decimal) => raw.toDecimalPlaces(2, D.ROUND_HALF_UP);
const costMoney = (raw: Prisma.Decimal) => raw.toDecimalPlaces(4, D.ROUND_HALF_UP);
const pageOf = (q: any) => { const page = Number(q.page || 1), pageSize = Number(q.pageSize || 25); if (!Number.isInteger(page) || page < 1 || page > 10000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fail("Invalid pagination"); return { page, pageSize, skip: (page - 1) * pageSize }; };
const only = (body: any, fields: string[]) => { if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((field) => !fields.includes(field))) fail("Invalid request fields"); };
const audit = (tx: Tx, actorId: number, action: string, entityType: string, entityId: number, detail: object = {}) => tx.auditLog.create({ data: { actorId, action, entityType, entityId: String(entityId), detail } });

// Original invoice/payment rows stay immutable; these are derived balances.
export async function invoiceFinancials(tx: Tx | typeof prisma, invoiceId: number) {
  const invoice = await tx.salesInvoice.findUnique({ where: { id: invoiceId }, include: { creditNotes: { where: { status: "POSTED" }, select: { amount: true } }, refunds: { select: { amount: true } } } });
  if (!invoice || invoice.status !== "POSTED") fail("Issued invoice not found", 404);
  const credits = invoice.creditNotes.reduce((sum, x) => sum.add(x.amount), new D(0));
  const refunded = invoice.refunds.reduce((sum, x) => sum.add(x.amount), new D(0));
  const netTotal = D.max(new D(0), invoice.total.sub(credits));
  const netPayments = D.max(new D(0), invoice.paidAmount.sub(refunded));
  const outstanding = D.max(new D(0), netTotal.sub(netPayments));
  const refundableExcess = D.max(new D(0), netPayments.sub(netTotal));
  const paymentStatus: InvoicePaymentStatus = netPayments.gte(netTotal) ? "PAID" : netPayments.gt(0) ? "PARTIALLY_PAID" : "UNPAID";
  return { invoice, credits, refunded, netTotal, netPayments, outstanding, refundableExcess, paymentStatus };
}
export async function financialSummary(invoiceId: number) { const f = await invoiceFinancials(prisma, invoiceId); return { invoiceId, originalTotal: f.invoice.total.toString(), creditNotes: f.credits.toString(), netInvoiceTotal: f.netTotal.toString(), recordedPayments: f.invoice.paidAmount.toString(), refunds: f.refunded.toString(), netPayments: f.netPayments.toString(), outstanding: f.outstanding.toString(), refundableExcess: f.refundableExcess.toString(), paymentStatus: f.paymentStatus }; }
export async function invoiceReturnable(invoiceId: number) { const invoice = await prisma.salesInvoice.findUnique({ where: { id: invoiceId }, include: { items: true } }); if (!invoice || invoice.status !== "POSTED") fail("Issued invoice not found", 404); const prior = await prisma.salesReturnItem.findMany({ where: { invoiceItemId: { in: invoice.items.map((x) => x.id) }, salesReturn: { status: "POSTED" } }, select: { invoiceItemId: true, quantity: true } }); return { invoiceId, number: invoice.number, items: invoice.items.map((line) => { const returned = prior.filter((x) => x.invoiceItemId === line.id).reduce((sum, x) => sum + x.quantity, 0); return { invoiceItemId: line.id, productId: line.productId, productName: line.productNameSnapshot || `Product ${line.productId}`, sku: line.skuSnapshot, invoicedQuantity: line.quantity, returnedQuantity: returned, remainingQuantity: line.quantity - returned, unitPrice: line.unitPrice.toString() }; }) }; }
export async function supplierReturnable(goodsReceiptId: number) { const receipt = await prisma.goodsReceipt.findUnique({ where: { id: goodsReceiptId }, include: { items: { include: { product: { select: { name: true, sku: true } } } } } }); if (!receipt || receipt.status !== "POSTED" || !receipt.warehouseId) fail("Posted goods receipt not found", 404); const [prior, balances] = await Promise.all([prisma.supplierReturnItem.findMany({ where: { goodsReceiptItemId: { in: receipt.items.map((x) => x.id) }, supplierReturn: { status: "POSTED" } }, select: { goodsReceiptItemId: true, quantity: true } }), prisma.inventoryBalance.findMany({ where: { warehouseId: receipt.warehouseId, productId: { in: receipt.items.map((x) => x.productId) } } })]); const byProduct = new Map(balances.map((x) => [x.productId, x])); return { goodsReceiptId, number: receipt.number, supplierId: receipt.supplierId, items: receipt.items.map((line) => { const returned = prior.filter((x) => x.goodsReceiptItemId === line.id).reduce((sum, x) => sum + x.quantity, 0), balance = byProduct.get(line.productId); return { goodsReceiptItemId: line.id, productId: line.productId, productName: line.product.name, sku: line.product.sku, receivedQuantity: line.quantity, returnedQuantity: returned, remainingQuantity: line.quantity - returned, offlineAvailable: balance ? balance.onHand - balance.onlineAllocated - balance.offlineReserved : 0, receiptUnitCost: line.unitCost.toString() }; }) }; }

type ReturnLine = { invoiceItemId: number; quantity: number; condition: string; disposition: string; reason: string | null };
function parseReturnLines(raw: unknown): ReturnLine[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 100) fail("Return requires 1 to 100 lines");
  const lines = raw.map((line: any) => { only(line, ["invoiceItemId", "quantity", "condition", "disposition", "reason"]); const condition = required(line.condition, 32), disposition = line.disposition; if (!["NEW", "GOOD", "OPEN_BOX", "DAMAGED", "DEFECTIVE", "OTHER"].includes(condition) || !["RESTOCK_SELLABLE", "NON_SELLABLE"].includes(disposition)) fail("Invalid condition or disposition"); if (["DAMAGED", "DEFECTIVE"].includes(condition) && disposition === "RESTOCK_SELLABLE") fail("Damaged or defective items cannot be restocked as sellable", 409); return { invoiceItemId: returnId(line.invoiceItemId), quantity: qty(line.quantity), condition, disposition, reason: optional(line.reason, 5000) }; });
  if (new Set(lines.map((x) => x.invoiceItemId)).size !== lines.length) fail("Duplicate invoice line", 409);
  return lines;
}
const salesReturnInclude = { invoice: { select: { id: true, number: true, customerSnapshot: true, total: true } }, customer: { select: { id: true, name: true } }, createdBy: { select: { firstName: true, lastName: true } }, approvedBy: { select: { firstName: true, lastName: true } }, items: { include: { invoiceItem: { select: { productNameSnapshot: true, skuSnapshot: true, quantity: true, unitPrice: true, lineTotal: true } } }, orderBy: { id: "asc" as const } }, creditNotes: { select: { id: true, number: true, amount: true, status: true } } };
function returnMap(row: any) { return { ...row, items: row.items.map((x: any) => { const { unitCostSnapshot: _cost, ...publicLine } = x; return { ...publicLine, creditAmount: x.creditAmount.toString(), invoiceItem: { ...x.invoiceItem, unitPrice: x.invoiceItem.unitPrice.toString(), lineTotal: x.invoiceItem.lineTotal.toString() } }; }), creditNotes: row.creditNotes.map((x: any) => ({ ...x, amount: x.amount.toString() })) }; }
async function salesReturnDetail(tx: Tx | typeof prisma, id: number): Promise<any> { const row = await tx.salesReturn.findUnique({ where: { id }, include: salesReturnInclude }); return row ? returnMap(row) : fail("Customer return not found", 404); }
export const getSalesReturn = (id: number) => salesReturnDetail(prisma, id);
export async function listSalesReturns(query: any) { const p = pageOf(query), status = query.status ? String(query.status) : undefined, invoiceId = query.invoiceId ? returnId(query.invoiceId) : undefined; if (status && !["DRAFT", "APPROVED", "POSTED", "CANCELLED"].includes(status)) fail("Invalid status"); const where: Prisma.SalesReturnWhereInput = { ...(status ? { status: status as any } : {}), ...(invoiceId ? { invoiceId } : {}) }; const [rows, total] = await Promise.all([prisma.salesReturn.findMany({ where, include: salesReturnInclude, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.salesReturn.count({ where })]); return { items: rows.map(returnMap), total, page: p.page, pageSize: p.pageSize }; }
async function verifyInvoiceLines(tx: Tx, invoiceId: number, lines: ReturnLine[]) { const invoice = await tx.salesInvoice.findUnique({ where: { id: invoiceId }, include: { items: true } }); if (!invoice || invoice.status !== "POSTED") fail("Only a fulfilled invoice can be returned", 409); const byId = new Map(invoice.items.map((x) => [x.id, x])); for (const line of lines) if (!byId.has(line.invoiceItemId)) fail("Return line does not belong to invoice", 409); return { invoice, byId }; }
export async function createSalesReturn(body: any, actorId: number) {
  only(body, ["invoiceId", "reason", "items"]); const invoiceId = returnId(body.invoiceId), reason = required(body.reason), lines = parseReturnLines(body.items);
  return runInventoryTransaction(async (tx) => { const { invoice, byId } = await verifyInvoiceLines(tx, invoiceId, lines); const number = await nextDocumentNumber(tx, `RET-${new Date().getUTCFullYear()}`); const row = await tx.salesReturn.create({ data: { number, invoiceId, customerId: invoice.customerId, reason, createdById: actorId, items: { create: lines.map((line) => ({ invoiceItemId: line.invoiceItemId, productId: byId.get(line.invoiceItemId)!.productId, quantity: line.quantity, condition: line.condition, restockable: line.disposition === "RESTOCK_SELLABLE", reason: line.reason })) } } }); await audit(tx, actorId, "customer_return.created", "SalesReturn", row.id, { invoiceId }); return salesReturnDetail(tx, row.id); });
}
export async function updateSalesReturn(id: number, body: any, actorId: number) {
  only(body, ["reason", "items"]); if (!Object.keys(body).length) fail("No changes supplied");
  return runInventoryTransaction(async (tx) => { await tx.$queryRaw`SELECT id FROM SalesReturn WHERE id = ${id} FOR UPDATE`; const row = await tx.salesReturn.findUnique({ where: { id } }); if (!row) fail("Customer return not found", 404); if (row.status !== "DRAFT") fail("Only draft returns can be edited", 409); const lines = body.items === undefined ? null : parseReturnLines(body.items); if (lines) { const { byId } = await verifyInvoiceLines(tx, row.invoiceId, lines); await tx.salesReturnItem.deleteMany({ where: { salesReturnId: id } }); await tx.salesReturnItem.createMany({ data: lines.map((line) => ({ salesReturnId: id, invoiceItemId: line.invoiceItemId, productId: byId.get(line.invoiceItemId)!.productId, quantity: line.quantity, condition: line.condition, restockable: line.disposition === "RESTOCK_SELLABLE", reason: line.reason })) }); } await tx.salesReturn.update({ where: { id }, data: { ...(body.reason !== undefined ? { reason: required(body.reason) } : {}) } }); await audit(tx, actorId, "customer_return.updated", "SalesReturn", id); return salesReturnDetail(tx, id); });
}
export async function transitionSalesReturn(id: number, action: "approve" | "cancel", actorId: number) {
  return runInventoryTransaction(async (tx) => { await tx.$queryRaw`SELECT id FROM SalesReturn WHERE id = ${id} FOR UPDATE`; const row = await tx.salesReturn.findUnique({ where: { id } }); if (!row) fail("Customer return not found", 404); if (action === "approve" && row.status !== "DRAFT") fail("Only a draft return can be approved", 409); if (action === "cancel" && !["DRAFT", "APPROVED"].includes(row.status)) fail("Return cannot be cancelled", 409); await tx.salesReturn.update({ where: { id }, data: action === "approve" ? { status: "APPROVED", approvedAt: new Date(), approvedById: actorId } : { status: "CANCELLED" } }); await audit(tx, actorId, `customer_return.${action}`, "SalesReturn", id); return salesReturnDetail(tx, id); });
}
export async function postSalesReturn(id: number, rawKey: unknown, actorId: number) {
  const postKey = key(rawKey);
  return runInventoryTransaction(async (tx) => {
    const lookup = await tx.salesReturn.findUnique({ where: { id }, select: { invoiceId: true } }); if (!lookup) fail("Customer return not found", 404);
    await tx.$queryRaw`SELECT id FROM SalesInvoice WHERE id = ${lookup.invoiceId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM SalesReturn WHERE id = ${id} FOR UPDATE`;
    const row = await tx.salesReturn.findUnique({ where: { id }, include: { items: { include: { invoiceItem: true } }, invoice: true } }); if (!row) fail("Customer return not found", 404);
    if (row.status === "POSTED") { if (row.postKey !== postKey) fail("Return was posted using another key", 409); return { ...(await salesReturnDetail(tx, id)), replayed: true }; }
    if (row.status !== "APPROVED" || !row.items.length || row.invoice.status !== "POSTED") fail("Only an approved return for an issued invoice can post", 409);
    if (await tx.salesReturn.findUnique({ where: { postKey } })) fail("Return key belongs to another document", 409);
    const lines = [...row.items].sort((a, b) => a.productId - b.productId);
    for (const productId of [...new Set(lines.filter((x) => x.restockable).map((x) => x.productId))].sort((a, b) => a - b)) { const product = await lockProduct(tx, productId); if (!product.inventoryTrackingEnabled) fail("Cannot restock an untracked product", 409); }
    const warehouse = await mainWarehouse(tx);
    let creditTotal = new D(0);
    const creditLines: Array<{ salesReturnItemId: number; productId: number; productName: string; sku: string | null; quantity: number; unitPrice: Prisma.Decimal; amount: Prisma.Decimal }> = [];
    for (const line of lines) {
      if (line.invoiceItem.invoiceId !== row.invoiceId || line.invoiceItem.productId !== line.productId) fail("Return line is unrelated to invoice", 409);
      const previous = await tx.salesReturnItem.findMany({ where: { invoiceItemId: line.invoiceItemId, salesReturn: { status: "POSTED" } }, select: { quantity: true, creditAmount: true } });
      const earlierQty = previous.reduce((sum, x) => sum + x.quantity, 0), earlierCredit = previous.reduce((sum, x) => sum.add(x.creditAmount), new D(0));
      if (earlierQty + line.quantity > line.invoiceItem.quantity) fail("Return quantity exceeds invoiced quantity", 409);
      const targetCredit = D.min(line.invoiceItem.lineTotal, money(line.invoiceItem.unitPrice.mul(earlierQty + line.quantity)));
      const lineCredit = targetCredit.sub(earlierCredit); if (lineCredit.lt(0)) fail("Invalid credit calculation", 409);
      creditTotal = creditTotal.add(lineCredit);
      await tx.salesReturnItem.update({ where: { id: line.id }, data: { unitCostSnapshot: line.invoiceItem.unitCost, creditAmount: lineCredit } });
      if (line.restockable) await receiveCustomerReturnLineInTransaction(tx, { productId: line.productId, warehouseId: warehouse.id, quantity: line.quantity, unitCost: line.invoiceItem.unitCost, salesReturnItemId: line.id, actorId });
      creditLines.push({ salesReturnItemId: line.id, productId: line.productId, productName: line.invoiceItem.productNameSnapshot || `Product ${line.productId}`, sku: line.invoiceItem.skuSnapshot, quantity: line.quantity, unitPrice: line.invoiceItem.unitPrice, amount: lineCredit });
    }
    const number = await nextDocumentNumber(tx, `CN-${new Date().getUTCFullYear()}`);
    const credit = await tx.creditNote.create({ data: { number, invoiceId: row.invoiceId, salesReturnId: id, amount: creditTotal, status: "POSTED", issuedAt: new Date(), issuedById: actorId, reason: row.reason, items: { create: creditLines } } });
    await tx.salesReturn.update({ where: { id }, data: { status: "POSTED", postedAt: new Date(), postedById: actorId, postKey } });
    const f = await invoiceFinancials(tx, row.invoiceId);
    await tx.salesInvoice.update({ where: { id: row.invoiceId }, data: { paymentStatus: f.paymentStatus } });
    await audit(tx, actorId, "customer_return.posted", "SalesReturn", id, { invoiceId: row.invoiceId, creditNoteId: credit.id, restockedItems: lines.filter((x) => x.restockable).length });
    await audit(tx, actorId, "credit_note.issued", "CreditNote", credit.id, { returnId: id, amount: creditTotal.toString() });
    return { ...(await salesReturnDetail(tx, id)), replayed: false };
  });
}

const creditInclude = { invoice: { select: { id: true, number: true, customerSnapshot: true } }, salesReturn: { select: { id: true, number: true, reason: true } }, issuedBy: { select: { firstName: true, lastName: true } }, items: { orderBy: { id: "asc" as const } } };
const creditMap = (x: any) => ({ ...x, amount: x.amount.toString(), items: x.items.map((line: any) => ({ ...line, unitPrice: line.unitPrice.toString(), amount: line.amount.toString() })) });
export async function getCreditNote(id: number) { const row = await prisma.creditNote.findUnique({ where: { id }, include: creditInclude }); return row ? creditMap(row) : fail("Credit note not found", 404); }
export async function listCreditNotes(query: any) { const p = pageOf(query), invoiceId = query.invoiceId ? returnId(query.invoiceId) : undefined; const where: Prisma.CreditNoteWhereInput = { status: "POSTED", ...(invoiceId ? { invoiceId } : {}) }; const [rows, total] = await Promise.all([prisma.creditNote.findMany({ where, include: creditInclude, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.creditNote.count({ where })]); return { items: rows.map(creditMap), total, page: p.page, pageSize: p.pageSize }; }

const refundInclude = { invoice: { select: { id: true, number: true, customerSnapshot: true } }, creditNote: { select: { id: true, number: true } }, recordedBy: { select: { firstName: true, lastName: true } } };
const refundMap = (x: any) => ({ ...x, amount: x.amount.toString(), refundableAfter: x.refundableAfter.toString() });
export async function getRefund(id: number) { const row = await prisma.customerRefund.findUnique({ where: { id }, include: refundInclude }); return row ? refundMap(row) : fail("Refund not found", 404); }
export async function listRefunds(query: any) { const p = pageOf(query), invoiceId = query.invoiceId ? returnId(query.invoiceId) : undefined; const where: Prisma.CustomerRefundWhereInput = { ...(invoiceId ? { invoiceId } : {}) }; const [rows, total] = await Promise.all([prisma.customerRefund.findMany({ where, include: refundInclude, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.customerRefund.count({ where })]); return { items: rows.map(refundMap), total, page: p.page, pageSize: p.pageSize }; }
export async function recordRefund(invoiceId: number, body: any, actorId: number) {
  only(body, ["creditNoteId", "amount", "method", "reference", "notes", "refundedAt", "idempotencyKey"]);
  const creditNoteId = returnId(body.creditNoteId), refundAmount = amount(body.amount), method = body.method, reference = optional(body.reference), notes = optional(body.notes, 5000), idempotencyKey = key(body.idempotencyKey);
  if (!["CASH", "BANK_TRANSFER", "CARD", "OTHER"].includes(method)) fail("Invalid refund method");
  if (["BANK_TRANSFER", "CARD"].includes(method) && !reference) fail("Reference required for bank or card refund");
  const refundedAt = body.refundedAt == null || body.refundedAt === "" ? new Date() : new Date(String(body.refundedAt));
  if (Number.isNaN(refundedAt.getTime()) || refundedAt.getTime() > Date.now() + 60000) fail("Invalid refund date");
  return runInventoryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM SalesInvoice WHERE id = ${invoiceId} FOR UPDATE`;
    const prior = await tx.customerRefund.findUnique({ where: { idempotencyKey }, include: refundInclude });
    if (prior) { if (prior.invoiceId !== invoiceId || prior.creditNoteId !== creditNoteId || !prior.amount.equals(refundAmount) || prior.method !== method || prior.reference !== reference || prior.notes !== notes || (body.refundedAt != null && prior.refundedAt.getTime() !== refundedAt.getTime())) fail("Refund key belongs to another request", 409); return { ...refundMap(prior), replayed: true }; }
    const f = await invoiceFinancials(tx, invoiceId);
    const credit = await tx.creditNote.findUnique({ where: { id: creditNoteId }, include: { refunds: { select: { amount: true } } } });
    if (!credit || credit.invoiceId !== invoiceId || credit.status !== "POSTED") fail("Posted credit note for this invoice is required", 409);
    const creditRefunded = credit.refunds.reduce((sum, x) => sum.add(x.amount), new D(0));
    if (refundAmount.gt(f.refundableExcess) || refundAmount.gt(f.invoice.paidAmount.sub(f.refunded)) || refundAmount.gt(credit.amount.sub(creditRefunded))) fail("Refund exceeds eligible credit or recorded payments", 409);
    const number = await nextDocumentNumber(tx, `RFND-${refundedAt.getUTCFullYear()}`);
    const refundableAfter = f.refundableExcess.sub(refundAmount);
    const refund = await tx.customerRefund.create({ data: { number, invoiceId, creditNoteId, amount: refundAmount, method, reference, notes, idempotencyKey, refundedAt, recordedById: actorId, refundableAfter }, include: refundInclude });
    const after = await invoiceFinancials(tx, invoiceId);
    await tx.salesInvoice.update({ where: { id: invoiceId }, data: { paymentStatus: after.paymentStatus } });
    await audit(tx, actorId, "customer_refund.recorded", "CustomerRefund", refund.id, { invoiceId, creditNoteId, amount: refundAmount.toString() });
    return { ...refundMap(refund), replayed: false };
  });
}

type SupplierLine = { goodsReceiptItemId: number; quantity: number };
function parseSupplierLines(raw: unknown): SupplierLine[] { if (!Array.isArray(raw) || !raw.length || raw.length > 100) fail("Supplier return requires 1 to 100 lines"); const lines = raw.map((x: any) => { only(x, ["goodsReceiptItemId", "quantity"]); return { goodsReceiptItemId: returnId(x.goodsReceiptItemId), quantity: qty(x.quantity) }; }); if (new Set(lines.map((x) => x.goodsReceiptItemId)).size !== lines.length) fail("Duplicate receipt line", 409); return lines; }
const supplierInclude = { supplier: { select: { id: true, name: true, code: true } }, goodsReceipt: { select: { id: true, number: true, purchaseOrderId: true, warehouseId: true } }, createdBy: { select: { firstName: true, lastName: true } }, postedBy: { select: { firstName: true, lastName: true } }, items: { include: { goodsReceiptItem: { select: { id: true, productId: true, quantity: true, product: { select: { name: true, sku: true } } } } }, orderBy: { id: "asc" as const } } };
function supplierMap(x: any) { const { carryingValue: _totalCost, ...publicReturn } = x; return { ...publicReturn, claimAmount: x.claimAmount.toString(), items: x.items.map((line: any) => { const { issuedUnitCost: _issuedCost, carryingValue: _carrying, ...publicLine } = line; return { ...publicLine, receiptUnitCost: line.receiptUnitCost.toString(), claimAmount: line.claimAmount.toString() }; }) }; }
async function supplierDetail(tx: Tx | typeof prisma, id: number): Promise<any> { const row = await tx.supplierReturn.findUnique({ where: { id }, include: supplierInclude }); return row ? supplierMap(row) : fail("Supplier return not found", 404); }
export const getSupplierReturn = (id: number) => supplierDetail(prisma, id);
export async function listSupplierReturns(query: any) { const p = pageOf(query), status = query.status ? String(query.status) : undefined, supplierId = query.supplierId ? returnId(query.supplierId) : undefined; if (status && !["DRAFT", "POSTED", "CANCELLED"].includes(status)) fail("Invalid status"); const where: Prisma.SupplierReturnWhereInput = { ...(status ? { status: status as any } : {}), ...(supplierId ? { supplierId } : {}) }; const [rows, total] = await Promise.all([prisma.supplierReturn.findMany({ where, include: supplierInclude, orderBy: { id: "desc" }, skip: p.skip, take: p.pageSize }), prisma.supplierReturn.count({ where })]); return { items: rows.map(supplierMap), total, page: p.page, pageSize: p.pageSize }; }
export async function createSupplierReturn(body: any, actorId: number) {
  only(body, ["goodsReceiptId", "reason", "supplierReference", "items"]);
  const goodsReceiptId = returnId(body.goodsReceiptId), reason = required(body.reason), supplierReference = optional(body.supplierReference), lines = parseSupplierLines(body.items);
  return runInventoryTransaction(async (tx) => { const receipt = await tx.goodsReceipt.findUnique({ where: { id: goodsReceiptId }, include: { items: true } }); if (!receipt || receipt.status !== "POSTED" || !receipt.supplierId || !receipt.warehouseId) fail("Posted supplier goods receipt is required", 409); const byId = new Map(receipt.items.map((x) => [x.id, x])); for (const line of lines) { const item = byId.get(line.goodsReceiptItemId); if (!item || line.quantity > item.quantity) fail("Invalid goods receipt return quantity", 409); } const number = await nextDocumentNumber(tx, `SRET-${new Date().getUTCFullYear()}`); const row = await tx.supplierReturn.create({ data: { number, supplierId: receipt.supplierId, goodsReceiptId, reason, supplierReference, createdById: actorId, items: { create: lines.map((line) => ({ goodsReceiptItemId: line.goodsReceiptItemId, productId: byId.get(line.goodsReceiptItemId)!.productId, quantity: line.quantity, receiptUnitCost: byId.get(line.goodsReceiptItemId)!.unitCost })) } } }); await audit(tx, actorId, "supplier_return.created", "SupplierReturn", row.id, { goodsReceiptId }); return supplierDetail(tx, row.id); });
}
export async function updateSupplierReturn(id: number, body: any, actorId: number) { only(body, ["reason", "supplierReference", "items"]); if (!Object.keys(body).length) fail("No changes supplied"); return runInventoryTransaction(async (tx) => { await tx.$queryRaw`SELECT id FROM SupplierReturn WHERE id = ${id} FOR UPDATE`; const row = await tx.supplierReturn.findUnique({ where: { id }, include: { goodsReceipt: { include: { items: true } } } }); if (!row) fail("Supplier return not found", 404); if (row.status !== "DRAFT") fail("Only draft supplier returns can be edited", 409); if (body.items !== undefined) { const lines = parseSupplierLines(body.items), byId = new Map(row.goodsReceipt.items.map((x) => [x.id, x])); for (const line of lines) { const item = byId.get(line.goodsReceiptItemId); if (!item || line.quantity > item.quantity) fail("Invalid goods receipt return quantity", 409); } await tx.supplierReturnItem.deleteMany({ where: { supplierReturnId: id } }); await tx.supplierReturnItem.createMany({ data: lines.map((line) => ({ supplierReturnId: id, goodsReceiptItemId: line.goodsReceiptItemId, productId: byId.get(line.goodsReceiptItemId)!.productId, quantity: line.quantity, receiptUnitCost: byId.get(line.goodsReceiptItemId)!.unitCost })) }); } await tx.supplierReturn.update({ where: { id }, data: { ...(body.reason !== undefined ? { reason: required(body.reason) } : {}), ...(body.supplierReference !== undefined ? { supplierReference: optional(body.supplierReference) } : {}) } }); await audit(tx, actorId, "supplier_return.updated", "SupplierReturn", id); return supplierDetail(tx, id); }); }
export async function postSupplierReturn(id: number, rawKey: unknown, actorId: number) {
  const postKey = key(rawKey);
  return runInventoryTransaction(async (tx) => {
    const lookup = await tx.supplierReturn.findUnique({ where: { id }, select: { goodsReceiptId: true } }); if (!lookup) fail("Supplier return not found", 404);
    await tx.$queryRaw`SELECT id FROM GoodsReceipt WHERE id = ${lookup.goodsReceiptId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM SupplierReturn WHERE id = ${id} FOR UPDATE`;
    const row = await tx.supplierReturn.findUnique({ where: { id }, include: { items: { include: { goodsReceiptItem: true } }, goodsReceipt: true } }); if (!row) fail("Supplier return not found", 404);
    if (row.status === "POSTED") { if (row.postKey !== postKey) fail("Supplier return was posted using another key", 409); return { ...(await supplierDetail(tx, id)), replayed: true }; }
    if (row.status !== "DRAFT" || !row.items.length || !row.goodsReceipt.warehouseId || row.goodsReceipt.status !== "POSTED") fail("Only a draft for a posted receipt can dispatch", 409);
    if (await tx.supplierReturn.findUnique({ where: { postKey } })) fail("Supplier return key belongs to another document", 409);
    const lines = [...row.items].sort((a, b) => a.productId - b.productId);
    for (const productId of [...new Set(lines.map((x) => x.productId))].sort((a, b) => a - b)) { const product = await lockProduct(tx, productId); if (!product.inventoryTrackingEnabled) fail("Supplier return product is not tracked", 409); }
    let claimAmount = new D(0), carryingValue = new D(0);
    for (const line of lines) {
      if (line.goodsReceiptItem.receiptId !== row.goodsReceiptId || line.goodsReceiptItem.productId !== line.productId) fail("Return line is unrelated to goods receipt", 409);
      const previous = await tx.supplierReturnItem.findMany({ where: { goodsReceiptItemId: line.goodsReceiptItemId, supplierReturn: { status: "POSTED" } }, select: { quantity: true, claimAmount: true } });
      const previousQty = previous.reduce((sum, x) => sum + x.quantity, 0);
      if (previousQty + line.quantity > line.goodsReceiptItem.quantity) fail("Supplier return quantity exceeds goods received", 409);
      const issued = await issueSupplierReturnLineInTransaction(tx, { productId: line.productId, warehouseId: row.goodsReceipt.warehouseId, quantity: line.quantity, supplierReturnItemId: line.id, actorId });
      const previousClaim = previous.reduce((sum, x) => sum.add(x.claimAmount), new D(0));
      const lineClaim = money(line.receiptUnitCost.mul(previousQty + line.quantity)).sub(previousClaim); claimAmount = claimAmount.add(lineClaim); carryingValue = carryingValue.add(issued.carryingValue);
      await tx.supplierReturnItem.update({ where: { id: line.id }, data: { issuedUnitCost: issued.unitCost, claimAmount: lineClaim, carryingValue: issued.carryingValue } });
    }
    await tx.supplierReturn.update({ where: { id }, data: { status: "POSTED", postedAt: new Date(), postedById: actorId, postKey, claimAmount, carryingValue } });
    await audit(tx, actorId, "supplier_return.posted", "SupplierReturn", id, { claimAmount: claimAmount.toString() });
    return { ...(await supplierDetail(tx, id)), replayed: false };
  });
}
export async function cancelSupplierReturn(id: number, actorId: number) { return runInventoryTransaction(async (tx) => { await tx.$queryRaw`SELECT id FROM SupplierReturn WHERE id = ${id} FOR UPDATE`; const row = await tx.supplierReturn.findUnique({ where: { id } }); if (!row) fail("Supplier return not found", 404); if (row.status !== "DRAFT") fail("Only draft supplier returns can be cancelled", 409); await tx.supplierReturn.update({ where: { id }, data: { status: "CANCELLED" } }); await audit(tx, actorId, "supplier_return.cancelled", "SupplierReturn", id); return supplierDetail(tx, id); }); }

export async function returnsOverview() { const [customer, credits, refunds, suppliers] = await Promise.all([prisma.salesReturn.count({ where: { status: "POSTED" } }), prisma.creditNote.aggregate({ where: { status: "POSTED" }, _sum: { amount: true } }), prisma.customerRefund.aggregate({ _sum: { amount: true } }), prisma.supplierReturn.count({ where: { status: "POSTED" } })]); return { postedCustomerReturns: customer, postedCreditAmount: (credits._sum.amount || new D(0)).toString(), recordedRefundAmount: (refunds._sum.amount || new D(0)).toString(), postedSupplierReturns: suppliers }; }
