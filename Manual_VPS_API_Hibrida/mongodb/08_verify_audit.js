db = db.getSiblingDB('pivot_db');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; print(`PASS | ${name}${detail ? ' | ' + detail : ''}`); }
  else { fail++; print(`FAIL | ${name}${detail ? ' | ' + detail : ''}`); }
}

const collections = ['col_users_adress', 'col_products_reviews', 'col_shipment_tracking'];

collections.forEach((name) => {
  const docs = db.getCollection(name).find().toArray();
  let missing = 0;
  docs.forEach((doc) => {
    if (!db.col_logs.findOne({
      operacion: 'CREATE', estado: 'SUCCESS', coleccion: name, documento: String(doc._id)
    })) missing++;
  });
  check(`documentos_actuales_con_CREATE:${name}`, missing === 0, `docs=${docs.length} sin_log=${missing}`);
});

let orphans = 0;
db.col_logs.find({ operacion: 'CREATE', estado: 'SUCCESS' }).forEach((log) => {
  if (!log.documento || !/^[0-9a-fA-F]{24}$/.test(log.documento)) return;
  const col = db.getCollection(log.coleccion);
  if (!col) { orphans++; return; }
  const exists = col.findOne({ _id: ObjectId(log.documento) });
  const deleted = db.col_logs.findOne({
    operacion: 'DELETE', estado: 'SUCCESS', coleccion: log.coleccion, documento: log.documento
  });
  if (!exists && !deleted) orphans++;
});
check('CREATE_sin_documento_ni_DELETE', orphans === 0, `orphans=${orphans}`);

let badFields = 0;
db.col_logs.find().forEach((log) => {
  ['timestamp', 'operacion', 'usuario', 'rol', 'ip', 'coleccion', 'documento', 'descripcion', 'estado']
    .forEach((field) => { if (log[field] === undefined || log[field] === null || log[field] === '') badFields++; });
});
check('logs_con_campos_obligatorios', badFields === 0, `faltantes=${badFields}`);

const denied = db.col_logs.countDocuments({ estado: 'DENIED' });
check('existe_al_menos_un_intento_denegado', denied > 0, `denied=${denied}`);

print(`RESUMEN_AUDIT | PASS=${pass} FAIL=${fail} | TOTAL_LOGS=${db.col_logs.countDocuments()}`);
if (fail > 0) throw new Error(`Auditoria inconsistente: ${fail} fallos`);
