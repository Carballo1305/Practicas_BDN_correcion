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

// POST /api/hybrid/cart/items - Paso 1 de compra: Crea/usa carrito en tb_carts y agrega producto en tbd_cart_items
router.post('/cart/items', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  const client = await pgPool.connect();
  try {
    const buyerId = Number(req.body.user_id || req.user.id || 1);
    const prodId = Number(req.body.product_id);
    const qty = Number(req.body.quantity || 1);

    if (!prodId || qty < 1) {
      return res.status(400).json({ ok: false, error: 'product_id y quantity >= 1 son obligatorios' });
    }

    await client.query('BEGIN');

    // Verificar producto y stock en tb_products
    const prodQ = await client.query(
      `SELECT "ID", "SKU", name, current_price, current_stock FROM tb_products WHERE "ID" = $1`,
      [prodId]
    );
    if (prodQ.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: `Producto ${prodId} no existe en tb_products` });
    }
    const product = prodQ.rows[0];
    if (Number(product.current_stock) < qty) {
      await client.query('ROLLBACK');
      return res.status(400).json({ ok: false, error: `Stock insuficiente (disponible: ${product.current_stock})` });
    }

    // Obtener provider_ID válido para ese producto (o fallback a 1)
    const provQ = await client.query(
      `SELECT "user_ID" AS provider_id FROM tbd_products_users_providers WHERE "product_ID" = $1 LIMIT 1`,
      [prodId]
    );
    const providerId = Number(req.body.provider_id || provQ.rows[0]?.provider_id || 1);

    // Buscar carrito ACTIVE del usuario en tb_carts o crear uno nuevo
    let cartQ = await client.query(
      `SELECT * FROM tb_carts WHERE "user_ID" = $1 AND status = 'ACTIVE' ORDER BY "ID" DESC LIMIT 1`,
      [buyerId]
    );
    if (cartQ.rows.length === 0) {
      cartQ = await client.query(
        `INSERT INTO tb_carts ("user_ID", status, creation_date, last_update)
         VALUES ($1, 'ACTIVE', NOW(), NOW())
         RETURNING *`,
        [buyerId]
      );
    }
    const cart = cartQ.rows[0];

    // Insertar o acumular cantidad en tbd_cart_items (PK: cart_ID, provider_ID, product_ID)
    const itemQ = await client.query(
      `INSERT INTO tbd_cart_items ("cart_ID", "provider_ID", "product_ID", quantity, creation_date)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT ("cart_ID", "provider_ID", "product_ID")
       DO UPDATE SET quantity = tbd_cart_items.quantity + EXCLUDED.quantity
       RETURNING *`,
      [cart.ID, providerId, prodId, qty]
    );

    await client.query(`UPDATE tb_carts SET last_update = NOW() WHERE "ID" = $1`, [cart.ID]);
    await client.query('COMMIT');

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'tb_carts + tbd_cart_items',
      documentoId: `cart:${cart.ID}/prod:${prodId}`,
      descripcion: `Producto ${product.name} (x${qty}) agregado al carrito #${cart.ID}`,
      userId: buyerId,
      productId: prodId,
      datosPosteriores: itemQ.rows[0]
    });

    return res.status(201).json({
      ok: true,
      message: 'Producto agregado al carrito (tb_carts + tbd_cart_items)',
      cart,
      item: itemQ.rows[0],
      product: { ID: product.ID, name: product.name, unit_price: product.current_price }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

// GET /api/hybrid/cart - Paso 2 de compra: Ver carrito activo y sus ítems en tbd_cart_items
router.get('/cart', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  try {
    const buyerId = Number(req.query.user_id || req.user.id || 1);
    const cartQ = await pgPool.query(
      `SELECT * FROM tb_carts WHERE "user_ID" = $1 AND status = 'ACTIVE' ORDER BY "ID" DESC LIMIT 1`,
      [buyerId]
    );
    if (cartQ.rows.length === 0) {
      return res.json({ ok: true, cart: null, items: [], total_estimate: 0 });
    }
    const cart = cartQ.rows[0];
    const itemsQ = await pgPool.query(
      `SELECT ci."cart_ID", ci."provider_ID", ci."product_ID", ci.quantity, ci.creation_date,
              p."SKU", p.name AS product_name, p.current_price,
              (ci.quantity * p.current_price)::numeric(12,2) AS line_subtotal
       FROM tbd_cart_items ci
       JOIN tb_products p ON p."ID" = ci."product_ID"
       WHERE ci."cart_ID" = $1`,
      [cart.ID]
    );
    const subtotal = itemsQ.rows.reduce((acc, r) => acc + Number(r.line_subtotal), 0);
    return res.json({
      ok: true,
      cart,
      items: itemsQ.rows,
      subtotal_estimate: Number(subtotal.toFixed(2))
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/hybrid/checkout - Paso 3 de compra: Convierte tb_carts + tbd_cart_items -> tb_orders + tbd_order_items + tb_payments + tb_shipments + MongoDB tracking
router.post('/checkout', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  const client = await pgPool.connect();
  try {
    const {
      user_id,
      product_id,
      quantity = 1,
      carrier = 'ESTAFETA_NEXTDAY',
      currency = 'MXN'
    } = req.body || {};

    const buyerId = Number(user_id || req.user.id || 1);

    await client.query('BEGIN');

    // 1. Revisar si el usuario tiene carrito ACTIVE con ítems en tbd_cart_items
    const cartQ = await client.query(
      `SELECT * FROM tb_carts WHERE "user_ID" = $1 AND status = 'ACTIVE' ORDER BY "ID" DESC LIMIT 1 FOR UPDATE`,
      [buyerId]
    );

    let itemsToBuy = [];
    let activeCartId = null;

    if (cartQ.rows.length > 0) {
      activeCartId = cartQ.rows[0].ID;
      const cartItemsQ = await client.query(
        `SELECT ci."product_ID" AS product_id, ci."provider_ID" AS provider_id, ci.quantity,
                p.name, p.current_price, p.current_stock
         FROM tbd_cart_items ci
         JOIN tb_products p ON p."ID" = ci."product_ID"
         WHERE ci."cart_ID" = $1
         FOR UPDATE OF p`,
        [activeCartId]
      );
      itemsToBuy = cartItemsQ.rows;
    }

    // Fallback: si el carrito estaba vacío pero mandaron product_id directo, lo procesa igual
    if (itemsToBuy.length === 0) {
      const prodId = Number(product_id);
      const qty = Number(quantity);
      if (!prodId || qty < 1) {
        throw new Error('Tu carrito está vacío. Agrega productos primero en POST /api/hybrid/cart/items o envía product_id');
      }
      const prodQ = await client.query(
        `SELECT "ID" AS product_id, 1 AS provider_id, $2::int AS quantity, name, current_price, current_stock
         FROM tb_products WHERE "ID" = $1 FOR UPDATE`,
        [prodId, qty]
      );
      if (prodQ.rows.length === 0) throw new Error('Producto no encontrado');
      itemsToBuy = prodQ.rows;
    }

    // Validar stock de cada línea del carrito y calcular subtotal
    let subtotal = 0;
    for (const item of itemsToBuy) {
      if (Number(item.current_stock) < Number(item.quantity)) {
        throw new Error(`Stock insuficiente para ${item.name} (disponible: ${item.current_stock})`);
      }
      subtotal += Number(item.current_price) * Number(item.quantity);
    }

    // Buscar dirección válida en tb_user_addresses (preferentemente del comprador)
    const addrQ = await client.query(
      `SELECT "ID" FROM tb_user_addresses WHERE "user_ID" = $1
       UNION ALL
       SELECT "ID" FROM tb_user_addresses LIMIT 1`,
      [buyerId]
    );
    const addressId = addrQ.rows[0]?.ID || 1;

    const shipping = 99.0;
    const total = Number((subtotal + shipping).toFixed(2));
    const orderNumber = `ORD-HYB-${Date.now()}`;
    const trackingCode = `TRK-${orderNumber}`;

    // 2. Crear orden en tb_orders
    const ordQ = await client.query(
      `INSERT INTO tb_orders ("buyer_ID", "address_ID", order_number, subtotal, shipping_total, total_amount, order_status, status, creation_date, last_update)
       VALUES ($1, $2, $3, $4, $5, $6, 'CONFIRMED', 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [buyerId, addressId, orderNumber, subtotal.toFixed(2), shipping, total]
    );
    const order = ordQ.rows[0];

    // 3. Insertar cada línea en tbd_order_items y descontar inventario en tb_products
    const insertedItems = [];
    for (const item of itemsToBuy) {
      const lineSub = Number((Number(item.current_price) * Number(item.quantity)).toFixed(2));
      const oiQ = await client.query(
        `INSERT INTO tbd_order_items ("seller_order_ID", "product_ID", "provider_ID", product_name, quantity, unit_price, subtotal, creation_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
         RETURNING *`,
        [order.ID, item.product_id, item.provider_id, item.name, item.quantity, item.current_price, lineSub]
      );
      insertedItems.push(oiQ.rows[0]);

      await client.query(
        `UPDATE tb_products SET current_stock = current_stock - $1, last_update = NOW() WHERE "ID" = $2`,
        [item.quantity, item.product_id]
      );
    }

    // 4. Registrar pago en tb_payments
    const pmQ = await client.query(`SELECT "ID" FROM tb_payment_methods ORDER BY "ID" ASC LIMIT 1`);
    const paymentMethodId = pmQ.rows[0]?.ID || 1;
    const payQ = await client.query(
      `INSERT INTO tb_payments ("order_ID", "payment_method_ID", amount, currency, payment_status, payment_date, status, creation_date, last_update)
       VALUES ($1, $2, $3, $4, 'COMPLETED', NOW(), 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [order.ID, paymentMethodId, total, currency]
    );

    // 5. Registrar envío relacional en tb_shipments
    const shipQ = await client.query(
      `INSERT INTO tb_shipments ("order_ID", carrier, tracking_number, shipment_status, status, creation_date, last_update)
       VALUES ($1, $2, $3, 'PENDING', 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [order.ID, String(carrier), trackingCode]
    );

    // 6. Vaciar tbd_cart_items y marcar carrito como CONVERTED en tb_carts
    if (activeCartId) {
      await client.query(`DELETE FROM tbd_cart_items WHERE "cart_ID" = $1`, [activeCartId]);
      await client.query(`UPDATE tb_carts SET status = 'CONVERTED', last_update = NOW() WHERE "ID" = $1`, [activeCartId]);
    }

    await client.query('COMMIT');

    // 7. Insertar guía de rastreo en MongoDB (col_shipment_tracking)
    const db = getMongoDb();
    const trackingDoc = {
      tracking_code: trackingCode,
      pg_order_id: new Int32(Number(order.ID)),
      pg_user_id: new Int32(buyerId),
      status: 'PENDING',
      carrier: String(carrier),
      updated_at: new Date(),
      audit_marker: 'HYBRID_CHECKOUT_CART_U3'
    };
    const mongoIns = await db.collection('col_shipment_tracking').insertOne(trackingDoc);

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'HYBRID_CHECKOUT',
      documentoId: `${orderNumber} / ${mongoIns.insertedId}`,
      descripcion: `Checkout completo desde carrito #${activeCartId || 'DIRECT'}: Orden PG #${order.ID} (${insertedItems.length} ítems) + Pago + Guía Mongo ${trackingCode}`,
      userId: buyerId,
      datosPosteriores: { order, items_count: insertedItems.length, tracking: trackingDoc }
    });

    return res.status(201).json({
      ok: true,
      message: 'Flujo completo de compra ejecutado: Carrito -> Orden -> Items -> Pago -> Envío SQL + Tracking MongoDB',
      converted_cart_id: activeCartId,
      postgresql: {
        order,
        order_items: insertedItems,
        payment: payQ.rows[0],
        shipment: shipQ.rows[0]
      },
      mongodb_tracking: { _id: mongoIns.insertedId, ...trackingDoc }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(400).json({ ok: false, error: err.message });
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