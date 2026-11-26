import { Router } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../prismaClient";
import { requireWarehouseAuth, requireWarehousePermission } from "../middleware/warehouseAuth";
import { uploadProductImages } from "../middleware/uploadMiddleware";
import { handleCreateProduct, handleUpdateProduct } from "../controllers/productController";

const router = Router();
router.use(requireWarehouseAuth, requireWarehousePermission("inventory.read"));
const idOf = (value: unknown) => { const id = Number(value); return Number.isSafeInteger(id) && id > 0 ? id : null; };
const select = { id: true, slug: true, name: true, description: true, price: true, originalPrice: true, type: true, condition: true, image: true, mainYear: true, sku: true, barcode: true, supplierPartNumber: true, oemPartNumber: true, unitOfMeasure: true, reorderPoint: true, inventoryTrackingEnabled: true, publicationEnabled: true, availabilityStatus: true, brandId: true, modelId: true, categoryId: true, brand: { select: { name: true } }, model: { select: { name: true } }, category: { select: { name: true } }, fitments: true, images: true, balances: { select: { onHand: true, onlineAllocated: true, onlineReserved: true, offlineReserved: true } } } satisfies Prisma.ProductSelect;

router.get("/", async (req, res, next) => {
  try {
    const page = Number(req.query.page || 1), pageSize = Number(req.query.pageSize || 25);
    if (!Number.isInteger(page) || page < 1 || page > 10000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) return res.status(400).json({ message: "Invalid pagination" });
    const search = String(req.query.search || "").trim();
    if (search.length > 100) return res.status(400).json({ message: "Invalid search" });
    const where: Prisma.ProductWhereInput = search ? { OR: [{ name: { contains: search } }, { sku: { contains: search } }, { slug: { contains: search } }] } : {};
    if (req.query.tracked === "true" || req.query.tracked === "false") where.inventoryTrackingEnabled = req.query.tracked === "true";
    if (req.query.published === "true" || req.query.published === "false") where.publicationEnabled = req.query.published === "true";
    const [items, total] = await Promise.all([prisma.product.findMany({ where, select, orderBy: { id: "desc" }, skip: (page - 1) * pageSize, take: pageSize }), prisma.product.count({ where })]);
    res.json({ items: items.map((p) => ({ ...p, price: p.price.toString(), originalPrice: p.originalPrice?.toString() ?? null, onHand: p.balances.reduce((n, b) => n + b.onHand, 0), offlineAvailable: p.balances.reduce((n, b) => n + b.onHand - b.onlineAllocated - b.offlineReserved, 0) })), total, page, pageSize });
  } catch (error) { next(error); }
});
router.get("/:id", async (req, res, next) => {
  try {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid product id" });
    const product = await prisma.product.findUnique({ where: { id }, select });
    if (!product) return res.status(404).json({ message: "Product not found" });
    res.json({ ...product, price: product.price.toString(), originalPrice: product.originalPrice?.toString() ?? null });
  } catch (error) { next(error); }
});
const validCatalogInput = (req: { body: any }, res: any, next: any) => {
  const sku = String(req.body?.sku || "").trim();
  const reorderPoint = req.body?.reorderPoint;
  if ((sku && !/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(sku)) || (reorderPoint !== undefined && (!Number.isInteger(Number(reorderPoint)) || Number(reorderPoint) < 0))) return res.status(400).json({ message: "Invalid SKU or reorder point" });
  next();
};
router.post("/", requireWarehousePermission("inventory.manage"), uploadProductImages, validCatalogInput, (req, res, next) => { req.body.publicationEnabled = false; return handleCreateProduct(req, res, next); });
router.put("/:id", requireWarehousePermission("inventory.manage"), uploadProductImages, validCatalogInput, async (req, res, next) => {
  try {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid product id" });
    const current = await prisma.product.findUnique({ where: { id }, select: { sku: true, inventoryTrackingEnabled: true } });
    if (!current) return res.status(404).json({ message: "Product not found" });
    if (current.inventoryTrackingEnabled && req.body.sku && String(req.body.sku).trim().toUpperCase() !== current.sku) return res.status(409).json({ message: "Tracked product SKU cannot be changed" });
    delete req.body.publicationEnabled;
    return handleUpdateProduct(req, res, next);
  } catch (error) { next(error); }
});
export default router;
