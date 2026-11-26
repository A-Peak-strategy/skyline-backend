import { Router } from "express";
import PDFDocument from "pdfkit";
import { requireWarehouseAuth, requireWarehousePermission, WarehouseRequest } from "../middleware/warehouseAuth";
import { billingId, fulfillSalesOrder, getInvoice, getInvoiceCost, getPayment, listInvoicePayments, listInvoices, recordPayment } from "../services/billingService";

const router = Router();
router.use(requireWarehouseAuth, requireWarehousePermission("sales.manage"));
const run = (work: (req: WarehouseRequest) => Promise<unknown>, status = 200) => async (req: WarehouseRequest, res: any, next: any) => { try { res.status(status).json(await work(req)); } catch (error) { next(error); } };
const routeId = (req: WarehouseRequest) => billingId(req.params.id);
const business = () => process.env.SKYLINE_BUSINESS_NAME || "Skyline";
const pdfHeaders = (res: any, filename: string) => { res.setHeader("Content-Type", "application/pdf"); res.setHeader("Content-Disposition", `attachment; filename="${filename}"`); res.setHeader("Cache-Control", "private, no-store"); };
const lkr = (value: string) => `LKR ${Number(value).toLocaleString("en-LK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

router.post("/sales-orders/:id/fulfill", run((req) => fulfillSalesOrder(routeId(req), req.body?.idempotencyKey, req.user!.userId)));
router.get("/invoices", run((req) => listInvoices(req.query)));
router.get("/invoices/:id", run((req) => getInvoice(routeId(req))));
router.get("/invoices/:id/cost", requireWarehousePermission("finance.read"), run((req) => getInvoiceCost(routeId(req))));
router.get("/invoices/:id/payments", run((req) => listInvoicePayments(routeId(req))));
router.post("/invoices/:id/payments", run((req) => recordPayment(routeId(req), req.body, req.user!.userId), 201));
router.get("/payments/:id", run((req) => getPayment(routeId(req))));

router.get("/invoices/:id/pdf", async (req: WarehouseRequest, res, next) => {
  try {
    const invoice = await getInvoice(routeId(req));
    const customer = invoice.customerSnapshot && typeof invoice.customerSnapshot === "object" && !Array.isArray(invoice.customerSnapshot) ? invoice.customerSnapshot as Record<string, any> : invoice.customer;
    const pdf = new PDFDocument({ margin: 44, size: "A4", info: { Title: `Sales Invoice ${invoice.number}`, Author: "Skyline" } });
    pdfHeaders(res, `${invoice.number}.pdf`);
    pdf.pipe(res);
    pdf.font("Helvetica-Bold").fontSize(20).fillColor("#172b4d").text(business());
    pdf.moveDown(0.4).fontSize(16).text(`Sales Invoice ${invoice.number}`);
    pdf.fillColor("#111827").font("Helvetica").fontSize(10).moveDown().text(`Issued: ${new Date(invoice.postedAt).toLocaleDateString("en-LK")}`);
    pdf.text(`Sales order: ${invoice.salesOrder.number}`);
    pdf.text(`Customer: ${customer?.name || "Not specified"}${customer?.code ? ` (${customer.code})` : ""}`);
    if (customer?.email) pdf.text(`Email: ${customer.email}`);
    if (customer?.phone) pdf.text(`Phone: ${customer.phone}`);
    if (customer?.billingAddress) pdf.text(`Billing address: ${customer.billingAddress}`);
    pdf.moveDown().font("Helvetica-Bold").text("Product / SKU", 44, pdf.y, { width: 280 });
    for (const line of invoice.items) {
      if (pdf.y > 710) pdf.addPage();
      const y = pdf.y;
      pdf.font("Helvetica").fontSize(9).text(`${line.productName}${line.sku ? ` / ${line.sku}` : ""}`, 44, y, { width: 270 });
      pdf.text(String(line.quantity), 320, y, { width: 45, align: "right" });
      pdf.text(lkr(line.unitPrice), 375, y, { width: 85, align: "right" });
      pdf.text(lkr(line.lineTotal), 468, y, { width: 85, align: "right" });
      pdf.y = Math.max(pdf.y, y + 28);
    }
    pdf.moveDown().font("Helvetica-Bold").fontSize(12).text(`Subtotal / total: ${lkr(invoice.total)}`, { align: "right" });
    pdf.font("Helvetica").fontSize(10).text(`Credit notes: ${lkr(invoice.creditAmount)}`, { align: "right" });
    pdf.text(`Net invoice value: ${lkr(invoice.netInvoiceTotal)}`, { align: "right" });
    pdf.font("Helvetica").fontSize(10).text(`Recorded payments: ${lkr(invoice.paidAmount)}`, { align: "right" });
    pdf.text(`Recorded refunds: ${lkr(invoice.refundAmount)}`, { align: "right" });
    pdf.text(`Outstanding: ${lkr(invoice.outstanding)}`, { align: "right" });
    pdf.text(`Refundable excess: ${lkr(invoice.refundableExcess)}`, { align: "right" });
    if (invoice.salesOrder.notes) pdf.moveDown().text(`Notes: ${invoice.salesOrder.notes}`);
    if (process.env.SKYLINE_PAYMENT_INSTRUCTIONS) pdf.moveDown().text(`Payment instructions: ${process.env.SKYLINE_PAYMENT_INSTRUCTIONS}`);
    pdf.moveDown().fontSize(8).fillColor("#6b7280").text("Amounts are in LKR. No tax or discount calculation is included.");
    pdf.end();
  } catch (error) { next(error); }
});

router.get("/payments/:id/receipt", async (req: WarehouseRequest, res, next) => {
  try {
    const payment = await getPayment(routeId(req));
    const customer = payment.invoice.customerSnapshot && typeof payment.invoice.customerSnapshot === "object" && !Array.isArray(payment.invoice.customerSnapshot) ? payment.invoice.customerSnapshot as Record<string, any> : null;
    const pdf = new PDFDocument({ margin: 44, size: "A4", info: { Title: `Payment Receipt ${payment.number}`, Author: "Skyline" } });
    pdfHeaders(res, `${payment.number}.pdf`);
    pdf.pipe(res);
    pdf.font("Helvetica-Bold").fontSize(20).fillColor("#172b4d").text(business());
    pdf.moveDown(0.4).fontSize(16).text(`Payment Receipt ${payment.number}`);
    pdf.fillColor("#111827").font("Helvetica").fontSize(10).moveDown().text(`Recorded: ${new Date(payment.paidAt).toLocaleString("en-LK")}`);
    pdf.text(`Customer: ${customer?.name || "Not specified"}`);
    pdf.text(`Sales invoice: ${payment.invoice.number}`);
    pdf.text(`Sales order: ${payment.invoice.salesOrder.number}`);
    pdf.moveDown().font("Helvetica-Bold").fontSize(13).text(`Amount received: ${lkr(payment.amount)}`);
    pdf.font("Helvetica").fontSize(10).text(`Method: ${payment.method.replaceAll("_", " ")}`);
    if (payment.reference) pdf.text(`Reference: ${payment.reference}`);
    if (payment.notes) pdf.text(`Notes: ${payment.notes}`);
    if (payment.receivedBy) pdf.text(`Recorded by: ${payment.receivedBy.firstName} ${payment.receivedBy.lastName}`);
    pdf.moveDown().text(`Remaining invoice balance after this payment: ${lkr(payment.balanceAfter)}`);
    pdf.moveDown().fontSize(8).fillColor("#6b7280").text("This receipt acknowledges a staff-recorded payment; external bank or card settlement is not independently verified by Skyline.");
    pdf.end();
  } catch (error) { next(error); }
});
export default router;
