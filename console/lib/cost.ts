// Cost ESTIMATES. labagent returns no prices, so the console multiplies hours by a rate per platform.
// Override with COST_RATES_JSON, e.g. {"modal":0.45,"ec2":0.12}. Rates are US dollars per learner-hour (ec2: per instance-hour).
const DEFAULT_RATES: Record<string, number> = { local: 0, databricks: 0, ec2: 0.1, modal: 0.45 };

export function rateFor(platform: string, env: Record<string, string | undefined> = process.env): number {
  let rates = DEFAULT_RATES;
  if (env.COST_RATES_JSON) {
    try { rates = { ...DEFAULT_RATES, ...JSON.parse(env.COST_RATES_JSON) }; } catch { /* keep defaults */ }
  }
  return rates[platform] ?? 0;
}

export function estimateCents(platform: string, hours: number, units = 1, env?: Record<string, string | undefined>): number {
  return Math.round(rateFor(platform, env) * hours * Math.max(units, 1) * 100);
}
