const express = require('express');
const pool = require('../config/db');
const authMiddleware = require('../middleware/authMiddleware');
const { Resend } = require('resend');
const PDFDocument = require('pdfkit');
const router = express.Router();

const resend = new Resend(process.env.RESEND_API_KEY);

// ADMIN EMAIL - CHANGE THIS TO YOUR REAL ADMIN EMAIL
const ADMIN_EMAIL = 'youremail@example.com';

// GET: Fetch user's orders (with tracking & status)
router.get('/', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT o.id, o.total_amount, o.status, o.tracking_number, o.created_at,
       json_agg(json_build_object(
         'product_name', p.name,
         'quantity', oi.quantity,
         'price', oi.price_at_purchase
       )) as items
       FROM orders o
       JOIN order_items oi ON o.id = oi.order_id
       JOIN products p ON oi.product_id = p.id
       WHERE o.user_id = $1
       GROUP BY o.id
       ORDER BY o.created_at DESC`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
});

// POST: Place a new order (with PDF invoice generation)
router.post('/', authMiddleware, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const cartResult = await client.query(
      `SELECT c.product_id, c.quantity, p.price, p.in_stock, p.name 
       FROM cart_items c
       JOIN products p ON c.product_id = p.id
       WHERE c.user_id = $1`,
      [req.user.id]
    );

    if (cartResult.rows.length === 0) {
      throw new Error('Cart is empty');
    }

    let lowStockItems = [];
    for (const item of cartResult.rows) {
      if (item.in_stock < item.quantity) {
        throw new Error(`Not enough stock for ${item.name}`);
      }
      await client.query(
        'UPDATE products SET in_stock = in_stock - $1 WHERE id = $2',
        [item.quantity, item.product_id]
      );
      
      const newStockResult = await client.query('SELECT in_stock FROM products WHERE id = $1', [item.product_id]);
      if (newStockResult.rows[0].in_stock <= 3) {
        lowStockItems.push(`${item.name} (${newStockResult.rows[0].in_stock} left)`);
      }
    }

    const total = cartResult.rows.reduce((sum, item) => sum + (item.price * item.quantity), 0);

    const orderResult = await client.query(
      'INSERT INTO orders (user_id, total_amount, status) VALUES ($1, $2, $3) RETURNING id',
      [req.user.id, total, 'pending']
    );
    const orderId = orderResult.rows[0].id;

    for (const item of cartResult.rows) {
      await client.query(
        'INSERT INTO order_items (order_id, product_id, quantity, price_at_purchase) VALUES ($1, $2, $3, $4)',
        [orderId, item.product_id, item.quantity, item.price]
      );
    }

    const userResult = await client.query('SELECT email FROM users WHERE id = $1', [req.user.id]);
    const userEmail = userResult.rows[0].email;

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user.id]);

    await client.query('COMMIT');

    // Generate PDF Invoice
    let invoiceBuffer = Buffer.alloc(0);
    try {
      const doc = new PDFDocument({ margin: 50 });
      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => {
        invoiceBuffer = Buffer.concat(chunks);
      });

      doc.fontSize(20).text('APEXTECH', 50, 50);
      doc.fontSize(10).text(`Invoice #${orderId}`, 50, 80);
      doc.text(`Date: ${new Date().toLocaleDateString()}`, 50, 95);
      doc.text(`Customer: ${userEmail}`, 50, 110);
      doc.moveDown();
      
      doc.fontSize(12).text('Items:', 50, 150);
      let yPos = 170;
      cartResult.rows.forEach((item) => {
        doc.text(`${item.name} x ${item.quantity}`, 50, yPos);
        doc.text(`$${(item.price * item.quantity).toFixed(2)}`, 350, yPos, { align: 'right' });
        yPos += 20;
      });
      
      doc.moveDown();
      doc.fontSize(14).text(`Total: $${total.toFixed(2)}`, 50, yPos + 10);
      
      doc.end();
    } catch (pdfError) {
      console.error('PDF generation failed:', pdfError);
    }

    // Send email with PDF attached
    try {
      const emailData = {
        from: 'ApexTech <onboarding@resend.dev>',  // ✅ FIXED: Resend testing email
        to: [userEmail],
        subject: `Order #${orderId} Confirmed`,
        html: `
          <div style="background: #0A0A0A; color: #fff; font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 40px;">
            <h1 style="color: #1E90FF;">Order Confirmed</h1>
            <p>Your ApexTech order #${orderId} has been placed successfully.</p>
            <p>Total: $${total.toFixed(2)}</p>
            <p style="color: #888;">A PDF invoice is attached to this email.</p>
          </div>
        `
      };

      if (invoiceBuffer.length > 0) {
        emailData.attachments = [{
          filename: `invoice-${orderId}.pdf`,
          content: invoiceBuffer
        }];
      }

      await resend.emails.send(emailData);
    } catch (emailError) {
      console.error('Email failed:', emailError);
    }

    // Send low stock alert to Admin
    if (lowStockItems.length > 0) {
      try {
        await resend.emails.send({
          from: 'ApexTech Admin <onboarding@resend.dev>', // ✅ FIXED: Resend testing email
          to: [ADMIN_EMAIL],
          subject: '⚠️ Low Stock Alert – ApexTech',
          html: `
            <div style="background: #0A0A0A; color: #fff; padding: 40px;">
              <h2 style="color: #FF4500;">⚠️ Inventory Alert</h2>
              <p>The following products are running low on stock:</p>
              <ul>${lowStockItems.map(item => `<li style="color: #fff;">${item}</li>`).join('')}</ul>
              <p style="color: #888;">Please restock before they run out entirely.</p>
            </div>
          `
        });
      } catch (alertError) {
        console.error('Low stock alert failed:', alertError);
      }
    }

    res.status(201).json({ message: 'Order placed successfully', orderId });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error(error);
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// PATCH: Update order status & tracking number (Admin Only)
router.patch('/:id', authMiddleware, async (req, res) => {
  try {
    const userCheck = await pool.query('SELECT role FROM users WHERE id = $1', [req.user.id]);
    if (userCheck.rows.length === 0 || userCheck.rows[0].role !== 'admin') {
      return res.status(403).json({ error: 'Forbidden: Admin access only' });
    }

    const { status, tracking_number } = req.body;
    const result = await pool.query(
      'UPDATE orders SET status = $1, tracking_number = $2 WHERE id = $3 RETURNING *',
      [status, tracking_number, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST: Add to Wishlist
router.post('/wishlist', authMiddleware, async (req, res) => {
  try {
    const { product_id } = req.body;
    await pool.query(
      'INSERT INTO wishlist_items (user_id, product_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [req.user.id, product_id]
    );
    res.json({ message: 'Added to wishlist' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET: Fetch user's wishlist
router.get('/wishlist', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT p.id, p.name, p.price, p.image 
       FROM wishlist_items w
       JOIN products p ON w.product_id = p.id
       WHERE w.user_id = $1`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE: Remove from wishlist
router.delete('/wishlist/:product_id', authMiddleware, async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM wishlist_items WHERE user_id = $1 AND product_id = $2',
      [req.user.id, req.params.product_id]
    );
    res.json({ message: 'Removed from wishlist' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST: Apply Coupon
router.post('/apply-coupon', authMiddleware, async (req, res) => {
  try {
    const { code, total_amount } = req.body;
    const result = await pool.query(
      'SELECT * FROM coupons WHERE code = $1 AND active = true AND (expires_at IS NULL OR expires_at > NOW())',
      [code]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Invalid or expired coupon code' });
    }
    const coupon = result.rows[0];
    const discount = (total_amount * coupon.discount_percent) / 100;
    const discountedTotal = Math.max(0, total_amount - discount);
    res.json({ 
      discount: discount.toFixed(2), 
      discountedTotal: discountedTotal.toFixed(2),
      couponId: coupon.id 
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;