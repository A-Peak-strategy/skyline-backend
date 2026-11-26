require('dotenv').config();
const assert = require('node:assert/strict');
const base = process.env.SMOKE_API_URL || 'http://localhost:4000';

async function request(path, method = 'GET', body, token) {
  const response = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => null);
  return { status: response.status, payload };
}

async function main() {
  const login = await request('/api/users/login', 'POST', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  assert.equal(login.status, 200, 'admin login');
  assert.equal(login.payload.user.role, 'ADMIN');
  const token = login.payload.token;
  const profile = await request('/api/users/profile', 'GET', undefined, token);
  assert.equal(profile.status, 200, 'JWT profile');
  const forbidden = await request('/api/orders');
  assert.equal(forbidden.status, 401, 'admin route without token');

  const brands = await request('/api/brands');
  const categories = await request('/api/categories');
  const models = await request('/api/vehicle-models');
  assert.equal(brands.status, 200); assert.equal(categories.status, 200); assert.equal(models.status, 200);
  assert.ok(brands.payload.brands.length > 0 && categories.payload.categories.length > 0 && models.payload.vehicleModels.length > 0);
  const brand = brands.payload.brands[0];
  const modelByBrand = await request(`/api/vehicle-models/brand/${brand.id}`);
  assert.equal(modelByBrand.status, 200);
  assert.ok(modelByBrand.payload.vehicleModels.length > 0);

  const products = await request('/api/products');
  assert.equal(products.status, 200);
  assert.ok(products.payload.length > 0);
  const product = products.payload.find((item) => item.fitments.length > 0 && item.availabilityStatus === 'AVAILABLE');
  assert.ok(product, 'smoke test needs an available product with fitment');
  assert.equal(typeof product.id, 'string');
  assert.equal(typeof product.price, 'number');
  assert.ok(product.fitments.length > 0);
  const detail = await request(`/api/products/${product.id}`);
  const slugDetail = await request(`/api/products/slug/${product.slug}`);
  assert.equal(detail.status, 200); assert.equal(slugDetail.status, 200);
  assert.equal(detail.payload.id, product.id); assert.equal(slugDetail.payload.id, product.id);
  for (const query of [`make=${encodeURIComponent(product.make)}`, `model=${encodeURIComponent(product.model)}`, `year=${product.year}`, `side=${product.side}`, `category=${encodeURIComponent(product.category)}`]) {
    const filtered = await request(`/api/products?${query}`);
    assert.equal(filtered.status, 200, query);
    assert.ok(filtered.payload.some((item) => item.id === product.id), query);
  }

  const contact = await request('/api/contact', 'POST', { email: 'phase1-smoke@example.invalid', message: 'Phase 1 smoke test' });
  assert.equal(contact.status, 201);
  const enquiry = await request('/api/orders', 'POST', { customerEmail: 'phase1-smoke@example.invalid', customerPhone: '000', productId: Number(product.id) });
  assert.equal(enquiry.status, 201);
  assert.equal(enquiry.payload.status, 'NEW');
  const updated = await request(`/api/orders/${enquiry.payload.id}/status`, 'PATCH', { status: 'IN_PROGRESS' }, token);
  assert.equal(updated.status, 200);
  assert.equal(updated.payload.status, 'IN_PROGRESS');
  const orders = await request('/api/orders', 'GET', undefined, token);
  assert.equal(orders.status, 200);
  assert.ok(orders.payload.some((item) => item.id === enquiry.payload.id));
  const suffix = Date.now();
  const newBrand = await request('/api/brands', 'POST', { name: `Smoke Brand ${suffix}` }, token);
  const newCategory = await request('/api/categories', 'POST', { name: `Smoke Category ${suffix}`, type: 'SPARE_PART' }, token);
  assert.equal(newBrand.status, 201); assert.equal(newCategory.status, 201);
  const newModel = await request('/api/vehicle-models', 'POST', { name: `Smoke Model ${suffix}`, brandId: newBrand.payload.brand.id }, token);
  assert.equal(newModel.status, 201);
  const editedBrand = await request(`/api/brands/${newBrand.payload.brand.id}`, 'PUT', { name: `Smoke Brand Edited ${suffix}` }, token);
  const editedCategory = await request(`/api/categories/${newCategory.payload.category.id}`, 'PUT', { name: `Smoke Category Edited ${suffix}` }, token);
  const editedModel = await request(`/api/vehicle-models/${newModel.payload.vehicleModel.id}`, 'PUT', { name: `Smoke Model Edited ${suffix}` }, token);
  assert.equal(editedBrand.status, 200); assert.equal(editedCategory.status, 200); assert.equal(editedModel.status, 200);
  assert.equal((await request(`/api/vehicle-models/${newModel.payload.vehicleModel.id}`, 'DELETE', undefined, token)).status, 200);
  assert.equal((await request(`/api/categories/${newCategory.payload.category.id}`, 'DELETE', undefined, token)).status, 200);
  assert.equal((await request(`/api/brands/${newBrand.payload.brand.id}`, 'DELETE', undefined, token)).status, 200);
  console.log('Legacy HTTP smoke passed: login/JWT, auth guard, catalogue, five filters, fitment, contact, enquiry/status, brand/category/model CRUD');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
