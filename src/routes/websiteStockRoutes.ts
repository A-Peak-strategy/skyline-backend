import { Router } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../prismaClient";
import { requireWarehouseAuth, requireWarehousePermission, WarehouseRequest } from "../middleware/warehouseAuth";
import { setWebsiteAllocation } from "../services/inventoryService";

const router = Router();
router.use(requireWarehouseAuth, requireWarehousePermission("inventory.read"));
const productSelect = { id: true, name: true, sku: true, price: true, image: true, inventoryTrackingEnabled: true, publicationEnabled: true, availabilityStatus: true, images: { select: { url: true, isPrimary: true }, orderBy: { id: "asc" as const } }, balances: { where: { warehouse: { code: "MAIN" } }, select: { onHand: true, onlineAllocated: true, onlineReserved: true, offlineReserved: true } } } satisfies Prisma.ProductSelect;
const mapProduct = (product: any) => {
  const balance = product.balances[0];
  return { productId: product.id, name: product.name, sku: product.sku, image: product.images.find((image: any) => image.isPrimary)?.url || product.images[0]?.url || product.image, price: product.price.toString(), inventoryTrackingEnabled: product.inventoryTrackingEnabled, publicationEnabled: product.publicationEnabled, availabilityStatus: product.availabilityStatus, onHand: balance?.onHand || 0, onlineAllocated: balance?.onlineAllocated || 0, onlineReserved: balance?.onlineReserved || 0, onlineAvailable: balance ? balance.onlineAllocated - balance.onlineReserved : 0, offlineAvailable: balance ? balance.onHand - balance.onlineAllocated - balance.offlineReserved : 0 };
};
const idOf = (value: unknown) => { const id = Number(value); return Number.isSafeInteger(id) && id > 0 ? id : null; };

router.get("/", async (req, res, next) => {
  try {
    const page = Number(req.query.page || 1), pageSize = Number(req.query.pageSize || 25), search = String(req.query.search || "").trim();
    if (!Number.isInteger(page) || page < 1 || page > 10000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 || search.length > 100) return res.status(400).json({ message: "Invalid list filter" });
    const where: Prisma.ProductWhereInput = search ? { OR: [{ name: { contains: search } }, { sku: { contains: search } }] } : {};
    const [items, total] = await Promise.all([prisma.product.findMany({ where, select: productSelect, orderBy: { id: "desc" }, skip: (page - 1) * pageSize, take: pageSize }), prisma.product.count({ where })]);
    res.json({ items: items.map(mapProduct), total, page, pageSize });
  } catch (error) { next(error); }
});
router.get("/:productId", async (req, res, next) => {
  try {
    const productId = idOf(req.params.productId);
    if (!productId) return res.status(400).json({ message: "Invalid product ID" });
    const product = await prisma.product.findUnique({ where: { id: productId }, select: productSelect });
    if (!product) return res.status(404).json({ message: "Product not found" });
    res.json(mapProduct(product));
  } catch (error) { next(error); }
});
router.put("/:productId", requireWarehousePermission("allocation.manage"), async (req: WarehouseRequest, res, next) => {
  try {
    const productId = idOf(req.params.productId);
    if (!productId) return res.status(400).json({ message: "Invalid product ID" });
    if (!req.body || typeof req.body !== "object" || Object.keys(req.body).some((key) => !["allocatedQuantity", "publicationEnabled", "idempotencyKey"].includes(key))) return res.status(400).json({ message: "Invalid website allocation request" });
    res.json(await setWebsiteAllocation({ productId, allocatedQuantity: req.body.allocatedQuantity, publicationEnabled: req.body.publicationEnabled, idempotencyKey: req.body.idempotencyKey, actorId: req.user!.userId }));
  } catch (error) { next(error); }
});
export default router;
