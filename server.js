require('dotenv').config();
const express = require('express');
const session = require('express-session');
const webpush = require('web-push');
const fs = require('fs');
const path = require('path');
const app = express();
const PORT = process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA)) fs.mkdirSync(DATA, { recursive: true });
const TASKS_FILE = path.join(DATA, 'tasks.json');
const SUBS_FILE = path.join(DATA, 'subscriptions.json');
const read = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));
let tasks = read(TASKS_FILE, []), subscriptions = read(SUBS_FILE, []);
const vapidReady = !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
if (vapidReady) webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
app.set('trust proxy', 1);
app.use(express.json({ limit: '3mb' }));
app.use(session({ secret: process.env.SESSION_SECRET || 'please-change-this-secret', resave: false, saveUninitialized: false, cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 60 * 60 * 1000 } }));
app.use(express.static(path.join(__dirname, 'public')));
const auth = (req, res, next) => req.session?.ok ? next() : res.status(401).json({ error: 'Требуется вход' });
app.get('/api/config', (req, res) => res.json({ loggedIn: !!req.session?.ok, pushReady: vapidReady, publicKey: vapidReady ? process.env.VAPID_PUBLIC_KEY : null }));
app.post('/api/login', (req, res) => {
  const password = String(req.body?.password || '');
  if (!process.env.APP_PASSWORD) return res.status(503).json({ error: 'Сначала задайте APP_PASSWORD в .env' });
  if (password !== process.env.APP_PASSWORD) return res.status(403).json({ error: 'Неверный пароль' });
  req.session.ok = true; res.json({ ok: true });
});
app.post('/api/logout', auth, (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get('/api/tasks', auth, (req, res) => res.json(tasks));
app.post('/api/tasks', auth, (req, res) => {
  const t = sanitizeTask(req.body); tasks.unshift(t); write(TASKS_FILE, tasks); res.status(201).json(t);
});
app.put('/api/tasks/:id', auth, (req, res) => {
  const i = tasks.findIndex(t => t.id === req.params.id); if (i < 0) return res.sendStatus(404);
  tasks[i] = { ...tasks[i], ...sanitizeTask(req.body), id: tasks[i].id }; write(TASKS_FILE, tasks); res.json(tasks[i]);
});
app.delete('/api/tasks/:id', auth, (req, res) => { tasks = tasks.filter(t => t.id !== req.params.id); write(TASKS_FILE, tasks); res.json({ ok: true }); });
app.post('/api/push/subscribe', auth, (req, res) => {
  if (!vapidReady) return res.status(503).json({ error: 'Push не настроен: добавьте VAPID-ключи в .env' });
  const sub = req.body; if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) return res.status(400).json({ error: 'Некорректная подписка' });
  subscriptions = subscriptions.filter(s => s.endpoint !== sub.endpoint); subscriptions.push(sub); write(SUBS_FILE, subscriptions); res.json({ ok: true });
});
app.post('/api/push/test', auth, async (req, res) => {
  if (!vapidReady) return res.status(503).json({ error: 'Push не настроен на сервере' });
  if (!subscriptions.length) return res.status(400).json({ error: 'Сначала включите уведомления на этом устройстве' });
  const result = await sendPush({ title: 'StudyFlow', body: 'Уведомления работают! Можно возвращаться к учёбе.', url: '/' });
  res.json({ ok: true, sent: result.sent });
});
function sanitizeTask(body) {
  const now = new Date().toISOString();
  return { id: body.id || (globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random()), title: String(body.title || 'Без названия').slice(0, 160), subject: String(body.subject || '').slice(0, 80), description: String(body.description || '').slice(0, 1500), dueAt: body.dueAt || '', remindAt: body.remindAt || '', minutes: Math.max(0, Math.min(1440, Number(body.minutes) || 0)), image: typeof body.image === 'string' && body.image.length < 1800000 ? body.image : '', done: !!body.done, createdAt: body.createdAt || now, notified: !!body.notified };
}
async function sendPush(payload) {
  let sent = 0;
  const all = [...subscriptions];
  for (const sub of all) {
    try { await webpush.sendNotification(sub, JSON.stringify(payload)); sent++; }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) subscriptions = subscriptions.filter(s => s.endpoint !== sub.endpoint); }
  }
  write(SUBS_FILE, subscriptions); return { sent };
}
setInterval(async () => {
  if (!vapidReady || !subscriptions.length) return;
  const now = Date.now(); let changed = false;
  for (const task of tasks) {
    if (!task.done && task.remindAt && !task.notified && new Date(task.remindAt).getTime() <= now) {
      task.notified = true; changed = true;
      await sendPush({ title: 'Пора заняться заданием', body: task.title + (task.subject ? ' · ' + task.subject : ''), url: '/' });
    }
  }
  if (changed) write(TASKS_FILE, tasks);
}, 15000);
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, '0.0.0.0', () => console.log(`StudyFlow запущен на порту ${PORT}`));
