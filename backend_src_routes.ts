// FILE: backend/src/routes.ts
import express from 'express';
import jwt from 'jsonwebtoken';
import { DerivAPI } from './derivAPI';
import { TradingEngine } from './tradingEngine';
import { AIModule } from './aiModule';
import { User, Strategy, Trade, Prediction, AIModel, OAuthSession, Alert } from './models';

const router = express.Router();

// Authentication middleware
const authenticate = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '');
    
    if (!token) {
      return res.status(401).json({ error: 'Access denied. No token provided.' });
    }
    
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'shonkazee-secret') as any;
    const user = await User.findById(decoded.id);
    
    if (!user) {
      return res.status(401).json({ error: 'Invalid token.' });
    }
    
    req.user = user;
    next();
  } catch (error) {
    res.status(401).json({ error: 'Invalid token.' });
  }
};

// Setup routes
export const setupRoutes = (
  app: express.Application,
  derivAPI: DerivAPI,
  tradingEngine: TradingEngine,
  aiModule: AIModule
) => {
  // Health check
  app.get('/api/health', (req, res) => {
    res.json({ status: 'OK', timestamp: new Date().toISOString() });
  });
  
  // Authentication routes
  app.post('/api/auth/login', async (req, res) => {
    try {
      const { email, password } = req.body;
      
      // Find user by email
      const user = await User.findOne({ email });
      if (!user) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      
      // Check password
      const isMatch = await user.comparePassword(password);
      if (!isMatch) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      
      // Create JWT token
      const token = jwt.sign(
        { id: user._id, email: user.email },
        process.env.JWT_SECRET || 'shonkazee-secret',
        { expiresIn: '7d' }
      );
      
      res.json({
        token,
        user: {
          id: user._id,
          email: user.email,
          derivAccountId: user.derivAccountId,
          isVirtual: user.isVirtual,
          settings: user.settings
        }
      });
    } catch (error) {
      console.error('Login error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });
  
  app.post('/api/auth/register', async (req, res) => {
    try {
      const { email, password } = req.body;
      
      // Check if user already exists
      const existingUser = await User.findOne({ email });
      if (existingUser) {
        return res.status(400).json({ error: 'User already exists' });
      }
      
      // Create new user
      const user = new User({
        email,
        password
      });
      
      await user.save();
      
      // Create JWT token
      const token = jwt.sign(
        { id: user._id, email: user.email },
        process.env.JWT_SECRET || 'shonkazee-secret',
        { expiresIn: '7d' }
      );
      
      res.status(201).json({
        token,
        user: {
          id: user._id,
          email: user.email,
          derivAccountId: user.derivAccountId,
          isVirtual: user.isVirtual,
          settings: user.settings
        }
      });
    } catch (error) {
      console.error('Registration error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });
  
  // Deriv OAuth routes
  app.post('/api/auth/deriv', authenticate, async (req, res) => {
    try {
      const { token } = req.body;
      
      // Authenticate with Deriv API
      const authData = await derivAPI.authenticate(token);
      
      // Update user with Deriv token and account ID
      const user = req.user as any;
      user.derivToken = token;
      user.derivAccountId = authData.loginid;
      user.isVirtual = authData.is_virtual;
      await user.save();
      
      // Create OAuth session
      const session = new OAuthSession({
        userId: user._id,
        derivToken: token,
        derivAccountId: authData.loginid,
        expiresAt: new Date(authData.expires_at * 1000)
      });
      
      await session.save();
      
      res.json({
        success: true,
        accountInfo: {
          loginid: authData.loginid,
          currency: authData.currency,
          isVirtual: authData.is_virtual,
          country: authData.country,
          email: authData.email,
          fullname: authData.fullname
        }
      });
    } catch (error) {
      console.error('Deriv OAuth error:', error);
      res.status(500).json({ error: 'Failed to authenticate with Deriv' });
    }
  });
  
  // User routes
  app.get('/api/user/profile', authenticate, async (req, res) => {
    try {
      const user = req.user as any;
      res.json({
        id: user._id,
        email: user.email,
        derivAccountId: user.derivAccountId,
        isVirtual: user.isVirtual,
        settings: user.settings
      });
    } catch (error) {
      console.error('Get profile error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });
  
  app.put('/api/user/settings', authenticate, async (req, res) => {
    try {
      const { settings } = req.body;
      const user = req.user as any;
      
      // Update user settings
      user.settings = { ...user.settings, ...settings };
      await user.save();
      
      res.json({ settings: user.settings });
    } catch (error) {
      console.error('Update settings error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });
  
  // Deriv API routes
  app.get('/api/deriv/balance', authenticate, async (req, res) => {
    try {
      const balance = await derivAPI.getBalance();
      res.json(balance);
    } catch (error) {
      console.error('Get balance error:', error);
      res.status(500).json({ error: 'Failed to get balance' });
    }
  });
  
  app.get('/api/deriv/symbols', authenticate, async (req, res) => {
    try {
      const symbols = await derivAPI.getSymbols();
      res.json(symbols);
    } catch (error) {
      console.error('Get symbols error:', error);
      res.status(500).json({ error: 'Failed to get symbols' });
    }
  });
  
  app.get('/api/deriv/history/ticks', authenticate, async (req, res) => {
    try {
      const { symbol, start, end, count } = req.query;
      const ticks = await derivAPI.getHistoricalTicks(
        symbol as string,
        parseInt(start as string),
        parseInt(end as string),
        count ? parseInt(count as string) : undefined
      );
      res.json(ticks);
    } catch (error) {
      console.error('Get historical ticks error:', error);
      res.status(500).json({ error: 'Failed to get historical ticks' });
    }
  });
  
  app.get('/api/deriv/history/candles', authenticate, async (req, res) => {
    try {
      const { symbol, granularity, start, end, count } = req.query;
      const candles = await derivAPI.getHistoricalCandles(
        symbol as string,
        parseInt(granularity as string),
        parseInt(start as string),
        parseInt(end as string),
        count ? parseInt(count as string) : undefined
      );
      res.json(candles);
    } catch (error) {
      console.error('Get historical candles error:', error);
      res.status(500).json({ error: 'Failed to get historical candles' });
    }
  });
  
  // Trading Engine routes
  app.post('/api/trading/start', authenticate, async (req, res) => {
    try {
      await tradingEngine.start();
      res.json({ success: true });
    } catch (error) {
      console.error('Start trading engine error:', error);
      res.status(500).json({ error: 'Failed to start trading engine' });
    }
  });
  
  app.post('/api/trading/stop', authenticate, async (req, res) => {
    try {
      tradingEngine.stop();
      res.json({ success: true });
    } catch (error) {
      console.error('Stop trading engine error:', error);
      res.status(500).json({ error: 'Failed to stop trading engine' });
    }
  });
  
  app.post('/api/trading/emergency-stop', authenticate, async (req, res) => {
    try {
      const { enabled } = req.body;
      tradingEngine.setEmergencyStop(enabled);
      res.json({ success: true });
    } catch (error) {
      console.error('Set emergency stop error:', error);
      res.status(500).json({ error: 'Failed to set emergency stop' });
    }
  });
  
  app.get('/api/trading/status', authenticate, async (req, res) => {
    try {
      const config = tradingEngine.getConfig();
      const dailyPnL = tradingEngine.getDailyPnL();
      const dailyTrades = tradingEngine.getDailyTradesCount();
      const activeTrades