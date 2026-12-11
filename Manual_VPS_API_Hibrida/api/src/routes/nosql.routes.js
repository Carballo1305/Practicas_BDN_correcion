const express = require('express');
const { ObjectId } = require('mongodb');
const { getMongoDb, registrarAuditoria, Int32 } = require('../config/db');
const { verifyToken, authorizeRoles } = require('../middleware/auth');

const router = express.Router();

// GET /api/nosql/reviews - Listar reseñas de productos en MongoDB
router.get('/reviews', verifyToken, async (req, res) => {
  try {
    const db = getMongoDb();
    const filter = req.query.productId ? { pg_product_id: Number(req.query.productId) } : {};
    const docs = await db.collection('col_products_reviews').find(filter).sort({ _id: -1 }).limit(30).toArray();
    res.json({ ok: true, count: docs.length, data: docs });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/nosql/reviews - Crear reseña cumpliendo JSON Schema estricto
router.post('/reviews', verifyToken, authorizeRoles('admin', 'comprador'), async (req, res) => {
  try {
    const db = getMongoDb();
    const { pg_product_id, rating, comment, verified_purchase = true } = req.body;
    if (!pg_product_id || !rating || !comment) {
      return res.status(400).json({ ok: false, error: 'pg_product_id, rating (1-5) y comment son obligatorios' });
    }

    const doc = {
      pg_product_id: new Int32(Number(pg_product_id)),
      pg_user_id: new Int32(Number(req.user.id || 1)),
      rating: new Int32(Number(rating)),
      comment: String(comment),
      verified_purchase: Boolean(verified_purchase),
      created_at: new Date(),
      audit_marker: 'API_HIBRIDA_U3'
    };

    const result = await db.collection('col_products_reviews').insertOne(doc);

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'col_products_reviews',
      documentoId: result.insertedId.toString(),
      descripcion: `Nueva reseña en MongoDB para producto PG_ID=${pg_product_id} (rating=${rating})`,
      userId: req.user.id,
      productId: pg_product_id,
      datosPosteriores: doc
    });

    res.status(201).json({ ok: true, insertedId: result.insertedId, data: doc });
  } catch (err) {
    res.status(400).json({ ok: false, error: 'Error de validación BSON Schema en MongoDB', detail: err.message });
  }
});

// PUT /api/nosql/reviews/:id - Actualizar comentario/rating
router.put('/reviews/:id', verifyToken, authorizeRoles('admin', 'comprador', 'soporte'), async (req, res) => {
  try {
    const db = getMongoDb();
    const oid = new ObjectId(req.params.id);
    const prev = await db.collection('col_products_reviews').findOne({ _id: oid });
    if (!prev) return res.status(404).json({ ok: false, error: 'Reseña no encontrada' });

    const updates = {};
    if (req.body.rating !== undefined) updates.rating = new Int32(Number(req.body.rating));
    if (req.body.comment !== undefined) updates.comment = String(req.body.comment);

    await db.collection('col_products_reviews').updateOne({ _id: oid }, { $set: updates });
    const updated = await db.collection('col_products_reviews').findOne({ _id: oid });

    await registrarAuditoria({
      operacion: 'UPDATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'col_products_reviews',
      documentoId: req.params.id,
      descripcion: `Reseña actualizada ID=${req.params.id}`,
      userId: req.user.id,
      datosAnteriores: prev,
      datosPosteriores: updated
    });

    res.json({ ok: true, data: updated });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// DELETE /api/nosql/reviews/:id - Eliminar reseña (admin, soporte)
router.delete('/reviews/:id', verifyToken, authorizeRoles('admin', 'soporte'), async (req, res) => {
  try {
    const db = getMongoDb();
    const oid = new ObjectId(req.params.id);
    const prev = await db.collection('col_products_reviews').findOne({ _id: oid });
    if (!prev) return res.status(404).json({ ok: false, error: 'Reseña no encontrada' });

    await db.collection('col_products_reviews').deleteOne({ _id: oid });

    await registrarAuditoria({
      operacion: 'DELETE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'col_products_reviews',
      documentoId: req.params.id,
      descripcion: `Reseña eliminada ID=${req.params.id}`,
      userId: req.user.id,
      datosAnteriores: prev
    });

    res.json({ ok: true, deletedId: req.params.id });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// GET & POST /api/nosql/tracking - Seguimiento logístico en MongoDB
router.get('/tracking', verifyToken, async (req, res) => {
  try {
    const db = getMongoDb();
    const docs = await db.collection('col_shipment_tracking').find({}).sort({ _id: -1 }).limit(30).toArray();
    res.json({ ok: true, count: docs.length, data: docs });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.post('/tracking', verifyToken, authorizeRoles('admin', 'logistica'), async (req, res) => {
  try {
    const db = getMongoDb();
    const { tracking_code, pg_order_id, pg_user_id, status = 'IN_TRANSIT', carrier = 'DHL_EXPRESS' } = req.body;
    const doc = {
      tracking_code: String(tracking_code || `TRK-${Date.now()}`),
      pg_order_id: new Int32(Number(pg_order_id || 1)),
      pg_user_id: new Int32(Number(pg_user_id || req.user.id || 1)),
      status,
      carrier: String(carrier),
      updated_at: new Date(),
      audit_marker: 'API_HIBRIDA_U3'
    };
    const ins = await db.collection('col_shipment_tracking').insertOne(doc);

    await registrarAuditoria({
      operacion: 'CREATE',
      usuario: req.user.email,
      rol: req.user.role,
      ip: req.ip,
      entidad: 'col_shipment_tracking',
      documentoId: ins.insertedId.toString(),
      descripcion: `Guía logística creada ${doc.tracking_code} para orden PG_ID=${doc.pg_order_id}`,
      userId: req.user.id,
      datosPosteriores: doc
    });

    res.status(201).json({ ok: true, insertedId: ins.insertedId, data: doc });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// GET /api/nosql/logs - Auditoría almacenada en MongoDB
router.get('/logs', verifyToken, authorizeRoles('admin', 'auditor', 'soporte'), async (req, res) => {
  try {
    const db = getMongoDb();
    const docs = await db.collection('col_logs').find({}).sort({ timestamp: -1 }).limit(30).toArray();
    res.json({ ok: true, count: docs.length, data: docs });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;