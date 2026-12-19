require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const { init } = require('./db');
const casesRouter = require('./routes/cases');
const whatsappRouter = require('./routes/whatsapp');
const whatsappAccountsRouter = require('./routes/whatsapp-accounts');
const kycRouter = require('./routes/kyc');
const geminiRouter = require('./routes/gemini');
const authRouter = require('./routes/auth');
const publicRouter = require('./routes/public');
const participantRouter = require('./routes/participant');
const superAdminRouter = require('./routes/super-admin');
const analyticsRouter = require('./routes/analytics');
const aiCallRouter = require('./routes/ai-call');
const gemini = require('./services/gemini');
const errlog = require('./services/errlog');
const scheduler = require('./services/scheduler');

const app = express();
app.set('trust proxy', 1);
// The site lives on PUBLIC_BASE_URL. Page visits on the old *.onrender.com address are sent there,
// so login happens on one address only. API calls, webhooks and sockets are left alone so nothing already set up breaks.
app.use((req, res, next) => {
  const base = process.env.PUBLIC_BASE_URL;
  if (!base || /your-deployed/i.test(base) || !['GET', 'HEAD'].includes(req.method)) return next();
  if (!/\.onrender\.com$/i.test(req.hostname || '')) return next();
  if (/^\/(api|webhooks|health|socket\.io)(\/|$)/.test(req.path)) return next();
  res.redirect(301, base.replace(/\/$/, '') + req.originalUrl);
});
const server = http.createServer(app);
app.disable('x-powered-by');
// Sockets are same-origin; only an explicitly configured site may connect from elsewhere.
const io = new Server(server, process.env.PUBLIC_BASE_URL ? { cors: { origin: process.env.PUBLIC_BASE_URL } } : {});

// Safety headers on every answer.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self), payment=(self "https://api.razorpay.com" "https://checkout.razorpay.com")');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // no plug-ins, no <base> tricks, and the pages cannot be put inside another site's frame
  res.setHeader('Content-Security-Policy', "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self' https://api.razorpay.com https://checkout.razorpay.com");
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  if (req.path.startsWith('/api/') || req.path.startsWith('/f/')) res.setHeader('Cache-Control', 'no-store');   // private data is never kept by a browser or proxy
  next();
});

app.use(require('compression')({ threshold: 1024, filter: (req, res) => /\/api\/ai-call\/.*\/(turn|photo)/.test(req.path) ? false : require('compression').filter(req, res) }));
app.use(errlog.requestLogger);
app.use(
  express.json({
    limit: '25mb',
    verify: (req, res, buf) => {
      req.rawBody = buf;
    }
  })
);

const rolesGuard = require('./services/roles').guard;
app.use('/api', (req, res, next) => /^\/(public|ai-call|participant|super-admin|live|v1|gemini|consumer)\b/.test(req.path) ? next() : rolesGuard(req, res, next));
app.use('/api/auth', authRouter);
app.use('/api/whatsapp-accounts', whatsappAccountsRouter);
app.use('/api/kyc', kycRouter);
app.use('/api/gridlines', require('./routes/gridlines'));
app.use('/api/cases', casesRouter);
app.use('/api/public/customer', require('./routes/customer-join'));
app.get('/api/public/cert/:token', async (req, res) => { await require('./db').db.read(); const c = require('./services/b2c').certificate(String(req.params.token)); c ? res.json(c) : res.status(404).json({ error: 'Certificate not found.' }); });
app.use('/api/consumer', require('./routes/consumer'));
app.use('/api/public', publicRouter);
app.use('/api/demo', require('./routes/demo'));
app.use('/api/participant', participantRouter);
app.use('/api/super-admin', superAdminRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/ai-call', aiCallRouter);
app.use('/api/billing', require('./routes/billing'));
app.use('/api/wallet', require('./routes/wallet'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/workflow', require('./routes/workflow'));
app.use('/api/integration', require('./routes/integration'));
app.use('/api/v1', require('./routes/api-v1'));
app.use('/webhooks/whatsapp', whatsappRouter);
app.use('/api/gemini', geminiRouter);
app.use('/f', require('./routes/files'));
app.use('/digilocker', require('./routes/digilocker'));
app.use('/api/live', require('./routes/live'));

app.get('/api/site-info', (req, res) => res.json({ tracking: require('./services/marketing').publicConfig(), email: process.env.CONTACT_EMAIL || process.env.PRIVACY_CONTACT_EMAIL || 'info@pramanservices.space', phone: process.env.CONTACT_PHONE || '+91 70655 67277', whatsapp: process.env.CONTACT_WHATSAPP || process.env.CONTACT_PHONE || '+91 70655 67277' }));
// The home address is the public site (with the login form); the dashboard stays at /index.html.
app.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'login.html')));
app.use(require('./services/blog').router());   // /blog pages and the site map (posts go live on their date)
// Files on the server's own disk are private: only a signed, unexpired link (made by the server for a
// logged-in user or an active report link) opens them. No folder listing, no guessing of file names.
app.use('/media', (req, res, next) => {
  const storage = require('./services/storage');
  if (!['GET', 'HEAD'].includes(req.method)) return res.sendStatus(405);
  if (!storage.localLinkOk('/media' + req.path, req.query.e, req.query.s)) return res.status(403).type('text').send('This file link has expired or is not valid. Open the file again from the case or the report.');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");   // an uploaded file can never run as a page
  next();
}, express.static(path.join(__dirname, '..', 'media'), { dotfiles: 'deny', index: false }));
// pages are revalidated (ETag) every time so a new deploy shows at once; images/fonts can be cached
app.use(express.static(path.join(__dirname, '..', 'public'), { etag: true, maxAge: 0, extensions: ['html'], setHeaders: (res, f) => { if (/\.(png|jpe?g|svg|ico|woff2?)$/i.test(f)) res.setHeader('Cache-Control', 'public, max-age=86400'); } }));

app.get('/health', (req, res) => res.json({ ok: true }));

// Public ICE server config for WebRTC — combines the free STUN server with a
// TURN server if one is configured in .env (needed for participants behind
// restrictive corporate/mobile networks where direct peer-to-peer fails).
app.get('/api/turn-config', require('./services/security').rateLimit({ windowMs: 60_000, max: 30, name: 'turn' }), (req, res) => {
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URL) {
    iceServers.push({
      urls: process.env.TURN_URL,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL
    });
  }
  res.json({ iceServers });
});

require('./services/live-signaling').attach(io);

// WebRTC signaling + live captioning (self-hosted, no Twilio/Agora needed)
io.on('connection', socket => {
  // Older call page (call.html / join.html). The room name is 'room_<case id>', so a socket can only
  // act on the one case whose room it has joined, and that case must exist.
  const roomCase = roomId => (typeof roomId === 'string' && roomId.startsWith('room_') ? roomId.slice(5) : null);
  const inRoom = roomId => typeof roomId === 'string' && socket.data.roomId === roomId;
  socket.on('join-room', ({ roomId, role } = {}) => {
    if (typeof roomId !== 'string' || roomId.length < 8 || roomId.length > 80) return;   // not a real room id
    const { db } = require('./db');
    const caseId = roomCase(roomId);
    if (!caseId || !(db.data.cases || []).some(c => c.id === caseId)) return;             // no such case: no room
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.role = ['agent', 'participant'].includes(role) ? role : 'participant';
    socket.to(roomId).emit('peer-joined', { role: socket.data.role });
  });

  socket.on('signal', ({ roomId, data } = {}) => {
    if (!inRoom(roomId)) return;                                                           // only people inside the room
    socket.to(roomId).emit('signal', { data, from: socket.data.role });
  });

  socket.on('screen-share-started', ({ roomId } = {}) => {
    if (!inRoom(roomId)) return;
    socket.to(roomId).emit('screen-share-started');
    logShareEvent(roomCase(roomId), 'Screen share started (participant consent granted)');
  });
  socket.on('screen-share-stopped', ({ roomId } = {}) => {
    if (!inRoom(roomId)) return;
    socket.to(roomId).emit('screen-share-stopped');
    logShareEvent(roomCase(roomId), 'Screen share stopped');
  });

  socket.on('audio-chunk', async ({ roomId, base64Audio, mimeType, speaker } = {}) => {
    const caseId = roomCase(roomId);          // the case is taken from the room, never from what the browser sends
    speaker = String(speaker || socket.data.role || 'participant').replace(/[<>]/g, '').slice(0, 60);
    // Only someone inside the room, a limited size and rate: otherwise anyone could spend the Gemini quota.
    if (!roomId || socket.data.roomId !== roomId || typeof base64Audio !== 'string' || base64Audio.length > 2_500_000) return;
    const now = Date.now();
    socket.data.audioTimes = (socket.data.audioTimes || []).filter(t => now - t < 60_000);
    if (socket.data.audioTimes.length >= 30) return;
    socket.data.audioTimes.push(now);
    try {
      const result = await gemini.transcribeAndTranslateAudio(base64Audio, ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav'].find(m => String(mimeType || '').startsWith(m)) || 'audio/webm');
      io.to(roomId).emit('caption', { speaker, ...result, ts: Date.now() });
      if (caseId) saveTranscriptSegment(caseId, speaker, result);
    } catch (err) {
      console.warn('Live captioning failed:', err.message);
    }
  });

  socket.on('disconnect', () => {
    if (socket.data.roomId) socket.to(socket.data.roomId).emit('peer-left', { role: socket.data.role });
  });
});

async function logShareEvent(caseId, event) {
  if (!caseId) return;
  const { db, uid } = require('./db');
  await db.read();
  db.data.custody.push({ id: uid('cust'), caseId, event, actor: 'call_session', timestamp: new Date().toISOString() });
  await db.write();
}

async function saveTranscriptSegment(caseId, speaker, result) {
  const { db, uid } = require('./db');
  await db.read();
  db.data.transcripts.push({
    id: uid('tr'),
    caseId,
    source: 'live_call',
    speaker,
    original: result.original,
    english: result.english,
    language: result.language,
    timestamp: new Date().toISOString()
  });
  await db.write();
}

// Last in the chain: turns a route crash into a clean answer and writes it to the error log.
app.use(errlog.errorHandler);

const PORT = process.env.PORT || 3000;

function start(port = PORT) {
  if (process.env.PRAMAN_TEST !== '1') errlog.installProcessHandlers();
  return init().then(() => new Promise(resolve => {
    // Render's load balancer keeps connections open for up to ~60s; Node's default (5s) makes it hit closed
    // sockets and show random "502 Bad Gateway" errors. Keep connections a little longer than the balancer.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    server.listen(port, () => {
      console.log(`Praman backend running on http://localhost:${port}`);
      console.log(`Shared WhatsApp webhook URL (same for every vendor):`);
      console.log(`  ${process.env.PUBLIC_BASE_URL || 'https://YOUR_DOMAIN'}/webhooks/whatsapp/webhook`);
      if (process.env.PRAMAN_TEST !== '1') { scheduler.start(); require('./services/mirror').schedule(require('./db').db); }
      resolve(server);
    });
  }));
}

if (require.main === module) start();

module.exports = { app, server, io, start };
