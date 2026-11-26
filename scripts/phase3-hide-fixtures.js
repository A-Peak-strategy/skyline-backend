require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
async function main() {
  const result = await prisma.product.updateMany({ where: { slug: { startsWith: 'phase3-' }, publicationEnabled: true }, data: { publicationEnabled: false } });
  console.log(`Unpublished ${result.count} Phase 3 test product(s); unrelated products were unchanged.`);
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
