const { ApolloServer } = require('@apollo/server');
const { startStandaloneServer } = require('@apollo/server/standalone');
const { MongoClient, ObjectId } = require('mongodb');
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');

const MONGO_URI = process.env.MONGO_URI;
const MONGO_DB = process.env.MONGO_DB || 'pivot_db';
const PORT = parseInt(process.env.PORT || '4000', 10);
const JWT_SECRET = process.env.JWT_SECRET || 'change_me';

let db;
let sql;

async function initSql() {
  sql = mysql.createPool({
    host: process.env.MYSQL_HOST || 'mysql',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASS,
    database: process.env.MYSQL_DB || 'db_test_7b',
    charset: 'utf8mb4',
    allowPublicKeyRetrieval: true,
    waitForConnections: true,
    connectionLimit: 5
  });
  await sql.query('SELECT 1');
}

async function namesFor(ids, table, column) {
  const clean = [...new Set(ids.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!clean.length) return new Map();
  try {
    const [rows] = await sql.query(
      `SELECT ID AS id, ${column} AS name FROM ${table} WHERE ID IN (?)`,
      [clean]
    );
    return new Map(rows.map(r => [Number(r.id), r.name]));
  } catch (err) {
    console.error(`SQL lookup failed for ${table}:`, err.message);
    return new Map();
  }
}

async function enrichReviews(docs) {
  const [products, users] = await Promise.all([
    namesFor(docs.map(d => d.pg_product_id), 'tb_products', 'name'),
    namesFor(docs.map(d => d.pg_user_id), 'tb_users', 'nick')
  ]);
  return docs.map(d => ({
    ...d,
    id: d._id.toString(),
    product_name: products.get(Number(d.pg_product_id)) || `Producto #${d.pg_product_id}`,
    user_name: users.get(Number(d.pg_user_id)) || `Usuario #${d.pg_user_id}`
  }));
}

async function enrichShipments(docs) {
  const users = await namesFor(docs.map(d => d.pg_user_id), 'tb_users', 'nick');
  return docs.map(d => ({
    ...d,
    id: d._id.toString(),
    user_name: users.get(Number(d.pg_user_id)) || `Usuario #${d.pg_user_id}`
  }));
}

async function registrarLog(ctx, operacion, coleccion, docId, descripcion, estado, prevData = null, newData = null) {
  await db.collection('col_logs').insertOne({
    timestamp: new Date(),
    operacion,
    usuario: ctx.usuario || 'anonimo',
    rol: ctx.rol || 'not_registered',
    ip: ctx.ip || '0.0.0.0',
    coleccion,
    documento: String(docId || 'N/A'),
    descripcion,
    estado,
    datos_anteriores: prevData,
    datos_posteriores: newData
  });
}

const typeDefs = `#graphql
  type Review {
    id: ID!
    product_name: String!
    user_name: String!
    rating: Int!
    comment: String!
    verified_purchase: Boolean
  }

  type Shipment {
    id: ID!
    tracking_code: String!
    pg_order_id: Int!
    user_name: String!
    status: String!
    carrier: String
  }

  type Query {
    reviews(minRating: Int, limit: Int, offset: Int): [Review!]!
    shipmentsByStatus(status: String!): [Shipment!]!
  }

  type Mutation {
    createReview(pg_product_id: Int!, pg_user_id: Int!, rating: Int!, comment: String!): Review!
    updateShipmentStatus(tracking_code: String!, new_status: String!): Shipment!
    deleteReview(id: ID!): Boolean!
  }
`;

const STATUSES = ['PENDING', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED'];

const resolvers = {
  Query: {
    reviews: async (_, { minRating = 1, limit = 10, offset = 0 }, ctx) => {
      const docs = await db.collection('col_products_reviews')
        .find({ rating: { $gte: minRating } })
        .skip(offset)
        .limit(limit)
        .toArray();
      await registrarLog(ctx, 'READ', 'col_products_reviews', 'FILTER_QUERY', `Consulta de reseñas con rating >= ${minRating}`, 'SUCCESS');
      return enrichReviews(docs);
    },
    shipmentsByStatus: async (_, { status }, ctx) => {
      const allowed = ['superadmin', 'admin', 'support', 'seller', 'buyer'];
      if (!allowed.includes(ctx.rol)) {
        await registrarLog(ctx, 'READ', 'col_shipment_tracking', 'DENIED', `Consulta no autorizada para rol ${ctx.rol}`, 'DENIED');
        throw new Error(`Acceso denegado: el rol '${ctx.rol}' no puede consultar envíos.`);
      }
      if (['seller', 'buyer'].includes(ctx.rol) && !ctx.pg_user_id) {
        await registrarLog(ctx, 'READ', 'col_shipment_tracking', 'DENIED', `Rol ${ctx.rol} sin pg_user_id`, 'DENIED');
        throw new Error('Acceso denegado: falta identidad de usuario en el token.');
      }
      const filter = { status };
      if (['seller', 'buyer'].includes(ctx.rol)) filter.pg_user_id = Number(ctx.pg_user_id);
      const docs = await db.collection('col_shipment_tracking').find(filter).toArray();
      await registrarLog(ctx, 'READ', 'col_shipment_tracking', 'STATUS_QUERY', `Consulta de envíos en estado ${status}`, 'SUCCESS');
      return enrichShipments(docs);
    }
  },
  Mutation: {
    createReview: async (_, args, ctx) => {
      if (!['superadmin', 'admin', 'buyer'].includes(ctx.rol)) {
        await registrarLog(ctx, 'CREATE', 'col_products_reviews', 'DENIED', `Intento no autorizado por rol ${ctx.rol}`, 'DENIED');
        throw new Error(`Acceso denegado: el rol '${ctx.rol}' no puede crear reseñas.`);
      }
      if (ctx.rol === 'buyer' && Number(args.pg_user_id) !== Number(ctx.pg_user_id)) {
        await registrarLog(ctx, 'CREATE', 'col_products_reviews', 'DENIED', 'Buyer intentó crear reseña para otro usuario', 'DENIED');
        throw new Error('Acceso denegado: solo puedes crear reseñas para tu propio usuario.');
      }
      const doc = { ...args, verified_purchase: true, created_at: new Date() };
      const res = await db.collection('col_products_reviews').insertOne(doc);
      await registrarLog(ctx, 'CREATE', 'col_products_reviews', res.insertedId, 'Nueva reseña creada vía GraphQL', 'SUCCESS', null, doc);
      const [created] = await enrichReviews([{ ...doc, _id: res.insertedId }]);
      return created;
    },
    updateShipmentStatus: async (_, { tracking_code, new_status }, ctx) => {
      if (!['superadmin', 'admin', 'seller', 'support'].includes(ctx.rol)) {
        await registrarLog(ctx, 'UPDATE', 'col_shipment_tracking', tracking_code, `Intento de actualización denegado para rol ${ctx.rol}`, 'DENIED');
        throw new Error(`Acceso denegado: el rol '${ctx.rol}' no puede actualizar envíos.`);
      }
      if (!STATUSES.includes(new_status)) throw new Error(`Estado inválido: ${new_status}`);
      const prev = await db.collection('col_shipment_tracking').findOne({ tracking_code });
      if (!prev) throw new Error('Código de rastreo no encontrado');
      if (ctx.rol === 'seller' && Number(prev.pg_user_id) !== Number(ctx.pg_user_id)) {
        await registrarLog(ctx, 'UPDATE', 'col_shipment_tracking', prev._id, 'Seller intentó actualizar envío de otro usuario', 'DENIED');
        throw new Error('Acceso denegado: solo puedes actualizar tus propios envíos.');
      }
      await db.collection('col_shipment_tracking').updateOne(
        { tracking_code },
        { $set: { status: new_status, updated_at: new Date() } }
      );
      const updated = await db.collection('col_shipment_tracking').findOne({ tracking_code });
      await registrarLog(ctx, 'UPDATE', 'col_shipment_tracking', prev._id, `Estado cambiado a ${new_status}`, 'SUCCESS', { status: prev.status }, { status: new_status });
      const [result] = await enrichShipments([updated]);
      return result;
    },
    deleteReview: async (_, { id }, ctx) => {
      if (!['superadmin', 'admin'].includes(ctx.rol)) {
        await registrarLog(ctx, 'DELETE', 'col_products_reviews', id, `Intento de eliminación denegado para rol ${ctx.rol}`, 'DENIED');
        throw new Error(`Acceso denegado: el rol '${ctx.rol}' no tiene privilegios para eliminar reseñas.`);
      }
      let oid;
      try { oid = new ObjectId(id); } catch { throw new Error('ID inválido'); }
      const prev = await db.collection('col_products_reviews').findOne({ _id: oid });
      const res = await db.collection('col_products_reviews').deleteOne({ _id: oid });
      await registrarLog(ctx, 'DELETE', 'col_products_reviews', id, 'Reseña eliminada vía GraphQL', 'SUCCESS', prev, null);
      return res.deletedCount === 1;
    }
  }
};

async function start() {
  const client = new MongoClient(MONGO_URI);
  await client.connect();
  db = client.db(MONGO_DB);
  await initSql();

  const server = new ApolloServer({ typeDefs, resolvers });
  const { url } = await startStandaloneServer(server, {
    listen: { port: PORT },
    context: async ({ req }) => {
      const auth = req.headers.authorization || '';
      let usuario = 'anonimo';
      let rol = 'not_registered';
      let pg_user_id = null;
      if (auth.startsWith('Bearer ')) {
        try {
          const payload = jwt.verify(auth.slice(7), JWT_SECRET);
          usuario = payload.sub || 'anonimo';
          rol = payload.rol || 'not_registered';
          pg_user_id = payload.pg_user_id ? Number(payload.pg_user_id) : null;
        } catch {
          // Token inválido: queda como no registrado y solo puede leer reseñas públicas.
        }
      }
      return {
        usuario,
        rol,
        pg_user_id,
        ip: req.socket.remoteAddress
      };
    }
  });
  console.log(`GraphQL listo en ${url}`);
}

start().catch(err => {
  console.error(err);
  process.exit(1);
});
