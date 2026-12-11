require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const swaggerUi = require('swagger-ui-express');

const { connectDatabases, pgPool, getMongoDb } = require('./config/db');
const swaggerDocument = require('./swagger');
const authRoutes = require('./routes/auth.routes');
const sqlRoutes = require('./routes/sql.routes');
const nosqlRoutes = require('./routes/nosql.routes');
const hybridRoutes = require('./routes/hybrid.routes');

const app = express();
const PORT = Number(process.env.PORT || 40039);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(morgan('dev'));

app.get('/', (req, res) => {
  res.json({
    project: 'UTXJ - Bases de Datos NoSQL / Híbridas - Unidad 3',
    author: 'Aaron Paredes Carballo',
    swagger_docs: '/api-docs',
    health: '/health'
  });
});

app.get('/health', async (req, res) => {
  try {
    await pgPool.query('SELECT 1');
    const db = getMongoDb();
    await db.command({ ping: 1 });
    res.json({
      ok: true,
      port: PORT,
      postgresql: 'CONNECTED (postgres_aaron_paredes / db_test_7b)',
      mongodb: 'CONNECTED (mongo_aaron_paredes / pivot_db)',
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));
app.use('/api/auth', authRoutes);
app.use('/api/sql', sqlRoutes);
app.use('/api/nosql', nosqlRoutes);
app.use('/api/hybrid', hybridRoutes);

connectDatabases()
  .then(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`API Híbrida U3 corriendo en puerto ${PORT} | Swagger: http://0.0.0.0:${PORT}/api-docs`);
    });
  })
  .catch((err) => {
    console.error('Error conectando a las bases de datos:', err);
    process.exit(1);
  });