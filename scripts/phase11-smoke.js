require('dotenv').config();
const { spawn } = require('node:child_process');
const { prisma } = require('../dist/prismaClient');

const port = 45111;
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['dist/index.js'], { cwd: require('node:path').resolve(__dirname, '..'), env: { ...process.env, PORT: String(port), NODE_ENV: 'development' }, stdio: 'ignore' });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function ready() {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (child.exitCode !== null) throw Error('Backend exited before health check');
    try { const response = await fetch(`${base}/api/health`); if (response.ok) return; } catch {}
    await pause(100);
  }
  throw Error('Backend did not become ready');
}
(async () => {
  await ready();
  const [privateReport, privateDocument, badOrigin, publishedList] = await Promise.all([
    fetch(`${base}/api/warehouse/reports/profit-loss`),
    fetch(`${base}/api/warehouse/invoices/1/pdf`),
    fetch(`${base}/api/health`, { headers: { Origin: 'https://unapproved.invalid' } }),
    fetch(`${base}/api/products`)
  ]);
  if (privateReport.status !== 401 || privateDocument.status !== 401 || badOrigin.status !== 403 || !publishedList.ok) throw Error('Public/private HTTP boundary failed');
  if (privateReport.headers.get('cache-control') !== 'private, no-store') throw Error('Private cache policy missing');
  const products = await publishedList.json();
  if (!Array.isArray(products) || products.some(p => /password|movingAverageCost|grossProfit/i.test(JSON.stringify(p)))) throw Error('Public product mapping exposed a private field');
  const hidden = await prisma.product.findFirst({ where: { publicationEnabled: false }, select: { id: true } });
  if (hidden) { const response = await fetch(`${base}/api/products/${hidden.id}`); if (response.status !== 404) throw Error('Unpublished product exposed publicly'); }
  console.log(JSON.stringify({ health: 'ready', privateReport: privateReport.status, privateDocument: privateDocument.status, unapprovedOrigin: badOrigin.status, publicProducts: products.length, unpublishedProductHidden: hidden ? true : 'no record available' }));
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => { child.kill(); await prisma.$disconnect(); });
