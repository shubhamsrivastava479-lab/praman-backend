const { verifyToken } = require('../services/auth');
const { db } = require('../db');

// A login token is only as good as the account behind it. On every request the account is
// looked up again, so a removed team member, a suspended firm, a changed role or a changed
// password stops working at once (not days later when the token would have expired).
function accountProblem(claims) {
  const users = (db.data && db.data.users) || null;
  if (!users) return null;                                   // data not loaded yet (start-up)
  const u = users.find(x => x.id === claims.id);
  if (!u) return { status: 401, error: 'Session expired, please log in again' };
  if ((u.role || 'vendor_admin') !== claims.role) return { status: 401, error: 'Your access has changed. Please log in again.' };
  if (u.tokensValidFrom && (claims.iat || 0) * 1000 < Date.parse(u.tokensValidFrom) - 1000) return { status: 401, error: 'Session expired, please log in again' };
  const team = ['agent', 'viewer', 'insurer'].includes(u.role);
  const firm = team ? users.find(x => x.id === u.parentVendorId) : u;
  if (team && (!firm || firm.id !== claims.vendorRootId)) return { status: 401, error: 'Session expired, please log in again' };
  if (u.role !== 'super_admin' && (!firm || firm.approved === false)) return { status: 403, error: firm && firm.status === 'suspended' ? 'This account is suspended. Contact the platform admin.' : 'This account is not active.' };
  return null;
}

function requireAuth(req, res, next) {
  const header = req.get('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not logged in' });
  try {
    req.user = verifyToken(token);
  } catch {
    return res.status(401).json({ error: 'Session expired, please log in again' });
  }
  // A consumer-app login works only on /api/consumer, never on the business APIs.
  if (req.user.role === 'consumer') return res.status(403).json({ error: 'This login is for the SatyaSakshi Praman app only.' });
  if (!req.user.id || !req.user.role) return res.status(401).json({ error: 'Session expired, please log in again' });
  const bad = accountProblem(req.user);
  if (bad) return res.status(bad.status).json({ error: bad.error });
  next();
}

module.exports = { requireAuth, accountProblem };
