// FILE: backend/src/aiModule.ts
import { GoogleGenerativeAI } from '@google/generative-ai';
import { TickData } from './derivAPI';
import { Prediction, AIModel } from './models';
import { EventEmitter } from 'events';

export interface PredictionResult {
  symbol: string;
  direction: 'up' | 'down' | 'sideways';
  confidence: number; // 0 to 1
  value?: number; // Predicted value for certain contract types
  lastDigit?: number; // Predicted last digit for digit-based contracts
  willTouch?: boolean; // For touch/no-touch contracts
  timeframe: number; // In seconds
  timestamp: number;
  reasoning?: string; // AI-generated explanation
}

export interface AIModelConfig {
  enabled: boolean;
  weight: number; // Weight in the fusion model
  parameters?: any; // Model-specific parameters
}

export class AIModule extends EventEmitter {
  private genAI: GoogleGenerativeAI;
  private models: Map<string, AIModel> = new Map();
  private tickHistory: Map<string, TickData[]> = new Map();
  private predictions: Map<string, PredictionResult[]> = new Map();
  private localBrainMemory: Map<string, TickData[]> = new Map();
  private maxMemorySize = 10000;
  private enabledModels: Map<string, AIModelConfig> = new Map();

  constructor() {
    super();
    
    // Initialize Gemini API
    const apiKey = process.env.GEMINI_API_KEY || '';
    this.genAI = new GoogleGenerativeAI(apiKey);
    
    // Initialize default models
    this.initializeModels();
    
    // Load AI models from database
    this.loadModelsFromDB();
  }

  // Initialize default AI models
  private initializeModels(): void {
    // Enable Gemini model with default weight
    this.enabledModels.set('gemini', {
      enabled: true,
      weight: 0.5
    });
    
    // Enable Markov Chain model with default weight
    this.enabledModels.set('markov', {
      enabled: true,
      weight: 0.2
    });
    
    // Enable Monte Carlo model with default weight
    this.enabledModels.set('montecarlo', {
      enabled: true,
      weight: 0.2
    });
    
    // Enable Chaos Theory model with default weight
    this.enabledModels.set('chaos', {
      enabled: true,
      weight: 0.1
    });
  }

  // Load AI models from database
  private async loadModelsFromDB(): Promise<void> {
    try {
      const models = await AIModel.find({ active: true });
      for (const model of models) {
        this.models.set(model.id, model);
        
        // Update enabled models configuration
        this.enabledModels.set(model.type, {
          enabled: model.enabled,
          weight: model.weight,
          parameters: model.parameters
        });
      }
      console.log(`Loaded ${models.length} AI models from database`);
    } catch (error) {
      console.error('Error loading AI models from database:', error);
    }
  }

  // Update tick history for a symbol
  public updateTickHistory(symbol: string, tick: TickData): void {
    if (!this.tickHistory.has(symbol)) {
      this.tickHistory.set(symbol, []);
    }
    
    const history = this.tickHistory.get(symbol)!;
    history.push(tick);
    
    // Keep only the last 10000 ticks
    if (history.length > 10000) {
      history.shift();
    }
    
    // Update local brain memory
    this.updateLocalBrainMemory(symbol, tick);
  }

  // Update local brain memory for a symbol
  private updateLocalBrainMemory(symbol: string, tick: TickData): void {
    if (!this.localBrainMemory.has(symbol)) {
      this.localBrainMemory.set(symbol, []);
    }
    
    const memory = this.localBrainMemory.get(symbol)!;
    memory.push(tick);
    
    // Keep only the last maxMemorySize ticks
    if (memory.length > this.maxMemorySize) {
      memory.shift();
    }
  }

  // Get prediction for a symbol
  public async getPrediction(symbol: string, ticks?: TickData[]): Promise<PredictionResult> {
    const tickData = ticks || this.tickHistory.get(symbol) || [];
    
    if (tickData.length < 10) {
      throw new Error('Insufficient tick data for prediction');
    }
    
    const modelPredictions: PredictionResult[] = [];
    
    // Get predictions from enabled models
    for (const [modelType, config] of this.enabledModels.entries()) {
      if (!config.enabled) continue;
      
      try {
        let prediction: PredictionResult;
        
        switch (modelType) {
          case 'gemini':
            prediction = await this.getGeminiPrediction(symbol, tickData, config.parameters);
            break;
          case 'markov':
            prediction = this.getMarkovPrediction(symbol, tickData, config.parameters);
            break;
          case 'montecarlo':
            prediction = this.getMonteCarloPrediction(symbol, tickData, config.parameters);
            break;
          case 'chaos':
            prediction = this.getChaosPrediction(symbol, tickData, config.parameters);
            break;
          default:
            continue;
        }
        
        modelPredictions.push(prediction);
      } catch (error) {
        console.error(`Error getting prediction from ${modelType} model:`, error);
      }
    }
    
    // Fuse predictions from all models
    const fusedPrediction = this.fusePredictions(modelPredictions);
    
    // Store the prediction
    if (!this.predictions.has(symbol)) {
      this.predictions.set(symbol, []);
    }
    
    const symbolPredictions = this.predictions.get(symbol)!;
    symbolPredictions.push(fusedPrediction);
    
    // Keep only the last 100 predictions
    if (symbolPredictions.length > 100) {
      symbolPredictions.shift();
    }
    
    // Save prediction to database
    try {
      const predictionDoc = new Prediction({
        symbol: symbol,
        direction: fusedPrediction.direction,
        confidence: fusedPrediction.confidence,
        value: fusedPrediction.value,
        lastDigit: fusedPrediction.lastDigit,
        willTouch: fusedPrediction.willTouch,
        timeframe: fusedPrediction.timeframe,
        timestamp: new Date(fusedPrediction.timestamp),
        reasoning: fusedPrediction.reasoning
      });
      
      await predictionDoc.save();
    } catch (error) {
      console.error('Error saving prediction to database:', error);
    }
    
    this.emit('prediction', fusedPrediction);
    
    return fusedPrediction;
  }

  // Get prediction from Gemini model
  private async getGeminiPrediction(symbol: string, ticks: TickData[], parameters?: any): Promise<PredictionResult> {
    try {
      // Prepare the prompt for Gemini
      const recentTicks = ticks.slice(-20);
      const prompt = `
        Analyze the following tick data for ${symbol} and predict the next 5 ticks:
        ${recentTicks.map(t => `Time: ${new Date(t.epoch * 1000).toISOString()}, Price: ${t.quote}`).join('\n')}
        
        Provide your prediction in the following JSON format:
        {
          "direction": "up|down|sideways",
          "confidence": 0.0-1.0,
          "value": predicted_value,
          "lastDigit": 0-9,
          "willTouch": true|false,
          "timeframe": 300,
          "reasoning": "explanation of your prediction"
        }
      `;
      
      // Get the model
      const model = this.genAI.getGenerativeModel({ model: "gemini-pro" });
      
      // Generate content
      const result = await model.generateContent(prompt);
      const response = await result.response;
      const text = response.text();
      
      // Extract JSON from the response
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        throw new Error('Failed to extract JSON from Gemini response');
      }
      
      const predictionData = JSON.parse(jsonMatch[0]);
      
      return {
        symbol: symbol,
        direction: predictionData.direction,
        confidence: predictionData.confidence,
        value: predictionData.value,
        lastDigit: predictionData.lastDigit,
        willTouch: predictionData.willTouch,
        timeframe: predictionData.timeframe || 300,
        timestamp: Date.now(),
        reasoning: predictionData.reasoning
      };
    } catch (error) {
      console.error('Error getting Gemini prediction:', error);
      throw error;
    }
  }

  // Get prediction from Markov Chain model
  private getMarkovPrediction(symbol: string, ticks: TickData[], parameters?: any): PredictionResult {
    try {
      // Extract price movements
      const movements = [];
      for (let i = 1; i < ticks.length; i++) {
        const movement = ticks[i].quote > ticks[i-1].quote ? 'up' : 
                        ticks[i].quote < ticks[i-1].quote ? 'down' : 'sideways';
        movements.push(movement);
      }
      
      // Calculate transition probabilities
      const transitionMatrix = {
        'up': { 'up': 0, 'down': 0, 'sideways': 0 },
        'down': { 'up': 0, 'down': 0, 'sideways': 0 },
        'sideways': { 'up': 0, 'down': 0, 'sideways': 0 }
      };
      
      // Count transitions
      for (let i = 0; i < movements.length - 1; i++) {
        const from = movements[i];
        const to = movements[i+1];
        transitionMatrix[from][to]++;
      }
      
      // Convert to probabilities
      for (const from in transitionMatrix) {
        const total = transitionMatrix[from]['up'] + transitionMatrix[from]['down'] + transitionMatrix[from]['sideways'];
        if (total > 0) {
          transitionMatrix[from]['up'] /= total;
          transitionMatrix[from]['down'] /= total;
          transitionMatrix[from]['sideways'] /= total;
        }
      }
      
      // Get the last movement
      const lastMovement = movements[movements.length - 1];
      
      // Predict next movement based on transition probabilities
      const probabilities = transitionMatrix[lastMovement];
      let maxProb = 0;
      let predictedDirection = 'sideways';
      
      for (const direction in probabilities) {
        if (probabilities[direction] > maxProb) {
          maxProb = probabilities[direction];
          predictedDirection = direction;
        }
      }
      
      // Calculate confidence
      const confidence = maxProb;
      
      // Predict last digit (for digit-based contracts)
      const lastDigits = ticks.map(t => Math.floor(t.quote) % 10);
      const digitCounts = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (const digit of lastDigits) {
        digitCounts[digit]++;
      }
      
      let maxCount = 0;
      let predictedDigit = 0;
      for (let i = 0; i < 10; i++) {
        if (digitCounts[i] > maxCount) {
          maxCount = digitCounts[i];
          predictedDigit = i;
        }
      }
      
      return {
        symbol: symbol,
        direction: predictedDirection as 'up' | 'down' | 'sideways',
        confidence: confidence,
        lastDigit: predictedDigit,
        timeframe: parameters?.timeframe || 300,
        timestamp: Date.now(),
        reasoning: `Markov Chain model predicts ${predictedDirection} with ${confidence} confidence based on transition probabilities.`
      };
    } catch (error) {
      console.error('Error getting Markov prediction:', error);
      throw error;
    }
  }

  // Get prediction from Monte Carlo model
  private getMonteCarloPrediction(symbol: string, ticks: TickData[], parameters?: any): PredictionResult {
    try {
      const numSimulations = parameters?.numSimulations || 1000;
      const timeHorizon = parameters?.timeHorizon || 5; // Number of ticks to simulate
      
      // Calculate statistics from historical data
      const returns = [];
      for (let i = 1; i < ticks.length; i++) {
        const returnRate = (ticks[i].quote - ticks[i-1].quote) / ticks[i-1].quote;
        returns.push(returnRate);
      }
      
      const meanReturn = returns.reduce((sum, r) => sum + r, 0) / returns.length;
      const variance = returns.reduce((sum, r) => sum + Math.pow(r - meanReturn, 2), 0) / returns.length;
      const stdDev = Math.sqrt(variance);
      
      // Current price
      const currentPrice = ticks[ticks.length - 1].quote;
      
      // Monte Carlo simulation
      const finalPrices = [];
      for (let i = 0; i < numSimulations; i++) {
        let price = currentPrice;
        for (let j = 0; j < timeHorizon; j++) {
          // Generate random return based on historical distribution
          const randomReturn = this.boxMullerTransform(meanReturn, stdDev);
          price *= (1 + randomReturn);
        }
        finalPrices.push(price);
      }
      
      // Calculate statistics of final prices
      const meanFinalPrice = finalPrices.reduce((sum, p) => sum + p, 0) / finalPrices.length;
      const priceUp = finalPrices.filter(p => p > currentPrice).length / finalPrices.length;
      const priceDown = finalPrices.filter(p => p < currentPrice).length / finalPrices.length;
      
      // Determine direction and confidence
      let direction: 'up' | 'down' | 'sideways';
      let confidence: number;
      
      if (priceUp > 0.6) {
        direction = 'up';
        confidence = priceUp;
      } else if (priceDown > 0.6) {
        direction = 'down';
        confidence = priceDown;
      } else {
        direction = 'sideways';
        confidence = 1 - Math.abs(priceUp - priceDown);
      }
      
      // Predict last digit (for digit-based contracts)
      const lastDigits = finalPrices.map(p => Math.floor(p) % 10);
      const digitCounts = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (const digit of lastDigits) {
        digitCounts[digit]++;
      }
      
      let maxCount = 0;
      let predictedDigit = 0;
      for (let i = 0; i < 10; i++) {
        if (digitCounts[i] > maxCount) {
          maxCount = digitCounts[i];
          predictedDigit = i;
        }
      }
      
      return {
        symbol: symbol,
        direction: direction,
        confidence: confidence,
        value: meanFinalPrice,
        lastDigit: predictedDigit,
        timeframe: parameters?.timeframe || 300,
        timestamp: Date.now(),
        reasoning: `Monte Carlo simulation with ${numSimulations} runs predicts ${direction} with ${confidence} confidence.`
      };
    } catch (error) {
      console.error('Error getting Monte Carlo prediction:', error);
      throw error;
    }
  }

  // Get prediction from Chaos Theory model
  private getChaosPrediction(symbol: string, ticks: TickData[], parameters?: any): PredictionResult {
    try {
      // This is a simplified implementation of chaos theory analysis
      // In a real implementation, you would use more sophisticated techniques
      
      // Calculate Lyapunov exponent (simplified)
      const returns = [];
      for (let i = 1; i < ticks.length; i++) {
        const returnRate = Math.log(ticks[i].quote / ticks[i-1].quote);
        returns.push(returnRate);
      }
      
      // Calculate the average divergence rate
      let lyapunovExponent = 0;
      const windowSize = Math.min(10, returns.length / 2);
      
      for (let i = 0; i < returns.length - windowSize; i++) {
        let divergence = 0;
        for (let j = 0; j < windowSize; j++) {
          divergence += Math.abs(returns[i + j] - returns[i + windowSize + j]);
        }
        divergence /= windowSize;
        lyapunovExponent += Math.log(divergence);
      }
      
      lyapunovExponent /= (returns.length - windowSize);
      
      // Determine if the system is chaotic
      const isChaotic = lyapunovExponent > 0;
      
      // If chaotic, use a different prediction method
      let direction: 'up' | 'down' | 'sideways';
      let confidence: number;
      
      if (isChaotic) {
        // For chaotic systems, use a short-term momentum approach
        const shortTermReturns = returns.slice(-5);
        const avgReturn = shortTermReturns.reduce((sum, r) => sum + r, 0) / shortTermReturns.length;
        
        if (avgReturn > 0.001) {
          direction = 'up';
          confidence = Math.min(0.7, avgReturn * 100);
        } else if (avgReturn < -0.001) {
          direction = 'down';
          confidence = Math.min(0.7, Math.abs(avgReturn) * 100);
        } else {
          direction = 'sideways';
          confidence = 0.5;
        }
      } else {
        // For non-chaotic systems, use a trend-following approach
        const longTermReturns = returns.slice(-20);
        const avgReturn = longTermReturns.reduce((sum, r) => sum + r, 0) / longTermReturns.length;
        
        if (avgReturn > 0) {
          direction = 'up';
          confidence = Math.min(0.8, avgReturn * 50);
        } else if (avgReturn < 0) {
          direction = 'down';
          confidence = Math.min(0.8, Math.abs(avgReturn) * 50);
        } else {
          direction = 'sideways';
          confidence = 0.5;
        }
      }
      
      // Predict last digit (for digit-based contracts)
      const lastDigits = ticks.map(t => Math.floor(t.quote) % 10);
      const digitCounts = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (const digit of lastDigits) {
        digitCounts[digit]++;
      }
      
      let maxCount = 0;
      let predictedDigit = 0;
      for (let i = 0; i < 10; i++) {
        if (digitCounts[i] > maxCount) {
          maxCount = digitCounts[i];
          predictedDigit = i;
        }
      }
      
      return {
        symbol: symbol,
        direction: direction,
        confidence: confidence,
        lastDigit: predictedDigit,
        timeframe: parameters?.timeframe || 300,
        timestamp: Date.now(),
        reasoning: `Chaos Theory model (Lyapunov exponent: ${lyapunovExponent.toFixed(4)}) predicts ${direction} with ${confidence} confidence.`
      };
    } catch (error) {
      console.error('Error getting Chaos prediction:', error);
      throw error;
    }
  }

  // Fuse predictions from multiple models
  private fusePredictions(predictions: PredictionResult[]): PredictionResult {
    if (predictions.length === 0) {
      throw new Error('No predictions to fuse');
    }
    
    if (predictions.length === 1) {
      return predictions[0];
    }
    
    // Calculate weighted average for direction
    let upWeight = 0;
    let downWeight = 0;
    let sidewaysWeight = 0;
    let totalWeight = 0;
    
    for (const prediction of predictions) {
      const modelConfig = this.enabledModels.get('gemini'); // This is a simplification
      const weight = modelConfig?.weight || 1;
      
      if (prediction.direction === 'up') {
        upWeight += prediction.confidence * weight;
      } else if (prediction.direction === 'down') {
        downWeight += prediction.confidence * weight;
      } else {
        sidewaysWeight += prediction.confidence * weight;
      }
      
      totalWeight += weight;
    }
    
    // Normalize weights
    upWeight /= totalWeight;
    downWeight /= totalWeight;
    sidewaysWeight /= totalWeight;
    
    // Determine final direction
    let finalDirection: 'up' | 'down' | 'sideways';
    let finalConfidence: number;
    
    if (upWeight > downWeight && upWeight > sidewaysWeight) {
      finalDirection = 'up';
      finalConfidence = upWeight;
    } else if (downWeight > upWeight && downWeight > sidewaysWeight) {
      finalDirection = 'down';
      finalConfidence = downWeight;
    } else {
      finalDirection = 'sideways';
      finalConfidence = sidewaysWeight;
    }
    
    // For other properties, use the prediction from the model with the highest confidence
    const highestConfidencePrediction = predictions.reduce((prev, current) => 
      prev.confidence > current.confidence ? prev : current
    );
    
    return {
      symbol: predictions[0].symbol,
      direction: finalDirection,
      confidence: finalConfidence,
      value: highestConfidencePrediction.value,
      lastDigit: highestConfidencePrediction.lastDigit,
      willTouch: highestConfidencePrediction.willTouch,
      timeframe: highestConfidencePrediction.timeframe,
      timestamp: Date.now(),
      reasoning: `Fusion of ${predictions.length} models: ${upWeight.toFixed(2)} up, ${downWeight.toFixed(2)} down, ${sidewaysWeight.toFixed(2)} sideways.`
    };
  }
