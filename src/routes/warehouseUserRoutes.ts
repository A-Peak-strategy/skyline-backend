import { Router } from "express";
import bcrypt from "bcryptjs";
import { Prisma, UserRole } from "@prisma/client";
import { prisma } from "../prismaClient";
import { requireWarehouseAuth, requireWarehousePermission, WarehouseRequest } from "../middleware/warehouseAuth";
import { publicUser } from "../services/warehouseAuthService";

const router = Router();
router.use(requireWarehouseAuth, requireWarehousePermission("users.manage"));
const allowed: UserRole[] = ["SUPER_ADMIN", "WAREHOUSE_MANAGER", "WAREHOUSE_CLERK", "VIEWER"];
const parseId = (value: string) => { const id = Number(value); return Number.isSafeInteger(id) && id > 0 ? id : null; };
const nameOk = (value: unknown) => typeof value === "string" && value.trim().length > 0 && value.length <= 100;
const emailOk = (value: unknown) => typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;

router.get("/", async (_req, res, next) => {
  try { res.json({ users: (await prisma.user.findMany({ orderBy: { id: "asc" }, take: 200 })).map(publicUser) }); }
  catch (error) { next(error); }
});
router.get("/:id", async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid user id" });
    const user = await prisma.user.findUnique({ where: { id } });
    return user ? res.json({ user: publicUser(user) }) : res.status(404).json({ message: "User not found" });
  } catch (error) { next(error); }
});
router.post("/", async (req: WarehouseRequest, res, next) => {
  try {
    const { firstName, lastName, email, password, role } = req.body || {};
    if (!nameOk(firstName) || !nameOk(lastName) || !emailOk(email) || typeof password !== "string" || password.length < 12 || !allowed.includes(role)) return res.status(400).json({ message: "Invalid employee data" });
    const user = await prisma.user.create({ data: { firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim().toLowerCase(), password: await bcrypt.hash(password, 12), role } });
    await prisma.auditLog.create({ data: { actorId: req.user!.userId, action: "user.created", entityType: "User", entityId: String(user.id), detail: { role } } });
    res.status(201).json({ user: publicUser(user) });
  } catch (error) { next(error); }
});
router.patch("/:id", async (req: WarehouseRequest, res, next) => {
  try {
    const id = parseId(req.params.id);
    const { firstName, lastName } = req.body || {};
    if (!id || !nameOk(firstName) || !nameOk(lastName) || Object.keys(req.body).some((key) => !["firstName", "lastName"].includes(key))) return res.status(400).json({ message: "Invalid employee data" });
    const user = await prisma.user.update({ where: { id }, data: { firstName: firstName.trim(), lastName: lastName.trim() } });
    await prisma.auditLog.create({ data: { actorId: req.user!.userId, action: "user.updated", entityType: "User", entityId: String(id) } });
    res.json({ user: publicUser(user) });
  } catch (error) { next(error); }
});

async function change(req: WarehouseRequest, res: any, next: any, kind: "role" | "status") {
  try {
    const id = parseId(req.params.id);
    const role = req.body?.role as UserRole;
    const isActive = req.body?.isActive;
    if (!id || id === req.user!.userId || (kind === "role" ? !allowed.includes(role) : typeof isActive !== "boolean")) return res.status(400).json({ message: "Invalid account change" });
    const user = await prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({ where: { id } });
      if (!before) throw Object.assign(new Error("User not found"), { status: 404 });
      if (before.role === UserRole.SUPER_ADMIN && before.isActive && (kind === "role" ? role !== UserRole.SUPER_ADMIN : !isActive) && await tx.user.count({ where: { role: UserRole.SUPER_ADMIN, isActive: true } }) <= 1)
        throw Object.assign(new Error("Cannot change final active super administrator"), { status: 409 });
      const updated = await tx.user.update({ where: { id }, data: kind === "role" ? { role } : { isActive } });
      if (kind === "role" || !isActive) await tx.authSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({ data: { actorId: req.user!.userId, action: `user.${kind}.changed`, entityType: "User", entityId: String(id), detail: kind === "role" ? { before: before.role, after: role } : { isActive } } });
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.json({ user: publicUser(user) });
  } catch (error) { next(error); }
}
router.patch("/:id/role", (req: WarehouseRequest, res, next) => change(req, res, next, "role"));
router.patch("/:id/status", (req: WarehouseRequest, res, next) => change(req, res, next, "status"));
export default router;
