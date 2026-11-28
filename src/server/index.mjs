import http from 'node:http';
import {loadConfig} from './config.mjs';
import {openDatabase} from './db.mjs';
import {createSealer} from './crypto.mjs';
import {createAuth} from './auth.mjs';
import {createSettings} from './settings.mjs';
import {createConnections} from './connections.mjs';
import {createQueue} from './queue.mjs';
import {createArchive} from './archive.mjs';
import {createUsage} from './usage.mjs';
import {createMedia} from './media/index.mjs';
import {createGlossaries} from './glossaries.mjs';
import {createProfiles} from './profiles.mjs';
import {createMemory} from './memory.mjs';
import {createEditor} from './editor.mjs';
import {createEmby} from './emby.mjs';
import {createBudget} from './budget.mjs';
import {createEvents} from './events.mjs';
import {createBackup} from './backup.mjs';
import {ffmpegAvailable} from './media/ffmpeg.mjs';
import {createRoutes, handleApi} from './routes.mjs';
import {sendJson, securityHeaders, serveStatic} from './http.mjs';

const log = message => console.log(message);

const config = loadConfig();
const {db} = openDatabase(config.dataDir, log);
const sealer = createSealer(config.secret);
const auth = createAuth(db, config);
const settings = createSettings(db, config);
const connections = createConnections(db, sealer, settings);
const usage = createUsage(db, settings);
const glossaries = createGlossaries(db);
const profiles = createProfiles(db, {connections, glossaries});
const memory = createMemory(db, settings);
const budget = createBudget(db, {settings, usage});
const events = createEvents();
const backup = createBackup(db, {config, settings, sealer, glossaries, log});
const queue = createQueue(db, {config, sealer, settings, connections, usage, log, profiles, glossaries, memory, budget, events});
const editor = createEditor(db, {queue, config});
const archive = createArchive(db);
let emby;
const media = createMedia(db, {settings, connections, usage, queue, config, log, profiles, events, onWritten: (rootId, rel) => emby.afterWrite(rootId, rel)});
emby = createEmby({settings, sealer, roots: () => media.roots(), log});
queue.hooks.afterComplete = (file, result) => media.afterComplete(file, result);
if (media.roots().length) log(`Media folders: ${media.roots().map(r => r.name).join(', ')}`);

if (auth.bootstrapOwner()) log(`Owner account created: ${config.adminUser}`);
const seeded = connections.seedFromEnv(log);
if (seeded) log(`Provider connections imported from env: ${seeded}`);

const diagnostics = async () => ({ffmpeg: await ffmpegAvailable(), mediaRoots: media.roots().length, privateHosts: (process.env.ALLOW_PRIVATE_HOSTS || '').split(',').filter(Boolean).length});
const router = createRoutes({db, config, auth, settings, connections, queue, archive, usage, media, glossaries, profiles, memory, editor, emby, budget, events, backup, diagnostics});
queue.start(() => auth.owner()?.id);
setInterval(() => auth.cleanup(), 60000).unref();

const server = http.createServer(async (req, res) => {
  try {
    securityHeaders(res);
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path.startsWith('/api/') || path === '/health') {
      const data = await handleApi(router, auth, req, res, path);
      if (res.headersSent) return res.writableEnded || res.end();
      return sendJson(res, res.statusCode === 201 ? 201 : 200, data);
    }
    if (req.method === 'GET' && await serveStatic(res, path)) return;
    sendJson(res, 404, {error: 'Not found'});
  } catch (e) {
    if (res.headersSent) return res.end();
    if (!e.status) log('Request failed: ' + e.message);
    sendJson(res, e.status || 500, {error: e.status ? e.message : 'Request failed'});
  }
});
server.requestTimeout = 120000;
server.listen(config.port, '0.0.0.0', () => {
  const active = connections.list().filter(c => c.active).map(c => c.model ? `${c.name} (${c.model})` : c.name);
  log(`SubFlow ${config.version} listening on port ${config.port}; providers: ${active.join(', ') || 'none - add one in Settings'}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close();
    db.close();
    process.exit(0);
  });
}
