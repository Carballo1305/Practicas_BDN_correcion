const express = require('express');
const { pgPool, getMongoDb, registrarAuditoria, Int32 } = require('../config/db');
const { verifyToken, authorizeRoles } = require('../middleware/auth');

const router = express.Router();

// ============================================================================
// 1. CONSULTAS HÍBRIDAS 360 (SQL + NoSQL)
// ============================================================================

// GET /api/hybrid/product-360/:id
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

// GET /api/hybrid/user-360/:id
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

// ============================================================================
// 2. DIRECCIONES DEL COMPRADOR (tb_user_addresses + tbd_address_components + Mongo)
// ============================================================================

// POST /api/hybrid/addresses
router.post('/addresses', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  const client = await pgPool.connect();
  try {
    const userId = Number(req.body.user_id || req.user.id || 1);
    const {
      address_label = 'Casa',
      recipient_name = 'Cliente UTXJ',
      recipient_phone = '7641002030',
      delivery_instructions = 'Entregar en puerta principal',
      street = 'Av. Universidad Tecnológica 1000',
      city = 'Xicotepec de Juárez',
      state = 'Puebla',
      postal_code = '73080',
      country = 'México',
      is_default = true
    } = req.body || {};

    await client.query('BEGIN');

    if (is_default) {
      await client.query(`UPDATE tb_user_addresses SET is_default = false WHERE "user_ID" = $1`, [userId]);
    }

    const addrQ = await client.query(
      `INSERT INTO tb_user_addresses
       ("user_ID", address_label, recipient_name, recipient_phone, delivery_instructions, is_default, status, creation_date, last_update)
       VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [userId, address_label, recipient_name, recipient_phone, delivery_instructions, Boolean(is_default)]
    );
    const address = addrQ.rows[0];

    const components = [
      { type: 'STREET', value: street },
      { type: 'CITY', value: city },
      { type: 'STATE', value: state },
      { type: 'POSTAL_CODE', value: postal_code },
      { type: 'COUNTRY', value: country }
    ];

    const insertedComponents = [];
    for (const comp of components) {
      const cQ = await client.query(
        `INSERT INTO tbd_address_components ("address_ID", value, component_type, status, creation_date, last_update)
         VALUES ($1, $2, $3, 'ACTIVE', NOW(), NOW())
         RETURNING *`,
        [address.ID, comp.value, comp.type]
      );
      insertedComponents.push(cQ.rows[0]);
    }

    await client.query('COMMIT');

    const db = getMongoDb();
    const mongoAddr = {
      pg_user_id: new Int32(userId),
      pg_address_id: new Int32(Number(address.ID)),
      label: address_label,
      full_address: `${street}, ${city}, ${state}, CP ${postal_code}, ${country}`,
      is_default: Boolean(is_default),
      updated_at: new Date()
    };
    const mongoIns = await db.collection('col_users_adress').insertOne(mongoAddr);

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'tb_user_addresses + tbd_address_components',
      documentoId: String(address.ID),
      descripcion: `Dirección #${address.ID} registrada para usuario #${userId}`,
      userId,
      datosPosteriores: { address, components: insertedComponents }
    });

    return res.status(201).json({
      ok: true,
      message: 'Dirección creada en PostgreSQL (tb_user_addresses + tbd_address_components) y sincronizada en MongoDB',
      postgresql: { address, components: insertedComponents },
      mongodb: { _id: mongoIns.insertedId, ...mongoAddr }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(400).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

// ============================================================================
// 3. CARRITO DE COMPRAS (tb_carts + tbd_cart_items)
// ============================================================================

// POST /api/hybrid/cart/items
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

    const provQ = await client.query(
      `SELECT "user_ID" AS provider_id FROM tbd_products_users_providers WHERE "product_ID" = $1 LIMIT 1`,
      [prodId]
    );
    const providerId = Number(req.body.provider_id || provQ.rows[0]?.provider_id || 1);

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

// GET /api/hybrid/cart
router.get('/cart', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  try {
    const buyerId = Number(req.query.user_id || req.user.id || 1);
    const cartQ = await pgPool.query(
      `SELECT * FROM tb_carts WHERE "user_ID" = $1 AND status = 'ACTIVE' ORDER BY "ID" DESC LIMIT 1`,
      [buyerId]
    );
    if (cartQ.rows.length === 0) {
      return res.json({ ok: true, cart: null, items: [], subtotal_estimate: 0 });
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

// ============================================================================
// 4. MÉTODOS DE PAGO (tbc_payment_methods_types + tb_payment_methods + tbd_user_payment_methods)
// ============================================================================

// GET /api/hybrid/payment-methods
router.get('/payment-methods', verifyToken, async (req, res) => {
  try {
    const userId = Number(req.query.user_id || req.user.id || 1);
    const [typesQ, methodsQ, userMethodsQ] = await Promise.all([
      pgPool.query(`SELECT * FROM tbc_payment_methods_types ORDER BY "ID" ASC`),
      pgPool.query(`SELECT * FROM tb_payment_methods ORDER BY "ID" ASC`),
      pgPool.query(
        `SELECT upm.*, pmt.code AS type_code, pmt.description AS type_description
         FROM tbd_user_payment_methods upm
         JOIN tbc_payment_methods_types pmt ON pmt."ID" = upm."payment_method_type_ID"
         WHERE upm."user_ID" = $1 AND upm.status = 'ACTIVE'
         ORDER BY upm."ID" DESC`,
        [userId]
      )
    ]);
    return res.json({
      ok: true,
      catalog_types: typesQ.rows,
      available_methods: methodsQ.rows,
      user_saved_methods: userMethodsQ.rows
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/hybrid/payment-methods
router.post('/payment-methods', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  const client = await pgPool.connect();
  try {
    const userId = Number(req.body.user_id || req.user.id || 1);
    const {
      type_code = 'CARD',
      type_description = 'Tarjeta de Crédito / Débito',
      provider = 'STRIPE',
      label = 'Visa Débito Personal',
      last_four = '4242',
      is_default = true
    } = req.body || {};

    await client.query('BEGIN');

    // 1. Buscar o crear tipo en tbc_payment_methods_types
    let typeQ = await client.query(
      `SELECT * FROM tbc_payment_methods_types WHERE UPPER(code) = UPPER($1) LIMIT 1`,
      [type_code]
    );
    if (typeQ.rows.length === 0) {
      typeQ = await client.query(
        `INSERT INTO tbc_payment_methods_types (code, description, status, creation_date, last_update)
         VALUES ($1, $2, 'ACTIVE', NOW(), NOW())
         RETURNING *`,
        [String(type_code).toUpperCase(), type_description]
      );
    }
    const pmType = typeQ.rows[0];

    // 2. Buscar o crear método general en tb_payment_methods
    let pmQ = await client.query(
      `SELECT * FROM tb_payment_methods WHERE "payment_method_type_ID" = $1 AND UPPER(provider) = UPPER($2) LIMIT 1`,
      [pmType.ID, provider]
    );
    if (pmQ.rows.length === 0) {
      pmQ = await client.query(
        `INSERT INTO tb_payment_methods ("payment_method_type_ID", name, provider, status, creation_date, last_update)
         VALUES ($1, $2, $3, 'ACTIVE', NOW(), NOW())
         RETURNING *`,
        [pmType.ID, `${type_description} (${provider})`, provider]
      );
    }
    const paymentMethod = pmQ.rows[0];

    // 3. Registrar método de pago del usuario en tbd_user_payment_methods
    if (is_default) {
      await client.query(`UPDATE tbd_user_payment_methods SET is_default = false WHERE "user_ID" = $1`, [userId]);
    }

    const providerRef = `pm_${String(provider).toLowerCase()}_${Date.now()}`;
    const upmQ = await client.query(
      `INSERT INTO tbd_user_payment_methods
       ("user_ID", "payment_method_type_ID", provider, provider_method_ref, label, last_four, is_default, status, creation_date, last_update)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [userId, pmType.ID, provider, providerRef, label, String(last_four).slice(-4), Boolean(is_default)]
    );

    await client.query('COMMIT');

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'tbd_user_payment_methods',
      documentoId: String(upmQ.rows[0].ID),
      descripcion: `Método de pago ${label} (****${String(last_four).slice(-4)}) registrado para usuario #${userId}`,
      userId,
      datosPosteriores: upmQ.rows[0]
    });

    return res.status(201).json({
      ok: true,
      message: 'Método de pago vinculado al usuario (tbc_payment_methods_types + tb_payment_methods + tbd_user_payment_methods)',
      payment_method_type: pmType,
      system_payment_method: paymentMethod,
      user_payment_method: upmQ.rows[0]
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(400).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

// ============================================================================
// 5. ÓRDENES DE COMPRA (tb_orders + tbd_order_items + descuento en tb_products)
// ============================================================================

// POST /api/hybrid/orders - Convierte carrito activo (tb_carts + tbd_cart_items) en Orden (tb_orders + tbd_order_items)
router.post('/orders', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  const client = await pgPool.connect();
  try {
    const { user_id, address_id, product_id, quantity = 1 } = req.body || {};
    const buyerId = Number(user_id || req.user.id || 1);

    await client.query('BEGIN');

    // Buscar carrito ACTIVE del usuario
    const cartQ = await client.query(
      `SELECT * FROM tb_carts WHERE "user_ID" = $1 AND status = 'ACTIVE' ORDER BY "ID" DESC LIMIT 1 FOR UPDATE`,
      [buyerId]
    );

    let itemsToOrder = [];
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
      itemsToOrder = cartItemsQ.rows;
    }

    // Fallback si mandan product_id directo
    if (itemsToOrder.length === 0) {
      const prodId = Number(product_id);
      const qty = Number(quantity);
      if (!prodId || qty < 1) {
        throw new Error('Tu carrito está vacío. Agrega productos primero en POST /api/hybrid/cart/items');
      }
      const prodQ = await client.query(
        `SELECT "ID" AS product_id, 1 AS provider_id, $2::int AS quantity, name, current_price, current_stock
         FROM tb_products WHERE "ID" = $1 FOR UPDATE`,
        [prodId, qty]
      );
      if (prodQ.rows.length === 0) throw new Error('Producto no encontrado');
      itemsToOrder = prodQ.rows;
    }

    let subtotal = 0;
    for (const item of itemsToOrder) {
      if (Number(item.current_stock) < Number(item.quantity)) {
        throw new Error(`Stock insuficiente para ${item.name} (disponible: ${item.current_stock})`);
      }
      subtotal += Number(item.current_price) * Number(item.quantity);
    }

    // Resolver address_ID válida
    let resolvedAddressId = Number(address_id || 0);
    if (!resolvedAddressId) {
      const addrQ = await client.query(
        `SELECT "ID" FROM tb_user_addresses WHERE "user_ID" = $1
         UNION ALL
         SELECT "ID" FROM tb_user_addresses LIMIT 1`,
        [buyerId]
      );
      resolvedAddressId = addrQ.rows[0]?.ID || 1;
    }

    const shipping = 99.0;
    const total = Number((subtotal + shipping).toFixed(2));
    const orderNumber = `ORD-${Date.now()}`;

    // Crear orden en estado PENDING_PAYMENT
    const ordQ = await client.query(
      `INSERT INTO tb_orders ("buyer_ID", "address_ID", order_number, subtotal, shipping_total, total_amount, order_status, status, creation_date, last_update)
       VALUES ($1, $2, $3, $4, $5, $6, 'PENDING_PAYMENT', 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [buyerId, resolvedAddressId, orderNumber, subtotal.toFixed(2), shipping, total]
    );
    const order = ordQ.rows[0];

    // Insertar tbd_order_items y descontar inventario
    const insertedItems = [];
    for (const item of itemsToOrder) {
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

    // Cerrar carrito como CONVERTED
    if (activeCartId) {
      await client.query(`DELETE FROM tbd_cart_items WHERE "cart_ID" = $1`, [activeCartId]);
      await client.query(`UPDATE tb_carts SET status = 'CONVERTED', last_update = NOW() WHERE "ID" = $1`, [activeCartId]);
    }

    await client.query('COMMIT');

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'tb_orders + tbd_order_items',
      documentoId: String(order.ID),
      descripcion: `Orden ${orderNumber} creada desde carrito #${activeCartId || 'DIRECT'} en estado PENDING_PAYMENT`,
      userId: buyerId,
      datosPosteriores: { order, items: insertedItems }
    });

    return res.status(201).json({
      ok: true,
      message: 'Orden generada desde carrito (tb_orders + tbd_order_items). Siguiente paso: ejecutar POST /api/hybrid/payments',
      converted_cart_id: activeCartId,
      order,
      order_items: insertedItems
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(400).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

// GET /api/hybrid/orders/:id
router.get('/orders/:id', verifyToken, async (req, res) => {
  try {
    const orderId = Number(req.params.id);
    const [ordQ, itemsQ, payQ, shipQ] = await Promise.all([
      pgPool.query(`SELECT * FROM tb_orders WHERE "ID" = $1`, [orderId]),
      pgPool.query(`SELECT * FROM tbd_order_items WHERE "seller_order_ID" = $1`, [orderId]),
      pgPool.query(`SELECT * FROM tb_payments WHERE "order_ID" = $1`, [orderId]),
      pgPool.query(`SELECT * FROM tb_shipments WHERE "order_ID" = $1`, [orderId])
    ]);

    if (ordQ.rows.length === 0) {
      return res.status(404).json({ ok: false, error: `Orden #${orderId} no encontrada` });
    }

    let transactions = [];
    if (payQ.rows.length > 0) {
      const txQ = await pgPool.query(
        `SELECT * FROM tb_payment_transaction WHERE "payment_ID" = $1 ORDER BY "ID" DESC`,
        [payQ.rows[0].ID]
      );
      transactions = txQ.rows;
    }

    return res.json({
      ok: true,
      order: ordQ.rows[0],
      items: itemsQ.rows,
      payments: payQ.rows,
      payment_transactions: transactions,
      shipments: shipQ.rows
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ============================================================================
// 6. INTENTO Y PROCESAMIENTO DE PAGO + ENVÍO HÍBRIDO
// (tb_payments + tb_payment_transaction + tb_shipments + MongoDB col_shipment_tracking)
// ============================================================================

// POST /api/hybrid/payments
router.post('/payments', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  const client = await pgPool.connect();
  try {
    const {
      order_id,
      user_payment_method_id,
      simulate_result = 'APPROVED', // APPROVED | DECLINED
      carrier = 'ESTAFETA_NEXTDAY',
      currency = 'MXN'
    } = req.body || {};

    const ordId = Number(order_id);
    if (!ordId) {
      return res.status(400).json({ ok: false, error: 'order_id es obligatorio' });
    }

    await client.query('BEGIN');

    const ordQ = await client.query(`SELECT * FROM tb_orders WHERE "ID" = $1 FOR UPDATE`, [ordId]);
    if (ordQ.rows.length === 0) {
      throw new Error(`Orden #${ordId} no encontrada`);
    }
    const order = ordQ.rows[0];
    if (order.order_status === 'CONFIRMED') {
      throw new Error(`La orden #${ordId} ya fue pagada y confirmada anteriormente`);
    }

    // Buscar método de pago del usuario o del sistema
    let pmId = 1;
    let gatewayProvider = 'STRIPE';
    if (user_payment_method_id) {
      const upmQ = await client.query(
        `SELECT upm.*, pm."ID" AS sys_pm_id
         FROM tbd_user_payment_methods upm
         LEFT JOIN tb_payment_methods pm ON pm."payment_method_type_ID" = upm."payment_method_type_ID"
         WHERE upm."ID" = $1 LIMIT 1`,
        [Number(user_payment_method_id)]
      );
      if (upmQ.rows.length > 0) {
        pmId = upmQ.rows[0].sys_pm_id || 1;
        gatewayProvider = upmQ.rows[0].provider;
      }
    } else {
      const sysPmQ = await client.query(`SELECT "ID", provider FROM tb_payment_methods ORDER BY "ID" ASC LIMIT 1`);
      if (sysPmQ.rows.length > 0) {
        pmId = sysPmQ.rows[0].ID;
        gatewayProvider = sysPmQ.rows[0].provider || 'STRIPE';
      }
    }

    const isApproved = String(simulate_result).toUpperCase() === 'APPROVED';
    const paymentStatus = isApproved ? 'COMPLETED' : 'FAILED';
    const gatewayStatus = isApproved ? 'AUTHORIZED' : 'DECLINED';
    const gatewayTxId = `TX-${gatewayProvider}-${Date.now()}`;

    // 1. Insertar registro en tb_payments
    const payQ = await client.query(
      `INSERT INTO tb_payments ("order_ID", "payment_method_ID", amount, currency, payment_status, payment_date, status, creation_date, last_update)
       VALUES ($1, $2, $3, $4, $5, NOW(), 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [order.ID, pmId, order.total_amount, currency, paymentStatus]
    );
    const payment = payQ.rows[0];

    // 2. Insertar intento/transacción en tb_payment_transaction
    const txQ = await client.query(
      `INSERT INTO tb_payment_transaction ("payment_ID", gateway_transaction_id, gateway_status, gateway_response, amount, creation_date)
       VALUES ($1, $2, $3, $4::jsonb, $5, NOW())
       RETURNING *`,
      [
        payment.ID,
        gatewayTxId,
        gatewayStatus,
        JSON.stringify({
          provider: gatewayProvider,
          auth_code: isApproved ? `AUTH-${Math.floor(100000 + Math.random() * 900000)}` : null,
          message: isApproved ? 'Cargo aprobado exitosamente' : 'Fondos insuficientes / Tarjeta declinada'
        }),
        order.total_amount
      ]
    );
    const transaction = txQ.rows[0];

    // Si fue DECLINED, guardamos el intento fallido y dejamos la orden en PENDING_PAYMENT
    if (!isApproved) {
      await client.query('COMMIT');
      return res.status(402).json({
        ok: false,
        message: 'Intento de pago declinado. El intento quedó registrado en tb_payments y tb_payment_transaction',
        order_status: order.order_status,
        payment,
        payment_transaction: transaction
      });
    }

    // 3. Si fue APPROVED: Confirmar orden y generar envío SQL
    const updOrdQ = await client.query(
      `UPDATE tb_orders SET order_status = 'CONFIRMED', last_update = NOW() WHERE "ID" = $1 RETURNING *`,
      [order.ID]
    );
    const confirmedOrder = updOrdQ.rows[0];

    const trackingCode = `TRK-${order.order_number}`;
    const shipQ = await client.query(
      `INSERT INTO tb_shipments ("order_ID", carrier, tracking_number, shipment_status, status, creation_date, last_update)
       VALUES ($1, $2, $3, 'PENDING', 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [order.ID, String(carrier), trackingCode]
    );
    const shipment = shipQ.rows[0];

    await client.query('COMMIT');

    // 4. Sincronizar guía logística en MongoDB (col_shipment_tracking)
    const db = getMongoDb();
    const trackingDoc = {
      tracking_code: trackingCode,
      pg_order_id: new Int32(Number(order.ID)),
      pg_user_id: new Int32(Number(order.buyer_ID)),
      status: 'PENDING',
      carrier: String(carrier),
      updated_at: new Date(),
      audit_marker: 'HYBRID_PAYMENT_SHIPMENT_U3'
    };
    const mongoIns = await db.collection('col_shipment_tracking').insertOne(trackingDoc);

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'tb_payments + tb_payment_transaction + tb_shipments',
      documentoId: `${gatewayTxId} / ${trackingCode}`,
      descripcion: `Pago aprobado para Orden #${order.ID}, transacción ${gatewayTxId} y guía ${trackingCode}`,
      userId: Number(order.buyer_ID),
      datosPosteriores: { payment, transaction, shipment, tracking: trackingDoc }
    });

    return res.status(201).json({
      ok: true,
      message: 'Pago autorizado, orden confirmada y envío generado en PostgreSQL + MongoDB',
      postgresql: {
        order: confirmedOrder,
        payment,
        payment_transaction: transaction,
        shipment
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

// ============================================================================
// 7. POST-VENTA: CANCELACIÓN Y DEVOLUCIÓN CON REEMBOLSO
// (tb_order_cancellations, tbd_cancellation_items, tb_returns, tbd_return_items, tb_refunds)
// ============================================================================

// POST /api/hybrid/orders/:id/cancel
router.post('/orders/:id/cancel', verifyToken, authorizeRoles('admin', 'comprador', 'soporte'), async (req, res) => {
  const client = await pgPool.connect();
  try {
    const orderId = Number(req.params.id);
    const reason = req.body?.reason || 'Cancelación solicitada por el cliente';

    await client.query('BEGIN');

    const ordQ = await client.query(`SELECT * FROM tb_orders WHERE "ID" = $1 FOR UPDATE`, [orderId]);
    if (ordQ.rows.length === 0) throw new Error(`Orden #${orderId} no encontrada`);
    const order = ordQ.rows[0];
    if (order.order_status === 'CANCELLED') throw new Error('La orden ya está cancelada');

    const itemsQ = await client.query(`SELECT * FROM tbd_order_items WHERE "seller_order_ID" = $1`, [orderId]);

    const cancelQ = await client.query(
      `INSERT INTO tb_order_cancellations ("order_ID", "user_ID", reason, cancellation_status, status, creation_date, last_update)
       VALUES ($1, $2, $3, 'APPROVED', 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [orderId, order.buyer_ID, reason]
    );
    const cancellation = cancelQ.rows[0];

    for (const item of itemsQ.rows) {
      await client.query(
        `INSERT INTO tbd_cancellation_items ("cancellation_ID", "order_item_ID", quantity, creation_date)
         VALUES ($1, $2, $3, NOW())`,
        [cancellation.ID, item.ID, item.quantity]
      );
      await client.query(
        `UPDATE tb_products SET current_stock = current_stock + $1, last_update = NOW() WHERE "ID" = $2`,
        [item.quantity, item.product_ID]
      );
    }

    await client.query(`UPDATE tb_orders SET order_status = 'CANCELLED', last_update = NOW() WHERE "ID" = $1`, [orderId]);

    // Si ya tenía pago COMPLETED, generar reembolso automático en tb_refunds
    let refund = null;
    const payQ = await client.query(
      `SELECT * FROM tb_payments WHERE "order_ID" = $1 AND payment_status = 'COMPLETED' ORDER BY "ID" DESC LIMIT 1`,
      [orderId]
    );
    if (payQ.rows.length > 0) {
      const refQ = await client.query(
        `INSERT INTO tb_refunds ("payment_ID", "cancellation_ID", amount, refund_status, refund_reference, refund_date, status, creation_date, last_update)
         VALUES ($1, $2, $3, 'PROCESSED', $4, NOW(), 'ACTIVE', NOW(), NOW())
         RETURNING *`,
        [payQ.rows[0].ID, cancellation.ID, payQ.rows[0].amount, `REF-CAN-${Date.now()}`]
      );
      refund = refQ.rows[0];
    }

    await client.query('COMMIT');

    return res.status(201).json({
      ok: true,
      message: 'Orden cancelada, inventario restaurado y reembolso procesado en PostgreSQL',
      cancellation,
      refund
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(400).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/hybrid/orders/:id/return
router.post('/orders/:id/return', verifyToken, authorizeRoles('admin', 'comprador', 'soporte'), async (req, res) => {
  const client = await pgPool.connect();
  try {
    const orderId = Number(req.params.id);
    const reason = req.body?.reason || 'Producto devuelto por garantía / inconformidad';
    const conditionNotes = req.body?.condition_notes || 'Empaque original completo';

    await client.query('BEGIN');

    const ordQ = await client.query(`SELECT * FROM tb_orders WHERE "ID" = $1 FOR UPDATE`, [orderId]);
    if (ordQ.rows.length === 0) throw new Error(`Orden #${orderId} no encontrada`);
    const order = ordQ.rows[0];

    const itemsQ = await client.query(`SELECT * FROM tbd_order_items WHERE "seller_order_ID" = $1`, [orderId]);
    if (itemsQ.rows.length === 0) throw new Error('La orden no tiene ítems registrados');

    const retQ = await client.query(
      `INSERT INTO tb_returns ("order_ID", "user_ID", reason, return_status, status, creation_date, last_update)
       VALUES ($1, $2, $3, 'APPROVED', 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [orderId, order.buyer_ID, reason]
    );
    const returnRec = retQ.rows[0];

    for (const item of itemsQ.rows) {
      await client.query(
        `INSERT INTO tbd_return_items ("return_ID", "order_item_ID", quantity, condition_notes, creation_date)
         VALUES ($1, $2, $3, $4, NOW())`,
        [returnRec.ID, item.ID, item.quantity, conditionNotes]
      );
      await client.query(
        `UPDATE tb_products SET current_stock = current_stock + $1, last_update = NOW() WHERE "ID" = $2`,
        [item.quantity, item.product_ID]
      );
    }

    await client.query(`UPDATE tb_orders SET order_status = 'RETURNED', last_update = NOW() WHERE "ID" = $1`, [orderId]);

    let refund = null;
    const payQ = await client.query(
      `SELECT * FROM tb_payments WHERE "order_ID" = $1 AND payment_status = 'COMPLETED' ORDER BY "ID" DESC LIMIT 1`,
      [orderId]
    );
    if (payQ.rows.length > 0) {
      const refQ = await client.query(
        `INSERT INTO tb_refunds ("payment_ID", "return_ID", amount, refund_status, refund_reference, refund_date, status, creation_date, last_update)
         VALUES ($1, $2, $3, 'PROCESSED', $4, NOW(), 'ACTIVE', NOW(), NOW())
         RETURNING *`,
        [payQ.rows[0].ID, returnRec.ID, payQ.rows[0].amount, `REF-RET-${Date.now()}`]
      );
      refund = refQ.rows[0];
    }

    await client.query('COMMIT');

    return res.status(201).json({
      ok: true,
      message: 'Devolución registrada (tb_returns + tbd_return_items) y reembolso emitido (tb_refunds)',
      return_record: returnRec,
      refund
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(400).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

// ============================================================================
// 8. SIMULACIÓN MASIVA DE CARGA HÍBRIDA
// ============================================================================

// POST /api/hybrid/simulate-traffic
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