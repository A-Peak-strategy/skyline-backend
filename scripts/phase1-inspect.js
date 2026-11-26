require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const { createHash } = require('node:crypto');
const prisma = new PrismaClient();

const tables = ['Brand', 'VehicleModel', 'Category', 'Product', 'ProductFitment', 'ProductImage', 'Order', 'ContactMessage', 'users'];
const stable = (value) => JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item);

async function main() {
  const version = await prisma.$queryRawUnsafe('SELECT VERSION() AS version, DATABASE() AS databaseName');
  const migrations = await prisma.$queryRawUnsafe('SELECT migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY started_at');
  const snapshots = {};
  for (const table of tables) {
    const rows = await prisma.$queryRawUnsafe(`SELECT * FROM \`${table}\` ORDER BY id`);
    snapshots[table] = { count: rows.length, sha256: createHash('sha256').update(stable(rows)).digest('hex') };
  }
  const productColumns = await prisma.$queryRawUnsafe("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Product' ORDER BY ORDINAL_POSITION");
  console.log(JSON.stringify({ version: version[0], migrations, productColumns: productColumns.map((row) => row.COLUMN_NAME), snapshots }, null, 2));
}

main().catch((error) => {
  console.error('Read-only inspection failed:', error.code || error.name, error.message);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
