const express = require('express');
const axios = require('axios');
const pool = require('../config/db');
const authMiddleware = require('../middleware/authMiddleware');
const router = express.Router();

const FLW_SECRET_KEY = process.env.FLW_SECRET_KEY;

// POST: Initiate a Flutterwave payment (Using LIVE API URL with Test Keys)
router.post('/initialize', authMiddleware, async (req, res) => {
  try {
    const { amount, email, phone_number, full_name } = req.body;

    const tx_ref = `apex-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

    const payload = {
      tx_ref: tx_ref,
      amount: amount,
      currency: 'NGN',
      redirect_url: 'http://localhost:3000/payment/success',
      customer: {
        email: email,
        phonenumber: phone_number || '08012345678',
        name: full_name || 'ApexTech Customer',
      },
      customizations: {
        title: 'ApexTech Checkout',
        description: 'Premium Tech Gadgets',
        logo: 'https://apextech.com/logo.png',
      },
    };

    // ✅ SWITCHED TO LIVE API URL (Test keys still work here)
    const response = await axios.post(
      'https://api.flutterwave.com/v3/charges?type=card',
      payload,
      {
        headers: {
          'Authorization': `Bearer ${FLW_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
      }
    );

    res.json({ 
      link: response.data.data.link, 
      tx_ref: tx_ref 
    });
  } catch (error) {
    console.error('Flutterwave Error Details:', error.response?.data || error.message);
    res.status(500).json({ 
      error: 'Payment initiation failed',
      details: error.response?.data || error.message 
    });
  }
});

// POST: Verify payment (Using LIVE API URL)
router.post('/verify', async (req, res) => {
  try {
    const { transaction_id } = req.body;

    if (!transaction_id) {
      return res.status(400).json({ error: 'Missing transaction ID' });
    }

    const response = await axios.get(
      `https://api.flutterwave.com/v3/transactions/${transaction_id}/verify`,
      {
        headers: {
          'Authorization': `Bearer ${FLW_SECRET_KEY}`,
        },
      }
    );

    res.json(response.data);
  } catch (error) {
    console.error('Flutterwave Verify Error:', error.response?.data || error.message);
    res.status(500).json({ error: 'Verification failed' });
  }
});

// POST: Flutterwave Webhook
router.post('/webhook', async (req, res) => {
  try {
    const event = req.body;

    if (event.event === 'charge.completed' && event.data.status === 'successful') {
      const tx_ref = event.data.tx_ref;
      const amount = event.data.amount;
      const email = event.data.customer.email;

      const userResult = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
      if (userResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }
      const userId = userResult.rows[0].id;

      const cartResult = await pool.query(
        `SELECT c.product_id, c.quantity, p.price, p.name 
         FROM cart_items c
         JOIN products p ON c.product_id = p.id
         WHERE c.user_id = $1`,
        [userId]
      );

      if (cartResult.rows.length === 0) {
        return res.status(400).json({ error: 'Cart is empty' });
      }

      const orderResult = await pool.query(
        'INSERT INTO orders (user_id, total_amount, status) VALUES ($1, $2, $3) RETURNING id',
        [userId, amount, 'paid']
      );
      const orderId = orderResult.rows[0].id;

      for (const item of cartResult.rows) {
        await pool.query(
          'INSERT INTO order_items (order_id, product_id, quantity, price_at_purchase) VALUES ($1, $2, $3, $4)',
          [orderId, item.product_id, item.quantity, item.price]
        );
      }

      await pool.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);

      console.log(`✅ Order #${orderId} placed via webhook for ${email}`);
    }

    res.json({ received: true });
  } catch (error) {
    console.error('Webhook Error:', error);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

module.exports = router;