import { Router } from "express";
import PDFDocument from "pdfkit";
import { requireWarehouseAuth, requireWarehousePermission, WarehouseRequest } from "../middleware/warehouseAuth";
import { cancelSalesOrder, confirmSalesOrder, convertQuotation, createCustomer, createQuotation, createSalesOrder, getCustomer, getQuotation, getSalesOrder, listCustomers, listQuotations, listSalesOrders, salesId, salesOverview, transitionQuotation, updateCustomer, updateQuotation, updateSalesOrder } from "../services/salesService";

const router = Router();
router.use(requireWarehouseAuth, requireWarehousePermission("sales.manage"));
const run = (work: (req: WarehouseRequest) => Promise<unknown>, status = 200) => async (req: WarehouseRequest, res: any, next: any) => { try { res.status(status).json(await work(req)); } catch (error) { next(error); } };
const routeId = (req: WarehouseRequest) => salesId(req.params.id);
const override = (req: WarehouseRequest) => req.user!.role === "SUPER_ADMIN";

router.get("/sales/overview", run(() => salesOverview()));
router.get("/customers", run((req) => listCustomers(req.query)));
router.post("/customers", run((req) => createCustomer(req.body, req.user!.userId), 201));
router.get("/customers/:id", run((req) => getCustomer(routeId(req))));
router.patch("/customers/:id", run((req) => updateCustomer(routeId(req), req.body, req.user!.userId)));

router.get("/quotations", run((req) => listQuotations(req.query)));
router.post("/quotations", run((req) => createQuotation(req.body, req.user!.userId, override(req)), 201));
router.get("/quotations/:id", run((req) => getQuotation(routeId(req))));
router.patch("/quotations/:id", run((req) => updateQuotation(routeId(req), req.body, req.user!.userId, override(req))));
router.post("/quotations/:id/issue", run((req) => transitionQuotation(routeId(req), "issue", req.user!.userId)));
router.post("/quotations/:id/accept", run((req) => transitionQuotation(routeId(req), "accept", req.user!.userId)));
router.post("/quotations/:id/reject", run((req) => transitionQuotation(routeId(req), "reject", req.user!.userId)));
router.post("/quotations/:id/cancel", run((req) => transitionQuotation(routeId(req), "cancel", req.user!.userId)));
router.post("/quotations/:id/convert", run((req) => convertQuotation(routeId(req), req.body, req.user!.userId)));
router.get("/quotations/:id/pdf", async (req: WarehouseRequest, res, next) => {
  try {
    const quote = await getQuotation(routeId(req));
    const customer = quote.status === "DRAFT" ? quote.customer : quote.customerSnapshot || quote.customer;
    const pdf = new PDFDocument({ margin: 44, size: "A4", info: { Title: `Quotation ${quote.number}`, Author: "Skyline" } });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${quote.number}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    pdf.pipe(res);
    pdf.font("Helvetica-Bold").fontSize(20).fillColor("#172b4d").text(process.env.SKYLINE_BUSINESS_NAME || "Skyline");
    pdf.moveDown(0.4).fontSize(15).text(`Quotation ${quote.number}`);
    if (quote.status === "DRAFT") pdf.fillColor("#a65b00").fontSize(13).text("DRAFT - not issued");
    pdf.fillColor("#111827").fontSize(10).moveDown().text(`Status: ${quote.status}`);
    pdf.text(`Issue date: ${quote.issueDate ? new Date(quote.issueDate).toLocaleDateString("en-LK") : "Not issued"}`);
    pdf.text(`Valid until: ${quote.expiresAt ? new Date(quote.expiresAt).toLocaleDateString("en-LK") : "Not set"}`);
    pdf.moveDown(0.5).text(`Customer: ${customer?.name || "Not specified"}`);
    if (customer?.code) pdf.text(`Reference: ${customer.code}`);
    if (customer?.phone) pdf.text(`Phone: ${customer.phone}`);
    if (customer?.email) pdf.text(`Email: ${customer.email}`);
    if (customer?.billingAddress) pdf.text(`Billing address: ${customer.billingAddress}`);
    pdf.moveDown().font("Helvetica-Bold").text("Product / SKU", 44, pdf.y, { width: 275 });
    for (const line of quote.items) {
      if (pdf.y > 710) pdf.addPage();
      const y = pdf.y;
      pdf.font("Helvetica").fontSize(9).text(`${line.productName}${line.sku ? ` / ${line.sku}` : ""}`, 44, y, { width: 270 });
      pdf.text(String(line.quantity), 320, y, { width: 45, align: "right" });
      pdf.text(`LKR ${line.unitPrice}`, 375, y, { width: 85, align: "right" });
      pdf.text(`LKR ${line.lineTotal}`, 468, y, { width: 85, align: "right" });
      pdf.y = Math.max(pdf.y, y + 28);
    }
    pdf.moveDown().font("Helvetica-Bold").fontSize(12).text(`Total: LKR ${quote.total}`, { align: "right" });
    if (quote.notes) pdf.moveDown().font("Helvetica").fontSize(10).text(`Notes: ${quote.notes}`);
    if (quote.terms) pdf.moveDown().font("Helvetica").fontSize(10).text(`Terms: ${quote.terms}`);
    pdf.end();
  } catch (error) { next(error); }
});

router.get("/sales-orders", run((req) => listSalesOrders(req.query)));
router.post("/sales-orders", run((req) => createSalesOrder(req.body, req.user!.userId, override(req)), 201));
router.get("/sales-orders/:id", run((req) => getSalesOrder(routeId(req))));
router.patch("/sales-orders/:id", run((req) => updateSalesOrder(routeId(req), req.body, req.user!.userId, override(req))));
router.post("/sales-orders/:id/confirm", run((req) => confirmSalesOrder(routeId(req), req.body?.idempotencyKey, req.user!.userId)));
router.post("/sales-orders/:id/cancel", run((req) => cancelSalesOrder(routeId(req), req.user!.userId)));
export default router;
