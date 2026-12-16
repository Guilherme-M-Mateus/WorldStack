// packages/ai/src/settings.ts
import type { ProviderKind } from './types.js';

export interface AiSettings {
  creative: string;
  precise: string;
  maxTokens: number;
}
export const defaultSettings = (kind: ProviderKind): AiSettings =>
  kind === 'anthropic'
    ? { creative: 'claude-opus-5-5', precise: 'claude-opus-5-5', maxTokens: 64000 }
    : { creative: '', precise: '', maxTokens: 4096 };

const key = (kind: ProviderKind) => 'ai.settings.' + kind;
export function loadSettings(kind: ProviderKind): AiSettings {
  try {
    return { ...defaultSettings(kind), ...JSON.parse(localStorage.getItem(key(kind)) ?? '{}') };
  } catch {
    return defaultSettings(kind);
  }
}
export function storeSettings(kind: ProviderKind, s: AiSettings): void {
  localStorage.setItem(key(kind), JSON.stringify(s));
}
