require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const pool = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const cartRoutes = require('./routes/cartRoutes');
const orderRoutes = require('./routes/orderRoutes');
const productRoutes = require('./routes/productRoutes');
const paymentRoutes = require('./routes/paymentRoutes');

// ✅ Import rate limiters
const { globalLimiter, loginLimiter } = require('./middleware/rateLimit');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(bodyParser.json());

// ✅ Apply Global Rate Limit to all routes
app.use(globalLimiter);

// ✅ Apply Strict Rate Limit specifically to the Login route
app.use('/api/auth/login', loginLimiter);

app.use('/api/auth', authRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/products', productRoutes);
app.use('/api/payments', paymentRoutes); // ✅ Flutterwave Payment Routes

app.get('/api/health', (req, res) => {
  res.json({ status: 'ApexTech Backend is live!' });
});

app.listen(PORT, () => {
  console.log(`ApexTech Atomic Backend running on port ${PORT}`);
});