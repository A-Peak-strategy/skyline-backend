import { NextFunction, Response } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";
import { UserRole } from "@prisma/client";
import { prisma } from "../prismaClient";
import { AuthRequest } from "./authMiddleware";
import { WarehousePermission } from "../config/permissions";

const secret = process.env.JWT_SECRET || "development-only-change-me";
export const issuer = process.env.WAREHOUSE_JWT_ISSUER || "skyline-warehouse";
export const audience = process.env.WAREHOUSE_JWT_AUDIENCE || "skyline-warehouse-api";
export interface WarehouseRequest extends AuthRequest { sessionId?: string }

export async function requireWarehouseAuth(req: WarehouseRequest, res: Response, next: NextFunction) {
  const match = /^Bearer (\S+)$/.exec(req.header("authorization") || "");
  if (!match) return res.status(401).json({ message: "Authentication required" });
  try {
    const claims = jwt.verify(match[1], secret, { issuer, audience, algorithms: ["HS256"] }) as JwtPayload;
    if (claims.typ !== "warehouse_access" || typeof claims.sub !== "string" || typeof claims.sid !== "string") throw new Error("Invalid claims");
    const userId = Number(claims.sub);
    if (!Number.isSafeInteger(userId) || userId < 1) throw new Error("Invalid subject");
    const [user, session] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId } }),
      prisma.authSession.findUnique({ where: { id: claims.sid } }),
    ]);
    if (!user?.isActive || !session || session.userId !== userId || session.revokedAt || session.expiresAt <= new Date()) throw new Error("Inactive session");
    req.user = { userId, email: user.email, role: user.role };
    req.sessionId = session.id;
    next();
  } catch {
    return res.status(401).json({ message: "Authentication required" });
  }
}

export function requireWarehouseRole(...roles: UserRole[]) {
  return (req: WarehouseRequest, res: Response, next: NextFunction) =>
    req.user && roles.includes(req.user.role as UserRole) ? next() : res.status(403).json({ message: "Forbidden" });
}

export function requireWarehousePermission(permission: WarehousePermission) {
  return async (req: WarehouseRequest, res: Response, next: NextFunction) => {
    if (!req.user) return res.status(401).json({ message: "Authentication required" });
    try {
      const role = req.user.role as UserRole;
      const grant = await prisma.rolePermission.findUnique({ where: { roleCode_permissionCode: { roleCode: role, permissionCode: permission } } });
      if (!grant) return res.status(403).json({ message: "Forbidden" });
      next();
    } catch (error) { next(error); }
  };
}
