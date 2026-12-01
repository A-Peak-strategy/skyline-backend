import { UserRole } from "@prisma/client";

export const permissions = [
  "warehouse.read", "inventory.read", "inventory.manage", "purchasing.manage",
  "sales.manage", "allocation.manage", "finance.read", "users.manage",
  "roles.manage", "audit.read",
  "returns.manage", "refunds.manage", "expenses.manage",
] as const;

export type WarehousePermission = typeof permissions[number];

export const rolePermissions: Record<UserRole, readonly WarehousePermission[]> = {
  SUPER_ADMIN: permissions,
  WAREHOUSE_MANAGER: ["warehouse.read", "inventory.read", "inventory.manage", "purchasing.manage", "sales.manage", "audit.read", "returns.manage"],
  WAREHOUSE_CLERK: ["warehouse.read", "inventory.read", "sales.manage"],
  VIEWER: ["warehouse.read", "inventory.read"],
  ADMIN: ["warehouse.read", "inventory.read"],
  USER: [],
};
