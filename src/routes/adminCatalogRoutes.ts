import { Router } from "express";
import { authenticateToken, requireAdmin } from "../middleware/authMiddleware";
import { getProductById, listProducts } from "../services/productService";

const router = Router();
router.use(authenticateToken, requireAdmin);
router.get("/", async (_req, res, next) => { try { res.json(await listProducts({}, true)); } catch (error) { next(error); } });
router.get("/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: "Invalid product id" });
    const product = await getProductById(id, true);
    return product ? res.json(product) : res.status(404).json({ message: "Product not found" });
  } catch (error) { next(error); }
});
export default router;
