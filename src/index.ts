import express from "express";
import cors from "cors";
import dotenv from "dotenv";
dotenv.config();

import productRoutes from "./routes/productRoutes";
import orderRoutes from "./routes/orderRoutes";
import contactRoutes from "./routes/contactRoutes";
import categoryRoutes from "./routes/categoryRoutes";
import brandRoutes from './routes/brandRoutes';
import vehicleModelRoutes from './routes/vehicleModelRoutes';
import userRoutes from './routes/userRoutes';
import warehouseAuthRoutes from './routes/warehouseAuthRoutes';
import warehouseUserRoutes from './routes/warehouseUserRoutes';
import inventoryRoutes from './routes/inventoryRoutes';
import warehouseProductRoutes from './routes/warehouseProductRoutes';
import adminCatalogRoutes from './routes/adminCatalogRoutes';
import purchasingRoutes from './routes/purchasingRoutes';
import websiteStockRoutes from './routes/websiteStockRoutes';
import salesRoutes from './routes/salesRoutes';
import billingRoutes from './routes/billingRoutes';
import returnsRoutes from './routes/returnsRoutes';
import expenseRoutes from './routes/expenseRoutes';
import reportRoutes from './routes/reportRoutes';
import { Prisma } from "@prisma/client";
import multer from "multer";
import { configureCloudinary } from "./config/cloudinary";
import { prisma } from "./prismaClient";

const app = express();
app.set("trust proxy", "loopback");
const PORT = Number(process.env.PORT || 4000);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error("Invalid PORT");
const production = process.env.NODE_ENV === "production";
if (production && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET === "development-only-change-me")) throw new Error("A unique JWT_SECRET of at least 32 characters is required in production");
configureCloudinary();
const allowedOrigins = [
  ...(production ? [] : ["http://localhost:3000", "http://localhost:3001", "http://localhost:5173", "http://localhost:5174", "http://127.0.0.1:5174"]),
  ...(process.env.FRONTEND_URLS || process.env.FRONTEND_URL || "").split(","),
]
  .map((origin) => origin.trim())
  .filter((origin, index, origins) => Boolean(origin) && origins.indexOf(origin) === index);
if (production && (!allowedOrigins.length || allowedOrigins.some(origin => !/^https:\/\/[^/]+$/.test(origin)))) throw new Error("Production FRONTEND_URLS must list explicit HTTPS origins");

console.log("🚀 Starting server initialization...");
console.log("PORT:", PORT);
console.log("ALLOWED_ORIGINS:", allowedOrigins.join(", "));

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      callback(Object.assign(new Error("Origin is not allowed by CORS"), { status: 403 }));
    },
    credentials: true,
  })
);
app.disable("x-powered-by");
app.use((_req, res, next) => { res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("X-Frame-Options", "DENY"); res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin"); next(); });
app.use("/api/warehouse", (_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });
app.use("/api/admin", (_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });
app.use("/api/users", (_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });
app.use(express.json({ limit: "1mb" }));

app.get("/", (_req, res) => {
  res.json({ status: "ok", message: "Auto Parts API is running" });
});
app.get("/api/health", async (_req, res) => {
  try { await prisma.$queryRaw`SELECT 1`; res.json({ status: "ready" }); }
  catch { res.status(503).json({ status: "unavailable" }); }
});

console.log("📌 Registering routes...");
app.use("/api/products", productRoutes);
app.use("/api/admin/products", adminCatalogRoutes);
console.log("✅ /api/products registered");

app.use("/api/orders", orderRoutes);
console.log("✅ /api/orders registered");

app.use("/api/contact", contactRoutes);
console.log("✅ /api/contact registered");

app.use("/api/categories", categoryRoutes);
console.log("✅ /api/categories registered");

app.use("/api/brands", brandRoutes);
console.log("✅ /api/brands registered");

app.use('/api/vehicle-models', vehicleModelRoutes);
console.log("✅ /api/vehicle-models registered");

app.use('/api/users', userRoutes);
app.use('/api/warehouse/auth', warehouseAuthRoutes);
app.use('/api/warehouse/users', warehouseUserRoutes);
app.use('/api/warehouse/inventory', inventoryRoutes);
app.use('/api/warehouse/products', warehouseProductRoutes);
app.use('/api/warehouse/website-stock', websiteStockRoutes);
app.use('/api/warehouse', salesRoutes);
app.use('/api/warehouse', billingRoutes);
app.use('/api/warehouse', returnsRoutes);
app.use('/api/warehouse', expenseRoutes);
app.use('/api/warehouse', purchasingRoutes);
app.use('/api/warehouse/reports', reportRoutes);
console.log("✅ /api/users registered");

// Catch-all for 404
app.use((req, res) => {
  console.log("❌ 404 - No route found for:", req.method, req.path);
  res.status(404).json({ message: "Route not found" });
});

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (production) console.error("Request failed", { status: err?.status || 500, code: err?.code || "UNEXPECTED" });
  else console.error("Request failed:", err);
  let status = typeof err?.status === "number" ? err.status : 500;
  if (err instanceof multer.MulterError) status = 400;
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") status = 409;
    if (err.code === "P2003") status = 409;
    if (err.code === "P2025") status = 404;
  }
  const message = production && status >= 500 ? "Internal server error" : typeof err?.message === "string" && err.message.length > 0 ? err.message : "Internal server error";
  res.status(status).json({ message });
});

const listening = () => console.log(`🎯 API server listening on http://localhost:${PORT}`);
const server = production ? app.listen(PORT, "127.0.0.1", listening) : app.listen(PORT, listening);
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`Shutdown requested: ${signal}`);
  server.close(async () => { await prisma.$disconnect(); process.exit(0); });
  setTimeout(() => process.exit(1), 15000).unref();
}
process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
process.on("SIGINT", () => { void shutdown("SIGINT"); });
