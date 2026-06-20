const express = require('express');
const cors    = require('cors');
require('dotenv').config();

const app = express();

// 中间件
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 数据库连接
const { Pool } = require('pg');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false } // Supabase 需要SSL
});

// 测试数据库连接
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('❌ 数据库连接失败:', err.message);
  } else {
    console.log('✅ 数据库连接成功:', res.rows[0].now);
  }
});

// ===== 路由 =====

// 测试接口
app.get('/', (req, res) => {
  res.json({ code: 200, msg: '🚀 松海汇API运行正常！', time: new Date() });
});

// 获取商品列表
app.get('/api/products', async (req, res) => {
  try {
    const { page = 1, limit = 20, keyword, category_id, shop_id } = req.query;
    const offset = (page - 1) * limit;
    let sql = 'SELECT p.*, s.name AS shop_name FROM products p LEFT JOIN shops s ON p.shop_id = s.id WHERE p.status = 1';
    const params = [];
    let idx = 1;
    if (keyword)     { sql += ` AND p.name ILIKE $${idx++}`; params.push(`%${keyword}%`); }
    if (category_id) { sql += ` AND p.category_id = $${idx++}`; params.push(category_id); }
    if (shop_id)     { sql += ` AND p.shop_id = $${idx++}`; params.push(shop_id); }
    sql += ` ORDER BY p.sales DESC LIMIT $${idx++} OFFSET $${idx++}`;
    params.push(+limit, +offset);
    const result = await pool.query(sql, params);
    res.json({ code: 200, data: result.rows, page: +page });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 获取商品详情
app.get('/api/products/:id', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT p.*, s.name AS shop_name, s.rating AS shop_rating FROM products p LEFT JOIN shops s ON p.shop_id = s.id WHERE p.id = $1',
      [req.params.id]
    );
    if (!result.rows.length) return res.json({ code: 404, msg: '商品不存在' });
    res.json({ code: 200, data: result.rows[0] });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 用户注册
app.post('/api/auth/register', async (req, res) => {
  try {
    const bcrypt = require('bcryptjs');
    const { username, phone, password } = req.body;
    if (!username || !phone || !password) return res.json({ code: 400, msg: '请填写完整信息' });
    const exist = await pool.query('SELECT id FROM users WHERE phone = $1', [phone]);
    if (exist.rows.length) return res.json({ code: 400, msg: '该手机号已注册' });
    const hash = await bcrypt.hash(password, 10);
    await pool.query(
      'INSERT INTO users (username, phone, password_hash) VALUES ($1, $2, $3)',
      [username, phone, hash]
    );
    res.json({ code: 200, msg: '注册成功！' });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 用户登录
app.post('/api/auth/login', async (req, res) => {
  try {
    const bcrypt = require('bcryptjs');
    const jwt    = require('jsonwebtoken');
    const { phone, password } = req.body;
    const result = await pool.query('SELECT * FROM users WHERE phone = $1 AND status = 1', [phone]);
    if (!result.rows.length) return res.json({ code: 400, msg: '账号不存在或已被封禁' });
    const user = result.rows[0];
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.json({ code: 400, msg: '密码错误' });
    const token = jwt.sign(
      { id: user.id, phone: user.phone },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );
    res.json({
      code: 200, msg: '登录成功', token,
      user: { id: user.id, username: user.username, avatar: user.avatar, member_level: user.member_level }
    });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// JWT验证中间件
function authMiddleware(req, res, next) {
  const jwt = require('jsonwebtoken');
  const token = req.headers['authorization']?.split(' ')[1];
  if (!token) return res.status(401).json({ code: 401, msg: '请先登录' });
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ code: 401, msg: 'Token已过期，请重新登录' });
  }
}

// 获取购物车
app.get('/api/cart', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT c.*, p.name AS product_name, p.price, p.images AS product_image FROM cart c LEFT JOIN products p ON c.product_id = p.id WHERE c.user_id = $1',
      [req.user.id]
    );
    res.json({ code: 200, data: result.rows });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 加入购物车
app.post('/api/cart', authMiddleware, async (req, res) => {
  try {
    const { product_id, quantity = 1, spec_info = '' } = req.body;
    const exist = await pool.query(
      'SELECT id, quantity FROM cart WHERE user_id = $1 AND product_id = $2 AND spec_info = $3',
      [req.user.id, product_id, spec_info]
    );
    if (exist.rows.length) {
      await pool.query('UPDATE cart SET quantity = quantity + $1 WHERE id = $2', [quantity, exist.rows[0].id]);
    } else {
      await pool.query(
        'INSERT INTO cart (user_id, product_id, quantity, spec_info) VALUES ($1, $2, $3, $4)',
        [req.user.id, product_id, quantity, spec_info]
      );
    }
    res.json({ code: 200, msg: '已加入购物车' });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 删除购物车
app.delete('/api/cart/:id', authMiddleware, async (req, res) => {
  try {
    await pool.query('DELETE FROM cart WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
    res.json({ code: 200, msg: '已删除' });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 创建订单
app.post('/api/orders', authMiddleware, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { items, address_id, pay_type = 1, remark = '' } = req.body;
    const order_no = 'SHH' + Date.now() + Math.floor(Math.random() * 1000);
    let total = 0, shop_id;
    for (const item of items) {
      const r = await client.query('SELECT * FROM products WHERE id = $1 AND status = 1 AND stock >= $2', [item.product_id, item.quantity]);
      if (!r.rows.length) throw new Error(`商品库存不足`);
      item.price    = r.rows[0].price;
      item.subtotal = r.rows[0].price * item.quantity;
      item.name     = r.rows[0].name;
      total        += item.subtotal;
      shop_id       = r.rows[0].shop_id;
    }
    const orderResult = await client.query(
      'INSERT INTO orders (order_no, user_id, shop_id, total_amount, pay_amount, address_id, pay_type, remark) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [order_no, req.user.id, shop_id, total, total, address_id, pay_type, remark]
    );
    const order_id = orderResult.rows[0].id;
    for (const item of items) {
      await client.query(
        'INSERT INTO order_items (order_id, product_id, product_name, spec_info, price, quantity, subtotal) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [order_id, item.product_id, item.name, item.spec_info || '', item.price, item.quantity, item.subtotal]
      );
      await client.query('UPDATE products SET stock = stock - $1, sales = sales + $1 WHERE id = $2', [item.quantity, item.product_id]);
    }
    await client.query('COMMIT');
    res.json({ code: 200, msg: '下单成功', order_no, order_id });
  } catch (e) {
    await client.query('ROLLBACK');
    res.json({ code: 500, msg: e.message });
  } finally {
    client.release();
  }
});

// 获取我的订单
app.get('/api/orders', authMiddleware, async (req, res) => {
  try {
    const { status } = req.query;
    let sql = 'SELECT o.*, s.name AS shop_name FROM orders o LEFT JOIN shops s ON o.shop_id = s.id WHERE o.user_id = $1';
    const params = [req.user.id];
    if (status !== undefined) { sql += ' AND o.status = $2'; params.push(status); }
    sql += ' ORDER BY o.created_at DESC';
    const result = await pool.query(sql, params);
    res.json({ code: 200, data: result.rows });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 获取用户信息
app.get('/api/users/profile', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query('SELECT id, username, phone, avatar, member_level, points, balance FROM users WHERE id = $1', [req.user.id]);
    res.json({ code: 200, data: result.rows[0] });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 获取分类列表
app.get('/api/categories', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM categories ORDER BY sort_order');
    res.json({ code: 200, data: result.rows });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 启动服务器
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 松海汇API启动成功 → http://localhost:${PORT}`);
});