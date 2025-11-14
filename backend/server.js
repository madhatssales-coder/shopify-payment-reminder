require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');

// Import database and Shopify auth
const db = require('./db');
const ShopifyAuth = require('./shopify-auth');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, '../frontend')));

// ==================== PASSWORD PROTECTED INSTALLATION ====================

// Password check middleware
const checkInstallPassword = (req, res, next) => {
    const providedPassword = req.body.password || req.query.password;
    const expectedPassword = process.env.INSTALL_PASSWORD;
    
    if (!expectedPassword) {
        // If no password set in env, allow all installations
        console.log('⚠️ No installation password set - allowing all installations');
        return next();
    }
    
    if (!providedPassword) {
        return res.status(401).json({ 
            error: 'Installation password required',
            message: 'Please provide the installation password.'
        });
    }
    
    if (providedPassword !== expectedPassword) {
        console.log(`❌ Invalid installation attempt with password: ${providedPassword}`);
        return res.status(401).json({ 
            error: 'Invalid installation password',
            message: 'Please contact the app developer for the correct password.'
        });
    }
    
    console.log('✅ Installation password verified');
    next();
};

// Installation page
app.get('/install', (req, res) => {
    res.sendFile(path.join(__dirname, '../frontend/install.html'));
});

// Password verification endpoint
app.post('/verify-password', checkInstallPassword, (req, res) => {
    const { shop } = req.body;
    
    if (!shop) {
        return res.status(400).json({ error: 'Shop domain required' });
    }
    
    // Password verified, redirect to installation
    res.json({ 
        success: true, 
        redirectUrl: `/auth?shop=${shop}&password=${req.body.password}`
    });
});

// ==================== SHOPIFY AUTH ROUTES WITH PASSWORD PROTECTION ====================

// Installation route - stores install app from here (WITH PASSWORD PROTECTION)
app.get('/auth', checkInstallPassword, async (req, res) => {
    const { shop } = req.query;
    
    if (!shop) {
        return res.status(400).send(`
            <!DOCTYPE html>
            <html>
            <head>
                <title>Installation Error</title>
                <style>
                    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 40px; text-align: center; }
                    .container { max-width: 500px; margin: 0 auto; }
                    .error { background: #ffe6e6; border: 1px solid #ff4444; padding: 20px; border-radius: 8px; }
                </style>
            </head>
            <body>
                <div class="container">
                    <div class="error">
                        <h2>⚠️ Shop Parameter Required</h2>
                        <p>Please provide a shop parameter: /auth?shop=your-store.myshopify.com</p>
                    </div>
                </div>
            </body>
            </html>
        `);
    }

    try {
        // Check if shop is already installed
        const isInstalled = await ShopifyAuth.isShopInstalled(shop);
        
        if (isInstalled) {
            // Redirect to app main page if already installed
            return res.redirect(`/?shop=${shop}`);
        }

        // Generate installation URL
        const installUrl = ShopifyAuth.getInstallUrl(
            shop, 
            process.env.SHOPIFY_API_KEY, 
            process.env.HOST || `http://localhost:${PORT}`
        );
        
        console.log(`🔗 Redirecting ${shop} to install URL`);
        res.redirect(installUrl);
        
    } catch (error) {
        console.error('Auth error:', error);
        res.status(500).send('Installation failed');
    }
});

// OAuth callback route - Shopify redirects here after installation
app.get('/auth/callback', async (req, res) => {
    const { shop, code, hmac, state } = req.query;
    
    console.log(`🔄 OAuth callback for shop: ${shop}`);
    
    try {
        // Verify HMAC
        if (!ShopifyAuth.verifyHmac(req.query)) {
            return res.status(400).send('Invalid HMAC verification');
        }

        // Get access token
        const accessToken = await ShopifyAuth.getAccessToken(shop, code);
        
        // Save shop to database
        await ShopifyAuth.saveShop(shop, accessToken);
        
        // Create default settings for this shop
        await ShopifyAuth.createDefaultSettings(shop);
        
        console.log(`✅ Successfully installed app for ${shop}`);
        
        // Redirect to app main page
        res.redirect(`/?shop=${shop}`);
        
    } catch (error) {
        console.error('OAuth callback error:', error);
        res.status(500).send('Installation failed');
    }
});

// ==================== MIDDLEWARE: SHOP VERIFICATION ====================

// Middleware to verify shop and get access token
const verifyShop = async (req, res, next) => {
    try {
        // Get shop from query parameter or headers
        const shop = req.query.shop || req.headers['x-shopify-shop-domain'];
        
        if (!shop) {
            return res.status(401).json({ 
                error: 'Shop parameter required. Access app through Shopify admin.' 
            });
        }

        // Check if shop is installed
        const shopData = await ShopifyAuth.getShop(shop);
        if (!shopData || !shopData.access_token) {
            return res.status(401).json({ 
                error: 'App not installed for this shop. Please install first.',
                installUrl: `/auth?shop=${shop}`
            });
        }

        // Add shop info to request
        req.shop = shop;
        req.accessToken = shopData.access_token;
        req.shopData = shopData;
        
        next();
    } catch (error) {
        console.error('Shop verification error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// ==================== UPDATED FRONTEND ROUTES WITH SHOP VERIFICATION ====================

// Serve frontend pages with shop verification
app.get('/', verifyShop, (req, res) => {
    res.sendFile(path.join(__dirname, '../frontend/index.html'));
});

app.get('/templates', verifyShop, (req, res) => {
    res.sendFile(path.join(__dirname, '../frontend/templates.html'));
});

app.get('/schedule', verifyShop, (req, res) => {
    res.sendFile(path.join(__dirname, '../frontend/schedule.html'));
});

app.get('/settings', verifyShop, (req, res) => {
    res.sendFile(path.join(__dirname, '../frontend/settings.html'));
});

// ==================== API ROUTES (KEEP YOUR EXISTING) ====================

// Debug: Test each route import individually
console.log('🔍 Testing route imports...');

let shopifyRoutes, templateRoutes, scheduleRoutes, settingsRoutes, reminderRoutes;

try {
  console.log('1. Testing shopify routes...');
  shopifyRoutes = require('../lib/shopify');
  console.log('✅ Shopify routes type:', typeof shopifyRoutes);
  if (typeof shopifyRoutes === 'function') {
    app.use('/api/shopify', verifyShop, shopifyRoutes); // Added verifyShop middleware
    console.log('✅ Shopify routes mounted successfully');
  } else {
    console.log('❌ Shopify routes is not a function:', typeof shopifyRoutes);
  }
} catch (error) {
  console.log('❌ Error loading shopify routes:', error.message);
}

try {
  console.log('2. Testing template routes...');
  templateRoutes = require('./routes/templates');
  console.log('✅ Template routes type:', typeof templateRoutes);
  if (typeof templateRoutes === 'function') {
    app.use('/api/templates', verifyShop, templateRoutes); // Added verifyShop middleware
    console.log('✅ Template routes mounted successfully');
  } else {
    console.log('❌ Template routes is not a function:', typeof templateRoutes);
  }
} catch (error) {
  console.log('❌ Error loading template routes:', error.message);
}

try {
  console.log('3. Testing schedule routes...');
  scheduleRoutes = require('./routes/schedule');
  console.log('✅ Schedule routes type:', typeof scheduleRoutes);
  if (typeof scheduleRoutes === 'function') {
    app.use('/api/schedule', verifyShop, scheduleRoutes); // Added verifyShop middleware
    console.log('✅ Schedule routes mounted successfully');
  } else {
    console.log('❌ Schedule routes is not a function:', typeof scheduleRoutes);
  }
} catch (error) {
  console.log('❌ Error loading schedule routes:', error.message);
}

try {
  console.log('4. Testing settings routes...');
  settingsRoutes = require('./routes/settings');
  console.log('✅ Settings routes type:', typeof settingsRoutes);
  if (typeof settingsRoutes === 'function') {
    app.use('/api/settings', verifyShop, settingsRoutes); // Added verifyShop middleware
    console.log('✅ Settings routes mounted successfully');
  } else {
    console.log('❌ Settings routes is not a function:', typeof settingsRoutes);
  }
} catch (error) {
  console.log('❌ Error loading settings routes:', error.message);
}

try {
  console.log('5. Testing reminder routes...');
  reminderRoutes = require('./routes/reminders');
  console.log('✅ Reminder routes type:', typeof reminderRoutes);
  if (typeof reminderRoutes === 'function') {
    app.use('/api/reminders', verifyShop, reminderRoutes); // Added verifyShop middleware
    console.log('✅ Reminder routes mounted successfully');
  } else {
    console.log('❌ Reminder routes is not a function:', typeof reminderRoutes);
  }
} catch (error) {
  console.log('❌ Error loading reminder routes:', error.message);
}

// ==================== WEBHOOK AND OTHER ROUTES ====================

// WEBHOOK ROUTE
app.post('/', (req, res) => {
  console.log('✅ Webhook received:', req.body);
  console.log('✅ Headers:', req.headers);
  
  res.status(200).json({ 
    success: true, 
    message: 'Webhook received successfully' 
  });
});

// Installation success page
app.get('/install-success', (req, res) => {
    const { shop } = req.query;
    res.send(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>Installation Successful</title>
            <style>
                body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 40px; text-align: center; }
                .success { background: #e6ffe6; border: 1px solid #44ff44; padding: 30px; border-radius: 8px; max-width: 500px; margin: 0 auto; }
            </style>
        </head>
        <body>
            <div class="success">
                <h2>✅ Installation Successful!</h2>
                <p>Your app has been successfully installed for <strong>${shop}</strong></p>
                <p><a href="/?shop=${shop}">Open App Dashboard</a></p>
            </div>
        </body>
        </html>
    `);
});

// Start server
app.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`📊 Dashboard: http://localhost:${PORT}`);
    console.log(`📝 Templates: http://localhost:${PORT}/templates`);
    console.log(`⏰ Schedule: http://localhost:${PORT}/schedule`);
    console.log(`⚙️ Settings: http://localhost:${PORT}/settings`);
    console.log(`🔐 Installation Page: http://localhost:${PORT}/install`);
    console.log(`🔐 Direct Install: http://localhost:${PORT}/auth?shop=your-store.myshopify.com&password=YOUR_PASSWORD`);
});

// Start scheduler
require('./scheduler');