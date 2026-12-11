db = db.getSiblingDB('pivot_db');

let pass = 0, fail = 0;
function expectReject(name, fn) {
  try {
    fn();
    fail++; print(`FAIL | ${name} | fue aceptado`);
  } catch (e) {
    if (e.code === 121) { pass++; print(`PASS | ${name} | rechazado 121`); }
    else { fail++; print(`FAIL | ${name} | error ${e.code}: ${e.message}`); }
  }
}
function expectAccept(name, fn) {
  try { fn(); pass++; print(`PASS | ${name} | aceptado`); }
  catch (e) { fail++; print(`FAIL | ${name} | ${e.code}: ${e.message}`); }
}

// col_products_reviews
expectReject('review.rating_fuera_de_rango', () => db.col_products_reviews.insertOne({
  pg_product_id: NumberInt(1), pg_user_id: NumberInt(1), rating: NumberInt(6), comment: 'x'
}));
expectReject('review.sin_comment', () => db.col_products_reviews.insertOne({
  pg_product_id: NumberInt(1), pg_user_id: NumberInt(1), rating: NumberInt(5)
}));
expectReject('review.propiedad_extra', () => db.col_products_reviews.insertOne({
  pg_product_id: NumberInt(1), pg_user_id: NumberInt(1), rating: NumberInt(5), comment: 'ok', hack: true
}));
expectAccept('review.valida', () => {
  const r = db.col_products_reviews.insertOne({
    pg_product_id: NumberInt(1), pg_user_id: NumberInt(1), rating: NumberInt(5),
    comment: 'SCHEMA_VALIDO', verified_purchase: true, created_at: new Date()
  });
  db.col_products_reviews.deleteOne({ _id: r.insertedId });
});

// col_users_adress
expectReject('address.postal_invalido', () => db.col_users_adress.insertOne({
  pg_user_id: NumberInt(1), street: 'Calle 1', city: 'Puebla', state: 'Puebla',
  postal_code: 'ABC', is_default: false
}));
expectAccept('address.valida', () => {
  const r = db.col_users_adress.insertOne({
    pg_user_id: NumberInt(1), street: 'Calle 1', city: 'Puebla', state: 'Puebla',
    postal_code: '73000', is_default: false
  });
  db.col_users_adress.deleteOne({ _id: r.insertedId });
});

// col_shipment_tracking
expectReject('shipment.status_invalido', () => db.col_shipment_tracking.insertOne({
  tracking_code: 'SCHEMA-1', pg_order_id: NumberInt(1), pg_user_id: NumberInt(1),
  status: 'LOST', carrier: 'DHL'
}));
expectAccept('shipment.valido', () => {
  const r = db.col_shipment_tracking.insertOne({
    tracking_code: 'SCHEMA-1', pg_order_id: NumberInt(1), pg_user_id: NumberInt(1),
    status: 'PENDING', carrier: 'DHL'
  });
  db.col_shipment_tracking.deleteOne({ _id: r.insertedId });
});

// col_logs
expectReject('log.operacion_invalida', () => db.col_logs.insertOne({
  timestamp: new Date(), operacion: 'HACK', usuario: 'x', rol: 'system', ip: '127.0.0.1',
  coleccion: 'col_logs', documento: 'x', descripcion: 'x', estado: 'SUCCESS'
}));
expectAccept('log.valido', () => {
  const r = db.col_logs.insertOne({
    timestamp: new Date(), operacion: 'READ', usuario: 'schema_test', rol: 'system', ip: '127.0.0.1',
    coleccion: 'col_products_reviews', documento: 'TEST', descripcion: 'Prueba de esquema', estado: 'SUCCESS'
  });
  db.col_logs.deleteOne({ _id: r.insertedId });
});

print(`RESUMEN_SCHEMAS | PASS=${pass} FAIL=${fail}`);
if (fail > 0) throw new Error(`Esquemas con fallos: ${fail}`);
