import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const brand = await prisma.brand.upsert({ where: { slug: "demo-toyota" }, update: {}, create: { slug: "demo-toyota", name: "Toyota Demo" } });
  const model = await prisma.vehicleModel.findFirst({ where: { brandId: brand.id, slug: "demo-camry" } })
    ?? await prisma.vehicleModel.create({ data: { brandId: brand.id, slug: "demo-camry", name: "Camry Demo" } });
  const category = await prisma.category.upsert({ where: { slug: "demo-spare-parts" }, update: {}, create: { slug: "demo-spare-parts", name: "Spare Parts Demo", type: "SPARE_PART" } });
  await prisma.product.upsert({
    where: { slug: "demo-headlight" }, update: {},
    create: {
      slug: "demo-headlight", name: "Demo Headlight", description: "Development sample only",
      price: "15000.00", type: "SPARE_PART", availabilityStatus: "AVAILABLE",
      brandId: brand.id, modelId: model.id, categoryId: category.id,
      inventoryTrackingEnabled: false, publicationEnabled: true,
      fitments: { create: { yearFrom: 2020, yearTo: 2023, side: "LEFT" } },
    },
  });
  const existing = await prisma.supplier.findFirst({ where: { name: "Demo Supplier" } });
  if (!existing) await prisma.supplier.create({ data: { name: "Demo Supplier" } });
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
