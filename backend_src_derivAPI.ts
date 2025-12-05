// FILE: backend/src/derivAPI.ts
import WebSocket from 'ws';
import axios from 'axios';
import crypto from 'crypto';

export interface DerivAuthData {
  token: string;
  expires_at: number;
  loginid: string;
  currency: string;
  account_type: string;
  is_virtual: boolean;
  country: string;
  email: string;
  fullname: string;
  landing_company_name: string;
  local_currency: string;
  residence: string;
  user_id: number;
  verified: boolean;
}

export interface TickData {
  epoch: number;
  quote: number;
  symbol: string;
  granularity?: number;
}

export interface TradeRequest {
  contract_type: string;
  symbol: string;
  amount: number;
  duration: number;
  duration_unit: string;
  basis: string;
  currency: string;
  barrier?: string;
  prediction?: string;
}

export interface TradeResponse {
  contract_id: number;
  buy_price: number;
  contract_type: string;
  currency: string;
  date_start: number;
  date_expiry: number;
  entry_tick: number;
  entry_tick_time: number;
  exit_tick?: number;
  exit_tick_time?: number;
  status: string;
  profit?: number;
  sell_price?: number;
  sell_time?: number;
}

export class DerivAPI {
  private appId: string;
  private apiUrl: string;
  private wsUrl: string;
  private ws: WebSocket | null = null;
  private authData: DerivAuthData | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private reconnectDelay = 1000;
  private subscriptions: Map<string, (data: any) => void> = new Map();
  private rateLimitCount = 0;
  private lastResetTime = Date.now();
  private maxRequestsPerSecond = 5;

  constructor() {
    this.appId = process.env.DERIV_APP_ID || '114702';
    this.apiUrl = 'https://api.deriv.com/api/v2/';
    this.wsUrl = `wss://ws.binaryws.com/websockets/v3?app_id=${this.appId}`;
  }

  // Connect to Deriv WebSocket API
  public connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(this.wsUrl);
        
        this.ws.on('open', () => {
          console.log('Connected to Deriv WebSocket API');
          this.reconnectAttempts = 0;
          resolve();
        });

        this.ws.on('message', (data) => {
          try {
            const response = JSON.parse(data.toString());
            
            // Handle authentication response
            if (response.msg_type === 'authorize') {
              if (response.error) {
                console.error('Authentication error:', response.error.message);
                reject(new Error(response.error.message));
              } else {
                this.authData = {
                  token: response.authorize.token,
                  expires_at: response.authorize.expires_at,
                  loginid: response.authorize.loginid,
                  currency: response.authorize.currency,
                  account_type: response.authorize.account_type,
                  is_virtual: response.authorize.is_virtual,
                  country: response.authorize.country,
                  email: response.authorize.email,
                  fullname: response.authorize.fullname,
                  landing_company_name: response.authorize.landing_company_name,
                  local_currency: response.authorize.local_currency,
                  residence: response.authorize.residence,
                  user_id: response.authorize.user_id,
                  verified: response.authorize.verified
                };
                console.log('Authenticated with Deriv API');
              }
            }
            
            // Handle subscription responses
            const subscriptionId = `${response.msg_type}_${response.subscription?.id || ''}`;
            const handler = this.subscriptions.get(subscriptionId);
            if (handler) {
              handler(response);
            }
          } catch (error) {
            console.error('Error parsing WebSocket message:', error);
          }
        });

        this.ws.on('error', (error) => {
          console.error('WebSocket error:', error);
          reject(error);
        });

        this.ws.on('close', () => {
          console.log('Disconnected from Deriv WebSocket API');
          this.handleReconnect();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  // Handle reconnection logic
  private handleReconnect(): void {
    if (this.reconnectAttempts < this.maxReconnectAttempts) {
      this.reconnectAttempts++;
      console.log(`Attempting to reconnect (${this.reconnectAttempts}/${this.maxReconnectAttempts}) in ${this.reconnectDelay}ms...`);
      
      setTimeout(() => {
        this.connect()
          .then(() => {
            // Resubscribe to all active subscriptions after reconnection
            this.subscriptions.forEach((handler, subscriptionId) => {
              const [msgType, symbol] = subscriptionId.split('_');
              if (msgType === 'ticks') {
                this.subscribeToTicks(symbol, handler);
              } else if (msgType === 'candles') {
                this.subscribeToCandles(symbol, handler);
              }
            });
          })
          .catch(error => {
            console.error('Reconnection failed:', error);
            this.handleReconnect();
          });
      }, this.reconnectDelay);
      
      // Exponential backoff
      this.reconnectDelay *= 2;
    } else {
      console.error('Max reconnection attempts reached');
    }
  }

  // Send request to WebSocket API with rate limiting
  private sendRequest(request: any): Promise<any> {
    return new Promise((resolve, reject) => {
      // Rate limiting
      const now = Date.now();
      if (now - this.lastResetTime > 1000) {
        this.rateLimitCount = 0;
        this.lastResetTime = now;
      }
      
      if (this.rateLimitCount >= this.maxRequestsPerSecond) {
        const delay = 1000 - (now - this.lastResetTime);
        setTimeout(() => {
          this.sendRequest(request).then(resolve).catch(reject);
        }, delay);
        return;
      }
      
      this.rateLimitCount++;
      
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('WebSocket is not connected'));
        return;
      }
      
      // Generate a unique request ID
      const req_id = crypto.randomBytes(16).toString('hex');
      request.req_id = req_id;
      
      // Set up a one-time handler for this specific request
      const handler = (data: any) => {
        if (data.req_id === req_id) {
          this.ws?.removeListener('message', handler);
          if (data.error) {
            reject(new Error(data.error.message));
          } else {
            resolve(data);
          }
        }
      };
      
      this.ws.on('message', handler);
      this.ws.send(JSON.stringify(request));
      
      // Set a timeout for the request
      setTimeout(() => {
        this.ws?.removeListener('message', handler);
        reject(new Error('Request timeout'));
      }, 10000);
    });
  }

  // Authenticate with OAuth token
  public async authenticate(token: string): Promise<DerivAuthData> {
    try {
      const response = await this.sendRequest({
        authorize: token
      });
      
      if (!this.authData) {
        throw new Error('Authentication failed');
      }
      
      return this.authData;
    } catch (error) {
      console.error('Authentication error:', error);
      throw error;
    }
  }

  // Get account balance
  public async getBalance(): Promise<{ balance: number, currency: string }> {
    try {
      const response = await this.sendRequest({
        balance: 1,
        account: 'all'
      });
      
      if (!response.balance) {
        throw new Error('Failed to get balance');
      }
      
      return {
        balance: response.balance.balance,
        currency: response.balance.currency
      };
    } catch (error) {
      console.error('Error getting balance:', error);
      throw error;
    }
  }

  // Get available symbols
  public async getSymbols(): Promise<string[]> {
    try {
      const response = await this.sendRequest({
        active_symbols: 'brief',
        product_type: 'basic'
      });
      
      if (!response.active_symbols) {
        throw new Error('Failed to get symbols');
      }
      
      return response.active_symbols.map((symbol: any) => symbol.symbol);
    } catch (error) {
      console.error('Error getting symbols:', error);
      throw error;
    }
  }

  // Subscribe to ticks for a symbol
  public async subscribeToTicks(symbol: string, callback: (data: TickData) => void): Promise<void> {
    try {
      const response = await this.sendRequest({
        ticks: symbol,
        subscribe: 1
      });
      
      if (response.error) {
        throw new Error(response.error.message);
      }
      
      const subscriptionId = `ticks_${response.subscription.id}`;
      this.subscriptions.set(subscriptionId, callback);
    } catch (error) {
      console.error(`Error subscribing to ticks for ${symbol}:`, error);
      throw error;
    }
  }

  // Subscribe to candle data for a symbol
  public async subscribeToCandles(symbol: string, granularity: number, callback: (data: any) => void): Promise<void> {
    try {
      const response = await this.sendRequest({
        candles: symbol,
        granularity: granularity,
        subscribe: 1
      });
      
      if (response.error) {
        throw new Error(response.error.message);
      }
      
      const subscriptionId = `candles_${response.subscription.id}`;
      this.subscriptions.set(subscriptionId, callback);
    } catch (error) {
      console.error(`Error subscribing to candles for ${symbol}:`, error);
      throw error;
    }
  }

  // Buy a contract
  public async buyContract(tradeRequest: TradeRequest): Promise<TradeResponse> {
    try {
      const response = await this.sendRequest({
        buy: 1,
        ...tradeRequest
      });
      
      if (response.error) {
        throw new Error(response.error.message);
      }
      
      return {
        contract_id: response.buy.contract_id,
        buy_price: response.buy.buy_price,
        contract_type: response.buy.contract_type,
        currency: response.buy.currency,
        date_start: response.buy.date_start,
        date_expiry: response.buy.date_expiry,
        entry_tick: response.buy.entry_tick,
        entry_tick_time: response.buy.entry_tick_time,
        status: response.buy.status
      };
    } catch (error) {
      console.error('Error buying contract:', error);
      throw error;
    }
  }

  // Sell a contract
  public async sellContract(contractId: number, price: number): Promise<TradeResponse> {
    try {
      const response = await this.sendRequest({
        sell: contractId,
        price: price
      });
      
      if (response.error) {
        throw new Error(response.error.message);
      }
      
      return {
        contract_id: response.sell.contract_id,
        buy_price: response.sell.buy_price,
        contract_type: response.sell.contract_type,
        currency: response.sell.currency,
        date_start: response.sell.date_start,
        date_expiry: response.sell.date_expiry,
        entry_tick: response.sell.entry_tick,
        entry_tick_time: response.sell.entry_tick_time,
        exit_tick: response.sell.exit_tick,
        exit_tick_time: response.sell.exit_tick_time,
        status: response.sell.status,
        profit: response.sell.profit,
        sell_price: response.sell.sell_price,
        sell_time: response.sell.sell_time
      };
    } catch (error) {
      console.error('Error selling contract:', error);
      throw error;
    }
  }

  // Get contract details
  public async getContractDetails(contractId: number): Promise<TradeResponse> {
    try {
      const response = await this.sendRequest({
        portfolio: 1,
        contract_id: contractId
      });
      
      if (response.error || !response.portfolio) {
        throw new Error('Failed to get contract details');
      }
      
      const contract = response.portfolio.find((c: any) => c.contract_id === contractId);
      if (!contract) {
        throw new Error('Contract not found');
      }
      
      return {
        contract_id: contract.contract_id,
        buy_price: contract.buy_price,
        contract_type: contract.contract_type,
        currency: contract.currency,
        date_start: contract.date_start,
        date_expiry: contract.date_expiry,
        entry_tick: contract.entry_tick,
        entry_tick_time: contract.entry_tick_time,
        exit_tick: contract.exit_tick,
        exit_tick_time: contract.exit_tick_time,
        status: contract.status,
        profit: contract.profit,
        sell_price: contract.sell_price,
        sell_time: contract.sell_time
      };
    } catch (error) {
      console.error('Error getting contract details:', error);
      throw error;
    }
  }

  // Get historical ticks
  public async getHistoricalTicks(symbol: string, start: number, end: number, count?: number): Promise<TickData[]> {
    try {
      const response = await this.sendRequest({
        ticks_history: symbol,
        start: start,
        end: end,
        count: count || 1000,
        style: 'ticks'
      });
      
      if (response.error) {
        throw new Error(response.error.message);
      }
      
      return response.history.prices.map((price: number, index: number) => ({
        epoch: response.history.times[index],
        quote: price,
        symbol: symbol
      }));
    } catch (error) {
      console.error('Error getting historical ticks:', error);
      throw error;
    }
  }

  // Get historical candles
  public async getHistoricalCandles(symbol: string, granularity: number, start: number, end: number, count?: number): Promise<any[]> {
    try {
      const response = await this.sendRequest({
        ticks_history: symbol,
        start: start,
        end: end,
        count: count || 1000,
        granularity: granularity,
        style: 'candles'
      });
      
      if (response.error) {
        throw new Error(response.error.message);
      }
      
      return response.candles.map((candle: any) => ({
        epoch: candle.epoch,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        symbol: symbol,
        granularity: granularity
      }));
    } catch (error) {
      console.error('Error getting historical candles:', error);
      throw error;
    }
  }

  // Get profit table
  public async getProfitTable(dateStart?: number, dateEnd?: number): Promise<any> {
    try {
      const response = await this.sendRequest({
        profit_table: 1,
        description: 1,
        date_start: dateStart,
        date_end: dateEnd
      });
      
      if (response.error) {
        throw new Error(response.error.message);
      }
      
      return response.profit_table;
    } catch (error) {
      console.error('Error getting profit table:', error);
      throw error;
    }
  }

  // Get statement
  public async getStatement(dateStart?: number, dateEnd?: number, description?: number, limit?: number, offset?: number): Promise<any> {
    try {
      const response = await this.sendRequest({
        statement: 1,
        description: description || 1,
        date_start: dateStart,
        date_end: dateEnd,
        limit: limit || 100,
        offset: offset || 0
      });
      
      if (response.error) {
        throw new Error(response.error.message);
      }
      
      return response.statement;
    } catch (error) {
      console.error('Error getting statement:', error);
      throw error;
    }
  }

  // Disconnect from WebSocket
  public disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.subscriptions.clear();
  }
}