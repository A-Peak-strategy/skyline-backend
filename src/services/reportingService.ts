import { Prisma } from "@prisma/client";
import { prisma } from "../prismaClient";

const D = Prisma.Decimal;
const zero = () => new D(0);
const sum = (values: Prisma.Decimal[]) => values.reduce((a, b) => a.add(b), zero());
const m = (value: Prisma.Decimal) => value.toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2);
const day = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
const utc = (date: string) => new Date(`${date}T00:00:00.000+05:30`);
const addDays = (date: string, count: number) => { const d = utc(date); d.setUTCDate(d.getUTCDate() + count); return day(d); };
const bad = (message: string) => { throw Object.assign(new Error(message), { status: 400 }); };
export type ReportRange = { from: string; to: string; start: Date; end: Date; timezone: "Asia/Colombo"; period: string };
export function reportRange(query: any): ReportRange {
  const today = day(new Date());
  const todayUtc = utc(today);
  const parts = today.split("-").map(Number);
  const period = String(query.period || (query.from || query.to ? "custom" : "thisMonth"));
  let from: string, to: string;
  if (period === "custom") {
    if (typeof query.from !== "string" || typeof query.to !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(query.from) || !/^\d{4}-\d{2}-\d{2}$/.test(query.to)) return bad("Use valid from and to dates (YYYY-MM-DD)");
    from = query.from; to = query.to;
  } else if (period === "today") { from = today; to = today; }
  else if (period === "thisWeek") { const weekday = (todayUtc.getUTCDay() + 6) % 7; from = addDays(today, -weekday); to = today; }
  else if (period === "thisMonth") { from = `${today.slice(0, 7)}-01`; to = today; }
  else if (period === "lastMonth") { const first = new Date(Date.UTC(parts[0], parts[1] - 2, 1)); from = day(first); to = addDays(`${today.slice(0, 7)}-01`, -1); }
  else if (period === "thisYear") { from = `${parts[0]}-01-01`; to = today; }
  else return bad("Invalid report period");
  const start = utc(from), end = utc(addDays(to, 1));
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || day(start) !== from || day(utc(to)) !== to || start >= end || end.getTime() - start.getTime() > 3660 * 86400000) return bad("Invalid date range (maximum 10 years)");
  return { from, to, start, end, timezone: "Asia/Colombo", period };
}
const between = (r: ReportRange) => ({ gte: r.start, lt: r.end });

export async function profitLoss(r: ReportRange) {
  const [invoices, credits, saleMovements, returnLines, expenses, adjustments, categories, supplierReturns] = await Promise.all([
    prisma.salesInvoice.aggregate({ where: { status: "POSTED", postedAt: between(r) }, _sum: { total: true }, _count: { _all: true } }),
    prisma.creditNote.aggregate({ where: { status: "POSTED", issuedAt: between(r) }, _sum: { amount: true }, _count: { _all: true } }),
    prisma.stockMovement.findMany({ where: { type: "SALE", sourceType: "SALES_ORDER_ITEM", createdAt: between(r) }, select: { sourceId: true, quantityDelta: true } }),
    prisma.salesReturnItem.findMany({ where: { salesReturn: { status: "POSTED", postedAt: between(r) } }, select: { quantity: true, restockable: true, unitCostSnapshot: true } }),
    prisma.expense.findMany({ where: { status: "POSTED", incurredAt: between(r) }, select: { amount: true, categoryId: true } }),
    prisma.stockMovement.findMany({ where: { type: "ADJUSTMENT", sourceType: "INVENTORY_ADJUSTMENT", createdAt: between(r) }, select: { valueDelta: true } }),
    prisma.expenseCategory.findMany({ select: { id: true, name: true } }),
    prisma.supplierReturn.findMany({ where: { status: "POSTED", postedAt: between(r) }, select: { claimAmount: true, carryingValue: true } })
  ]);
  const issuedIds = saleMovements.map(x => Number(x.sourceId)).filter(Number.isSafeInteger);
  const invoiceLines = issuedIds.length ? await prisma.salesInvoiceItem.findMany({ where: { salesOrderItemId: { in: issuedIds }, invoice: { status: "POSTED" } }, select: { salesOrderItemId: true, quantity: true, unitCost: true } }) : [];
  const lineByOrderItem = new Map(invoiceLines.map(x => [x.salesOrderItemId, x]));
  const unmatchedIssues = saleMovements.filter(x => !lineByOrderItem.has(Number(x.sourceId)) || lineByOrderItem.get(Number(x.sourceId))!.quantity !== -x.quantityDelta).length;
  const grossSales = invoices._sum.total || zero(), creditNotes = credits._sum.amount || zero();
  const grossCogs = sum(saleMovements.map(x => lineByOrderItem.get(Number(x.sourceId))?.unitCost.mul(-x.quantityDelta) || zero()));
  const sellableReturnCostReversal = sum(returnLines.filter(x => x.restockable).map(x => x.unitCostSnapshot.mul(x.quantity)));
  const nonSellableReturnCost = sum(returnLines.filter(x => !x.restockable).map(x => x.unitCostSnapshot.mul(x.quantity)));
  const netSales = grossSales.sub(creditNotes), netCogs = grossCogs.sub(sellableReturnCostReversal), grossProfit = netSales.sub(netCogs);
  const operatingExpenses = sum(expenses.map(x => x.amount));
  const inventoryLosses = sum(adjustments.filter(x => x.valueDelta.lt(0)).map(x => x.valueDelta.neg()));
  const inventoryGains = sum(adjustments.filter(x => x.valueDelta.gt(0)).map(x => x.valueDelta));
  const operatingProfit = grossProfit.sub(operatingExpenses).sub(inventoryLosses).add(inventoryGains);
  const byCategory = categories.map(c => ({ name: c.name, amount: m(sum(expenses.filter(e => e.categoryId === c.id).map(e => e.amount))) })).filter(x => x.amount !== "0.00");
  const supplierCostVariance = sum(supplierReturns.map(x => x.claimAmount.sub(x.carryingValue)));
  return { period: r, grossSales: m(grossSales), creditNotes: m(creditNotes), netSales: m(netSales), grossCogs: m(grossCogs), sellableReturnCostReversal: m(sellableReturnCostReversal), nonSellableReturnCost: m(nonSellableReturnCost), netCogs: m(netCogs), grossProfit: m(grossProfit), operatingExpenses: m(operatingExpenses), expensesByCategory: byCategory, inventoryLosses: m(inventoryLosses), inventoryGains: m(inventoryGains), operatingProfit: m(operatingProfit), grossMarginPercent: netSales.gt(0) ? grossProfit.div(netSales).mul(100).toDecimalPlaces(2).toString() : null, operatingMarginPercent: netSales.gt(0) ? operatingProfit.div(netSales).mul(100).toDecimalPlaces(2).toString() : null, invoiceCount: invoices._count._all, creditNoteCount: credits._count._all, supplierCostVariance: m(supplierCostVariance), warnings: [...(unmatchedIssues ? [`${unmatchedIssues} sales issue movement(s) lack a matching invoice-line cost snapshot; COGS is incomplete.`] : []), ...(supplierCostVariance.isZero() ? [] : ["Supplier return claim/carrying cost variance is disclosed but not recognized in P&L."])] };
}

export async function salesReport(r: ReportRange) {
  const [invoices, credits, lines, returns, payments, refunds, current] = await Promise.all([
    prisma.salesInvoice.findMany({ where: { status: "POSTED", postedAt: between(r) }, select: { id: true, total: true, postedAt: true, customerId: true, customer: { select: { name: true } }, salesOrder: { select: { channel: true } } } }),
    prisma.creditNote.aggregate({ where: { status: "POSTED", issuedAt: between(r) }, _sum: { amount: true } }),
    prisma.salesInvoiceItem.findMany({ where: { invoice: { status: "POSTED", postedAt: between(r) } }, select: { productId: true, productNameSnapshot: true, quantity: true, lineTotal: true, product: { select: { category: { select: { name: true } } } } } }),
    prisma.salesReturnItem.findMany({ where: { salesReturn: { status: "POSTED", postedAt: between(r) } }, select: { productId: true, quantity: true, creditAmount: true, product: { select: { name: true, category: { select: { name: true } } } } } }),
    prisma.customerPayment.aggregate({ where: { paidAt: between(r) }, _sum: { amount: true } }),
    prisma.customerRefund.aggregate({ where: { refundedAt: between(r) }, _sum: { amount: true } }),
    currentReceivables()
  ]);
  const gross = sum(invoices.map(x => x.total)), credit = credits._sum.amount || zero();
  const product = new Map<number, { productId: number; name: string; category: string; grossUnits: number; returnedUnits: number; grossSales: Prisma.Decimal }>();
  for (const x of lines) { const row = product.get(x.productId) || { productId: x.productId, name: x.productNameSnapshot || `Product ${x.productId}`, category: x.product.category.name, grossUnits: 0, returnedUnits: 0, grossSales: zero() }; row.grossUnits += x.quantity; row.grossSales = row.grossSales.add(x.lineTotal); product.set(x.productId, row); }
  for (const x of returns) { const row = product.get(x.productId) || { productId: x.productId, name: x.product.name, category: x.product.category.name, grossUnits: 0, returnedUnits: 0, grossSales: zero() }; row.returnedUnits += x.quantity; product.set(x.productId,row); }
  const category = new Map<string, Prisma.Decimal>();
  for (const x of product.values()) category.set(x.category,(category.get(x.category)||zero()).add(x.grossSales));
  const byProduct = [...product.values()].sort((a,b) => b.grossUnits - a.grossUnits).slice(0, 50).map(x => ({ ...x, netUnits: x.grossUnits - x.returnedUnits, grossSales: m(x.grossSales) }));
  const trend = new Map<string, Prisma.Decimal>(), channel = new Map<string, Prisma.Decimal>(), customer = new Map<string, Prisma.Decimal>();
  for (const x of invoices) { const date = day(x.postedAt!); trend.set(date, (trend.get(date) || zero()).add(x.total)); channel.set(x.salesOrder.channel, (channel.get(x.salesOrder.channel) || zero()).add(x.total)); const name = x.customer?.name || "Walk-in / unlinked"; customer.set(name, (customer.get(name) || zero()).add(x.total)); }
  return { period: r, grossSales: m(gross), creditNotes: m(credit), netSales: m(gross.sub(credit)), invoiceCount: invoices.length, grossUnits: lines.reduce((n,x) => n+x.quantity,0), returnedUnits: returns.reduce((n,x) => n+x.quantity,0), averageInvoiceValue: m(invoices.length ? gross.div(invoices.length) : zero()), customerReturns: m(sum(returns.map(x => x.creditAmount))), recordedPayments: m(payments._sum.amount || zero()), refunds: m(refunds._sum.amount || zero()), currentReceivables: current, byProduct, byCategory: [...category].map(([name,value]) => ({ name, grossSales: m(value) })), byChannel: [...channel].map(([name,value]) => ({ name, value: m(value) })), byCustomer: [...customer].map(([name,value]) => ({ name, value: m(value) })).sort((a,b) => new D(b.value).comparedTo(a.value)).slice(0,20), trend: [...trend].sort().map(([date,value]) => ({ date, value: m(value) })) };
}

export async function currentReceivables() {
  const invoices = await prisma.salesInvoice.findMany({ where: { status: "POSTED" }, select: { id: true, total: true, paidAmount: true, customer: { select: { name: true } }, creditNotes: { where: { status: "POSTED" }, select: { amount: true } }, refunds: { select: { amount: true } } } });
  let outstanding = zero(), excess = zero(), unpaid = 0, partial = 0, settled = 0;
  const byCustomer = new Map<string, Prisma.Decimal>();
  for (const x of invoices) { const net = D.max(zero(), x.total.sub(sum(x.creditNotes.map(c => c.amount)))); const paid = D.max(zero(), x.paidAmount.sub(sum(x.refunds.map(f => f.amount)))); const due = D.max(zero(), net.sub(paid)); outstanding = outstanding.add(due); excess = excess.add(D.max(zero(), paid.sub(net))); if (paid.gte(net)) settled++; else if (paid.gt(0)) partial++; else unpaid++; const name = x.customer?.name || "Walk-in / unlinked"; byCustomer.set(name, (byCustomer.get(name) || zero()).add(due)); }
  return { label: "Current", outstanding: m(outstanding), refundableExcess: m(excess), unpaidInvoices: unpaid, partiallyPaidInvoices: partial, settledInvoices: settled, byCustomer: [...byCustomer].map(([name,value]) => ({ name, outstanding: m(value) })).filter(x => x.outstanding !== "0.00").sort((a,b) => new D(b.outstanding).comparedTo(a.outstanding)).slice(0,50) };
}

export async function purchasingReport(r: ReportRange) {
  const [orders, receipts, returns] = await Promise.all([
    prisma.purchaseOrder.findMany({ where: { orderDate: between(r) }, select: { status: true, items: { select: { quantity: true, receivedQuantity: true, unitCost: true } } } }),
    prisma.goodsReceipt.findMany({ where: { status: "POSTED", postedAt: between(r) }, select: { postedAt: true, supplier: { select: { name: true } }, items: { select: { productId: true, quantity: true, unitCost: true, product: { select: { name: true } } } } } }),
    prisma.supplierReturn.findMany({ where: { status: "POSTED", postedAt: between(r) }, select: { claimAmount: true, carryingValue: true, items: { select: { quantity: true } } } })
  ]);
  const supplier = new Map<string, Prisma.Decimal>(), product = new Map<number, { name: string; quantity: number }>(), trend = new Map<string, Prisma.Decimal>();
  let receivedQuantity = 0, receivedValue = zero();
  for (const receipt of receipts) for (const line of receipt.items) { const value = line.unitCost.mul(line.quantity); receivedQuantity += line.quantity; receivedValue = receivedValue.add(value); const name = receipt.supplier?.name || "Unspecified supplier"; supplier.set(name, (supplier.get(name) || zero()).add(value)); const p = product.get(line.productId) || { name: line.product.name, quantity: 0 }; p.quantity += line.quantity; product.set(line.productId,p); const date = day(receipt.postedAt!); trend.set(date,(trend.get(date)||zero()).add(value)); }
  const returnedQuantity = returns.reduce((n,x) => n+x.items.reduce((a,b)=>a+b.quantity,0),0), claim = sum(returns.map(x=>x.claimAmount));
  return { period:r, purchaseOrders: orders.length, confirmedOrders: orders.filter(x=>x.status==="APPROVED").length, partiallyReceivedOrders: orders.filter(x=>x.status==="PARTIAL").length, completedOrders: orders.filter(x=>x.status==="POSTED").length, outstandingDeliveryQuantity: orders.filter(x=>!["CANCELLED","POSTED"].includes(x.status)).reduce((n,x)=>n+x.items.reduce((a,b)=>a+Math.max(0,b.quantity-b.receivedQuantity),0),0), orderedValue:m(sum(orders.flatMap(x=>x.items.map(i=>i.unitCost.mul(i.quantity))))), receivedValue:m(receivedValue), receivedQuantity, returnedQuantity, netReceivedQuantity: receivedQuantity-returnedQuantity, supplierReturnClaim:m(claim), supplierReturnCarryingValue:m(sum(returns.map(x=>x.carryingValue))), netReceiptValueAtClaimCost:m(receivedValue.sub(claim)), supplierClaimsStatus:"Unsettled / settlement not tracked", bySupplier:[...supplier].map(([name,value])=>({name,value:m(value)})).sort((a,b)=>new D(b.value).comparedTo(a.value)).slice(0,50), topProducts:[...product].map(([productId,p])=>({productId,...p})).sort((a,b)=>b.quantity-a.quantity).slice(0,50), trend:[...trend].sort().map(([date,value])=>({date,value:m(value)})) };
}

export async function inventoryReport(r: ReportRange, finance: boolean, page = 1, pageSize = 25) {
  const warehouse = await prisma.warehouse.findUnique({ where: { code: "MAIN" }, select: { id: true } });
  if (!warehouse) throw Object.assign(new Error("MAIN warehouse missing"), { status: 409 });
  const [balances, trackedProducts, movements, returns, supplierIssues] = await Promise.all([
    prisma.inventoryBalance.findMany({ where: { warehouseId: warehouse.id, product: { inventoryTrackingEnabled: true } }, select: { productId:true,onHand:true,onlineAllocated:true,onlineReserved:true,offlineReserved:true,movingAverageCost:true,product:{select:{name:true,sku:true,reorderPoint:true,category:{select:{name:true}}}} } }),
    prisma.product.count({ where: { inventoryTrackingEnabled: true } }),
    prisma.stockMovement.groupBy({ by:["type"], where:{warehouseId:warehouse.id,createdAt:between(r)}, _sum:{quantityDelta:true}, _count:{_all:true} }),
    prisma.salesReturnItem.aggregate({ where:{restockable:true,salesReturn:{status:"POSTED",postedAt:between(r)}}, _sum:{quantity:true} }),
    prisma.supplierReturnItem.aggregate({ where:{supplierReturn:{status:"POSTED",postedAt:between(r)}}, _sum:{quantity:true} })
  ]);
  const value = sum(balances.map(b=>b.movingAverageCost.mul(b.onHand)));
  const products = balances.slice((page-1)*pageSize,page*pageSize).map(b=>({ productId:b.productId,name:b.product.name,sku:b.product.sku,category:b.product.category.name,onHand:b.onHand,onlineAllocated:b.onlineAllocated,onlineReserved:b.onlineReserved,offlineReserved:b.offlineReserved,onlineAvailable:b.onlineAllocated-b.onlineReserved,offlineAvailable:b.onHand-b.onlineAllocated-b.offlineReserved,lowStock:b.onHand<= (b.product.reorderPoint||0),...(finance?{movingAverageCost:b.movingAverageCost.toString(),valuation:m(b.movingAverageCost.mul(b.onHand))}:{}) }));
  return { period:r, valuationLabel:"Current", trackedProducts, physicalUnits:balances.reduce((n,b)=>n+b.onHand,0), onlineAllocated:balances.reduce((n,b)=>n+b.onlineAllocated,0), onlineReserved:balances.reduce((n,b)=>n+b.onlineReserved,0), offlineReserved:balances.reduce((n,b)=>n+b.offlineReserved,0), onlineAvailable:balances.reduce((n,b)=>n+b.onlineAllocated-b.onlineReserved,0), offlineAvailable:balances.reduce((n,b)=>n+b.onHand-b.onlineAllocated-b.offlineReserved,0), lowStockProducts:balances.filter(b=>b.onHand<=(b.product.reorderPoint||0)).length, sellableCustomerReturnUnits:returns._sum.quantity||0, supplierReturnIssueUnits:supplierIssues._sum.quantity||0, movements:movements.map(x=>({type:x.type,quantityDelta:x._sum.quantityDelta||0,count:x._count._all})), ...(finance?{currentValuation:m(value),valuationByCategory:[...new Set(balances.map(b=>b.product.category.name))].map(name=>({name,value:m(sum(balances.filter(b=>b.product.category.name===name).map(b=>b.movingAverageCost.mul(b.onHand))))}))}:{}), products, total:balances.length,page,pageSize };
}

export async function expenseReport(r: ReportRange) {
  const [posted, voided] = await Promise.all([prisma.expense.findMany({where:{status:"POSTED",incurredAt:between(r)},select:{number:true,amount:true,incurredAt:true,category:{select:{name:true}},description:true},orderBy:{incurredAt:"desc"}}),prisma.expense.count({where:{status:"CANCELLED",voidedAt:between(r)}})]);
  const byCategory = new Map<string,Prisma.Decimal>(), trend = new Map<string,Prisma.Decimal>();
  for(const x of posted){byCategory.set(x.category.name,(byCategory.get(x.category.name)||zero()).add(x.amount));const key=day(x.incurredAt).slice(0,7);trend.set(key,(trend.get(key)||zero()).add(x.amount));}
  return {period:r,total:m(sum(posted.map(x=>x.amount))),postedCount:posted.length,voidedDuringPeriod:voided,voidPolicy:"Voids restate the original expense period; cancelled entries are excluded.",byCategory:[...byCategory].map(([name,value])=>({name,value:m(value)})),trend:[...trend].sort().map(([date,value])=>({date,value:m(value)})),recent:posted.slice(0,20).map(x=>({...x,amount:m(x.amount)}))};
}
