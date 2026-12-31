export function mean(data: number[]): number {
  if (data.length === 0) return 0;
  return data.reduce((sum, val) => sum + val, 0) / data.length;
}

export function standardDeviation(data: number[]): number {
  if (data.length === 0) return 0;
  const m = mean(data);
  const variance = data.reduce((sum, val) => sum + Math.pow(val - m, 2), 0) / data.length;
  return Math.sqrt(variance);
}

// Net Present Value
export function calculateNPV(rate: number, initialInvestment: number, cashFlows: number[]): number {
  let npv = -initialInvestment;
  for (let i = 0; i < cashFlows.length; i++) {
    npv += cashFlows[i] / Math.pow(1 + rate, i + 1);
  }
  return npv;
}

// Internal Rate of Return (Approximate via Newton-Raphson)
export function calculateIRR(initialInvestment: number, cashFlows: number[], maxIterations = 50): number {
  let rate = 0.1; // Initial guess 10%
  for (let iter = 0; iter < maxIterations; iter++) {
    let npv = -initialInvestment;
    let derivative = 0;
    
    for (let i = 0; i < cashFlows.length; i++) {
      const t = i + 1;
      const factor = Math.pow(1 + rate, t);
      npv += cashFlows[i] / factor;
      derivative -= (t * cashFlows[i]) / (factor * (1 + rate));
    }
    
    if (Math.abs(npv) < 0.00001) {
      return rate;
    }
    
    if (Math.abs(derivative) < 1e-10) {
      return Number.NaN;
    }

    let newRate = rate - npv / derivative;
    newRate = Math.max(newRate, -0.9999);
    
    if (Math.abs(newRate - rate) < 0.00001) {
      return newRate;
    }
    rate = newRate;
  }
  return Number.NaN; // Return NaN if not converged fully
}
