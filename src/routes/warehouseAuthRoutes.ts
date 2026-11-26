import { Router, Request, Response } from "express";
import crypto from "crypto";
import { prisma } from "../prismaClient";
import { requireWarehouseAuth, WarehouseRequest } from "../middleware/warehouseAuth";
import { accessToken, audit, cookieName, cookieOptions, csrfCookieName, freshCsrf, freshRefresh, hashToken, publicUser, readCookie, refreshExpiry, verifyCredentials } from "../services/warehouseAuthService";

const router = Router();
const failures = new Map<string, { count: number; until: number }>();
const invalid = { message: "Invalid credentials" };
const bodyCredentials = (body: any) => typeof body?.email === "string" && body.email.length <= 254 && typeof body?.password === "string" && body.password.length <= 1024;
const secureCookie = cookieOptions();

function setCookies(res: Response, refresh: string) {
  res.cookie(cookieName, refresh, secureCookie);
  res.cookie(csrfCookieName, freshCsrf(), { ...secureCookie, httpOnly: false, path: "/" });
}
function clearCookies(res: Response) {
  const { maxAge: _maxAge, ...clearOptions } = secureCookie;
  res.clearCookie(cookieName, clearOptions);
  res.clearCookie(csrfCookieName, { ...clearOptions, httpOnly: false, path: "/" });
}
function csrfValid(req: Request) {
  const header = req.header("x-csrf-token");
  if (!header) return false;
  const cookies = (req.headers.cookie || "").split(";").map((part) => part.trim()).filter((part) => part.startsWith(`${csrfCookieName}=`));
  return cookies.some((part) => {
    const cookie = decodeURIComponent(part.slice(csrfCookieName.length + 1));
    return cookie.length === header.length && crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(header));
  });
}

router.get("/csrf", (req, res) => {
  if (!readCookie(req.headers.cookie, cookieName)) return res.status(401).json({ message: "Authentication required" });
  res.cookie(csrfCookieName, freshCsrf(), { ...secureCookie, httpOnly: false, path: "/" });
  res.status(204).send();
});

router.post("/login", async (req, res, next) => {
  try {
    if (!bodyCredentials(req.body)) return res.status(400).json({ message: "Valid email and password are required" });
    const key = `${req.ip}:${req.body.email.trim().toLowerCase()}`;
    if (failures.size > 10000) for (const [entry, value] of failures) if (value.until <= Date.now()) failures.delete(entry);
    const state = failures.get(key);
    if (state && state.count >= 5 && state.until > Date.now()) return res.status(429).json({ message: "Too many login attempts" });
    const user = await verifyCredentials(req.body.email, req.body.password);
    if (!user) {
      failures.set(key, { count: (state && state.until > Date.now() ? state.count : 0) + 1, until: Date.now() + 15 * 60 * 1000 });
      await audit("auth.login.failed", undefined, { emailHash: hashToken(req.body.email.trim().toLowerCase()) });
      return res.status(401).json(invalid);
    }
    failures.delete(key);
    const refresh = freshRefresh();
    const session = await prisma.authSession.create({ data: { id: crypto.randomUUID(), userId: user.id, tokenHash: hashToken(refresh), expiresAt: refreshExpiry() } });
    await audit("auth.login", user.id);
    setCookies(res, refresh);
    res.json({ accessToken: accessToken(user, session.id), expiresIn: 900, user: publicUser(user) });
  } catch (error) { next(error); }
});

router.post("/refresh", async (req, res, next) => {
  try {
    if (!csrfValid(req)) return res.status(403).json({ message: "CSRF validation failed" });
    const refresh = readCookie(req.headers.cookie, cookieName);
    if (!refresh) return res.status(401).json({ message: "Authentication required" });
    const old = await prisma.authSession.findUnique({ where: { tokenHash: hashToken(refresh) } });
    if (!old) return res.status(401).json({ message: "Authentication required" });
    if (old.revokedAt) {
      await prisma.authSession.updateMany({ where: { userId: old.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await audit("auth.refresh.reuse", old.userId);
      clearCookies(res);
      return res.status(401).json({ message: "Authentication required" });
    }
    if (old.expiresAt <= new Date()) return res.status(401).json({ message: "Authentication required" });
    const user = await prisma.user.findUnique({ where: { id: old.userId } });
    if (!user?.isActive || user.role === "USER") return res.status(401).json({ message: "Authentication required" });
    const nextRefresh = freshRefresh();
    const sessionId = crypto.randomUUID();
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.authSession.updateMany({ where: { id: old.id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (claimed.count !== 1) throw Object.assign(new Error("Session already rotated"), { status: 401 });
      await tx.authSession.create({ data: { id: sessionId, userId: user.id, tokenHash: hashToken(nextRefresh), expiresAt: refreshExpiry() } });
    });
    await audit("auth.refresh", user.id);
    setCookies(res, nextRefresh);
    res.json({ accessToken: accessToken(user, sessionId), expiresIn: 900, user: publicUser(user) });
  } catch (error) { next(error); }
});

router.post("/logout", async (req, res, next) => {
  try {
    if (!csrfValid(req)) return res.status(403).json({ message: "CSRF validation failed" });
    const refresh = readCookie(req.headers.cookie, cookieName);
    if (refresh) {
      const session = await prisma.authSession.findUnique({ where: { tokenHash: hashToken(refresh) } });
      if (session) {
        await prisma.authSession.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: new Date() } });
        await audit("auth.logout", session.userId);
      }
    }
    clearCookies(res);
    res.status(204).send();
  } catch (error) { next(error); }
});

router.get("/me", requireWarehouseAuth, async (req: WarehouseRequest, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    if (!user) return res.status(401).json({ message: "Authentication required" });
    res.json({ user: publicUser(user) });
  } catch (error) { next(error); }
});

export default router;
