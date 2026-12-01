'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8765);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'xiaozao.db');

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS dishes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    price REAL NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    emoji TEXT NOT NULL DEFAULT '',
    available INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    table_no TEXT NOT NULL,
    customer TEXT NOT NULL DEFAULT '',
    items_json TEXT NOT NULL,
    total REAL NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
  CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
`);

const SEED = [
  ['红烧肉', 38, '热菜', '肥而不腻，酱香浓郁', '🍖'],
  ['宫保鸡丁', 32, '热菜', '酸甜微辣，花生酥脆', '🍗'],
  ['麻婆豆腐', 22, '热菜', '麻辣鲜香，下饭首选', '🌶️'],
  ['清炒时蔬', 18, '热菜', '当季蔬菜，清爽解腻', '🥬'],
  ['凉拌黄瓜', 12, '凉菜', '清脆爽口，开胃小菜', '🥒'],
  ['口水鸡', 28, '凉菜', '皮滑肉嫩，红油飘香', '🍗'],
  ['米饭', 3, '主食', '东北大米，粒粒分明', '🍚'],
  ['手工水饺', 20, '主食', '现包现煮，鲜香多汁', '🥟'],
  ['番茄蛋汤', 12, '汤品', '酸甜开胃，家常味道', '🍅'],
  ['酸梅汤', 8, '饮品', '冰镇解辣，生津止渴', '🥤']
];

if (db.prepare('SELECT COUNT(*) AS c FROM dishes').get().c === 0) {
  const insert = db.prepare('INSERT INTO dishes (id, name, price, category, description, emoji, available, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)');
  const now = Date.now();
  SEED.forEach((d, i) => {
    insert.run('d_seed_' + i, d[0], d[1], d[2], d[3], d[4], now + i);
  });
  console.log('[db] 已初始化示例菜品');
}

const sseClients = new Set();

function notify(type) {
  const payload = 'data: ' + JSON.stringify({ type, at: Date.now() }) + '\n\n';
  sseClients.forEach((res) => {
    try { res.write(payload); } catch (e) { sseClients.delete(res); }
  });
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  let allow = '*';
  if (ALLOWED_ORIGIN !== '*') {
    const list = ALLOWED_ORIGIN.split(',').map((s) => s.trim());
    allow = origin && list.indexOf(origin) !== -1 ? origin : (list[0] || 'null');
  }
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin'
  };
}

function sendJson(res, status, data, req) {
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }, req ? corsHeaders(req) : {}));
  res.end(JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

function dishFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    price: row.price,
    category: row.category,
    desc: row.description,
    emoji: row.emoji,
    available: Boolean(row.available),
    createdAt: row.created_at
  };
}

function orderFromRow(row) {
  return {
    id: row.id,
    code: row.code,
    table: row.table_no,
    customer: row.customer,
    items: JSON.parse(row.items_json),
    total: row.total,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function getBootstrap() {
  const dishes = db.prepare('SELECT * FROM dishes ORDER BY created_at DESC').all().map(dishFromRow);
  const orders = db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all().map(orderFromRow);
  return { dishes, orders, serverTime: Date.now() };
}

function makeId(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function handleApi(req, res, pathname) {
  const method = req.method;

  if (pathname === '/api/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true, service: 'xiaozao-local-db' });
  }

  if (pathname === '/api/bootstrap' && method === 'GET') {
    return sendJson(res, 200, getBootstrap());
  }

  if (pathname === '/api/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');
    sseClients.add(res);
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (e) { clearInterval(heartbeat); }
    }, 25000);
    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
    return;
  }

  if (pathname === '/api/dishes' && method === 'POST') {
    return readJson(req).then((body) => {
      const name = String(body.name || '').trim();
      const price = Number(body.price);
      if (!name || !isFinite(price) || price <= 0) throw new Error('菜名或价格无效');
      const now = Date.now();
      const id = makeId('d');
      db.prepare('INSERT INTO dishes (id, name, price, category, description, emoji, available, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
        .run(id, name, Math.round(price * 100) / 100, String(body.category || '热菜'), String(body.desc || ''), String(body.emoji || '🍲'), now);
      notify('dishes');
      return sendJson(res, 200, { ok: true, id, dishes: getBootstrap().dishes });
    });
  }

  let m = pathname.match(/^\/api\/dishes\/([^/]+)$/);
  if (m && method === 'PUT') {
    return readJson(req).then((body) => {
      const id = m[1];
      const name = String(body.name || '').trim();
      const price = Number(body.price);
      if (!name || !isFinite(price) || price <= 0) throw new Error('菜名或价格无效');
      const result = db.prepare('UPDATE dishes SET name=?, price=?, category=?, description=?, emoji=?, available=? WHERE id=?')
        .run(name, Math.round(price * 100) / 100, String(body.category || '热菜'), String(body.desc || ''), String(body.emoji || '🍲'), body.available ? 1 : 0, id);
      if (!result.changes) throw new Error('菜品不存在');
      notify('dishes');
      return sendJson(res, 200, { ok: true, dishes: getBootstrap().dishes });
    });
  }

  if (m && method === 'DELETE') {
    const result = db.prepare('DELETE FROM dishes WHERE id=?').run(m[1]);
    if (!result.changes) return sendJson(res, 404, { error: '菜品不存在' });
    notify('dishes');
    return sendJson(res, 200, { ok: true, dishes: getBootstrap().dishes });
  }

  if (m && method === 'PATCH') {
    return readJson(req).then((body) => {
      const result = db.prepare('UPDATE dishes SET available=? WHERE id=?').run(body.available ? 1 : 0, m[1]);
      if (!result.changes) throw new Error('菜品不存在');
      notify('dishes');
      return sendJson(res, 200, { ok: true, dishes: getBootstrap().dishes });
    });
  }

  if (pathname === '/api/orders' && method === 'POST') {
    return readJson(req).then((body) => {
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) throw new Error('订单没有菜品');
      const now = Date.now();
      const id = makeId('o');
      const code = String(body.code || ('XD' + now.toString().slice(-8)));
      const total = items.reduce((s, i) => s + Number(i.price || 0) * Number(i.qty || 0), 0);
      db.prepare('INSERT INTO orders (id, code, table_no, customer, items_json, total, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, code, String(body.table || '未填写'), String(body.customer || ''), JSON.stringify(items), Math.round(total * 100) / 100, 'pending', now, now);
      notify('orders');
      return sendJson(res, 200, {
        ok: true,
        order: {
          id, code, table: String(body.table || '未填写'), customer: String(body.customer || ''),
          items, total: Math.round(total * 100) / 100, status: 'pending', createdAt: now, updatedAt: now
        }
      });
    });
  }

  m = pathname.match(/^\/api\/orders\/([^/]+)$/);
  if (m && method === 'PATCH') {
    return readJson(req).then((body) => {
      const status = String(body.status || '');
      if (['pending', 'cooking', 'done'].indexOf(status) === -1) throw new Error('订单状态无效');
      const result = db.prepare('UPDATE orders SET status=?, updated_at=? WHERE id=?').run(status, Date.now(), m[1]);
      if (!result.changes) throw new Error('订单不存在');
      notify('orders');
      const row = db.prepare('SELECT * FROM orders WHERE id=?').get(m[1]);
      return sendJson(res, 200, { ok: true, order: orderFromRow(row) });
    });
  }

  return sendJson(res, 404, { error: '接口不存在' });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip'
};

function serveStatic(req, res, pathname) {
  let relative = decodeURIComponent(pathname);
  if (relative === '/' || relative === '') relative = '/index.html';
  const filePath = path.normalize(path.join(ROOT, relative));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600'
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const cors = corsHeaders(req);
  Object.keys(cors).forEach(function (key) { res.setHeader(key, cors[key]); });
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.indexOf('/api/') === 0) {
    Promise.resolve(handleApi(req, res, url.pathname)).catch((error) => {
      sendJson(res, 400, { error: error.message || '请求失败' });
    });
    return;
  }
  serveStatic(req, res, url.pathname);
});

server.listen(PORT, () => {
  console.log('小灶点菜已启动：http://localhost:' + PORT);
  console.log('数据库文件：' + DB_PATH);
});
