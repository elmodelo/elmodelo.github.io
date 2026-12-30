export interface OneOffExpense {
  name: string;
  year: number;
  amount: number;
  enabled: boolean;
}

export interface Scenario {
  id: string;
  name: string;
  created_at: string;
  params: Record<string, unknown>;
}

export interface ScenarioChoices {
  accounts: { id: string; name: string; currency: string }[];
  categories: { id: string; name: string }[];
}
