require('dotenv').config();
const { Prisma } = require('@prisma/client');
const { prisma } = require('../dist/prismaClient');
const reports = require('../dist/services/reportingService');

(async () => {
  const period = reports.reportRange({ period: 'thisYear' });
  const [pnl, sales, inventory, expenses, restrictedInventory] = await Promise.all([
    reports.profitLoss(period), reports.salesReport(period), reports.inventoryReport(period, true, 1, 1),
    reports.expenseReport(period), reports.inventoryReport(period, false, 1, 1)
  ]);
  const d = (v) => new Prisma.Decimal(v);
  if (!d(pnl.grossSales).sub(pnl.creditNotes).eq(pnl.netSales)) throw Error('Net sales mismatch');
  if (!d(pnl.grossCogs).sub(pnl.sellableReturnCostReversal).eq(pnl.netCogs)) throw Error('Net COGS mismatch');
  if (!d(pnl.netSales).eq(sales.netSales)) throw Error('Sales endpoint mismatch');
  if (!d(pnl.operatingExpenses).eq(expenses.total)) throw Error('Expense mismatch');
  if ('currentValuation' in restrictedInventory || restrictedInventory.products.some(x => 'valuation' in x || 'movingAverageCost' in x)) throw Error('Cost data exposed in operational inventory response');
  console.log(JSON.stringify({ period: `${period.from}..${period.to}`, grossSales: pnl.grossSales, credits: pnl.creditNotes, netSales: pnl.netSales, grossCogs: pnl.grossCogs, sellableReturnCostReversal: pnl.sellableReturnCostReversal, netCogs: pnl.netCogs, operatingExpenses: pnl.operatingExpenses, inventoryValue: inventory.currentValuation, payments: sales.recordedPayments, refunds: sales.refunds, currentOutstanding: sales.currentReceivables.outstanding, operationalCostHidden: true }));
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
