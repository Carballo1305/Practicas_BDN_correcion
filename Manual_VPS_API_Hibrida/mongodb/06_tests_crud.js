db = db.getSiblingDB('pivot_db');

const HOST = '127.0.0.1:27017';
const PREFIX = 'TEST06_' + Date.now();
let pass = 0, fail = 0;

function conn(user, pwd) {
  const uri = `mongodb://${user}:${encodeURIComponent(pwd)}@${HOST}/pivot_db?authSource=pivot_db`;
  return new Mongo(uri).getDB('pivot_db');
}

function check(name, fn, shouldAllow) {
  try {
    fn();
    if (shouldAllow) { pass++; print(`PASS | ${name} | ALLOWED`); }
    else { fail++; print(`FAIL | ${name} | ALLOWED (no debía)`); }
  } catch (e) {
    if (shouldAllow) { fail++; print(`FAIL | ${name} | DENIED ${e.code}`); }
    else { pass++; print(`PASS | ${name} | DENIED ${e.code}`); }
  }
}

// Datos temporales para pruebas de ownership
const testAddr = {
  pg_user_id: NumberInt(999), street: 'Audit Street 999', city: 'AuditCity',
  state: 'AuditState', postal_code: '73099', is_default: false, audit_marker: PREFIX
};
const testShip = {
  tracking_code: 'TEST06-' + Date.now(), pg_order_id: NumberInt(9999),
  pg_user_id: NumberInt(999), status: 'PENDING', carrier: 'Audit', audit_marker: PREFIX
};
db.col_users_adress.insertOne(testAddr);
db.col_shipment_tracking.insertOne(testShip);

// superadmin
const sa = conn('usr_superadmin', 'SuperPass2026!');
check('superadmin.insert_review', () => sa.col_products_reviews.insertOne({
  pg_product_id: NumberInt(1), pg_user_id: NumberInt(1), rating: NumberInt(5),
  comment: 'TEST06 superadmin', audit_marker: PREFIX
}), true);
check('superadmin.admin_users_read', () => sa.getSiblingDB('admin').system.users.find().toArray(), false);

// admin
const ad = conn('usr_admin', 'AdminPass2026!');
check('admin.insert_review', () => ad.col_products_reviews.insertOne({
  pg_product_id: NumberInt(2), pg_user_id: NumberInt(2), rating: NumberInt(4),
  comment: 'TEST06 admin', audit_marker: PREFIX
}), true);
check('admin.create_role', () => ad.createRole({ role: 'role_test06', privileges: [], roles: [] }), false);
check('admin.delete_logs', () => ad.col_logs.deleteMany({}), false);

// seller
const se = conn('usr_seller', 'SellerPass2026!');
check('seller.find_reviews', () => se.col_products_reviews.find().limit(1).toArray(), true);
check('seller.update_foreign_shipment', () => se.col_shipment_tracking.updateOne(
  { audit_marker: PREFIX }, { $set: { status: 'DELIVERED' } }
), false);
check('seller.insert_review', () => se.col_products_reviews.insertOne({
  pg_product_id: NumberInt(3), pg_user_id: NumberInt(3), rating: NumberInt(3),
  comment: 'TEST06 seller', audit_marker: PREFIX
}), false);

// buyer
const bu = conn('usr_buyer', 'BuyerPass2026!');
check('buyer.find_reviews', () => bu.col_products_reviews.find().limit(1).toArray(), true);
check('buyer.find_addresses', () => bu.col_users_adress.find().limit(1).toArray(), true);
check('buyer.update_foreign_address', () => bu.col_users_adress.updateOne(
  { audit_marker: PREFIX }, { $set: { city: 'Hacked' } }
), false);
check('buyer.insert_shipment', () => bu.col_shipment_tracking.insertOne({
  tracking_code: 'TEST06-BUY-' + Date.now(), pg_order_id: NumberInt(9998),
  pg_user_id: NumberInt(999), status: 'PENDING', carrier: 'Audit', audit_marker: PREFIX
}), false);

// support
const su = conn('usr_support', 'SupportPass2026!');
check('support.find_shipments', () => su.col_shipment_tracking.find().limit(1).toArray(), true);
check('support.delete_shipment', () => su.col_shipment_tracking.deleteOne({ audit_marker: PREFIX }), false);
check('support.insert_log', () => su.col_logs.insertOne({
  timestamp: new Date(), operacion: 'TEST06', usuario: 'usr_support',
  rol: 'role_support', ip: '127.0.0.1', estado: 'SUCCESS', audit_marker: PREFIX
}), false);

// common
const co = conn('usr_common', 'CommonPass2026!');
check('common.find_reviews', () => co.col_products_reviews.find().limit(1).toArray(), true);
check('common.insert_review', () => co.col_products_reviews.insertOne({
  pg_product_id: NumberInt(4), pg_user_id: NumberInt(4), rating: NumberInt(4),
  comment: 'TEST06 common', audit_marker: PREFIX
}), false);

// not_registered
const gu = conn('usr_guest', 'GuestPass2026!');
check('guest.find_reviews', () => gu.col_products_reviews.find().limit(1).toArray(), true);
check('guest.find_addresses', () => gu.col_users_adress.find().limit(1).toArray(), false);
check('guest.insert_review', () => gu.col_products_reviews.insertOne({
  pg_product_id: NumberInt(5), pg_user_id: NumberInt(5), rating: NumberInt(5),
  comment: 'TEST06 guest', audit_marker: PREFIX
}), false);

// Limpieza
['col_products_reviews', 'col_shipment_tracking', 'col_users_adress', 'col_logs'].forEach(c => {
  try { db.getCollection(c).deleteMany({ audit_marker: PREFIX }); } catch (e) {}
});
try { db.dropRole('role_test06'); } catch (e) {}

print(`RESUMEN | PASS=${pass} FAIL=${fail}`);
if (fail > 0) throw new Error(`Tests fallidos: ${fail}`);
