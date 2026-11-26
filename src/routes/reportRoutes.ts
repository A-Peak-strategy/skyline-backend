import { Router } from "express";
import { UserRole } from "@prisma/client";
import { prisma } from "../prismaClient";
import { requireWarehouseAuth, requireWarehousePermission, WarehouseRequest } from "../middleware/warehouseAuth";
import { currentReceivables, expenseReport, inventoryReport, profitLoss, purchasingReport, reportRange, salesReport } from "../services/reportingService";

const router = Router();
router.use(requireWarehouseAuth);
const run = (work: (req: WarehouseRequest) => Promise<unknown>) => async (req: WarehouseRequest, res: any, next: any) => { try { res.json(await work(req)); } catch (error) { next(error); } };
const finance = requireWarehousePermission("finance.read"), sales = requireWarehousePermission("sales.manage"), purchasing = requireWarehousePermission("purchasing.manage"), inventory = requireWarehousePermission("inventory.read");
const hasFinance = async (req: WarehouseRequest) => !!await prisma.rolePermission.findUnique({ where: { roleCode_permissionCode: { roleCode: req.user!.role as UserRole, permissionCode: "finance.read" } } });
const paging = (q: any) => { const page = Number(q.page || 1), pageSize = Number(q.pageSize || 25); if (!Number.isInteger(page) || page < 1 || page > 10000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw Object.assign(new Error("Invalid pagination"), { status: 400 }); return { page, pageSize }; };

router.get("/dashboard", requireWarehousePermission("warehouse.read"), run(async req => {
  const r = reportRange(req.query), role = req.user!.role;
  const grants = await prisma.rolePermission.findMany({ where: { roleCode: role as UserRole }, select: { permissionCode: true } });
  const can = (p: string) => grants.some(x => x.permissionCode === p);
  const [stock, sold, bought, financial] = await Promise.all([
    can("inventory.read") ? inventoryReport(r, can("finance.read"), 1, 1) : null,
    can("sales.manage") ? salesReport(r) : null,
    can("purchasing.manage") ? purchasingReport(r) : null,
    can("finance.read") ? profitLoss(r) : null
  ]);
  return { period:r, inventory:stock && {trackedProducts:stock.trackedProducts,physicalUnits:stock.physicalUnits,onlineAllocated:stock.onlineAllocated,offlineAvailable:stock.offlineAvailable,lowStockProducts:stock.lowStockProducts,...(can("finance.read")?{currentValuation:stock.currentValuation}:{})}, sales:sold && {invoiceCount:sold.invoiceCount,netSales:sold.netSales,recordedPayments:sold.recordedPayments,customerReturns:sold.customerReturns,currentReceivables:sold.currentReceivables}, purchasing:bought && {purchaseOrders:bought.purchaseOrders,receivedValue:bought.receivedValue,outstandingDeliveryQuantity:bought.outstandingDeliveryQuantity}, finance:financial && {grossProfit:financial.grossProfit,operatingExpenses:financial.operatingExpenses,operatingProfit:financial.operatingProfit} };
}));
router.get("/sales", sales, run(req => salesReport(reportRange(req.query))));
router.get("/purchasing", purchasing, run(req => purchasingReport(reportRange(req.query))));
router.get("/inventory", inventory, run(async req => { const p = paging(req.query); return inventoryReport(reportRange(req.query), await hasFinance(req), p.page, p.pageSize); }));
router.get("/financials", finance, run(async req => { const r=reportRange(req.query); const [sales,purchasing,receivables]=await Promise.all([salesReport(r),purchasingReport(r),currentReceivables()]); return {period:r,grossSales:sales.grossSales,creditNotes:sales.creditNotes,netSales:sales.netSales,recordedPayments:sales.recordedPayments,refunds:sales.refunds,receivables,purchasing:{receivedValue:purchasing.receivedValue,supplierReturnClaim:purchasing.supplierReturnClaim,supplierClaimsStatus:purchasing.supplierClaimsStatus}}; }));
router.get("/profit-loss", finance, run(req => profitLoss(reportRange(req.query))));
router.get("/expenses", finance, run(req => expenseReport(reportRange(req.query))));

const cell = (value: unknown) => { let text = String(value ?? ""); if (/^[\s]*[=+\-@\t\r]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"','""')}"`; };
const csv = (rows: unknown[][]) => "\uFEFF" + rows.map(row => row.map(cell).join(",")).join("\r\n") + "\r\n";
router.get("/export", async (req: WarehouseRequest, res, next) => {
  try {
    const kind = String(req.query.report || ""), r = reportRange(req.query);
    const guard: Record<string,string> = { sales:"sales.manage", purchasing:"purchasing.manage", inventory:"finance.read", expenses:"finance.read", "profit-loss":"finance.read" };
    if (!guard[kind]) throw Object.assign(new Error("Invalid report"), { status:400 });
    const allowed = await prisma.rolePermission.findUnique({where:{roleCode_permissionCode:{roleCode:req.user!.role as UserRole,permissionCode:guard[kind]}}});
    if (!allowed) return res.status(403).json({message:"Forbidden"});
    let rows: unknown[][] = [["Skyline",kind,"From",r.from,"To",r.to,"Asia/Colombo"]];
    if(kind==="sales"){const x=await salesReport(r);rows.push(["Metric","Value"],["Gross sales",x.grossSales],["Credit notes",x.creditNotes],["Net sales",x.netSales],["Invoices",x.invoiceCount],["Recorded payments",x.recordedPayments],["Refunds",x.refunds],["Current outstanding",x.currentReceivables.outstanding],["Product","Gross units","Returned units","Net units","Gross sales"],...x.byProduct.map(p=>[p.name,p.grossUnits,p.returnedUnits,p.netUnits,p.grossSales]));}
    if(kind==="purchasing"){const x=await purchasingReport(r);rows.push(["Metric","Value"],["Orders",x.purchaseOrders],["Received value",x.receivedValue],["Received units",x.receivedQuantity],["Supplier return units",x.returnedQuantity],["Unsettled claim",x.supplierReturnClaim],["Supplier","Received value"],...x.bySupplier.map(s=>[s.name,s.value]));}
    if(kind==="inventory"){const first=await inventoryReport(r,true,1,100);rows.push(["Current inventory valuation",first.currentValuation],["Product","SKU","Category","On hand","Average cost","Valuation"]);for(let page=1;page<=Math.ceil(first.total/100);page++){const x=page===1?first:await inventoryReport(r,true,page,100);rows.push(...x.products.map(p=>[p.name,p.sku,p.category,p.onHand,p.movingAverageCost,p.valuation]));}}
    if(kind==="expenses"){const x=await expenseReport(r);rows.push(["Posted expenses",x.total],["Voided during period",x.voidedDuringPeriod],["Category","Amount"],...x.byCategory.map(c=>[c.name,c.value]));}
    if(kind==="profit-loss"){const x=await profitLoss(r);rows.push(["Gross sales",x.grossSales],["Credit notes",x.creditNotes],["Net sales",x.netSales],["Gross COGS",x.grossCogs],["Sellable return cost reversal",x.sellableReturnCostReversal],["Net COGS",x.netCogs],["Gross profit",x.grossProfit],["Operating expenses",x.operatingExpenses],["Inventory losses",x.inventoryLosses],["Inventory gains",x.inventoryGains],["Operating profit",x.operatingProfit],["Supplier variance disclosure",x.supplierCostVariance]);}
    res.setHeader("Content-Type","text/csv; charset=utf-8");res.setHeader("Content-Disposition",`attachment; filename="skyline-${kind}-${r.from}-${r.to}.csv"`);res.setHeader("Cache-Control","no-store");res.send(csv(rows));
  } catch(error){next(error);}
});
export default router;
