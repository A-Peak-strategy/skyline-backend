const { test } = require('node:test');
const assert = require('node:assert/strict');
const { onlineAvailable, offlineAvailable } = require('../dist/services/inventoryService');

test('online allocation reserves a channel without reducing physical stock', () => {
  const balance = { onHand: 20, onlineAllocated: 8, onlineReserved: 3, offlineReserved: 4 };
  assert.equal(onlineAvailable(balance), 5);
  assert.equal(offlineAvailable(balance), 8);
  assert.equal(balance.onHand, 20);
});

test('zero opening balance has no available stock', () => {
  const balance = { onHand: 0, onlineAllocated: 0, onlineReserved: 0, offlineReserved: 0 };
  assert.equal(onlineAvailable(balance), 0);
  assert.equal(offlineAvailable(balance), 0);
});
