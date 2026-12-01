import crypto from "crypto";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { UserRole } from "@prisma/client";
import { prisma } from "../prismaClient";
import { audience, issuer } from "../middleware/warehouseAuth";

const secret = process.env.JWT_SECRET || "development-only-change-me";
const refreshMs = 7 * 24 * 60 * 60 * 1000;
export const cookieName = "skyline_warehouse_refresh";
export const csrfCookieName = "skyline_warehouse_csrf";
export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
export const publicUser = (user: { id: number; firstName: string; lastName: string; email: string; role: UserRole; isActive: boolean }) =>
  ({ id: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email, role: user.role, isActive: user.isActive });

export function readCookie(header: string | undefined, name: string): string | undefined {
  const cookie = (header || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1)) : undefined;
}

export function cookieOptions() {
  const production = process.env.NODE_ENV === "production";
  return { httpOnly: true, secure: production, sameSite: "strict" as const, path: "/api/warehouse/auth", maxAge: refreshMs };
}

export function accessToken(user: { id: number; role: UserRole }, sessionId: string): string {
  return jwt.sign({ typ: "warehouse_access", role: user.role, sid: sessionId }, secret, {
    algorithm: "HS256", expiresIn: "15m", issuer, audience, subject: String(user.id),
  });
}

export function freshRefresh(): string { return crypto.randomBytes(48).toString("base64url"); }
export function freshCsrf(): string { return crypto.randomBytes(32).toString("base64url"); }
export function refreshExpiry(): Date { return new Date(Date.now() + refreshMs); }

export async function audit(action: string, userId?: number, detail?: object) {
  await prisma.auditLog.create({ data: { action, actorId: userId, entityType: "AuthSession", entityId: userId ? String(userId) : "anonymous", detail: detail || undefined } });
}

export async function verifyCredentials(email: string, password: string) {
  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user || !user.isActive || !(await bcrypt.compare(password, user.password))) return null;
  if (user.role === UserRole.USER) return null;
  return user;
}
