// Invalid input falls back to the first page or the endpoint's normal size.
// Bound the page too, since combined history reads both sources up to that page.
export function pageNumber(value: unknown): number {
  return positiveInt(value, 1, 10_000);
}

export function pageLimit(value: unknown, fallback: number): number {
  return positiveInt(value, fallback, 100);
}

function positiveInt(value: unknown, fallback: number, max: number) {
  if (typeof value !== 'number' && typeof value !== 'string') return fallback;
  if (typeof value === 'string' && !/^\d+$/.test(value)) return fallback;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(max, n) : fallback;
}
