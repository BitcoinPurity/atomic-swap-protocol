export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 64) throw Error('canonical JSON depth exceeded');
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') {
    if (/[\uD800-\uDFFF]/u.test(value)) throw Error('invalid Unicode in canonical JSON');
    return JSON.stringify(value);
  }
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, v => canonicalJson(v, depth + 1)).join(',') + ']';
  if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Object.getOwnPropertySymbols(value).length === 0) {
    const object = value as Record<string, unknown>;
    return '{' + Object.keys(object).sort().map(key => canonicalJson(key, depth + 1) + ':' + canonicalJson(object[key], depth + 1)).join(',') + '}';
  }
  throw Error('non-JSON canonical value');
}
