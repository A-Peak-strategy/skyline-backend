import { Router } from "express";
import {
  handleUserSignup,
  handleUserLogin,
  handleGetUserProfile
} from "../controllers/userController";
import { authenticateToken } from "../middleware/authMiddleware";

const router = Router();
const attempts = new Map<string, { count: number; until: number }>();
router.post("/login", (req, res, next) => {
  const key = req.ip || "unknown", now = Date.now();
  const state = attempts.get(key);
  if (state && state.until > now && state.count >= 20) return res.status(429).json({ message: "Too many login attempts" });
  attempts.set(key, { count: state && state.until > now ? state.count + 1 : 1, until: now + 15 * 60 * 1000 });
  if (attempts.size > 10000) for (const [ip, value] of attempts) if (value.until <= now) attempts.delete(ip);
  next();
});

router.post("/signup", handleUserSignup);
router.post("/login", handleUserLogin);
router.get("/profile", authenticateToken, handleGetUserProfile);

export default router;
