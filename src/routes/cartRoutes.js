const express = require('express');
const pool = require('../config/db');
const authMiddleware = require('../middleware/authMiddleware');
const router = express.Router();

// GET: Fetch user's cart
router.get('/', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT c.id, c.product_id, c.quantity, p.name, p.price, p.image 
       FROM cart_items c
       JOIN products p ON c.product_id = p.id
       WHERE c.user_id = $1`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('🔥 GET CART ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// POST: Add item to cart
router.post('/', authMiddleware, async (req, res) => {
  try {
    const { product_id, quantity } = req.body;
    
    // Check if the product exists first
    const productCheck = await pool.query('SELECT id FROM products WHERE id = $1', [product_id]);
    if (productCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const result = await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) 
       VALUES ($1, $2, $3) 
       ON CONFLICT (user_id, product_id) 
       DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity
       RETURNING *`,
      [req.user.id, product_id, quantity || 1]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('🔥 POST CART ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// DELETE: Remove item from cart
router.delete('/:product_id', authMiddleware, async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2',
      [req.user.id, req.params.product_id]
    );
    res.json({ message: 'Item removed from cart' });
  } catch (error) {
    console.error('🔥 DELETE CART ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;