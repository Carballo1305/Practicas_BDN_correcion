db = db.getSiblingDB('pivot_db');

function ensureRole(spec) {
  let exists = null;
  try { exists = db.getRole(spec.role); } catch (e) { exists = null; }
  if (exists) {
    db.updateRole(spec.role, { privileges: spec.privileges, roles: spec.roles });
  } else {
    db.createRole(spec);
  }
}

// 7 roles del contexto e-commerce, sin privilegios de escritura cruzada.
ensureRole({
  role: 'role_superadmin',
  privileges: [
    { resource: { db: 'pivot_db', collection: 'col_users_adress' }, actions: ['find', 'insert', 'update', 'remove', 'createIndex'] },
    { resource: { db: 'pivot_db', collection: 'col_products_reviews' }, actions: ['find', 'insert', 'update', 'remove', 'createIndex'] },
    { resource: { db: 'pivot_db', collection: 'col_shipment_tracking' }, actions: ['find', 'insert', 'update', 'remove', 'createIndex'] },
    { resource: { db: 'pivot_db', collection: 'col_logs' }, actions: ['find', 'insert'] }
  ],
  roles: [{ role: 'userAdmin', db: 'pivot_db' }]
});

ensureRole({
  role: 'role_admin',
  privileges: [
    { resource: { db: 'pivot_db', collection: 'col_users_adress' }, actions: ['find', 'insert', 'update', 'remove'] },
    { resource: { db: 'pivot_db', collection: 'col_products_reviews' }, actions: ['find', 'insert', 'update', 'remove'] },
    { resource: { db: 'pivot_db', collection: 'col_shipment_tracking' }, actions: ['find', 'insert', 'update', 'remove'] },
    { resource: { db: 'pivot_db', collection: 'col_logs' }, actions: ['find'] }
  ],
  roles: []
});

ensureRole({
  role: 'role_seller',
  privileges: [
    { resource: { db: 'pivot_db', collection: 'col_products_reviews' }, actions: ['find','insert'] },
    { resource: { db: 'pivot_db', collection: 'col_shipment_tracking' }, actions: ['find','insert'] }
  ],
  roles: []
});

ensureRole({
  role: 'role_buyer',
  privileges: [
    { resource: { db: 'pivot_db', collection: 'col_users_adress' }, actions: ['find'] },
    { resource: { db: 'pivot_db', collection: 'col_products_reviews' }, actions: ['find'] }
  ],
  roles: []
});

ensureRole({
  role: 'role_support',
  privileges: [
    { resource: { db: 'pivot_db', collection: 'col_users_adress' }, actions: ['find'] },
    { resource: { db: 'pivot_db', collection: 'col_products_reviews' }, actions: ['find'] },
    { resource: { db: 'pivot_db', collection: 'col_shipment_tracking' }, actions: ['find', 'update'] },
    { resource: { db: 'pivot_db', collection: 'col_logs' }, actions: ['find'] }
  ],
  roles: []
});

ensureRole({
  role: 'role_common',
  privileges: [
    { resource: { db: 'pivot_db', collection: 'col_products_reviews' }, actions: ['find'] },
    { resource: { db: 'pivot_db', collection: 'col_users_adress' }, actions: ['find'] }
  ],
  roles: []
});

ensureRole({
  role: 'role_not_registered',
  privileges: [
    { resource: { db: 'pivot_db', collection: 'col_products_reviews' }, actions: ['find'] }
  ],
  roles: []
});

// Usuario de servicio para GraphQL: solo lo necesario para resolver y auditar.
ensureRole({
  role: 'role_api',
  privileges: [
    { resource: { db: 'pivot_db', collection: 'col_products_reviews' }, actions: ['find', 'insert', 'remove'] },
    { resource: { db: 'pivot_db', collection: 'col_shipment_tracking' }, actions: ['find', 'update'] },
    { resource: { db: 'pivot_db', collection: 'col_logs' }, actions: ['insert'] }
  ],
  roles: []
});

// 7 cuentas de prueba
const usuarios = [
  { user: 'usr_superadmin', pwd: 'SuperPass2026!', roles: ['role_superadmin'] },
  { user: 'usr_admin', pwd: 'AdminPass2026!', roles: ['role_admin'] },
  { user: 'usr_seller', pwd: 'SellerPass2026!', roles: ['role_seller'] },
  { user: 'usr_buyer', pwd: 'BuyerPass2026!', roles: ['role_buyer'] },
  { user: 'usr_support', pwd: 'SupportPass2026!', roles: ['role_support'] },
  { user: 'usr_common', pwd: 'CommonPass2026!', roles: ['role_common'] },
  { user: 'usr_guest', pwd: 'GuestPass2026!', roles: ['role_not_registered'] }
];

usuarios.forEach(u => {
  let exists = null;
  try { exists = db.getUser(u.user); } catch (e) { exists = null; }
  if (exists) db.updateUser(u.user, { roles: u.roles });
  else db.createUser({ user: u.user, pwd: u.pwd, roles: u.roles });
});

// Cuenta de servicio de la API (no usar root en GraphQL).
const svcPass = process.env.SVC_GRAPHQL_PASS || 'change_me';
let svc = null;
try { svc = db.getUser('svc_graphql'); } catch (e) { svc = null; }
if (!svc) db.createUser({ user: 'svc_graphql', pwd: svcPass, roles: ['role_api'] });

print('01_users_roles completado: 7 roles, 7 usuarios y svc_graphql configurados.');
