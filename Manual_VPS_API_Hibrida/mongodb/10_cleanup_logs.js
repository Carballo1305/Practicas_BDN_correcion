db = db.getSiblingDB('pivot_db');

// Deja exactamente:
// - 30 logs de carga inicial (10 por tabla)
// - 6 logs reales de la demo del buyer
// - 3 logs de la demo de rubrica (UPDATE, DELETE y READ de admin)
const keep = [];

db.col_logs.find({ contexto: { $in: ['seed', 'demo_rubrica'] } }).forEach((l) => keep.push(l._id));

// Logs reales del buyer. Se excluyen dos intentos viejos con IDs artificiales
// que se usaron antes de la demo final.
db.col_logs.find({
  usuario: 'usr_buyer',
  documento: { $nin: ['000000000000000000000001', 'AUD-GQL-1796676935'] }
}).forEach((l) => keep.push(l._id));

db.col_logs.updateMany(
  { _id: { $in: keep }, usuario: 'usr_buyer' },
  { $set: { contexto: 'demo_buyer' } }
);
db.col_logs.updateMany(
  { _id: { $in: keep }, usuario: 'usr_admin' },
  { $set: { contexto: 'demo_rubrica' } }
);

const result = db.col_logs.deleteMany({ _id: { $nin: keep } });
print(`10_cleanup_logs | DELETED=${result.deletedCount} | KEPT=${db.col_logs.countDocuments()} | SEED=${db.col_logs.countDocuments({contexto:'seed'})} | BUYER=${db.col_logs.countDocuments({contexto:'demo_buyer'})} | RUBRICA=${db.col_logs.countDocuments({contexto:'demo_rubrica'})}`);
