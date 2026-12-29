// What investment_get returns.
export type Mode = "per_deposit" | "daily" | "monthly";
export type Params = Record<string, number>;
export interface Point {
  date: string;
  value: number;
  deposited: number;
}
/** `effective_from` is null when it runs from the first deposit. */
export interface Formula {
  effective_from: string | null;
  mode: Mode;
  formula: string;
  params: Params;
}
export interface Statement {
  id: number;
  date: string;
  value: number;
  drift?: number;
}

export interface Deposit {
  date: string;
  amount: number;
  deposit_id: number | null;
  transaction_id: number | null;
  payee: string | null;
  account: string | null;
  note: string | null;
}

export interface Holding {
  id: number;
  symbol: string;
  name: string;
  cash: boolean;
  quantity: number;
  price: number;
  currency: string;
  value: number;
  gain: number | null;
  gain_percent: number | null;
  price_from: string | null;
}

export interface Trade {
  id: number;
  date: string;
  kind: string;
  symbol: string | null;
  name: string;
  quantity: number;
  price: number;
  currency: string;
  amount: number;
}

export interface Investment {
  value: number;
  deposited: number;
  growth: number;
  today: string;
  formulas: Formula[];
  points: Point[];
  statements: Statement[];
  deposits: Deposit[];
  /** Only for accounts filled in from a brokerage's files. */
  holdings: { date: string; quoted: string | null; incomplete: boolean; rows: Holding[] } | null;
  trades: Trade[];
}
