const jwt = require('jsonwebtoken');

const [rol = 'not_registered', usuario = 'anonimo', pgUserId = ''] = process.argv.slice(2);
const secret = process.env.JWT_SECRET || 'change_me';
const token = jwt.sign(
  {
    sub: usuario,
    rol,
    pg_user_id: pgUserId ? Number(pgUserId) : null
  },
  secret,
  { expiresIn: '30d' }
);

console.log(token);
