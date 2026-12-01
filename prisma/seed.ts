import "dotenv/config";
import { PrismaClient, UserRole } from "@prisma/client";
import bcrypt from "bcryptjs";
import { permissions, rolePermissions } from "../src/config/permissions";

const prisma = new PrismaClient();

async function main() {
  await prisma.warehouse.upsert({ where: { code: "MAIN" }, update: {}, create: { code: "MAIN", name: "Main Warehouse" } });
  for (const code of Object.values(UserRole)) {
    await prisma.roleDefinition.upsert({ where: { code }, update: {}, create: { code, description: code.replace(/_/g, " ") } });
  }
  for (const code of permissions) {
    await prisma.permission.upsert({ where: { code }, update: {}, create: { code, description: code } });
  }
  for (const roleCode of Object.values(UserRole)) {
    for (const permissionCode of rolePermissions[roleCode]) {
      await prisma.rolePermission.upsert({
        where: { roleCode_permissionCode: { roleCode, permissionCode } },
        update: {}, create: { roleCode, permissionCode },
      });
    }
  }
  await prisma.systemSetting.upsert({ where: { key: "currency" }, update: {}, create: { key: "currency", value: "LKR" } });
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (email && password) {
    if (password.length < 12) throw new Error("ADMIN_PASSWORD must be at least 12 characters");
    await prisma.user.upsert({
      where: { email }, update: {},
      create: { email, password: await bcrypt.hash(password, 12), firstName: "Development", lastName: "Administrator", role: UserRole.ADMIN },
    });
  }
  const superEmail = process.env.WAREHOUSE_SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const superPassword = process.env.WAREHOUSE_SUPER_ADMIN_PASSWORD;
  if (superEmail && superPassword) {
    if (superPassword.length < 12) throw new Error("WAREHOUSE_SUPER_ADMIN_PASSWORD must be at least 12 characters");
    const existing = await prisma.user.findUnique({ where: { email: superEmail } });
    if (existing && existing.role !== UserRole.SUPER_ADMIN) throw new Error("Super administrator email belongs to another role");
    if (!existing) await prisma.user.create({ data: {
      email: superEmail, password: await bcrypt.hash(superPassword, 12),
      firstName: "Warehouse", lastName: "Administrator", role: UserRole.SUPER_ADMIN,
    } });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
