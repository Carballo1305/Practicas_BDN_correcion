const { Pool } = require('pg');
const { MongoClient, Int32, Double } = require('mongodb');

const pgPool = new Pool({
  host: process.env.PG_HOST || 'postgres_aaron_paredes',
  port: Number(process.env.PG_PORT || 5432),
  user: process.env.PG_USER || 'aaron_carballo',
  password: process.env.PG_PASSWORD || '1305',
  database: process.env.PG_DATABASE || 'db_test_7b',
  max: 20,
  idleTimeoutMillis: 30000
});

const mongoUri =
  process.env.MONGO_URI ||
  'mongodb://admin:admin123@mongo_aaron_paredes:27017/pivot_db?authSource=admin';

const mongoClient = new MongoClient(mongoUri);
let mongoDb = null;

async function connectDatabases() {
  const pgClient = await pgPool.connect();
  pgClient.release();
  await mongoClient.connect();
  mongoDb = mongoClient.db(process.env.MONGO_DB || 'pivot_db');
  return { pgPool, mongoDb };
}

function getMongoDb() {
  if (!mongoDb) throw new Error('MongoDB no inicializado');
  return mongoDb;
}

// Auditoría dual: registra en tb_logs (PostgreSQL) y col_logs (MongoDB respetando JSON Schema)
async function registrarAuditoria({
  operacion,
  usuario = 'anonimo',
  rol = 'invitado',
  ip = '0.0.0.0',
  entidad,
  documentoId = 'N/A',
  descripcion,
  estado = 'SUCCESS',
  userId = null,
  productId = null,
  datosAnteriores = null,
  datosPosteriores = null,
  contexto = 'API_REST_HIBRIDA'
}) {
  try {
    await pgPool.query(
      `INSERT INTO tb_logs (product_id, table_name, operation, db_user, user_id, record_id, description, operation_date, operation_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), $8)`,
      [
        productId ? Number(productId) : null,
        String(entidad).slice(0, 50),
        String(operacion).slice(0, 20),
        String(usuario).slice(0, 100),
        userId ? Number(userId) : null,
        String(documentoId).slice(0, 150),
        String(descripcion),
        estado
      ]
    );
  } catch (err) {
    console.error('[Audit PG Error]:', err.message);
  }

  try {
    const db = getMongoDb();
    const doc = {
      timestamp: new Date(),
      operacion: ['CREATE', 'READ', 'UPDATE', 'DELETE'].includes(operacion) ? operacion : 'READ',
      usuario: String(usuario),
      rol: String(rol),
      ip: String(ip),
      coleccion: String(entidad),
      documento: String(documentoId),
      descripcion: String(descripcion),
      estado: estado === 'DENIED' ? 'DENIED' : 'SUCCESS',
      contexto: String(contexto)
    };
    if (datosAnteriores !== null) doc.datos_anteriores = datosAnteriores;
    if (datosPosteriores !== null) doc.datos_posteriores = datosPosteriores;
    await db.collection('col_logs').insertOne(doc);
  } catch (err) {
    console.error('[Audit Mongo Error]:', err.message);
  }
}

module.exports = { pgPool, connectDatabases, getMongoDb, registrarAuditoria, Int32, Double };