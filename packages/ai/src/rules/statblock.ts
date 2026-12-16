// packages/ai/src/rules/statblock.ts
import { crText } from './attribution.js';

type O = Record<string, any>;
const ABILITIES = ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'] as const;
const signed = (n: number) => (n < 0 ? `−${-n}` : `+${n}`);
const title = (s: string) => s.replace(/(^|[-_ ])(\w)/g, (_, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
const SECTIONS: [string, string][] = [['ACTION', 'Actions'], ['BONUS_ACTION', 'Bonus Actions'], ['REACTION', 'Reactions'], ['LEGENDARY_ACTION', 'Legendary Actions']];

function speed(s: O | undefined): string {
  if (!s) return '';
  const parts = [`${s.walk ?? 0} ft.`];
  for (const k of ['burrow', 'climb', 'fly', 'swim']) if (s[k]) parts.push(`${k} ${s[k]} ft.${k === 'fly' && s.hover ? ' (hover)' : ''}`);
  return parts.join(', ');
}
function usage(a: O): string {
  const u = a.usage_limits;
  if (!u) return '';
  if (u.type === 'RECHARGE_ON_ROLL') return ` (Recharge ${u.param}${u.param < 6 ? '–6' : ''})`;
  if (u.type === 'PER_DAY') return ` (${u.param}/Day)`;
  return '';
}

export function statblockText(c: O): string {
  const lines = [
    c.name,
    `${c.size?.name ?? ''} ${c.type?.name ?? ''}${c.alignment ? ', ' + c.alignment : ''}`.trim(),
    `AC ${c.armor_class}${c.armor_detail ? ` (${c.armor_detail})` : ''} · HP ${c.hit_points}${c.hit_dice ? ` (${c.hit_dice})` : ''} · Speed ${speed(c.speed_all)}`,
    ABILITIES.map((a) => `${a.slice(0, 3).toUpperCase()} ${c.ability_scores?.[a] ?? '?'} (${signed(c.modifiers?.[a] ?? 0)})`).join('  '),
  ];
  const skills = Object.entries(c.skill_bonuses ?? {}).map(([k, v]) => `${title(k)} ${signed(v as number)}`);
  if (skills.length) lines.push('Skills ' + skills.join(', '));
  const r = c.resistances_and_immunities ?? {};
  for (const [label, key] of [['Vulnerabilities', 'damage_vulnerabilities_display'], ['Resistances', 'damage_resistances_display'], ['Immunities', 'damage_immunities_display'], ['Condition immunities', 'condition_immunities_display']])
    if (r[key!]) lines.push(`${label} ${r[key!]}`);
  const senses = ['blindsight', 'darkvision', 'tremorsense', 'truesight'].flatMap((s) => (c[`${s}_range`] ? [`${s} ${c[`${s}_range`]} ft.`] : []));
  lines.push(`Senses ${[...senses, `passive Perception ${c.passive_perception}`].join(', ')}`);
  if (c.languages?.as_string) lines.push(`Languages ${c.languages.as_string}`);
  lines.push(`CR ${crText(c.challenge_rating)} (${c.experience_points} XP)`);
  for (const t of c.traits ?? []) lines.push(`${t.name}. ${t.desc}`);
  for (const [type, heading] of SECTIONS) {
    const list = (c.actions ?? []).filter((a: O) => (a.action_type ?? 'ACTION') === type);
    if (!list.length) continue;
    lines.push('', heading);
    for (const a of list) lines.push(`${a.name}${usage(a)}${a.legendary_action_cost > 1 ? ` (Costs ${a.legendary_action_cost} Actions)` : ''}. ${a.desc}`);
  }
  return lines.join('\n');
}

/** Plain text of any entry kind, for get_rule and the search index. */
export function entryText(kind: string, o: O): string {
  switch (kind) {
    case 'creature':
      return statblockText(o);
    case 'condition':
      return (o.descriptions ?? []).map((d: O) => d.desc).join('\n\n');
    case 'spell':
      return [
        `Level ${o.level} ${o.school?.name ?? ''} · ${o.casting_time} · ${o.range_text ?? ''} · ${o.duration}${o.concentration ? ' (concentration)' : ''}${o.ritual ? ' · ritual' : ''}`,
        o.desc,
        o.higher_level ? `At higher levels. ${o.higher_level}` : '',
      ].filter(Boolean).join('\n\n');
    case 'magicitem':
      return [`${o.category?.name ?? ''}, ${o.rarity?.name ?? ''}${o.requires_attunement ? ' (requires attunement)' : ''}`, o.desc].join('\n\n');
    default:
      return String(o.desc ?? '');
  }
}
