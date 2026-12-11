const express = require('express');
const bcrypt = require('bcryptjs');
const { pgPool, registrarAuditoria } = require('../config/db');
const { verifyToken, authorizeRoles, normalizeRole } = require('../middleware/auth');

const router = express.Router();

// GET /api/sql/stats - Conteo en tiempo real de registros SQL
router.get('/stats', verifyToken, async (req, res) => {
  try {
    const q = await pgPool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM tb_people) AS total_people,
        (SELECT COUNT(*)::int FROM tb_users) AS total_users,
        (SELECT COUNT(*)::int FROM tb_products) AS total_products,
        (SELECT COUNT(*)::int FROM tb_orders) AS total_orders,
        (SELECT COUNT(*)::int FROM tbd_order_items) AS total_order_items,
        (SELECT COUNT(*)::int FROM tb_logs) AS total_logs
    `);
    res.json({ ok: true, engine: 'PostgreSQL 16 (db_test_7b)', stats: q.rows[0] });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// GET /api/sql/people - Listar personas con su usuario vinculado
router.get('/people', verifyToken, async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 25), 100);
    const offset = Number(req.query.offset || 0);
    const q = await pgPool.query(
      `SELECT p."person_ID", p."user_ID", p.courtesy_title, p.given_names, p.family_names,
              p.birth_date, p.gender, p.country_code, p.phone, p.status AS person_status,
              p.creation_date, u.email, u.nick, u.roles, u.status AS user_status
       FROM tb_people p
       LEFT JOIN tb_users u ON u."ID" = p."user_ID"
       ORDER BY p."person_ID" DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json({ ok: true, count: q.rows.length, data: q.rows });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/sql/people - Crear persona y generar automáticamente su usuario en tb_users
router.post('/people', async (req, res) => {
  const client = await pgPool.connect();
  try {
    const {
      courtesy_title = null,
      given_names,
      family_names = null,
      birth_date = null,
      gender,
      country_code = 'MX',
      phone = null,
      email,
      nick,
      password,
      role = 'comprador'
    } = req.body;

    if (!given_names || !gender || !email || !nick || !password) {
      return res.status(400).json({
        ok: false,
        error: 'given_names, gender, email, nick y password son obligatorios'
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanRole = normalizeRole(role);

    // Validar correo duplicado (Caso SQL-02 -> 409 Conflict)
    const exists = await client.query(
      'SELECT "ID" FROM tb_users WHERE LOWER(email) = $1 LIMIT 1',
      [cleanEmail]
    );
    if (exists.rows.length > 0) {
      return res.status(409).json({
        ok: false,
        error: 'El correo electrónico ya está registrado en el sistema'
      });
    }

    const hashed = await bcrypt.hash(String(password), 10);

    await client.query('BEGIN');

    // 1. Generar cuenta de acceso en tb_users
    const userRes = await client.query(
      `INSERT INTO tb_users (email, nick, roles, password, creation_date, last_update, status)
       VALUES ($1, $2, $3, $4, NOW(), NOW(), 'ACTIVE')
       RETURNING "ID", email, nick, roles, status, creation_date`,
      [cleanEmail, nick.trim(), cleanRole, hashed]
    );
    const newUser = userRes.rows[0];

    // 2. Registrar persona en tb_people vinculada a tb_users("ID")
    const personRes = await client.query(
      `INSERT INTO tb_people (
         "user_ID", courtesy_title, given_names, family_names,
         birth_date, gender, country_code, phone, status, creation_date, last_update
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ACTIVE', NOW(), NOW())
       RETURNING *`,
      [
        newUser.ID,
        courtesy_title,
        given_names.trim(),
        family_names,
        birth_date,
        gender.trim(),
        country_code,
        phone
      ]
    );
    const newPerson = personRes.rows[0];

    await client.query('COMMIT');

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: newUser.email,
      rol: cleanRole,
      ip: req.ip,
      entidad: 'tb_people',
      documentoId: String(newPerson.person_ID),
      descripcion: `Persona creada (${newPerson.given_names}) con generación automática de usuario (${newUser.email})`,
      estado: 'SUCCESS',
      userId: newUser.ID,
      datosPosteriores: { person: newPerson, user: newUser }
    });

    return res.status(201).json({
      ok: true,
      message: 'Persona creada y usuario generado automáticamente',
      person: newPerson,
      user: newUser
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

// GET /api/sql/products - Listado paginado
router.get('/products', verifyToken, async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 20), 100);
    const offset = Number(req.query.offset || 0);
    const q = await pgPool.query(
      `SELECT "ID", "SKU", name, description, current_price, current_stock, status, creation_date
       FROM tb_products ORDER BY "ID" DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json({ ok: true, count: q.rows.length, data: q.rows });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/sql/products - Crear producto (admin, vendedor)
router.post('/products', verifyToken, authorizeRoles('admin', 'vendedor'), async (req, res) => {
  try {
    const { SKU, name, description = '', current_price, current_stock = 10, status = 'ACTIVE' } = req.body;
    if (!SKU || !name || current_price === undefined) {
      return res.status(400).json({ ok: false, error: 'SKU, name y current_price son obligatorios' });
    }
    const q = await pgPool.query(
      `INSERT INTO tb_products ("SKU", name, description, current_price, current_stock, status, creation_date, last_update)
       VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
       RETURNING *`,
      [SKU, name, description, Number(current_price), Number(current_stock), status]
    );
    const created = q.rows[0];
    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'tb_products',
      documentoId: String(created.ID),
      descripcion: `Producto creado: ${created.name} (SKU=${created.SKU})`,
      userId: req.user.id,
      productId: created.ID,
      datosPosteriores: created
    });
    res.status(201).json({ ok: true, data: created });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// PUT /api/sql/products/:id - Actualizar producto (admin, vendedor)
router.put('/products/:id', verifyToken, authorizeRoles('admin', 'vendedor'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const prev = await pgPool.query(`SELECT * FROM tb_products WHERE "ID" = $1`, [id]);
    if (prev.rows.length === 0) return res.status(404).json({ ok: false, error: 'Producto no encontrado' });

    const oldRow = prev.rows[0];
    const name = req.body.name ?? oldRow.name;
    const description = req.body.description ?? oldRow.description;
    const current_price = req.body.current_price ?? oldRow.current_price;
    const current_stock = req.body.current_stock ?? oldRow.current_stock;
    const status = req.body.status ?? oldRow.status;

    const upd = await pgPool.query(
      `UPDATE tb_products
       SET name = $1, description = $2, current_price = $3, current_stock = $4, status = $5, last_update = NOW()
       WHERE "ID" = $6 RETURNING *`,
      [name, description, Number(current_price), Number(current_stock), status, id]
    );

    await registrarAuditoria({
      operacion: 'UPDATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'tb_products',
      documentoId: String(id),
      descripcion: `Producto actualizado ID=${id}`,
      userId: req.user.id,
      productId: id,
      datosAnteriores: oldRow,
      datosPosteriores: upd.rows[0]
    });

    res.json({ ok: true, data: upd.rows[0] });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// DELETE /api/sql/products/:id - Eliminar producto (solo admin)
router.delete('/products/:id', verifyToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const del = await pgPool.query(`DELETE FROM tb_products WHERE "ID" = $1 RETURNING *`, [id]);
    if (del.rows.length === 0) return res.status(404).json({ ok: false, error: 'Producto no encontrado' });

    await registrarAuditoria({
      operacion: 'DELETE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'tb_products',
      documentoId: String(id),
      descripcion: `Producto eliminado ID=${id}`,
      userId: req.user.id,
      productId: id,
      datosAnteriores: del.rows[0]
    });

    res.json({ ok: true, deleted: del.rows[0] });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// GET /api/sql/orders - Órdenes con resumen
router.get('/orders', verifyToken, authorizeRoles('admin', 'comprador', 'vendedor', 'soporte', 'logistica', 'auditor'), async (req, res) => {
  try {
    const q = await pgPool.query(`SELECT * FROM vw_resumen_ordenes ORDER BY order_id DESC LIMIT 30`);
    res.json({ ok: true, count: q.rows.length, data: q.rows });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// GET /api/sql/logs - Últimos registros de auditoría SQL
router.get('/logs', verifyToken, authorizeRoles('admin', 'auditor', 'soporte'), async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 25), 100);
    const q = await pgPool.query(`SELECT * FROM tb_logs ORDER BY id DESC LIMIT $1`, [limit]);
    res.json({ ok: true, count: q.rows.length, data: q.rows });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;