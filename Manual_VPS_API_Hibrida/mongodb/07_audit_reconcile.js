db = db.getSiblingDB('pivot_db');

// Repara la trazabilidad para datos sembrados y cierra CREATE sin DELETE.
// Es idempotente: se puede ejecutar varias veces sin duplicar logs.
const now = new Date();
const SYSTEM_USER = 'seed_loader';
const SYSTEM_ROLE = 'system';
const SYSTEM_IP = '127.0.0.1';

function hasCreateLog(collection, id) {
  return db.col_logs.findOne({
    operacion: 'CREATE',
    estado: 'SUCCESS',
    coleccion: collection,
    documento: String(id)
  });
}

function addCreateLog(collection, doc) {
  if (hasCreateLog(collection, doc._id)) return false;
  db.col_logs.insertOne({
    timestamp: doc.created_at || doc.updated_at || now,
    operacion: 'CREATE',
    usuario: SYSTEM_USER,
    rol: SYSTEM_ROLE,
    ip: SYSTEM_IP,
    coleccion: collection,
    documento: String(doc._id),
    descripcion: 'Carga inicial de datos (seed)',
    estado: 'SUCCESS',
    datos_anteriores: null,
    datos_posteriores: doc,
    contexto: 'seed'
  });
  return true;
}

const collections = ['col_users_adress', 'col_products_reviews', 'col_shipment_tracking'];
let createsAdded = 0;
collections.forEach((name) => {
  db.getCollection(name).find().forEach((doc) => {
    if (addCreateLog(name, doc)) createsAdded++;
  });
});

// Si un CREATE ya no tiene documento actual, debe existir un DELETE que lo explique.
let deletesAdded = 0;
db.col_logs.find({ operacion: 'CREATE', estado: 'SUCCESS' }).forEach((log) => {
  if (!log.documento || !/^[0-9a-fA-F]{24}$/.test(log.documento)) return;
  const col = db.getCollection(log.coleccion);
  if (!col) return;
  const exists = col.findOne({ _id: ObjectId(log.documento) });
  if (exists) return;
  const deleted = db.col_logs.findOne({
    operacion: 'DELETE',
    estado: 'SUCCESS',
    coleccion: log.coleccion,
    documento: log.documento
  });
  if (deleted) return;
  db.col_logs.insertOne({
    timestamp: new Date(),
    operacion: 'DELETE',
    usuario: 'cleanup_script',
    rol: 'system',
    ip: SYSTEM_IP,
    coleccion: log.coleccion,
    documento: log.documento,
    descripcion: 'Limpieza de datos de prueba: el documento ya no existe',
    estado: 'SUCCESS',
    datos_anteriores: log.datos_posteriores || null,
    datos_posteriores: null,
    contexto: 'cleanup'
  });
  deletesAdded++;
});

// Marca los logs generados por pruebas de seguridad para que no parezcan produccion.
db.col_logs.updateMany(
  { usuario: /^attacker_/ },
  { $set: { contexto: 'security_test' } }
);

print(`07_audit_reconcile | CREATES_ADDED=${createsAdded} | DELETES_ADDED=${deletesAdded} | TOTAL_LOGS=${db.col_logs.countDocuments()}`);
