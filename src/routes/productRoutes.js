const express = require('express');
const pool = require('../config/db');
const authMiddleware = require('../middleware/authMiddleware');
const router = express.Router();

// GET: Fetch all products
router.get('/', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM products ORDER BY id ASC');
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET: Fetch a single product with its variants
router.get('/:id', async (req, res) => {
  try {
    const productResult = await pool.query('SELECT * FROM products WHERE id = $1', [req.params.id]);
    if (productResult.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }
    const product = productResult.rows[0];

    // Fetch variants for this product
    const variantsResult = await pool.query('SELECT * FROM product_variants WHERE product_id = $1', [req.params.id]);
    product.variants = variantsResult.rows;

    res.json(product);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET: Frequently bought together
router.get('/:id/frequently-bought', async (req, res) => {
  try {
    const product = await pool.query('SELECT category FROM products WHERE id = $1', [req.params.id]);
    if (product.rows.length === 0) return res.json([]);
    const category = product.rows[0].category;
    const result = await pool.query(
      'SELECT id, name, price, image FROM products WHERE category = $1 AND id != $2 ORDER BY RANDOM() LIMIT 3',
      [category, req.params.id]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT: Update product (Admin)
router.put('/:id', authMiddleware, async (req, res) => {
  try {
    const { price, in_stock } = req.body;
    const result = await pool.query(
      'UPDATE products SET price = $1, in_stock = $2 WHERE id = $3 RETURNING *',
      [price, in_stock, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST: Track product view
router.post('/:id/view', async (req, res) => {
  try {
    const { user_id } = req.body;
    if (user_id) {
      await pool.query(
        'INSERT INTO product_views (user_id, product_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [user_id, req.params.id]
      );
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;