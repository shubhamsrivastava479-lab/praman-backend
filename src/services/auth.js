const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

function getSecret() {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not set in .env — add any long random string');
  }
  if (process.env.NODE_ENV === 'production' && process.env.JWT_SECRET.length < 32 && !getSecret.warned) { getSecret.warned = true; console.warn('SECURITY: JWT_SECRET is short. Use a random string of 32 characters or more.'); }
  return process.env.JWT_SECRET;
}

async function hashPassword(plain) {
  return bcrypt.hash(plain, 10);
}

async function comparePassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      vendorName: user.vendorName,
      role: user.role || 'vendor_admin',
      vendorRootId: user.vendorRootId || user.id // agents carry their parent vendor's id here
    },
    getSecret(),
    { expiresIn: '7d', algorithm: 'HS256' }
  );
}

function verifyToken(token) {
  return jwt.verify(token, getSecret(), { algorithms: ['HS256'] });   // only our own signing method is accepted
}

module.exports = { hashPassword, comparePassword, signToken, verifyToken };
