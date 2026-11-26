import { Router } from "express";
import PDFDocument from "pdfkit";
import { requireWarehouseAuth, requireWarehousePermission, WarehouseRequest } from "../middleware/warehouseAuth";
import { createSupplier, getSupplier, listSuppliers, purchasingId, setSupplierStatus, updateSupplier, createPurchaseOrder, getPurchaseOrder, listPurchaseOrders, transitionPurchaseOrder, updatePurchaseOrder, postGoodsReceipt, getGoodsReceipt, listGoodsReceipts, purchasingOverview, listPurchasingWarehouses } from "../services/purchasingService";

const router = Router();
router.use(requireWarehouseAuth, requireWarehousePermission("purchasing.manage"));
const run = (work: (req: WarehouseRequest) => Promise<unknown>, status = 200) => async (req: WarehouseRequest, res: any, next: any) => { try { res.status(status).json(await work(req)); } catch (error) { next(error); } };
const routeId = (req: WarehouseRequest) => purchasingId(req.params.id);

router.get("/suppliers", run((req) => listSuppliers(req.query)));
router.post("/suppliers", run((req) => createSupplier(req.body, req.user!.userId), 201));
router.get("/suppliers/:id", run((req) => getSupplier(routeId(req))));
router.patch("/suppliers/:id", run((req) => updateSupplier(routeId(req), req.body, req.user!.userId)));
router.patch("/suppliers/:id/status", run((req) => setSupplierStatus(routeId(req), req.body?.isActive, req.user!.userId)));
router.get("/suppliers/:id/purchase-orders", run((req) => listPurchaseOrders({ ...req.query, supplierId: routeId(req) })));

router.get("/purchasing/overview", run(() => purchasingOverview()));
router.get("/purchasing/warehouses", run(() => listPurchasingWarehouses()));
router.get("/purchase-orders", run((req) => listPurchaseOrders(req.query)));
router.post("/purchase-orders", run((req) => createPurchaseOrder(req.body, req.user!.userId), 201));
router.get("/purchase-orders/:id", run((req) => getPurchaseOrder(routeId(req))));
router.patch("/purchase-orders/:id", run((req) => updatePurchaseOrder(routeId(req), req.body, req.user!.userId)));
router.post("/purchase-orders/:id/confirm", run((req) => transitionPurchaseOrder(routeId(req), "confirm", req.user!.userId)));
router.post("/purchase-orders/:id/cancel", run((req) => transitionPurchaseOrder(routeId(req), "cancel", req.user!.userId)));
router.get("/purchase-orders/:id/receipts", run((req) => listGoodsReceipts({ ...req.query, purchaseOrderId: routeId(req) })));
router.get("/purchase-orders/:id/pdf", async (req: WarehouseRequest, res, next) => {
  try {
    const order = await getPurchaseOrder(routeId(req));
    const supplier = order.status !== "DRAFT" && order.supplierSnapshot && typeof order.supplierSnapshot === "object" && !Array.isArray(order.supplierSnapshot) ? order.supplierSnapshot as Record<string, any> : order.supplier;
    const pdf = new PDFDocument({ margin: 44, size: "A4", info: { Title: `Purchase Order ${order.number}`, Author: "Skyline" } });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${order.number}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    pdf.pipe(res);
    pdf.font("Helvetica-Bold").fontSize(20).fillColor("#172b4d").text(process.env.SKYLINE_BUSINESS_NAME || "Skyline");
    pdf.moveDown(0.4).fontSize(15).text(`Purchase Order ${order.number}`);
    if (order.status === "DRAFT") pdf.fillColor("#a65b00").fontSize(13).text("DRAFT — not confirmed");
    pdf.fillColor("#111827").fontSize(10).moveDown().text(`Order date: ${new Date(order.orderDate).toLocaleDateString("en-LK")}`);
    pdf.text(`Expected delivery: ${order.expectedDeliveryDate ? new Date(order.expectedDeliveryDate).toLocaleDateString("en-LK") : "Not specified"}`);
    pdf.text(`Supplier: ${supplier.name}${supplier.code ? ` (${supplier.code})` : ""}`);
    if (supplier.contactPerson) pdf.text(`Contact: ${supplier.contactPerson}`);
    if (supplier.email) pdf.text(`Email: ${supplier.email}`);
    if (supplier.phone) pdf.text(`Phone: ${supplier.phone}`);
    if (supplier.address) pdf.text(`Address: ${supplier.address}`);
    pdf.text(`Delivery warehouse: ${order.warehouse?.name || "Not specified"}`);
    if (order.supplierReference) pdf.text(`Supplier reference: ${order.supplierReference}`);
    pdf.moveDown().fontSize(10).text("Product / SKU", 44, pdf.y, { continued: true, width: 280 }).text("Qty", { continued: true, width: 55 }).text("Unit cost", { continued: true, width: 90 }).text("Line total");
    pdf.moveDown(0.3);
    for (const line of order.items) {
      if (pdf.y > 710) pdf.addPage();
      const rowY = pdf.y;
      pdf.text(`${line.productName}${line.sku ? ` / ${line.sku}` : ""}`, 44, rowY, { width: 280 });
      pdf.text(String(line.quantity), 330, rowY, { width: 48, align: "right" });
      pdf.text(`LKR ${line.unitCost}`, 386, rowY, { width: 82, align: "right" });
      pdf.text(`LKR ${line.lineTotal}`, 475, rowY, { width: 75, align: "right" });
      pdf.y = Math.max(pdf.y, rowY + 24);
    }
    pdf.moveDown().fontSize(12).text(`Subtotal / total: LKR ${order.total}`, { align: "right" });
    if (order.notes) pdf.moveDown().fontSize(10).text(`Notes: ${order.notes}`);
    pdf.moveDown().fontSize(8).fillColor("#6b7280").text("Phase 5 policy: no tax, discount, freight or landed-cost allocation is included.");
    pdf.text(`Generated: ${new Date().toLocaleString("en-LK")}`);
    pdf.end();
  } catch (error) { next(error); }
});

router.get("/goods-receipts", run((req) => listGoodsReceipts(req.query)));
router.post("/goods-receipts", run((req) => postGoodsReceipt(req.body, req.user!.userId), 201));
router.get("/goods-receipts/:id", run((req) => getGoodsReceipt(routeId(req))));

export default router;
