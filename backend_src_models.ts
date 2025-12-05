// FILE: backend/src/models.ts
import mongoose, { Schema, Document } from 'mongoose';
import bcrypt from 'bcryptjs';

// User model
export interface IUser extends Document {
  email: string;
  password: string;
  derivToken?: string;
  derivAccountId?: string;
  isVirtual: boolean;
  settings: {
    dailyTarget: number;
    stopLoss: number;
    maxContracts: number;
    maxRiskPerTrade: number;
    notifications: {
      email: boolean;
      telegram: boolean;
      inApp: boolean;
    };
    telegramChatId?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

export const UserSchema = new Schema<IUser>({
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  derivToken: { type: String },
  derivAccountId: { type: String },
  isVirtual: { type: Boolean, default: true },
  settings: {
    dailyTarget: { type: Number, default: 100 },
    stopLoss: { type: Number, default: 50 },
    maxContracts: { type: Number, default: 5 },
    maxRiskPerTrade: { type: Number, default: 10 },
    notifications: {
      email: { type: Boolean, default: true },
      telegram: { type: Boolean, default: false },
      inApp: { type: Boolean, default: true }
    },
    telegramChatId: { type: String }
  }
}, { timestamps: true });

// Hash password before saving
UserSchema.pre('save', async function(next) {
  if (!this.isModified('password')) return next();
  
  try {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Compare password method
UserSchema.methods.comparePassword = async function(candidatePassword: string): Promise<boolean> {
  return bcrypt.compare(candidatePassword, this.password);
};

export const User = mongoose.model<IUser>('User', UserSchema);

// Strategy model
export interface IStrategy extends Document {
  id: string;
  userId: mongoose.Types.ObjectId;
  name: string;
  description: string;
  symbol: string;
  contractType: string;
  amount: number;
  duration: number;
  durationUnit: string;
  basis: string;
  currency: string;
  barrier?: string;
  prediction?: string;
  conditions: {
    indicator: string;
    operator: string;
    value: number;
    weight: number;
  }[];
  active: boolean;
  simulationMode: boolean;
  autoStart: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export const StrategySchema = new Schema<IStrategy>({
  id: { type: String, required: true, unique: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true },
  description: { type: String },
  symbol: { type: String, required: true },
  contractType: { type: String, required: true },
  amount: { type: Number, required: true },
  duration: { type: Number, required: true },
  durationUnit: { type: String, required: true },
  basis: { type: String, required: true },
  currency: { type: String, required: true },
  barrier: { type: String },
  prediction: { type: String },
  conditions: [{
    indicator: { type: String, required: true },
    operator: { type: String, required: true },
    value: { type: Number, required: true },
    weight: { type: Number, default: 1 }
  }],
  active: { type: Boolean, default: false },
  simulationMode: { type: Boolean, default: true },
  autoStart: { type: Boolean, default: false }
}, { timestamps: true });

export const Strategy = mongoose.model<IStrategy>('Strategy', StrategySchema);

// Trade model
export interface ITrade extends Document {
  contractId: number;
  userId: mongoose.Types.ObjectId;
  strategyId?: string;
  contractType: string;
  symbol: string;
  amount: number;
  duration: number;
  durationUnit: string;
  basis: string;
  currency: string;
  barrier?: string;
  prediction?: string;
  entryTick: number;
  entryTickTime: number;
  exitTick?: number;
  exitTickTime?: number;
  buyPrice: number;
  sellPrice?: number;
  profit?: number;
  status: string;
  simulationMode: boolean;
  dateCreated: Date;
  dateClosed?: Date;
}

export const TradeSchema = new Schema<ITrade>({
  contractId: { type: Number, required: true, unique: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  strategyId: { type: String },
  contractType: { type: String, required: true },
  symbol: { type: String, required: true },
  amount: { type: Number, required: true },
  duration: { type: Number, required: true },
  durationUnit: { type: String, required: true },
  basis: { type: String, required: true },
  currency: { type: String, required: true },
  barrier: { type: String },
  prediction: { type: String },
  entryTick: { type: Number, required: true },
  entryTickTime: { type: Number, required: true },
  exitTick: { type: Number },
  exitTickTime: { type: Number },
  buyPrice: { type: Number, required: true },
  sellPrice: { type: Number },
  profit: { type: Number },
  status: { type: String, required: true },
  simulationMode: { type: Boolean, required: true },
  dateCreated: { type: Date, required: true },
  dateClosed: { type: Date }
}, { timestamps: true });

export const Trade = mongoose.model<ITrade>('Trade', TradeSchema);

// Tick model
export interface ITick extends Document {
  symbol: string;
  epoch: number;
  quote: number;
  createdAt: Date;
}

export const TickSchema = new Schema<ITick>({
  symbol: { type: String, required: true, index: true },
  epoch: { type: Number, required: true, index: true },
  quote: { type: Number, required: true }
}, { timestamps: true });

// Create a compound index for efficient time-series queries
TickSchema.index({ symbol: 1, epoch: 1 });

export const Tick = mongoose.model<ITick>('Tick', TickSchema);

// Prediction model
export interface IPrediction extends Document {
  symbol: string;
  direction: string;
  confidence: number;
  value?: number;
  lastDigit?: number;
  willTouch?: boolean;
  timeframe: number;
  timestamp: Date;
  reasoning?: string;
  actualResult?: {
    direction: string;
    value?: number;
    lastDigit?: number;
    touched?: boolean;
  };
  accuracy?: number;
}

export const PredictionSchema = new Schema<IPrediction>({
  symbol: { type: String, required: true, index: true },
  direction: { type: String, required: true },
  confidence: { type: Number, required: true },
  value: { type: Number },
  lastDigit: { type: Number },
  willTouch: { type: Boolean },
  timeframe: { type: Number, required: true },
  timestamp: { type: Date, required: true, index: true },
  reasoning: { type: String },
  actualResult: {
    direction: { type: String },
    value: { type: Number },
    lastDigit: { type: Number },
    touched: { type: Boolean }
  },
  accuracy: { type: Number }
}, { timestamps: true });

// Create a compound index for efficient time-series queries
PredictionSchema.index({ symbol: 1, timestamp: 1 });

export const Prediction = mongoose.model<IPrediction>('Prediction', PredictionSchema);

// AI Model model
export interface IAIModel extends Document {
  id: string;
  type: string;
  name: string;
  description: string;
  enabled: boolean;
  weight: number;
  parameters: any;
  accuracy: number;
  totalPredictions: number;
  correctPredictions: number;
  createdAt: Date;
  updatedAt: Date;
}

export const AIModelSchema = new Schema<IAIModel>({
  id: { type: String, required: true, unique: true },
  type: { type: String, required: true },
  name: { type: String, required: true },
  description: { type: String },
  enabled: { type: Boolean, default: true },
  weight: { type: Number, default: 1.0 },
  parameters: { type: Schema.Types.Mixed },
  accuracy: { type: Number, default: 0 },
  totalPredictions: { type: Number, default: 0 },
  correctPredictions: { type: Number, default: 0 }
}, { timestamps: true });

export const AIModel = mongoose.model<IAIModel>('AIModel', AIModelSchema);

// OAuth Session model
export interface IOAuthSession extends Document {
  userId: mongoose.Types.ObjectId;
  derivToken: string;
  derivAccountId: string;
  expiresAt: Date;
  createdAt: Date;
}

export const OAuthSessionSchema = new Schema<IOAuthSession>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  derivToken: { type: String, required: true },
  derivAccountId: { type: String, required: true },
  expiresAt: { type: Date, required: true }
}, { timestamps: true });

export const OAuthSession = mongoose.model<IOAuthSession>('OAuthSession', OAuthSessionSchema);

// Alert model
export interface IAlert extends Document {
  userId: mongoose.Types.ObjectId;
  type: string;
  message: string;
  data: any;
  read: boolean;
  createdAt: Date;
}

export const AlertSchema = new Schema<IAlert>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  type: { type: String, required: true },
  message: { type: String, required: true },
  data: { type: Schema.Types.Mixed },
  read: { type: Boolean, default: false }
}, { timestamps: true });

export const Alert = mongoose.model<IAlert>('Alert', AlertSchema);

// Export all models
export {
  User,
  Strategy,
  Trade,
  Tick,
  Prediction,
  AIModel,
  OAuthSession,
  Alert
};