const express = require('express');
const { pgPool, getMongoDb, registrarAuditoria, Int32 } = require('../config/db');
const { verifyToken, authorizeRoles } = require('../middleware/auth');

const router = express.Router();

// GET /api/hybrid/product-360/:id - Une ficha relacional (PostgreSQL) + reseñas (MongoDB)
router.get('/product-360/:id', verifyToken, async (req, res) => {
  try {
    const productId = Number(req.params.id);
    const pgRes = await pgPool.query(`SELECT * FROM vw_catalogo_productos WHERE product_id = $1`, [productId]);
    if (pgRes.rows.length === 0) {
      return res.status(404).json({ ok: false, error: `Producto ${productId} no encontrado en PostgreSQL` });
    }

    const db = getMongoDb();
    const reviews = await db
      .collection('col_products_reviews')
      .find({ pg_product_id: productId })
      .sort({ _id: -1 })
      .toArray();

    const avgRating =
      reviews.length > 0
        ? Number((reviews.reduce((acc, r) => acc + Number(r.rating || 0), 0) / reviews.length).toFixed(2))
        : null;

    res.json({
      ok: true,
      architecture: 'HYBRID_JOIN_PG_MONGO',
      postgresql_product: pgRes.rows[0],
      mongodb_analytics: {
        total_reviews: reviews.length,
        average_rating: avgRating,
        reviews
      }
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// GET /api/hybrid/user-360/:id - Perfil SQL + Órdenes SQL + Direcciones NoSQL + Tracking NoSQL
router.get('/user-360/:id', verifyToken, authorizeRoles('admin', 'soporte', 'auditor', 'comprador'), async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const [userQ, ordersQ] = await Promise.all([
      pgPool.query(`SELECT * FROM vw_usuarios_publicos WHERE "ID" = $1`, [userId]),
      pgPool.query(`SELECT * FROM vw_resumen_ordenes WHERE buyer_id = $1 ORDER BY order_id DESC LIMIT 10`, [userId])
    ]);

    if (userQ.rows.length === 0) {
      return res.status(404).json({ ok: false, error: `Usuario ${userId} no existe en PostgreSQL` });
    }

    const db = getMongoDb();
    const [addresses, shipments, reviews] = await Promise.all([
      db.collection('col_users_adress').find({ pg_user_id: userId }).toArray(),
      db.collection('col_shipment_tracking').find({ pg_user_id: userId }).toArray(),
      db.collection('col_products_reviews').find({ pg_user_id: userId }).toArray()
    ]);

    res.json({
      ok: true,
      postgresql: {
        profile: userQ.rows[0],
        recent_orders: ordersQ.rows
      },
      mongodb: {
        addresses,
        shipments,
        reviews
      }
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/hybrid/checkout - Transacción híbrida: descuenta stock + crea orden en PG + guía tracking en MongoDB
router.post('/checkout', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  const client = await pgPool.connect();
  try {
    const { product_id, quantity = 1, carrier = 'ESTAFETA_NEXTDAY' } = req.body;
    const prodId = Number(product_id);
    const qty = Number(quantity);

    if (!prodId || qty < 1) {
      return res.status(400).json({ ok: false, error: 'product_id y quantity >= 1 son requeridos' });
    }

    await client.query('BEGIN');

    const prodQ = await client.query(`SELECT * FROM tb_products WHERE "ID" = $1 FOR UPDATE`, [prodId]);
    if (prodQ.rows.length === 0) throw new Error('Producto no encontrado');
    const product = prodQ.rows[0];
    if (Number(product.current_stock) < qty) throw new Error('Stock insuficiente en PostgreSQL');

    const addrQ = await client.query(`SELECT "ID" FROM tb_user_addresses LIMIT 1`);
    const addressId = addrQ.rows[0]?.ID || 1;
    const buyerId = Number(req.user.id || 1);

    const subtotal = Number(product.current_price) * qty;
    const shipping = 99.0;
    const total = subtotal + shipping;
    const orderNumber = `ORD-HYB-${Date.now()}`;

    const ordQ = await client.query(
      `INSERT INTO tb_orders ("buyer_ID", "address_ID", order_number, subtotal, shipping_total, total_amount, order_status, status, creation_date, last_update)
       VALUES ($1, $2, $3, $4, $5, $6, 'CONFIRMED', 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [buyerId, addressId, orderNumber, subtotal, shipping, total]
    );
    const order = ordQ.rows[0];

    await client.query(
      `INSERT INTO tbd_order_items ("seller_order_ID", "product_ID", "provider_ID", product_name, quantity, unit_price, subtotal, creation_date)
       VALUES ($1, $2, 1, $3, $4, $5, $6, NOW())`,
      [order.ID, prodId, product.name, qty, product.current_price, subtotal]
    );

    await client.query(
      `UPDATE tb_products SET current_stock = current_stock - $1, last_update = NOW() WHERE "ID" = $2`,
      [qty, prodId]
    );

    await client.query('COMMIT');

    const db = getMongoDb();
    const trackingDoc = {
      tracking_code: `TRK-${orderNumber}`,
      pg_order_id: new Int32(Number(order.ID)),
      pg_user_id: new Int32(buyerId),
      status: 'PENDING',
      carrier: String(carrier),
      updated_at: new Date(),
      audit_marker: 'HYBRID_CHECKOUT_U3'
    };
    const mongoIns = await db.collection('col_shipment_tracking').insertOne(trackingDoc);

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'HYBRID_CHECKOUT',
      documentoId: `${orderNumber} / ${mongoIns.insertedId}`,
      descripcion: `Compra híbrida: Orden PG #${order.ID} + Guía Mongo ${trackingDoc.tracking_code}`,
      userId: buyerId,
      productId: prodId,
      datosPosteriores: { order, tracking: trackingDoc }
    });

    res.status(201).json({
      ok: true,
      message: 'Transacción híbrida completada en PostgreSQL + MongoDB',
      postgresql_order: order,
      mongodb_tracking: { _id: mongoIns.insertedId, ...trackingDoc }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/hybrid/simulate-traffic - Simulación masiva de carga híbrida (Rúbrica Unit 3)
router.post('/simulate-traffic', verifyToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const batchSize = Math.min(Math.max(Number(req.body?.count || 50), 1), 500);
    const start = Date.now();

    const [usersQ, prodsQ] = await Promise.all([
      pgPool.query(`SELECT "ID" FROM tb_users ORDER BY RANDOM() LIMIT 20`),
      pgPool.query(`SELECT "ID", "SKU", name, current_price FROM tb_products ORDER BY RANDOM() LIMIT 20`)
    ]);

    const userIds = usersQ.rows.map((u) => Number(u.ID));
    const prods = prodsQ.rows;
    const db = getMongoDb();

    const reviewDocs = [];
    const logDocs = [];

    for (let i = 0; i < batchSize; i++) {
      const uid = userIds[i % userIds.length] || 1;
      const prod = prods[i % prods.length] || { ID: 1, name: 'Producto Demo' };
      const rating = (i % 5) + 1;

      reviewDocs.push({
        pg_product_id: new Int32(Number(prod.ID)),
        pg_user_id: new Int32(uid),
        rating: new Int32(rating),
        comment: `Simulación de carga #${i + 1}: excelente desempeño del producto ${prod.name}`,
        verified_purchase: true,
        created_at: new Date(),
        audit_marker: 'SIMULATION_BATCH_U3'
      });

      logDocs.push({
        timestamp: new Date(),
        operacion: 'CREATE',
        usuario: req.user.email,
        rol: req.user.role,
        ip: req.ip || '127.0.0.1',
        coleccion: 'col_products_reviews',
        documento: `SIM-${i + 1}`,
        descripcion: `Simulación masiva lote #${i + 1} para producto PG_ID=${prod.ID}`,
        estado: 'SUCCESS',
        contexto: 'SIMULATE_TRAFFIC_ENDPOINT'
      });
    }

    await db.collection('col_products_reviews').insertMany(reviewDocs);
    await db.collection('col_logs').insertMany(logDocs);

    await pgPool.query(
      `INSERT INTO tb_logs (table_name, operation, db_user, user_id, record_id, description, operation_date, operation_status)
       VALUES ('HYBRID_SIMULATION', 'INSERT', $1, $2, $3, $4, NOW(), 'SUCCESS')`,
      [
        req.user.email,
        Number(req.user.id || 1),
        `BATCH_${batchSize}`,
        `Simulación masiva híbrida ejecutada: ${batchSize} reseñas + ${batchSize} logs auditados en ${Date.now() - start}ms`
      ]
    );

    res.status(201).json({
      ok: true,
      simulated_records: batchSize,
      elapsed_ms: Date.now() - start,
      summary: {
        mongodb_reviews_inserted: reviewDocs.length,
        mongodb_logs_inserted: logDocs.length,
        postgresql_audit_recorded: true
      }
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;