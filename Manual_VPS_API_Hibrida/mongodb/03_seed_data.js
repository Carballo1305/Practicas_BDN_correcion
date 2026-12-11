db = db.getSiblingDB('pivot_db');

function seedLog(collection, docs, result) {
  docs.forEach((doc, i) => {
    db.col_logs.insertOne({
      timestamp: doc.created_at || doc.updated_at || new Date(),
      operacion: 'CREATE',
      usuario: 'seed_loader',
      rol: 'system',
      ip: '127.0.0.1',
      coleccion: collection,
      documento: String(result.insertedIds[i]),
      descripcion: 'Carga inicial de datos (seed)',
      estado: 'SUCCESS',
      datos_anteriores: null,
      datos_posteriores: Object.assign({}, doc, { _id: result.insertedIds[i] }),
      contexto: 'seed'
    });
  });
}

// 10 documentos en col_users_adress
const addresses = [];
for (let i = 1; i <= 10; i++) {
  addresses.push({
    pg_user_id: NumberInt(i),
    street: `Av. Principal #${100 + i}`,
    city: i % 2 === 0 ? "Xicotepec de Juárez" : "Puebla",
    state: "Puebla",
    postal_code: `730${80 + (i % 10)}`,
    is_default: i === 1
  });
}
const addrRes = db.col_users_adress.insertMany(addresses);
seedLog('col_users_adress', addresses, addrRes);

// 10 documentos en col_products_reviews
const reviews = [];
for (let i = 1; i <= 10; i++) {
  reviews.push({
    pg_product_id: NumberInt(i),
    pg_user_id: NumberInt(i),
    rating: NumberInt((i % 5) + 1),
    comment: `Excelente servicio y calidad en el negocio/producto #${i}`,
    verified_purchase: true,
    created_at: new Date()
  });
}
const revRes = db.col_products_reviews.insertMany(reviews);
seedLog('col_products_reviews', reviews, revRes);

// 10 documentos en col_shipment_tracking
const statuses = ["PENDING", "IN_TRANSIT", "DELIVERED", "IN_TRANSIT"];
const shipments = [];
for (let i = 1; i <= 10; i++) {
  shipments.push({
    tracking_code: `TRK-2026-00${i}`,
    pg_order_id: NumberInt(i),
    pg_user_id: NumberInt(i),
    status: statuses[i % statuses.length],
    carrier: i % 2 === 0 ? "DHL Express" : "Estafeta",
    updated_at: new Date()
  });
}
const shpRes = db.col_shipment_tracking.insertMany(shipments);
seedLog('col_shipment_tracking', shipments, shpRes);

print("03_seed_data completado: 10 documentos insertados en cada colección.");
