import { Router } from "express";
import { Prisma, Side } from "@prisma/client";
import { prisma } from "../prismaClient";
import { requireWarehouseAuth, requireWarehousePermission, WarehouseRequest } from "../middleware/warehouseAuth";
import { activateTracking, adjustStock, createTrackedProduct, getInventory, offlineAvailable, onlineAvailable, reconcile } from "../services/inventoryService";

const router = Router();
router.use(requireWarehouseAuth);
const read = requireWarehousePermission("inventory.read");
const manage = requireWarehousePermission("inventory.manage");
const finance = async (req: WarehouseRequest) => !!await prisma.rolePermission.findUnique({ where: { roleCode_permissionCode: { roleCode: req.user!.role as any, permissionCode: "finance.read" } } });
const pageOf = (value: unknown) => { const n = Number(value || 1); return Number.isInteger(n) && n > 0 && n <= 10000 ? n : null; };
const sizeOf = (value: unknown) => { const n = Number(value || 25); return Number.isInteger(n) && n > 0 && n <= 100 ? n : null; };
const problem = (error: any, next: any) => next(error);

router.get("/summary", read, async (req: WarehouseRequest, res, next) => {
  try {
    const [trackedProducts, publishedProducts, unpublishedProducts, balances, canSeeCost] = await Promise.all([
      prisma.product.count({ where: { inventoryTrackingEnabled: true } }),
      prisma.product.count({ where: { publicationEnabled: true } }),
      prisma.product.count({ where: { publicationEnabled: false } }),
      prisma.inventoryBalance.findMany({ include: { product: { select: { reorderPoint: true } } } }), finance(req),
    ]);
    const physicalUnits = balances.reduce((sum, balance) => sum + balance.onHand, 0);
    const lowStockProducts = balances.filter((balance) => offlineAvailable(balance) + onlineAvailable(balance) <= (balance.product.reorderPoint || 0)).length;
    const inventoryValue = balances.reduce((sum, balance) => sum.add(balance.movingAverageCost.mul(balance.onHand)), new Prisma.Decimal(0));
    res.json({ trackedProducts, publishedProducts, unpublishedProducts, physicalUnits, lowStockProducts, ...(canSeeCost ? { inventoryValue: inventoryValue.toDecimalPlaces(4).toString() } : {}) });
  } catch (error) { problem(error, next); }
});

router.get("/balances", read, async (req: WarehouseRequest, res, next) => {
  try {
    const page = pageOf(req.query.page), size = sizeOf(req.query.pageSize);
    if (!page || !size) return res.status(400).json({ message: "Invalid pagination" });
    const where: Prisma.InventoryBalanceWhereInput = {};
    if (req.query.warehouseId) {
      const id = Number(req.query.warehouseId);
      if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: "Invalid warehouse" });
      where.warehouseId = id;
    }
    const search = String(req.query.search || "").trim();
    const sku = String(req.query.sku || "").trim();
    if (search.length > 100 || sku.length > 64) return res.status(400).json({ message: "Invalid filter" });
    if (search || sku) where.product = { AND: [search ? { name: { contains: search } } : {}, sku ? { sku: { contains: sku } } : {}] };
    const [items, total, canSeeCost] = await Promise.all([
      prisma.inventoryBalance.findMany({ where, include: { product: { select: { id: true, name: true, sku: true, reorderPoint: true } }, warehouse: { select: { code: true } } }, orderBy: { id: "asc" }, skip: (page - 1) * size, take: size }),
      prisma.inventoryBalance.count({ where }), finance(req),
    ]);
    res.json({ page, pageSize: size, total, items: items.map((b) => ({ product: b.product, warehouse: b.warehouse.code, onHand: b.onHand, onlineAllocated: b.onlineAllocated, onlineReserved: b.onlineReserved, offlineReserved: b.offlineReserved, onlineAvailable: onlineAvailable(b), offlineAvailable: offlineAvailable(b), ...(canSeeCost ? { movingAverageCost: b.movingAverageCost.toString(), inventoryValue: b.movingAverageCost.mul(b.onHand).toString() } : {}) })) });
  } catch (error) { problem(error, next); }
});

router.get("/products/:productId", read, async (req: WarehouseRequest, res, next) => {
  try {
    const id = Number(req.params.productId);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: "Invalid product id" });
    const item = await getInventory(id);
    if (!await finance(req)) item.balances = item.balances.map(({ movingAverageCost, ...balance }) => balance as any);
    res.json(item);
  } catch (error) { problem(error, next); }
});

router.get("/movements", read, async (req: WarehouseRequest, res, next) => {
  try {
    const page = pageOf(req.query.page), size = sizeOf(req.query.pageSize);
    if (!page || !size) return res.status(400).json({ message: "Invalid pagination" });
    const where: Prisma.StockMovementWhereInput = {};
    if (req.query.type) {
      const movementType = String(req.query.type);
      if (!["OPENING", "RECEIPT", "SALE", "RETURN", "ADJUSTMENT", "REVERSAL", "SUPPLIER_RETURN"].includes(movementType)) return res.status(400).json({ message: "Invalid movement type" });
      where.type = movementType as Prisma.EnumMovementTypeFilter["equals"];
    }
    if (req.query.reason) {
      const reason = String(req.query.reason).trim();
      if (!reason || reason.length > 100) return res.status(400).json({ message: "Invalid reason filter" });
      where.reason = { contains: reason };
    }
    if (req.query.productId) {
      const id = Number(req.query.productId);
      if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: "Invalid product id" });
      where.productId = id;
    }
    if (req.query.warehouseId) {
      const id = Number(req.query.warehouseId);
      if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: "Invalid warehouse id" });
      where.warehouseId = id;
    }
    if (req.query.from || req.query.to) {
      const from = req.query.from ? new Date(String(req.query.from)) : undefined;
      const to = req.query.to ? new Date(String(req.query.to)) : undefined;
      if ((from && isNaN(from.getTime())) || (to && isNaN(to.getTime()))) return res.status(400).json({ message: "Invalid date" });
      where.createdAt = { gte: from, lte: to };
    }
    const [items, total, canSeeCost] = await Promise.all([prisma.stockMovement.findMany({ where, include: { product: { select: { name: true } }, actor: { select: { firstName: true, lastName: true } } }, orderBy: { id: "desc" }, skip: (page - 1) * size, take: size }), prisma.stockMovement.count({ where }), finance(req)]);
    res.json({ page, pageSize: size, total, items: items.map((m) => ({ id: String(m.id), productId: m.productId, productName: m.product.name, warehouseId: m.warehouseId, type: m.type, quantityDelta: m.quantityDelta, sourceType: m.sourceType, sourceId: m.sourceId, reason: m.reason, actorId: m.actorId, actorName: m.actor ? `${m.actor.firstName} ${m.actor.lastName}` : null, createdAt: m.createdAt, ...(canSeeCost ? { unitCost: m.unitCost.toString(), valueDelta: m.valueDelta.toString() } : {}) })) });
  } catch (error) { problem(error, next); }
});

router.get("/low-stock", read, async (req: WarehouseRequest, res, next) => {
  try {
    const balances = await prisma.inventoryBalance.findMany({ where: { product: { inventoryTrackingEnabled: true } }, include: { product: { select: { id: true, name: true, sku: true, reorderPoint: true } } } });
    res.json({ items: balances.filter((b) => offlineAvailable(b) + onlineAvailable(b) <= (b.product.reorderPoint || 0)).map((b) => ({ product: b.product, onHand: b.onHand, onlineAvailable: onlineAvailable(b), offlineAvailable: offlineAvailable(b) })) });
  } catch (error) { problem(error, next); }
});

router.get("/reconciliation", requireWarehousePermission("inventory.manage"), async (_req, res, next) => {
  try { res.json(await reconcile()); } catch (error) { problem(error, next); }
});

router.post("/opening-stock", manage, async (req: WarehouseRequest, res, next) => {
  try { const result = await activateTracking({ ...req.body, actorId: req.user!.userId }); const { movingAverageCost, ...publicResult } = result; res.status(201).json(await finance(req) ? result : publicResult); }
  catch (error) { problem(error, next); }
});
router.post("/products", manage, async (req: WarehouseRequest, res, next) => {
  try { res.status(201).json(await createTrackedProduct({ ...req.body, actorId: req.user!.userId })); }
  catch (error) { problem(error, next); }
});
router.post("/adjustments", manage, async (req: WarehouseRequest, res, next) => {
  try { const result = await adjustStock({ ...req.body, actorId: req.user!.userId }); const { movingAverageCost, ...publicResult } = result; res.status(201).json(await finance(req) ? result : publicResult); }
  catch (error) { problem(error, next); }
});

export default router;
