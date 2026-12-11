const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pgPool, registrarAuditoria } = require('../config/db');
const { JWT_SECRET, VALID_ROLES, normalizeRole, verifyToken } = require('../middleware/auth');

const router = express.Router();

// POST /api/auth/register (Alta compuesta: crea Usuario + Persona en transacción atómica)
router.post('/register', async (req, res) => {
  const client = await pgPool.connect();
  try {
    const {
      email,
      nick,
      password,
      role = 'comprador',
      given_names,
      family_names = null,
      courtesy_title = null,
      birth_date = null,
      gender,
      country_code = 'MX',
      phone = null
    } = req.body;

    if (!email || !nick || !password || !given_names || !gender) {
      return res.status(400).json({
        ok: false,
        error: 'email, nick, password, given_names y gender son obligatorios'
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanRole = normalizeRole(role);

    // 1. Validar correo duplicado (Caso SQL-02 -> 409 Conflict)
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

    // 2. Crear cuenta en tb_users
    const userRes = await client.query(
      `INSERT INTO tb_users (email, nick, roles, password, creation_date, last_update, status)
       VALUES ($1, $2, $3, $4, NOW(), NOW(), 'ACTIVE')
       RETURNING "ID", email, nick, roles, status, creation_date`,
      [cleanEmail, nick.trim(), cleanRole, hashed]
    );
    const newUser = userRes.rows[0];

    // 3. Crear registro vinculado en tb_people
    const personRes = await client.query(
      `INSERT INTO tb_people (
         "user_ID", courtesy_title, given_names, family_names,
         birth_date, gender, country_code, phone, status, creation_date, last_update
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ACTIVE', NOW(), NOW())
       RETURNING "person_ID", "user_ID", courtesy_title, given_names, family_names, birth_date, gender, country_code, phone, status`,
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
      entidad: 'tb_people + tb_users',
      documentoId: `person:${newPerson.person_ID}/user:${newUser.ID}`,
      descripcion: `Alta compuesta de persona (${newPerson.given_names}) y usuario (${newUser.email}) con rol ${cleanRole}`,
      estado: 'SUCCESS',
      userId: newUser.ID
    });

    return res.status(201).json({
      ok: true,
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

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ ok: false, error: 'email y password requeridos' });
    }

    const q = await pgPool.query(
      `SELECT "ID", email, nick, roles, password, status FROM tb_users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [email.trim()]
    );

    if (q.rows.length === 0) {
      return res.status(401).json({ ok: false, error: 'Credenciales inválidas' });
    }

    const user = q.rows[0];
    const isBcrypt = user.password && user.password.startsWith('$2');
    const valid = isBcrypt
      ? await bcrypt.compare(String(password), user.password)
      : String(password) === String(user.password);

    if (!valid) {
      await registrarAuditoria({
        operacion: 'READ',
        usuario: email,
        rol: normalizeRole(user.roles),
        ip: req.ip,
        entidad: 'tb_users',
        documentoId: String(user.ID),
        descripcion: `Intento de login fallido para ${email}`,
        estado: 'DENIED',
        userId: user.ID
      });
      return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
    }

    await pgPool.query(`UPDATE tb_users SET last_login = NOW() WHERE "ID" = $1`, [user.ID]);

    const role = normalizeRole(user.roles);
    const token = jwt.sign(
      { id: user.ID, email: user.email, nick: user.nick, role },
      JWT_SECRET,
      { expiresIn: '8h' }
    );

    await registrarAuditoria({
      operacion: 'READ',
      usuario: user.email,
      rol: role,
      ip: req.ip,
      entidad: 'tb_users',
      documentoId: String(user.ID),
      descripcion: `Inicio de sesión exitoso (${role})`,
      estado: 'SUCCESS',
      userId: user.ID
    });

    return res.json({
      ok: true,
      token,
      user: { id: user.ID, email: user.email, nick: user.nick, role }
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/auth/demo-token (Generador rápido para probar los 7 roles en Swagger)
router.post('/demo-token', async (req, res) => {
  const role = normalizeRole(req.body?.role || 'admin');
  const q = await pgPool.query(`SELECT "ID", email, nick FROM tb_users ORDER BY "ID" ASC LIMIT 1`);
  const baseUser = q.rows[0] || { ID: 1, email: 'admin@utxj.edu.mx', nick: 'aaron_admin' };

  const token = jwt.sign(
    { id: baseUser.ID, email: `${role}@utxj.edu.mx`, nick: `${role}_demo`, role },
    JWT_SECRET,
    { expiresIn: '8h' }
  );

  return res.json({
    ok: true,
    available_roles: VALID_ROLES,
    active_role: role,
    token
  });
});

// GET /api/auth/me
router.get('/me', verifyToken, (req, res) => {
  res.json({ ok: true, user: req.user, valid_roles: VALID_ROLES });
});

module.exports = router;