import prices from '../data/prices.json';

export const money = (sku: string) => (prices as Record<string, number>)[sku];
