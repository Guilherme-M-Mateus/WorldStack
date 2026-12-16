// packages/ai/src/args.ts
type Kind = 'string' | 'number' | 'object' | 'array' | 'boolean';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads one tool argument; throws a message the model can act on. */
export function arg<T = unknown>(input: unknown, key: string, kind: Kind, optional = false): T {
  const v = isObj(input) ? input[key] : undefined;
  if (v === undefined || v === null) {
    if (optional) return undefined as T;
    throw new Error(`${key} must be a ${kind}`);
  }
  const ok = kind === 'array' ? Array.isArray(v) : kind === 'object' ? isObj(v) : kind === 'number' ? Number.isFinite(v) : typeof v === kind;
  if (!ok || (kind === 'string' && !(v as string).trim())) throw new Error(`${key} must be a ${kind}`);
  return v as T;
}

export const schema = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: 'object', properties, required, additionalProperties: false });
export const str = (description: string) => ({ type: 'string', description });
export const num = (description: string) => ({ type: 'number', description });
