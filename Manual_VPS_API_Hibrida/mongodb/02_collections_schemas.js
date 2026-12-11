db = db.getSiblingDB('pivot_db');

// Esquemas JSON Schema de las 4 colecciones.
// Se aplican con validationLevel strict y validationAction error:
// cualquier documento que no cumpla se rechaza.
const schemas = {
  col_users_adress: {
    bsonType: 'object',
    required: ['pg_user_id', 'street', 'city', 'state', 'postal_code', 'is_default'],
    additionalProperties: false,
    properties: {
      _id: { bsonType: 'objectId' },
      pg_user_id: { bsonType: 'number', minimum: 1, description: 'FK logica a tb_users.ID' },
      street: { bsonType: 'string', minLength: 5 },
      city: { bsonType: 'string', minLength: 2 },
      state: { bsonType: 'string', minLength: 2 },
      postal_code: { bsonType: 'string', pattern: '^[0-9]{5}$' },
      is_default: { bsonType: 'bool' },
      audit_marker: { bsonType: 'string' }
    }
  },
  col_products_reviews: {
    bsonType: 'object',
    required: ['pg_product_id', 'pg_user_id', 'rating', 'comment'],
    additionalProperties: false,
    properties: {
      _id: { bsonType: 'objectId' },
      pg_product_id: { bsonType: 'number', minimum: 1, description: 'FK logica a tb_products.ID' },
      pg_user_id: { bsonType: 'number', minimum: 1, description: 'FK logica a tb_users.ID' },
      rating: { bsonType: 'number', minimum: 1, maximum: 5, description: 'Calificacion entera 1-5' },
      comment: { bsonType: 'string', minLength: 3, maxLength: 1000 },
      verified_purchase: { bsonType: 'bool' },
      created_at: { bsonType: 'date' },
      audit_marker: { bsonType: 'string' }
    }
  },
  col_shipment_tracking: {
    bsonType: 'object',
    required: ['tracking_code', 'pg_order_id', 'pg_user_id', 'status', 'carrier'],
    additionalProperties: false,
    properties: {
      _id: { bsonType: 'objectId' },
      tracking_code: { bsonType: 'string', minLength: 6 },
      pg_order_id: { bsonType: 'number', minimum: 1 },
      pg_user_id: { bsonType: 'number', minimum: 1 },
      status: { enum: ['PENDING', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED'] },
      carrier: { bsonType: 'string' },
      updated_at: { bsonType: 'date' },
      audit_marker: { bsonType: 'string' }
    }
  },
  col_logs: {
    bsonType: 'object',
    required: ['timestamp', 'operacion', 'usuario', 'rol', 'ip', 'coleccion', 'documento', 'descripcion', 'estado'],
    additionalProperties: false,
    properties: {
      _id: { bsonType: 'objectId' },
      timestamp: { bsonType: 'date' },
      operacion: { enum: ['CREATE', 'READ', 'UPDATE', 'DELETE'] },
      usuario: { bsonType: 'string' },
      rol: { bsonType: 'string' },
      ip: { bsonType: 'string' },
      coleccion: { bsonType: 'string' },
      documento: { bsonType: 'string' },
      descripcion: { bsonType: 'string' },
      estado: { enum: ['SUCCESS', 'DENIED'] },
      datos_anteriores: {},
      datos_posteriores: {},
      contexto: { bsonType: 'string' }
    }
  }
};

const existing = db.getCollectionNames();
Object.keys(schemas).forEach((name) => {
  const options = {
    validator: { $jsonSchema: schemas[name] },
    validationLevel: 'strict',
    validationAction: 'error'
  };
  if (existing.includes(name)) {
    db.runCommand(Object.assign({ collMod: name }, options));
    print(`SCHEMA_UPDATED | ${name}`);
  } else {
    db.createCollection(name, options);
    print(`SCHEMA_CREATED | ${name}`);
  }
});

print('02_collections_schemas completado: 4 colecciones con JSON Schema estricto.');
