/**
 * Suite de Pruebas Automatizadas - API REST Híbrida UTXJ (Unidad 3)
 * Valida: Salud híbrida, 7 roles RBAC, CRUD PostgreSQL, CRUD MongoDB con JSON Schema,
 *         Consultas 360, Checkout transaccional híbrido, Simulación masiva y Auditoría dual.
 */

const BASE_URL = process.env.API_URL || 'http://localhost:40039';

async function req(method, path, token = null, body = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function assert(cond, msg) {
  if (!cond) {
    console.error(`❌ FALLÓ: ${msg}`);
    process.exit(1);
  }
  console.log(`✅ OK: ${msg}`);
}

async function runTests() {
  console.log(`\n🚀 Iniciando suite de pruebas contra ${BASE_URL}...\n`);

  // 1. Healthcheck PostgreSQL + MongoDB
  const health = await req('GET', '/health');
  assert(health.status === 200 && health.data.ok === true, 'Healthcheck híbrido PostgreSQL + MongoDB activo');

  // 2. Tokens para los 7 roles RBAC
  const roles = ['admin', 'vendedor', 'comprador', 'soporte', 'logistica', 'auditor', 'invitado'];
  const tokens = {};
  for (const r of roles) {
    const t = await req('POST', '/api/auth/demo-token', null, { role: r });
    assert(t.status === 200 && Boolean(t.data.token), `Token JWT emitido para rol '${r}'`);
    tokens[r] = t.data.token;
  }

  // 3. Control de Acceso RBAC (invitado no puede crear productos; vendedor sí)
  const deniedProd = await req('POST', '/api/sql/products', tokens.invitado, {
    SKU: 'DENIED-001',
    name: 'Intento no autorizado',
    current_price: 100
  });
  assert(deniedProd.status === 403, 'RBAC bloquea (403) al rol invitado al intentar crear producto');

  const skuTest = `SKU-TEST-${Date.now()}`;
  const createdProd = await req('POST', '/api/sql/products', tokens.vendedor, {
    SKU: skuTest,
    name: 'Monitor Curvo 27 UTXJ',
    description: 'Creado en prueba automatizada U3',
    current_price: 5499.99,
    current_stock: 15
  });
  assert(createdProd.status === 201 && createdProd.data.data?.ID, `Vendedor crea producto en PostgreSQL (ID=${createdProd.data.data?.ID})`);
  const prodId = createdProd.data.data.ID;

  // 4. Actualizar producto en PostgreSQL
  const updatedProd = await req('PUT', `/api/sql/products/${prodId}`, tokens.vendedor, {
    current_price: 4999.0,
    current_stock: 12
  });
  assert(updatedProd.status === 200, `Producto ID=${prodId} actualizado en PostgreSQL`);

  // 5. Crear reseña en MongoDB (validación estricta $jsonSchema)
  const createdReview = await req('POST', '/api/nosql/reviews', tokens.comprador, {
    pg_product_id: prodId,
    rating: 5,
    comment: 'Excelente producto probado desde la suite automatizada U3'
  });
  assert(createdReview.status === 201 && createdReview.data.insertedId, `Comprador inserta reseña en MongoDB (ID=${createdReview.data.insertedId})`);
  const reviewId = createdReview.data.insertedId;

  // 6. Consulta Híbrida 360 (JOIN lógico PostgreSQL + MongoDB)
  const prod360 = await req('GET', `/api/hybrid/product-360/${prodId}`, tokens.comprador);
  assert(
    prod360.status === 200 &&
      prod360.data.postgresql_product?.product_id === prodId &&
      prod360.data.mongodb_analytics?.total_reviews >= 1,
    `Consulta híbrida /product-360/${prodId} une PostgreSQL + MongoDB correctamente`
  );

  // 7. Transacción Híbrida Checkout (Orden + Stock en PG + Guía Tracking en MongoDB)
  const checkout = await req('POST', '/api/hybrid/checkout', tokens.comprador, {
    product_id: prodId,
    quantity: 2,
    carrier: 'DHL_EXPRESS'
  });
  assert(
    checkout.status === 201 && checkout.data.postgresql_order?.ID && checkout.data.mongodb_tracking?.tracking_code,
    `Checkout híbrido generó orden PG #${checkout.data.postgresql_order?.ID} y guía Mongo ${checkout.data.mongodb_tracking?.tracking_code}`
  );

  // 8. Simulación masiva de carga híbrida (Solo admin)
  const sim = await req('POST', '/api/hybrid/simulate-traffic', tokens.admin, { count: 25 });
  assert(sim.status === 201 && sim.data.simulated_records === 25, `Simulación masiva completada (${sim.data.elapsed_ms}ms)`);

  // 9. Verificar auditoría dual (tb_logs en PG y col_logs en MongoDB)
  const [pgLogs, mongoLogs] = await Promise.all([
    req('GET', '/api/sql/logs?limit=5', tokens.auditor),
    req('GET', '/api/nosql/logs', tokens.auditor)
  ]);
  assert(pgLogs.status === 200 && pgLogs.data.count > 0, 'Auditoría SQL (tb_logs) verificada por rol auditor');
  assert(mongoLogs.status === 200 && mongoLogs.data.count > 0, 'Auditoría NoSQL (col_logs) verificada por rol auditor');

  // 10. Limpieza de registros de prueba (DELETE con admin)
  const delRev = await req('DELETE', `/api/nosql/reviews/${reviewId}`, tokens.admin);
  assert(delRev.status === 200, `Reseña de prueba ${reviewId} eliminada de MongoDB`);

  const delProd = await req('DELETE', `/api/sql/products/${prodId}`, tokens.admin);
  assert(delProd.status === 200, `Producto de prueba ID=${prodId} eliminado de PostgreSQL`);

  console.log('\n🎉 TODAS LAS PRUEBAS DE LA API HÍBRIDA U3 PASARON EXITOSAMENTE.\n');
}

runTests().catch((err) => {
  console.error('Error ejecutando pruebas:', err);
  process.exit(1);
});