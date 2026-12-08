import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { openDb } from './src/db.js';
import { createApp } from './src/app.js';
import { ensureAdmin } from './src/admin.js';
import { ensureDemoSalon, pruneDemo } from './src/demo.js';
import { getProvider, startScheduler } from './src/sms.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const db = openDb(process.env.DB_PATH || resolve('data/postern.db'));
// Optional: bootstrap an admin on startup (handy for hosted deploys)
if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const r = ensureAdmin(db, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  console.log(r.created ? 'Admin account created from ADMIN_EMAIL.' : 'Admin account refreshed from ADMIN_EMAIL.');
}
ensureDemoSalon(db);
pruneDemo(db);
setInterval(() => pruneDemo(db), 3600_000).unref();
startScheduler(db);
console.log(`Texts: ${getProvider().name === 'twilio' ? 'sending via Twilio' : 'simulated (set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM to send for real)'}`);
const server = createServer(createApp(db));
server.listen(PORT, HOST, () => console.log(`Postern running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
