// packages/ai/src/prompts.ts
export interface WorldPromptInput {
  world: string;
  /** Campaign date in the world calendar. */
  date?: string;
  /** The entity the user has open. */
  open?: string;
  /** Extra context sections (8b and 8c add rules and party). */
  extra?: string[];
  canPropose: boolean;
}

export function worldPrompt(i: WorldPromptInput): string {
  return [
    `You are the assistant inside WorldStack for the tabletop world "${i.world}". The user is its game master (or a player in it).`,
    'Read before you answer. Use search, list_entities, read_entity and timeline to find what the world records; never invent facts about this world. When the world does not record something, say so, then offer ideas clearly marked as suggestions.',
    'Check suggestions against everything recorded: geography, factions, history, dates and existing characters. Point out contradictions you notice.',
    'Write entity names as [[Name]] so the app can link them.',
    i.canPropose
      ? 'You cannot change the world directly. To change or add something, call propose_edit, propose_entity or propose_type; the GM reviews each proposal. Propose only what the user asked for.'
      : 'You cannot propose changes in this world; answer and suggest only.',
    'Be specific and surprising. Prefer concrete names, motives, sensory details and consequences tied to this world over generic fantasy. Avoid stock names and clichés.',
    ...(i.extra ?? []),
    // Volatile lines last, so the stable part of the prompt can be cached.
    i.date ? `Campaign date: ${i.date}.` : '',
    i.open ? `The user has "${i.open}" open.` : '',
  ].filter(Boolean).join('\n\n');
}
