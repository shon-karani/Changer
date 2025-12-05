// FILE: backend/src/tradingEngine.ts
import { DerivAPI, TradeRequest, TradeResponse, TickData } from './derivAPI';
import { AIModule } from './aiModule';
import { Trade, Strategy, User } from './models';
import { EventEmitter } from 'events';

export interface TradingEngineConfig {
  dailyTarget?: number;
  stopLoss?: number;
  maxContracts?: number;
  maxRiskPerTrade?: number;
  simulationMode?: boolean;
  emergencyStop?: boolean;
}

export class TradingEngine extends EventEmitter {
  private derivAPI: DerivAPI;
  private aiModule: AIModule;
  private config: TradingEngineConfig;
  private activeTrades: Map<number, TradeResponse> = new Map();
  private activeStrategies: Map<string, Strategy> = new Map();
  private tickData: Map<string, TickData[]> = new Map();
  private isRunning = false;
  private dailyPnL = 0;
  private dailyTrades = 0;
  private lastResetDate = new Date().toDateString();

  constructor(derivAPI: DerivAPI, config: TradingEngineConfig = {}) {
    super();
    this.derivAPI = derivAPI;
    this.config = {
      dailyTarget: config.dailyTarget || 100,
      stopLoss: config.stopLoss || 50,
      maxContracts: config.maxContracts || 5,
      maxRiskPerTrade: config.maxRiskPerTrade || 10,
      simulationMode: config.simulationMode || false,
      emergencyStop: config.emergencyStop || false
    };
    
    // Reset daily counters at midnight
    this.resetDailyCounters();
    setInterval(() => this.resetDailyCounters(), 60000); // Check every minute
  }

  // Start the trading engine
  public async start(): Promise<void> {
    if (this.isRunning) {
      console.log('Trading engine is already running');
      return;
    }
    
    if (this.config.emergencyStop) {
      console.log('Emergency stop is active. Cannot start trading engine.');
      return;
    }
    
    this.isRunning = true;
    console.log('Trading engine started');
    this.emit('engineStarted');
    
    // Load active strategies from database
    await this.loadActiveStrategies();
    
    // Subscribe to tick data for all symbols used by active strategies
    const symbols = this.getSymbolsFromStrategies();
    for (const symbol of symbols) {
      this.derivAPI.subscribeToTicks(symbol, (data) => {
        this.handleTickData(data);
      });
    }
  }

  // Stop the trading engine
  public stop(): void {
    if (!this.isRunning) {
      console.log('Trading engine is not running');
      return;
    }
    
    this.isRunning = false;
    console.log('Trading engine stopped');
    this.emit('engineStopped');
  }

  // Set emergency stop
  public setEmergencyStop(enabled: boolean): void {
    this.config.emergencyStop = enabled;
    if (enabled) {
      console.log('Emergency stop activated');
      this.stop();
    } else {
      console.log('Emergency stop deactivated');
    }
    this.emit('emergencyStopChanged', enabled);
  }

  // Update configuration
  public updateConfig(config: Partial<TradingEngineConfig>): void {
    this.config = { ...this.config, ...config };
    this.emit('configUpdated', this.config);
  }

  // Get current configuration
  public getConfig(): TradingEngineConfig {
    return { ...this.config };
  }

  // Get daily PnL
  public getDailyPnL(): number {
    return this.dailyPnL;
  }

  // Get daily trades count
  public getDailyTradesCount(): number {
    return this.dailyTrades;
  }

  // Get active trades
  public getActiveTrades(): TradeResponse[] {
    return Array.from(this.activeTrades.values());
  }

  // Get active strategies
  public getActiveStrategies(): Strategy[] {
    return Array.from(this.activeStrategies.values());
  }

  // Add a strategy
  public async addStrategy(strategy: Strategy): Promise<void> {
    this.activeStrategies.set(strategy.id, strategy);
    
    // Subscribe to tick data for the symbol if not already subscribed
    if (!this.tickData.has(strategy.symbol)) {
      this.derivAPI.subscribeToTicks(strategy.symbol, (data) => {
        this.handleTickData(data);
      });
    }
    
    this.emit('strategyAdded', strategy);
  }

  // Remove a strategy
  public removeStrategy(strategyId: string): void {
    if (this.activeStrategies.has(strategyId)) {
      this.activeStrategies.delete(strategyId);
      this.emit('strategyRemoved', strategyId);
    }
  }

  // Execute a trade
  public async executeTrade(tradeRequest: TradeRequest, strategyId?: string): Promise<TradeResponse> {
    if (this.config.emergencyStop) {
      throw new Error('Emergency stop is active. Cannot execute trades.');
    }
    
    if (!this.isRunning) {
      throw new Error('Trading engine is not running. Cannot execute trades.');
    }
    
    // Check if we've hit the daily target or stop loss
    if (this.dailyPnL >= this.config.dailyTarget) {
      throw new Error('Daily target reached. Cannot execute more trades.');
    }
    
    if (this.dailyPnL <= -this.config.stopLoss) {
      throw new Error('Daily stop loss reached. Cannot execute more trades.');
    }
    
    // Check if we've hit the maximum number of active contracts
    if (this.activeTrades.size >= this.config.maxContracts) {
      throw new Error('Maximum number of active contracts reached. Cannot execute more trades.');
    }
    
    // Check if the trade amount exceeds the maximum risk per trade
    if (tradeRequest.amount > this.config.maxRiskPerTrade) {
      throw new Error(`Trade amount exceeds maximum risk per trade (${this.config.maxRiskPerTrade}).`);
    }
    
    try {
      let tradeResponse: TradeResponse;
      
      if (this.config.simulationMode) {
        // Simulate the trade
        tradeResponse = await this.simulateTrade(tradeRequest);
      } else {
        // Execute the real trade
        tradeResponse = await this.derivAPI.buyContract(tradeRequest);
      }
      
      // Add to active trades
      this.activeTrades.set(tradeResponse.contract_id, tradeResponse);
      
      // Create a trade record in the database
      const trade = new Trade({
        contractId: tradeResponse.contract_id,
        contractType: tradeResponse.contract_type,
        symbol: tradeRequest.symbol,
        amount: tradeRequest.amount,
        duration: tradeRequest.duration,
        durationUnit: tradeRequest.duration_unit,
        entryTick: tradeResponse.entry_tick,
        entryTickTime: tradeResponse.entry_tick_time,
        buyPrice: tradeResponse.buy_price,
        status: tradeResponse.status,
        strategyId: strategyId,
        simulationMode: this.config.simulationMode,
        dateCreated: new Date()
      });
      
      await trade.save();
      
      // Update daily trades count
      this.dailyTrades++;
      
      this.emit('tradeExecuted', tradeResponse, strategyId);
      
      return tradeResponse;
    } catch (error) {
      console.error('Error executing trade:', error);
      this.emit('tradeError', error, tradeRequest, strategyId);
      throw error;
    }
  }

  // Sell a contract
  public async sellContract(contractId: number): Promise<TradeResponse> {
    if (this.config.emergencyStop) {
      throw new Error('Emergency stop is active. Cannot sell contracts.');
    }
    
    if (!this.activeTrades.has(contractId)) {
      throw new Error('Contract not found in active trades.');
    }
    
    try {
      let tradeResponse: TradeResponse;
      
      if (this.config.simulationMode) {
        // Simulate the sale
        tradeResponse = await this.simulateSale(contractId);
      } else {
        // Sell the real contract
        const activeTrade = this.activeTrades.get(contractId);
        if (!activeTrade) {
          throw new Error('Contract not found in active trades.');
        }
        
        tradeResponse = await this.derivAPI.sellContract(contractId, activeTrade.buy_price);
      }
      
      // Remove from active trades
      this.activeTrades.delete(contractId);
      
      // Update the trade record in the database
      const trade = await Trade.findOne({ contractId: contractId });
      if (trade) {
        trade.exitTick = tradeResponse.exit_tick;
        trade.exitTickTime = tradeResponse.exit_tick_time;
        trade.sellPrice = tradeResponse.sell_price;
        trade.profit = tradeResponse.profit;
        trade.status = tradeResponse.status;
        trade.dateClosed = new Date();
        await trade.save();
        
        // Update daily PnL
        this.dailyPnL += trade.profit || 0;
      }
      
      this.emit('contractSold', tradeResponse);
      
      return tradeResponse;
    } catch (error) {
      console.error('Error selling contract:', error);
      this.emit('saleError', error, contractId);
      throw error;
    }
  }

  // Handle incoming tick data
  private handleTickData(data: TickData): void {
    // Store the tick data
    if (!this.tickData.has(data.symbol)) {
      this.tickData.set(data.symbol, []);
    }
    
    const symbolTicks = this.tickData.get(data.symbol)!;
    symbolTicks.push(data);
    
    // Keep only the last 1000 ticks
    if (symbolTicks.length > 1000) {
      symbolTicks.shift();
    }
    
    // Check if any contracts should be closed
    this.checkContractExpiry(data);
    
    // Process active strategies
    this.processStrategies(data);
    
    this.emit('tickData', data);
  }

  // Check if any contracts should be closed based on tick data
  private async checkContractExpiry(data: TickData): Promise<void> {
    for (const [contractId, trade] of this.activeTrades.entries()) {
      // Check if the contract has expired based on its duration
      const now = Date.now();
      const expiryTime = trade.entry_tick_time + (trade.duration_unit === 's' ? trade.duration * 1000 : trade.duration * 60 * 1000);
      
      if (now >= expiryTime) {
        try {
          // Get the latest contract details
          const contractDetails = await this.derivAPI.getContractDetails(contractId);
          
          // Update the trade in our active trades map
          this.activeTrades.set(contractId, contractDetails);
          
          // If the contract is finished, remove it from active trades and update the database
          if (contractDetails.status === 'sold' || contractDetails.status === 'won' || contractDetails.status === 'lost') {
            this.activeTrades.delete(contractId);
            
            // Update the trade record in the database
            const trade = await Trade.findOne({ contractId: contractId });
            if (trade) {
              trade.exitTick = contractDetails.exit_tick;
              trade.exitTickTime = contractDetails.exit_tick_time;
              trade.sellPrice = contractDetails.sell_price;
              trade.profit = contractDetails.profit;
              trade.status = contractDetails.status;
              trade.dateClosed = new Date();
              await trade.save();
              
              // Update daily PnL
              this.dailyPnL += trade.profit || 0;
            }
            
            this.emit('contractClosed', contractDetails);
          }
        } catch (error) {
          console.error('Error checking contract expiry:', error);
        }
      }
    }
  }

  // Process active strategies based on tick data
  private async processStrategies(data: TickData): Promise<void> {
    for (const [strategyId, strategy] of this.activeStrategies.entries()) {
      if (strategy.symbol !== data.symbol || !strategy.active) {
        continue;
      }
      
      try {
        // Get AI prediction for this symbol
        const prediction = await this.aiModule.getPrediction(data.symbol, this.tickData.get(data.symbol) || []);
        
        // Check if the strategy conditions are met
        const shouldTrade = this.evaluateStrategy(strategy, data, prediction);
        
        if (shouldTrade) {
          // Execute a trade based on the strategy
          const tradeRequest: TradeRequest = {
            contract_type: strategy.contractType,
            symbol: strategy.symbol,
            amount: strategy.amount,
            duration: strategy.duration,
            duration_unit: strategy.durationUnit,
            basis: strategy.basis,
            currency: strategy.currency,
            barrier: strategy.barrier,
            prediction: strategy.prediction
          };
          
          await this.executeTrade(tradeRequest, strategyId);
        }
      } catch (error) {
        console.error(`Error processing strategy ${strategyId}:`, error);
      }
    }
  }

  // Evaluate if a strategy should trigger a trade
  private evaluateStrategy(strategy: Strategy, data: TickData, prediction: any): boolean {
    // This is a simplified implementation
    // In a real implementation, you would evaluate the strategy conditions based on:
    // 1. Technical indicators (EMA, MA, RSI, etc.)
    // 2. AI predictions
    // 3. Market conditions
    // 4. Risk management rules
    
    // For now, we'll just use the AI prediction with a threshold
    if (prediction && prediction.confidence > 0.7) {
      // For Rise/Fall contracts
      if (strategy.contractType === 'RISE/FALL') {
        return prediction.direction === 'up' && strategy.prediction === 'rise' ||
               prediction.direction === 'down' && strategy.prediction === 'fall';
      }
      
      // For Higher/Lower contracts
      if (strategy.contractType === 'HIGHER/LOWER') {
        return prediction.direction === 'up' && strategy.prediction === 'higher' ||
               prediction.direction === 'down' && strategy.prediction === 'lower';
      }
      
      // For Over/Under contracts
      if (strategy.contractType === 'OVER/UNDER') {
        return prediction.value > parseFloat(strategy.barrier || '0') && strategy.prediction === 'over' ||
               prediction.value < parseFloat(strategy.barrier || '0') && strategy.prediction === 'under';
      }
      
      // For Touch/No Touch contracts
      if (strategy.contractType === 'TOUCH/NO TOUCH') {
        return prediction.willTouch === true && strategy.prediction === 'touch' ||
               prediction.willTouch === false && strategy.prediction === 'notouch';
      }
      
      // For Matches/Differs contracts
      if (strategy.contractType === 'MATCHES/DIFFERS') {
        return prediction.lastDigit === parseInt(strategy.barrier || '0') && strategy.prediction === 'matches' ||
               prediction.lastDigit !== parseInt(strategy.barrier || '0') && strategy.prediction === 'differs';
      }
      
      // For Even/Odd contracts
      if (strategy.contractType === 'EVEN/ODD') {
        return prediction.lastDigit % 2 === 0 && strategy.prediction === 'even' ||
               prediction.lastDigit % 2 === 1 && strategy.prediction === 'odd';
      }
      
      // For Accumulators
      if (strategy.contractType === 'ACCUMULATOR') {
        return prediction.direction === 'up' && strategy.prediction === 'rise' ||
               prediction.direction === 'down' && strategy.prediction === 'fall';
      }
    }
    
    return false;
  }

  // Simulate a trade
  private async simulateTrade(tradeRequest: TradeRequest): Promise<TradeResponse> {
    // Get current tick data
    const currentTick = this.tickData.get(tradeRequest.symbol)?.slice(-1)[0];
    if (!currentTick) {
      throw new Error('No tick data available for simulation');
    }
    
    // Generate a random contract ID
    const contractId = Math.floor(Math.random() * 1000000);
    
    // Calculate expiry time
    const now = Date.now();
    const expiryTime = now + (tradeRequest.duration_unit === 's' ? tradeRequest.duration * 1000 : tradeRequest.duration * 60 * 1000);
    
    // Return a simulated trade response
    return {
      contract_id: contractId,
      buy_price: tradeRequest.amount,
      contract_type: tradeRequest.contract_type,
      currency: tradeRequest.currency,
      date_start: now,
      date_expiry: expiryTime,
      entry_tick: currentTick.quote,
      entry_tick_time: currentTick.epoch,
      status: 'open'
    };
  }

  // Simulate a contract sale
  private async simulateSale(contractId: number): Promise<TradeResponse> {
    const activeTrade = this.activeTrades.get(contractId);
    if (!activeTrade) {
      throw new Error('Contract not found in active trades.');
    }
    
    // Get the latest tick data for the symbol
    const symbol = activeTrade.currency; // Note: In a real implementation, you'd store the symbol
    const latestTick = this.tickData.get(symbol)?.slice(-1)[0];
    if (!latestTick) {
      throw new Error('No tick data available for simulation');
    }
    
    // Calculate profit based on contract type and exit conditions
    let profit = 0;
    let status = 'lost';
    
    // This is a simplified profit calculation
    // In a real implementation, you'd calculate profit based on the specific contract rules
    if (activeTrade.contract_type === 'RISE/FALL') {
      if (activeTrade.prediction === 'rise' && latestTick.quote > activeTrade.entry_tick) {
        profit = activeTrade.buy_price * 0.8; // 80% profit
        status = 'won';
      } else if (activeTrade.prediction === 'fall' && latestTick.quote < activeTrade.entry_tick) {
        profit = activeTrade.buy_price * 0.8; // 80% profit
        status = 'won';
      } else {
        profit = -activeTrade.buy_price; // Loss
      }
    }
    
    // Return a simulated sale response
    return {
      ...activeTrade,
      exit_tick: latestTick.quote,
      exit_tick_time: latestTick.epoch,
      status: status,
      profit: profit,
      sell_price: activeTrade.buy_price + profit,
      sell_time: latestTick.epoch
    };
  }

  // Load active strategies from the database
  private async loadActiveStrategies(): Promise<void> {
    try {
      const strategies = await Strategy.find({ active: true });
      for (const strategy of strategies) {
        this.activeStrategies.set(strategy.id, strategy);
      }
      console.log(`Loaded ${strategies.length} active strategies`);
    } catch (error) {
      console.error('Error loading active strategies:', error);
    }
  }

  // Get all symbols used by active strategies
  private getSymbolsFromStrategies(): string[] {
    const symbols = new Set<string>();
    for (const strategy of this.activeStrategies.values()) {
      symbols.add(strategy.symbol);
    }
    return Array.from(symbols);
  }

  // Reset daily counters at midnight
  private resetDailyCounters(): void {
    const today = new Date().toDateString();
    if (today !== this.lastResetDate) {
      this.dailyPnL = 0;
      this.dailyTrades = 0;
      this.lastResetDate = today;
      console.log('Daily counters reset');
    }
  }
}