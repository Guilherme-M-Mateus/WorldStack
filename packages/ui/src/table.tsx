// packages/ui/src/table.tsx
import { useEffect, useState } from 'react';
import * as C from '@worldstack/core';
import {
  cellsForSize, drawSeeds, loadParty, mulberry32, partyLevels, placeTokens, saveParty, tablePrompt, tableTools, worldFacts,
  type Card, type Extension, type PartyMember,
} from '@worldstack/ai';
import { rulesDb, rulesOn } from './rules.js';
import { editable, openMenu } from './menu.js';
import { imagePort } from './vision.js';
import type { Context } from './workspace.js';

export function useTable(ctx: Context, onCard: (card: Card) => void): Extension {
  const [ext, setExt] = useState<Extension>({ tools: [], prompt: [] });
  const [version, bump] = useState(0);
  useEffect(() => {
    const on = () => bump((v) => v + 1);
    window.addEventListener('worldstack-party', on);
    window.addEventListener('worldstack-rules', on);
    return () => {
      window.removeEventListener('worldstack-party', on);
      window.removeEventListener('worldstack-rules', on);
    };
  }, []);
  useEffect(() => {
    ctx.run(async () => {
      const rules = rulesOn() ? await rulesDb(ctx) : undefined;
      const levels = await partyLevels(ctx.world,ctx.view.index);
      setExt({
        tools: tableTools({ world: ctx.world, ...(rules && { rules }), images: imagePort(ctx.world, ctx.fetchImage), ...(ctx.fetchImage && { assets: ctx.fetchImage }), onBattleMap: () => window.dispatchEvent(new Event('worldstack-battlemaps')), levels: () => partyLevels(ctx.world,ctx.view.index), onCard: (c) => onCard(c) }),
        prompt: [tablePrompt(levels)],
      });
    });
  }, [ctx.world, version]);
  return ext;
}

export function seedsFor(ctx: Context) {
  const ids = new Set(ctx.entries.map((e) => e.id));
  return drawSeeds(mulberry32(crypto.getRandomValues(new Uint32Array(1))[0]!), worldFacts(ctx.view.index, (e) => ids.has(e.id)));
}

export function CardView({ ctx, card, reroll, placed }: {
  ctx: Context;
  card: Card;
  reroll: (nudge: string) => void;
  placed: (map: C.BattleMap) => void;
}) {
  const [nudge, setNudge] = useState('');
  const types = C.listTypes(ctx.view.index);
  const [type, setType] = useState(types.find((t) => t.name === 'Character')?.id ?? types[0]?.id ?? '');
  const keepNpc = (c: Extract<Card, { kind: 'npc' }>) => ctx.run(async () => {
    if (!ctx.can()) return;
    const doc = await ctx.world.createTableEntity(type, c.name);
    const body = [`*${c.role}*`, `**Look.** ${c.look}`, `**Voice.** ${c.voice}`, `**Wants.** ${c.want}`,
      ...(c.links.length ? [`Linked to ${c.links.map((n) => `[[${n}]]`).join(', ')}.`] : [])].join('\n\n');
    // The NPC's secret and stalling tactic belong to the GM section, so a later reveal of the page never sends them
    const secret = [`**Secret.** ${c.secret}`, `**To stall the party.** ${c.stall}`].join('\n\n');
    const gm = await ctx.world.named('entity/' + C.entityMeta(doc).id + '/gm');
    const problems = C.applyEntityFile(C.mirrorContext(ctx.view.index), doc, undefined, { front: {}, body, secret }, { gm });
    ctx.visit(C.entityMeta(doc).id);
    if (problems.length) throw new Error(problems.join('; '));
  });
  const place = (c: Extract<Card, { kind: 'encounter' }>) => ctx.run(async () => {
    const map = (await ctx.world.listBattleMaps()).find((m) => m.id === c.battlemap);
    if (!map) throw new Error('That battle map no longer exists.');
    const bytes = await ctx.world.readAsset(map.image);
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const sizes = await sizesOf(ctx, c.monsters.map((m) => m.id));
      const tokens = placeTokens(map.grid, image.naturalWidth, image.naturalHeight,
        c.monsters.map((m) => ({ label: m.name, count: m.count, cells: cellsForSize(sizes.get(m.id)), statblock: m.id })), C.newId);
      if (map.tokens.length + tokens.length > C.MAX_TOKENS) throw new Error(`That battle map has room for ${C.MAX_TOKENS - map.tokens.length} more tokens; this encounter needs ${tokens.length}.`);
      const copy: C.BattleMap = { ...map, id: C.newId(), name: c.title.slice(0, 200), tags: [...new Set([...map.tags, 'encounter'])].slice(0, 20), tokens: [...map.tokens, ...tokens] };
      await ctx.world.saveBattleMap(copy);
      placed(copy);
    } finally {
      URL.revokeObjectURL(url);
    }
  });
  const text = () =>
    card.kind === 'npc'
      ? [card.name, card.role, `Look: ${card.look}`, `Voice: ${card.voice}`, `Wants: ${card.want}`, `Secret: ${card.secret}`, `To stall the party: ${card.stall}`].join('\n')
      : [card.title, card.hook, ...card.monsters.map((m) => `${m.count}x ${m.name} (${m.role}): ${m.tactics}`), ...(card.terrain.length ? ['Terrain: ' + card.terrain.join('; ')] : []), `Twist: ${card.twist}`].join('\n');
  return (
    <article
      className={'card ' + card.kind}
      onContextMenu={(e) => {
        if (editable(e.target)) return;
        openMenu(e, [
          card.kind === 'npc' && ctx.can() && !!type && { label: 'Keep as ' + (types.find((t) => t.id === type)?.name ?? 'entity'), icon: 'save', onSelect: () => keepNpc(card) },
          card.kind === 'encounter' && !!card.battlemap && { label: 'Place on battle map', icon: 'map', onSelect: () => place(card) },
          { label: 'Reroll', icon: 'sparkles', onSelect: () => reroll(nudge) },
          { label: 'Copy card text', icon: 'copy', onSelect: () => void navigator.clipboard.writeText(text()) },
        ], card.kind === 'npc' ? card.name : card.title);
      }}
    >
      {card.kind === 'npc' ? (
        <>
          <h3>{card.name}</h3>
          <p><i>{card.role}</i></p>
          <dl>
            <dt>Look</dt><dd>{card.look}</dd>
            <dt>Voice</dt><dd>{card.voice}</dd>
            <dt>Wants</dt><dd>{card.want}</dd>
            <dt>Secret</dt><dd>{card.secret}</dd>
            <dt>To stall the party</dt><dd>{card.stall}</dd>
          </dl>
        </>
      ) : (
        <>
          <h3>{card.title}</h3>
          <p>{card.hook}</p>
          <ul>{card.monsters.map((m) => <li key={m.id}><b>{m.count}× {m.name}</b> ({m.role}): {m.tactics}</li>)}</ul>
          {card.terrain.length > 0 && <p><b>Terrain.</b> {card.terrain.join('; ')}</p>}
          <p><b>Twist.</b> {card.twist}</p>
          {card.rating && (
            <p className={'rating ' + card.rating.difficulty.replace(' ', '-')}>
              {card.rating.difficulty} · {card.rating.total} XP (moderate {card.rating.budget.moderate}, high {card.rating.budget.high})
              {card.rating.notes.map((n) => <small key={n}><br />{n}</small>)}
            </p>
          )}
        </>
      )}
      <div className="row">
        {card.kind === 'npc' ? (
          <>
            <select aria-label="Keep as" value={type} onChange={(e) => setType(e.target.value)}>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <button className="primary" disabled={!ctx.can() || !type} onClick={() => keepNpc(card)}>Keep</button>
          </>
        ) : (
          <button className="primary" disabled={!card.battlemap} title={card.battlemap ? '' : 'No battle map fits; add one with matching tags'} onClick={() => place(card)}>
            Place on battle map
          </button>
        )}
        <input aria-label="Nudge" placeholder="Nudge: more sinister, fewer goblins…" value={nudge} onChange={(e) => setNudge(e.target.value)} />
        <button onClick={() => reroll(nudge)}>Reroll</button>
      </div>
    </article>
  );
}

async function sizesOf(ctx: Context, ids: string[]): Promise<Map<string, string | null>> {
  const db = await rulesDb(ctx);
  const out = new Map<string, string | null>();
  for (const id of ids) {
    const [row] = db ? await db.all<{ size: string | null }>('SELECT size FROM entries WHERE id = ?', [id]) : [];
    out.set(id, row?.size ?? null);
  }
  return out;
}

export function PartySettings({ ctx }: { ctx: Context }) {
  const [members, setMembers] = useState<PartyMember[]>([]);
  useEffect(() => ctx.run(async () => setMembers(await loadParty(ctx.world,ctx.view.index))), [ctx.world]);
  const save = (next: PartyMember[]) => {
    setMembers(next);
    ctx.run(async () => {
      await saveParty(ctx.world, next);
      window.dispatchEvent(new Event('worldstack-party'));
    });
  };
  const characters = ctx.entries.filter((e) => C.getType(ctx.view.index, e.typeId)?.name === 'Character');
  return (
    <fieldset>
      <legend>Party</legend>
      <p>Pick the player characters. A number field named Level on the character overrides the level here.</p>
      {characters.map((e) => {
        const m = members.find((x) => x.entityId === e.id);
        return (
          <div
            key={e.id}
            className="row"
            onContextMenu={(ev) => {
              if (editable(ev.target)) return;
              openMenu(ev, [{
                label: m ? 'Remove from party' : 'Add to party',
                icon: m ? 'close' : 'plus',
                onSelect: () => save(m ? members.filter((x) => x.entityId !== e.id) : [...members, { entityId: e.id, level: 1 }]),
              }], e.name);
            }}
          >
            <label>
              <input type="checkbox" checked={!!m} onChange={(ev) => save(ev.target.checked ? [...members, { entityId: e.id, level: 1 }] : members.filter((x) => x.entityId !== e.id))} />
              {e.name}
            </label>
            {m && (
              <input type="number" min={1} max={20} aria-label={'Level of ' + e.name} value={m.level}
                onChange={(ev) => Number.isInteger(ev.target.valueAsNumber) && ev.target.valueAsNumber >= 1 && ev.target.valueAsNumber <= 20 && save(members.map((x) => (x === m ? { ...m, level: ev.target.valueAsNumber } : x)))} />
            )}
          </div>
        );
      })}
    </fieldset>
  );
}
