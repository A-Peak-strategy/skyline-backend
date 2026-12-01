require('dotenv').config();
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createHash } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const base = process.env.SMOKE_API_URL || 'http://localhost:4000';
const stamp = Date.now();

async function call(path, method = 'GET', body, token, cookie, csrf) {
  const response = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json().catch(() => null), cookies: response.headers.getSetCookie?.() || [] };
}
function cookieJar(cookies) {
  const pairs = cookies.map((cookie) => cookie.split(';')[0]);
  const csrf = pairs.find((pair) => pair.startsWith('skyline_warehouse_csrf='))?.split('=')[1];
  return { header: pairs.join('; '), csrf };
}
async function main() {
  const legacy = await call('/api/users/login', 'POST', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.user.role, 'ADMIN');
  assert.equal((await call('/api/users/profile', 'GET', null, legacy.body.token)).status, 200);
  const signup = await call('/api/users/signup', 'POST', { firstName: 'Phase', lastName: 'Two', email: `phase2-public-${stamp}@example.invalid`, password: 'test-password-123', role: 'SUPER_ADMIN' });
  assert.equal(signup.status, 201);
  assert.equal(signup.body.user.role, 'USER');
  const signupAdmin = await call('/api/users/signup', 'POST', { firstName: 'Phase', lastName: 'Admin', email: `phase2-admin-${stamp}@example.invalid`, password: 'test-password-123', role: 'ADMIN' });
  assert.equal(signupAdmin.status, 201);
  assert.equal(signupAdmin.body.user.role, 'USER');
  assert.equal((await call('/api/warehouse/auth/login', 'POST', { email: `phase2-public-${stamp}@example.invalid`, password: 'test-password-123' })).status, 401);

  const login = await call('/api/warehouse/auth/login', 'POST', { email: process.env.WAREHOUSE_SUPER_ADMIN_EMAIL, password: process.env.WAREHOUSE_SUPER_ADMIN_PASSWORD });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, 'SUPER_ADMIN');
  assert.ok(login.body.accessToken && !login.body.user.password);
  assert.ok(login.cookies.some((cookie) => cookie.includes('HttpOnly')));
  const jar = cookieJar(login.cookies);
  assert.ok(jar.csrf);
  assert.equal((await call('/api/warehouse/auth/me', 'GET', null, login.body.accessToken)).status, 200);
  assert.equal((await call('/api/warehouse/auth/me', 'GET', null, 'invalid')).status, 401);
  assert.equal((await call('/api/warehouse/auth/me', 'GET', null, login.body.accessToken + 'x')).status, 401);
  const expired = jwt.sign({ typ: 'warehouse_access', sid: 'invalid' }, process.env.JWT_SECRET, { subject: String(login.body.user.id), issuer: 'skyline-warehouse', audience: 'skyline-warehouse-api', expiresIn: -1 });
  assert.equal((await call('/api/warehouse/auth/me', 'GET', null, expired)).status, 401);
  assert.equal((await call('/api/warehouse/auth/refresh', 'POST', null, null, jar.header)).status, 403);
  assert.equal((await call('/api/warehouse/auth/refresh', 'POST', null, null, jar.header, 'bad-csrf')).status, 403);
  assert.equal((await call('/api/warehouse/users', 'GET', null, login.body.accessToken)).status, 200);

  const adminWarehouse = await call('/api/warehouse/auth/login', 'POST', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  assert.equal(adminWarehouse.status, 200);
  assert.equal((await call('/api/warehouse/users', 'GET', null, adminWarehouse.body.accessToken)).status, 403);
  const employee = await call('/api/warehouse/users', 'POST', { firstName: 'Phase', lastName: 'Clerk', email: `phase2-clerk-${stamp}@example.invalid`, password: 'test-password-123', role: 'WAREHOUSE_CLERK' }, login.body.accessToken);
  assert.equal(employee.status, 201);
  const clerkLogin = await call('/api/warehouse/auth/login', 'POST', { email: `phase2-clerk-${stamp}@example.invalid`, password: 'test-password-123' });
  assert.equal(clerkLogin.status, 200);
  assert.equal((await call('/api/warehouse/users', 'GET', null, clerkLogin.body.accessToken)).status, 403);
  assert.equal((await call(`/api/warehouse/users/${employee.body.user.id}/role`, 'PATCH', { role: 'SUPER_ADMIN' }, clerkLogin.body.accessToken)).status, 403);
  const disabled = await call(`/api/warehouse/users/${employee.body.user.id}/status`, 'PATCH', { isActive: false }, login.body.accessToken);
  assert.equal(disabled.status, 200);
  assert.equal((await call('/api/warehouse/auth/me', 'GET', null, clerkLogin.body.accessToken)).status, 401);
  assert.equal((await call('/api/warehouse/auth/login', 'POST', { email: `phase2-clerk-${stamp}@example.invalid`, password: 'test-password-123' })).status, 401);
  const wrongPassword = await call('/api/warehouse/auth/login', 'POST', { email: process.env.WAREHOUSE_SUPER_ADMIN_EMAIL, password: 'wrong-password' });
  assert.equal(wrongPassword.status, 401);
  assert.deepEqual(wrongPassword.body, { message: 'Invalid credentials' });

  const rotated = await call('/api/warehouse/auth/refresh', 'POST', null, null, jar.header, jar.csrf);
  assert.equal(rotated.status, 200);
  assert.ok(rotated.body.accessToken);
  const reuse = await call('/api/warehouse/auth/refresh', 'POST', null, null, jar.header, jar.csrf);
  assert.equal(reuse.status, 401);
  assert.equal((await call('/api/warehouse/auth/me', 'GET', null, rotated.body.accessToken)).status, 401);
  const again = await call('/api/warehouse/auth/login', 'POST', { email: process.env.WAREHOUSE_SUPER_ADMIN_EMAIL, password: process.env.WAREHOUSE_SUPER_ADMIN_PASSWORD });
  assert.equal(again.status, 200);
  const againJar = cookieJar(again.cookies);
  assert.equal((await call('/api/warehouse/auth/logout', 'POST', null, null, againJar.header, againJar.csrf)).status, 204);
  assert.equal((await call('/api/warehouse/auth/me', 'GET', null, again.body.accessToken)).status, 401);
  const expiring = await call('/api/warehouse/auth/login', 'POST', { email: process.env.WAREHOUSE_SUPER_ADMIN_EMAIL, password: process.env.WAREHOUSE_SUPER_ADMIN_PASSWORD });
  const expiringJar = cookieJar(expiring.cookies);
  const rawRefresh = expiringJar.header.split('; ').find((part) => part.startsWith('skyline_warehouse_refresh=')).split('=')[1];
  await prisma.authSession.update({ where: { tokenHash: createHash('sha256').update(rawRefresh).digest('hex') }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await call('/api/warehouse/auth/refresh', 'POST', null, null, expiringJar.header, expiringJar.csrf)).status, 401);
  const unknown = `phase2-unknown-${stamp}@example.invalid`;
  for (let i = 0; i < 5; i++) assert.equal((await call('/api/warehouse/auth/login', 'POST', { email: unknown, password: 'wrong-password' })).status, 401);
  assert.equal((await call('/api/warehouse/auth/login', 'POST', { email: unknown, password: 'wrong-password' })).status, 429);
  assert.ok(await prisma.auditLog.count({ where: { action: 'auth.login.failed' } }) >= 5);
  console.log('Phase 2 auth HTTP test passed: signup privilege, legacy login, JWT, CSRF, refresh rotation/reuse, logout, RBAC, employee disable, rate limiting');
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
