import { test, expect, type Page } from '@playwright/test';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

async function browserFolder(page: Page) {
  const root = await mkdtemp(join(tmpdir(), 'worldstack-'));
  let failing = false;
  let dir = join(root, 'world');
  const dbs = new Map<string, Awaited<ReturnType<typeof nodePlatform.openDb>>>();
  type Request = { key: string } & (
    | { op: 'writeFile'; args: [number[]] }
    | { op: 'all' | 'run'; args: [string, Array<string | number | null | number[]>] }
    | { op: 'copyFile' | 'rename' | 'exec'; args: [string] }
    | {
        op: Exclude<keyof typeof nodePlatform.fs, 'copyFile' | 'rename' | 'writeFile'> | 'open' | 'close';
        args: [];
      }
  );
  const errors: string[] = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  await page.exposeFunction('testChoose', () => dir);
  await page.exposeFunction('testStorage', async ({ op, key, args }: Request) => {
    const validate = (path: string) => {
      if (!resolve(path).startsWith(root + sep)) throw Error('Outside test directory');
    };
    validate(key);
    if (op === 'copyFile' || op === 'rename') validate(args[0]);
    if (failing && op === 'run' && args[0].includes('INSERT INTO updates')) throw Error('Disk full');
    if (op === 'open') {
      dbs.set(key, await nodePlatform.openDb(key));
      return;
    }
    const db = dbs.get(key)!;
    if (op === 'close') {
      dbs.delete(key);
      return db.close();
    }
    if (op === 'exec') return db.exec(args[0]);
    if (op === 'all' || op === 'run') {
      const result = await db[op](
        args[0],
        args[1].map((x) => (Array.isArray(x) ? new Uint8Array(x) : x)),
      );
      return JSON.parse(JSON.stringify(result ?? null, (_, v) => (v instanceof Uint8Array ? [...v] : v)));
    }
    if (op === 'writeFile') return nodePlatform.fs.writeFile(key, new Uint8Array(args[0]));
    if (op === 'copyFile' || op === 'rename') return nodePlatform.fs[op](key, args[0]);
    const result = await nodePlatform.fs[op](key);
    return result instanceof Uint8Array ? [...result] : result;
  });
  return {
    root, dbs, errors,
    get dir() { return dir; },
    set dir(v: string) { dir = v; },
    set failing(v: boolean) { failing = v; },
  };
}

test('create, link, date, snapshot and reopen', async ({ page }) => {
  // One long walk through the app; the assistant steps alone take several seconds on a CI runner.
  test.setTimeout(120_000);
  const folder = await browserFolder(page);
  const { root, dbs, errors } = folder;

  // A reply can be a function of the request body, to use ids from earlier tool results as a model would.
  // Every request body is recorded; a reply starting with THROW: makes the request fail with that message.
  let replies: (string | ((body: string) => string))[] = [];
  const bodies: string[] = [];
  await page.exposeFunction('testAiNext', (body: string) => {
    bodies.push(body);
    const next = replies.shift() ?? 'data: [DONE]\n\n';
    return typeof next === 'function' ? next(body) : next;
  });
  await page.exposeFunction('testRulesFetch', async (path: string) => {
    if (path.startsWith('documents/'))
      return JSON.stringify({ next: null, results: [{ key: 'srd-2024', name: 'System Reference Document 5.2', display_name: '5e 2024 Rules', gamesystem: { key: '5e-2024' }, publisher: { name: 'Wizards of the Coast' }, licenses: [{ name: 'CC-BY 4.0' }], permalink: 'https://x' }] });
    if (path.startsWith('conditions/'))
      return JSON.stringify({ next: null, results: [{ key: 'srd-2024_grappled', name: 'Grappled', document: { key: 'srd-2024' }, descriptions: [{ desc: "A Grappled creature's Speed is 0." }] }] });
    return JSON.stringify({ next: null, results: [] });
  });
  await page.addInitScript((rulesPath) => {
    (window as any).testRules = { path: rulesPath, fetch: (p: string) => (window as any).testRulesFetch(p) };
    (window as any).testAi = {
      status: async () => ({ kind: 'openai', base: 'http://localhost:1/v1', hasKey: false }),
      configure: async () => {},
      async stream(body: string, onChunk: (b: Uint8Array) => void) {
        const reply: string = await (window as any).testAiNext(body);
        if (reply.startsWith('THROW:')) throw new Error(reply.slice(6));
        onChunk(new TextEncoder().encode(reply));
      },
    };
  }, join(root, 'rules.sqlite'));
  try {
    await page.goto('/');
    const click = (s: string) => page.getByText(s, { exact: true }).first().click({ timeout: 3000 });
    const fill = (s: string, v: string) => page.getByPlaceholder(s).fill(v, { timeout: 3000 });
    await click('Create a world');
    await fill('World name', 'The Marches');
    await page.getByLabel('Include starter types').uncheck();
    await click('Choose folder and create');
    await expect(page.getByText('Add map')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('empty.png'), animations: 'disabled' });
    await click('Account');
    await expect(page.getByRole('dialog')).toContainText('Working locally');
    await page.getByTitle('Close settings').click();
    await click('Types');
    await fill('Type name', 'City');
    await click('Add type');
    await fill('Field name', 'Ally');
    await page.getByLabel('Field kind').selectOption('link');
    await click('Add field');
    await fill('Field name', 'Motto');
    await click('Add field');
    await fill('Field name', 'Portrait');
    await page.getByLabel('Field kind').selectOption('image');
    await click('Add field');
    await page.getByTitle('Close settings').click();
    for (const name of ['North', 'South']) {
      await click('New entity');
      await fill('Entity name', name);
      await click('Create entity');
      await expect(page.getByLabel('Entity title')).toHaveValue(name);
    }
    await page.getByTitle('Sort entities by name').click();
    await expect(page.locator('nav details button > span')).toHaveText(['North', 'South']);
    await page.getByLabel('Ally', { exact: true }).selectOption({ label: 'North' });
    await page.getByLabel('Portrait', { exact: true }).setInputFiles('src-tauri/icons/icon.png');
    await expect(page.locator('aside img')).toBeVisible();
    await page.locator('[data-body="public"] .tiptap').fill('A port on the great river.');
    await page.getByLabel('Mention entity',{exact:true}).selectOption({ label: 'North' });
    await expect(page.locator('.mention')).toHaveText('North');
    await page.getByLabel('Motto', { exact: true }).fill('Before');
    await page.getByLabel('Motto', { exact: true }).press('Enter');
    await page.getByLabel('Viewing date').press('ArrowRight');
    await page.getByLabel('Mark Change on Timeline for Motto').click();
    await page.getByLabel('Motto', { exact: true }).fill('After');
    await page.getByLabel('Motto', { exact: true }).press('Enter');
    await page.getByLabel('Return to campaign').click();
    await expect(page.getByLabel('Motto', { exact: true })).toHaveValue('Before');
    await click('Settings');
    await click('Data');
    await click('Take snapshot');
    await page.getByTitle('Close world').click();
    await click('Open world folder');
    await click('South');
    await expect(page.locator('.links')).toContainText('North');
    await expect(page.locator('[data-body="public"] .tiptap')).toContainText('great river');
    await page.getByLabel('Viewing date').press('ArrowRight');
    await expect(page.getByLabel('Motto', { exact: true })).toHaveValue('After');
    await expect(page.locator('.mention')).toHaveText('North');
    await expect(page.locator('aside img')).toBeVisible();
    await page.getByLabel('Search').fill('great river');
    await expect(page.locator('nav details')).toContainText('South');
    await expect(page.locator('nav details')).not.toContainText('North');
    await page.getByLabel('Search').clear();
    await page.screenshot({ path: test.info().outputPath('light.png'), animations: 'disabled' });
    folder.failing = true;
    await page.locator('[data-body="public"] .tiptap').fill('Still here after a failed save');
    await expect(page.getByText(/Save failed/)).toBeVisible();
    folder.failing = false;
    await click('Retry save');
    await expect(page.getByText(/Save failed/)).toHaveCount(0);
    await page.getByTitle('Close world').click();
    await click('Open world folder');
    await click('South');
    await expect(page.locator('[data-body="public"] .tiptap')).toContainText('Still here after a failed save');
    await page.locator('[data-body="GM only"] .tiptap').fill('Hidden harbour');
    await page.getByLabel('View as',{exact:true}).selectOption('viewer');
    await expect(page.locator('nav')).not.toContainText('South');
    await expect(page.getByTitle('Settings')).toHaveCount(0);
    await page.getByLabel('View as',{exact:true}).selectOption('gm');
    await click('South');
    await expect(page.locator('[data-body="GM only"] .tiptap')).toContainText('Hidden harbour');
    await click('Reveal to everyone');
    // Publishing remounts the page. Select text only after the new editor is ready.
    await expect(page.getByRole('button', { name: 'Make secret again' })).toBeVisible();
    const privateText = page.locator('[data-body="GM only"] .tiptap');
    await privateText.focus();
    await privateText.press('End');
    await privateText.press('Control+Shift+ArrowLeft');
    await click('Reveal selection to everyone');
    await expect(page.locator('[data-body="public"] .tiptap')).toContainText('harbour');
    await expect(privateText).toContainText('Hidden');
    await page.getByLabel('View as',{exact:true}).selectOption('viewer');
    await click('South');
    await expect(page.getByLabel('Entity title')).toHaveAttribute('readonly','');
    await expect(page.locator('[data-body="GM only"]')).toHaveCount(0);
    await expect(page.locator('[data-body="public"] .tiptap')).not.toContainText('Hidden');
    await page.getByLabel('View as',{exact:true}).selectOption('gm');
    await click('South');
    page.once('dialog',dialog=>dialog.accept());
    await click('Make secret again');
    await expect(page.getByText('Reveal to everyone',{exact:true})).toBeVisible();
    await page.getByRole('button', { name: 'Move to trash' }).first().click();
    await expect(page.locator('nav')).not.toContainText('South');
    await click('Settings');
    await click('Data');
    await click('Restore');
    await expect(page.getByLabel('Entity title')).toHaveValue('South');
    await click('Sessions');
    await click('New session');
    await expect(page.getByLabel('Entity title')).toHaveValue('Session 1');
    await expect(page.locator('[data-body="Recap"]')).toBeVisible();
    await click('Run');
    await page.keyboard.press('Control+Shift+N');
    await page.getByLabel('NPC name').fill('Odo Quick');
    await click('Add NPC');
    await expect(page.locator('[data-body="Scratch"] .mention')).toHaveText('Odo Quick');
    await click('End session');
    await click('Finish session');
    await expect(page.getByText('Session finished.')).toBeVisible();
    await page.getByRole('button', { name: /^(Skip|Done)$/ }).click();
    await click('Journal');
    await expect(page.locator('[data-body="Journal"] .tiptap')).toContainText('Session 1');
    await click('Settings');
    await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: 'Dark' }).check();
    await page.getByTitle('Close settings').click();
    await page.screenshot({ path: test.info().outputPath('dark.png') });
    await click('New entity');
    await page.getByLabel('Type', { exact: true }).selectOption({ label: 'Map' });
    await fill('Entity name', 'Marches atlas');
    await click('Create entity');
    await page.getByLabel('Map image').setInputFiles('src-tauri/icons/icon.png');
    await expect(page.locator('.map-view .leaflet-image-layer')).toBeVisible();
    await page.getByLabel('Place public pin').selectOption({ label: 'North' });
    await page.locator('.map-view').click();
    await page.getByTitle('Close world').click();
    await click('Open world folder');
    await page.locator('nav').getByText('Marches atlas').click();
    await expect(page.locator('.drawer')).toHaveCount(0);
    await expect(page.locator('.map-view .leaflet-image-layer')).toBeVisible();
    const marker = page.getByLabel('Open North');
    const before = (await marker.boundingBox())!;
    await page.mouse.move(before.x + 20, before.y + 20);
    await page.mouse.down();
    await page.mouse.move(before.x + 90, before.y + 65, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await marker.boundingBox())?.x).toBeGreaterThan(before.x + 55);
    await expect(page.locator('.drawer')).toHaveCount(0);
    await page.getByTitle('Close world').click();
    await click('Open world folder');
    await expect.poll(async () => (await marker.boundingBox())?.x).toBeGreaterThan(before.x + 55);
    await page.getByLabel('Place public pin').selectOption({ label: 'South' });
    await page.locator('.map-view').click();
    await expect(page.locator('.atlas-pin img')).toBeVisible();
    const portrait = page.locator('.atlas-pin img');
    const original = await portrait.elementHandle();
    const portraitUrl = await portrait.getAttribute('src');
    const slider = page.getByLabel('Viewing date');
    for (const key of ['ArrowRight', 'PageUp', 'ArrowLeft', 'Home', 'End']) {
      await slider.press(key);
      expect(await original!.evaluate((img) => img.isConnected)).toBe(true);
      await expect(portrait).toHaveAttribute('src', portraitUrl!);
    }
    await page.getByLabel('Return to campaign').click();
    const start = (await portrait.boundingBox())!;
    const clip = { x: Math.floor(start.x) - 177, y: Math.floor(start.y) - 12, width: 110, height: 58 };
    const clean = await page.screenshot({ clip });
    await page.mouse.move(start.x + 15, start.y + 15);
    await page.mouse.down();
    await page.mouse.move(start.x - 235, start.y + 15, { steps: 24 });
    await page.mouse.up();
    await expect.poll(async () => (await portrait.boundingBox())!.x).toBeLessThan(start.x - 220);
    expect(await original!.evaluate((img) => img.isConnected)).toBe(true);
    expect(await page.screenshot({ clip })).toEqual(clean);
    await page.screenshot({ path: test.info().outputPath('pins.png') });
    // "Moves from this date": the pin jumps only from the viewing date on.
    const home = (await portrait.boundingBox())!;
    await slider.press('ArrowRight');
    await page.getByLabel('Moves from this date').check();
    await page.mouse.move(home.x + 15, home.y + 15);
    await page.mouse.down();
    await page.mouse.move(home.x + 135, home.y + 15, { steps: 12 });
    await page.mouse.up();
    await expect.poll(async () => (await portrait.boundingBox())!.x).toBeGreaterThan(home.x + 100);
    await slider.press('ArrowLeft');
    await expect.poll(async () => (await portrait.boundingBox())!.x).toBeLessThan(home.x + 5);
    await slider.press('ArrowRight');
    await expect.poll(async () => (await portrait.boundingBox())!.x).toBeGreaterThan(home.x + 100);
    await page.getByLabel('Moves from this date').uncheck();
    await page.getByLabel('Open South').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Remove pin' }).click();
    await page.getByLabel('Return to campaign').click();
    await page.getByLabel('Open South').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Remove pin' }).click();
    await expect(page.getByLabel('Open South')).toHaveCount(0);
    await page.getByTitle('New map').click();
    await fill('Map name', 'Harbour');
    await click('Create map');
    await expect(page.getByLabel('Map image')).toBeVisible();
    await page.locator('nav').getByText('Marches atlas').click();
    await expect.poll(async () => (await marker.boundingBox())?.x).toBeGreaterThan(before.x + 55);
    await page.getByLabel('Open North').click();
    await expect(page.getByLabel('Entity title').last()).toHaveValue('North');
    await expect(page.locator('.map-view .leaflet-image-layer')).toBeVisible();
    await page.getByTitle('Fullscreen entity').click();
    await page.getByTitle('Restore panel').click();
    await page.getByTitle('Close panel').click();
    await page.locator('.pins summary').click();
    await page.getByLabel('Remove pin for North').click();
    await expect(page.getByLabel('Open North')).toHaveCount(0);
    await page.locator('nav').getByText('Harbour').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to trash' }).click();
    await expect(page.locator('nav')).not.toContainText('Harbour');
    await click('Advance Campaign 1 Day');
    await expect(page.getByLabel('Viewing date')).toHaveValue('1');
    await page.getByLabel('Viewing date').press('ArrowRight');
    await click('Set Campaign Date');
    await expect(page.getByLabel('Return to campaign')).toBeDisabled();
    await page.getByTitle('Open calendar').click();
    await click('Edit calendar rules');
    await page.getByLabel('Month 1', { exact: true }).fill('Dawn');
    await page.screenshot({ path: test.info().outputPath('calendar.png') });
    await click('Save calendar');
    await expect(page.getByTitle('Open calendar')).toContainText('Dawn');
    await page.getByTitle('Close settings').click();
    await page.getByTitle('Hide navigator').click();
    await expect(page.getByLabel('Search')).toBeHidden();
    await page.getByTitle('Fullscreen map').click();
    await expect(page.locator('nav')).toBeHidden();
    await page.getByTitle('Exit fullscreen').click();
    await page.setViewportSize({ width: 700, height: 750 });
    await page.getByTitle('Navigator').click();
    await click('North');
    await expect(page.locator('.Compact .tabs')).toContainText('North');
    await page.getByTitle('Close world').click();
    await click('Recover a snapshot');
    await click('Choose source folder');
    await expect(page.getByText(/Restore .* to new folder/).first()).toBeVisible();
    folder.dir = join(root, 'restored');
    await page
      .getByText(/Restore .* to new folder/)
      .first()
      .click();
    await page.getByTitle('Navigator').click();
    await expect(page.locator('nav')).toContainText('South');
    await page.getByTitle('Close world').click();
    await expect(page.getByText('Local worlds')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    folder.dir = join(root, 'starter');
    await click('Create a world');
    await fill('World name', 'Starter');
    await page.getByLabel('Include starter types').check();
    await click('Choose folder and create');
    await click('Types');
    await fill('New Status choice', 'Petrified');
    await page.getByPlaceholder('New Status choice').locator('..').getByText('Add choice').click();
    await page.getByTitle('Close settings').click();
    for (const [type, name] of [
      ['Character', 'Aria'],
      ['Faction', 'Guild'],
      ['Item', 'Crown'],
      ['Location', 'Port'],
    ] as const) {
      await click('New entity');
      await page.getByLabel('Type', { exact: true }).selectOption({ label: type });
      await fill('Entity name', name);
      await click('Create entity');
      await expect(page.getByLabel('Entity title')).toHaveValue(name);
      if (type === 'Character') {
        await click('Choose Class');
        await page.getByLabel('Bard', { exact: true }).check();
        await page.getByLabel('Wizard', { exact: true }).check();
        await expect(page.getByText('Bard, Wizard', { exact: true })).toBeVisible();
        await page.getByLabel('Portrait', { exact: true }).setInputFiles('src-tauri/icons/icon.png');
        await expect(page.locator('aside img')).toHaveCount(1);
        await page.getByLabel('Gallery', { exact: true }).setInputFiles('src-tauri/icons/icon.png');
        await expect(page.locator('aside img')).toHaveCount(2);
        await page.getByLabel('Remove Gallery image 1').click();
        await expect(page.locator('aside img')).toHaveCount(1);
        await page.getByLabel('Status', { exact: true }).selectOption('Petrified');
        await expect(page.getByLabel('Status', { exact: true })).toHaveValue('Petrified');
        await slider.press('ArrowRight');
        await page.getByLabel('Mark Change on Timeline for Portrait').click();
        await page.getByLabel('Portrait', { exact: true }).setInputFiles({
          name: 'later.gif',
          mimeType: 'image/gif',
          buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
        });
        await expect(page.locator('aside img')).toHaveJSProperty('naturalWidth', 1);
        await page.getByLabel('Return to campaign').click();
      }
    }
    const options = (label: string) => page.getByLabel(label, { exact: true }).locator('option');
    await expect(options('Ruler')).toHaveText(['No link', 'Aria', 'Guild']);
    await page.locator('nav').getByText('Aria', { exact: true }).click();
    await expect(options('Faction')).toHaveText(['Add faction…', 'Guild']);
    await expect(options('Home')).toHaveText(['No link', 'Port']);
    await click('Types');
    await page
      .locator('.link-types')
      .filter({ has: page.getByLabel('Faction allows Location') })
      .locator('summary')
      .click();
    await page.getByLabel('Faction allows Location').check();
    await page.getByTitle('Close settings').click();
    await expect(options('Faction')).toHaveText(['Add faction…', 'Guild', 'Port']);
    await click('Types');
    page.once('dialog', (dialog) => dialog.accept());
    await click('Update Character defaults');
    await page.getByTitle('Close settings').click();
    await expect(options('Faction')).toHaveText(['Add faction…', 'Guild']);
    await page.getByTitle('New map').click();
    await fill('Map name', 'Starter map');
    await click('Create map');
    await page.getByLabel('Map image').setInputFiles('src-tauri/icons/icon.png');
    await expect(page.locator('.leaflet-image-layer')).toBeVisible();
    await page.getByLabel('Place public pin').selectOption({ label: 'Aria' });
    await page.locator('.map-view').click();
    await expect
      .poll(() => portrait.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(1);
    await slider.press('ArrowRight');
    await expect(portrait).toHaveJSProperty('naturalWidth', 1);
    await slider.press('ArrowLeft');
    await expect
      .poll(() => portrait.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(1);
    await page.getByTitle('New battle map').click();
    await fill('Battle map name', 'Dockside');
    await page.getByLabel('Battle map image').setInputFiles('src-tauri/icons/icon.png');
    await click('Create battle map');
    await expect(page.locator('.battle image')).toBeAttached();
    await page.getByLabel('Grid', { exact: true }).selectOption('hex');
    await expect(page.locator('.battle path.grid')).toHaveAttribute('d', /Z/);
    const tokens = page.locator('.battle g.token');
    const box = (await page.locator('.battle .map-view').boundingBox())!;
    for (const [label, dx] of [['Goblin', -0.15], ['Orc', 0.15]] as const) {
      await fill('Token label', label);
      await click('Place token');
      await page.mouse.click(box.x + box.width * (0.5 + dx), box.y + box.height * 0.4);
    }
    await expect(tokens).toHaveCount(2);
    // Clicking the background while not placing adds nothing; dragging a token moves it without panning the map.
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.6);
    const pane = page.locator('.battle .leaflet-map-pane');
    const panned = await pane.getAttribute('style');
    const was = await tokens.first().getAttribute('transform');
    const grab = (await tokens.first().boundingBox())!;
    await page.mouse.move(grab.x + grab.width / 2, grab.y + grab.height / 2);
    await page.mouse.down();
    await page.mouse.move(grab.x + grab.width / 2, grab.y + grab.height * 2, { steps: 5 });
    await page.mouse.up();
    await expect(tokens.first()).not.toHaveAttribute('transform', was!);
    expect(await pane.getAttribute('style')).toBe(panned);
    await expect(tokens).toHaveCount(2);
    const moved = await tokens.evaluateAll((all) => all.map((g) => g.getAttribute('transform')));
    await page.getByTitle('Close world').click();
    await click('Open world folder');
    await page.locator('nav').getByText('Dockside', { exact: true }).click();
    await expect(tokens).toHaveCount(2);
    expect(await tokens.evaluateAll((all) => all.map((g) => g.getAttribute('transform')))).toEqual(moved);
    // Square grid, grid settings and tags are saved with the map.
    await page.getByLabel('Grid', { exact: true }).selectOption('square');
    await page.getByLabel('Cell size (px)').fill('40');
    await expect(page.locator('.battle path.grid')).toHaveAttribute('d', /M40 0V/);
    await page.getByLabel('Feet per cell').fill('10');
    await page.getByLabel('Tags').fill('docks, night, docks');
    await page.getByLabel('Tags').blur();
    await expect(page.getByLabel('Tags')).toHaveValue('docks, night');
    // A token linked to an entity opens it when clicked; removing a token takes it off the map.
    await fill('Token label', 'Aria');
    await page.getByLabel('Token links to').selectOption({ label: 'Aria' });
    await click('Place token');
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.25);
    await expect(tokens).toHaveCount(3);
    await tokens.filter({ hasText: 'Aria' }).click();
    await expect(page.getByLabel('Entity title')).toHaveValue('Aria');
    await page.getByTitle('Close panel').click();
    await page.getByLabel('Remove token Orc').click();
    await expect(tokens).toHaveCount(2);
    await page.getByTitle('Close world').click();
    await click('Open world folder');
    await page.locator('nav').getByText('Dockside', { exact: true }).click();
    await expect(tokens).toHaveCount(2);
    await expect(page.getByLabel('Grid', { exact: true })).toHaveValue('square');
    await expect(page.getByLabel('Cell size (px)')).toHaveValue('40');
    await expect(page.getByLabel('Feet per cell')).toHaveValue('10');
    await expect(page.getByLabel('Tags')).toHaveValue('docks, night');
    await expect(page.locator('.pins')).not.toContainText('Orc');
    // A world saved by a newer WorldStack opens read-only: battle maps show but cannot be changed.
    await page.getByTitle('Close world').click();
    await expect(page.getByText('Create a world', { exact: true })).toBeVisible();
    const file = join(folder.dir, '.worldstack', 'world.sqlite');
    await nodePlatform.fs.copyFile(file, file + '.bak');
    const newer = await WorldStore.open(folder.dir, nodePlatform, { snapshotOnOpen: false });
    const meta = newer.index.getMap('meta');
    meta.set('schemaVersion', (meta.get('schemaVersion') as number) + 1);
    await newer.close();
    await click('Open world folder');
    await expect(page.locator('nav footer')).toContainText('Read only');
    await expect(page.getByTitle('New battle map')).toHaveCount(0);
    await page.locator('nav').getByText('Dockside', { exact: true }).click();
    await expect(tokens).toHaveCount(2);
    await expect(page.getByLabel('Grid', { exact: true })).toBeDisabled();
    await expect(page.getByLabel('Tags')).toBeDisabled();
    for (const name of ['Place token', 'Delete battle map', 'Remove'])
      await expect(page.getByText(name, { exact: true })).toHaveCount(0);
    await page.getByTitle('Close world').click();
    await nodePlatform.fs.rename(file + '.bak', file);
    await click('Open world folder');
    await page.locator('nav').getByText('Dockside', { exact: true }).click();
    page.once('dialog', (dialog) => dialog.accept());
    await click('Delete battle map');
    await expect(page.locator('nav')).not.toContainText('Dockside');
    const sse = (...chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
    // Rules reference: download SRD 5.2 (on by default), then a cited answer opens its source.
    await page.getByTitle('Settings').click();
    await click('Assistant');
    await click('Get the book list');
    await click('Download');
    await expect(page.getByLabel('Use System Reference Document 5.2')).toBeChecked();
    await page.getByTitle('Close settings').click();
    replies = [
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'r1', function: { name: 'search_rules', arguments: '{"query":"grappled"}' } }] }, finish_reason: 'tool_calls' }] }),
      sse({ choices: [{ delta: { content: 'Speed 0 [SRD 5.2 · Grappled](rule:srd-2024_grappled).' }, finish_reason: 'stop' }] }),
    ];
    await page.keyboard.press('Control+Space');
    await page.getByLabel('Ask the assistant').fill('Grappled?');
    await page.getByLabel('Ask the assistant').press('Enter');
    await page.locator('.assistant .cite').click();
    await expect(page.locator('.assistant .source')).toContainText('Speed is 0');
    await page.getByTitle('Close source').click();
    await page.getByTitle('New conversation').click();
    // The assistant calls a world tool, then links the entity it names.
    replies = [
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_entities', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }),
      sse({ choices: [{ delta: { content: 'You have [[Aria]].' }, finish_reason: 'stop' }] }),
    ];
    await page.keyboard.press('Control+Space');
    await page.getByLabel('Ask the assistant').fill('Who is here?');
    await page.getByLabel('Ask the assistant').press('Enter');
    await expect(page.locator('.assistant .tool')).toContainText('Listed entities');
    await expect(page.locator('.assistant .log')).toContainText('You have Aria.');
    await page.locator('.assistant .link', { hasText: 'Aria' }).click();
    await expect(page.getByLabel('Entity title')).toHaveValue('Aria');
    // Create mode: the model shows an NPC card through a tool; Keep saves it as an entity.
    replies = [
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'n1', function: { name: 'show_npc', arguments: JSON.stringify({ name: 'Odo Brask', role: 'harbour clerk', look: 'ink to the elbows', voice: 'counts under his breath', want: 'a transfer inland', secret: 'forges manifests', stall: 'demands paperwork' }) } }] }, finish_reason: 'tool_calls' }] }),
      sse({ choices: [{ delta: { content: 'He can hold them for a while.' }, finish_reason: 'stop' }] }),
    ];
    await page.getByLabel('Ask the assistant').fill('I need someone to stall them');
    await click('Create');
    await expect(page.locator('.assistant .card h3')).toHaveText('Odo Brask');
    await click('Keep');
    await expect(page.getByLabel('Entity title')).toHaveValue('Odo Brask');
    // Answers render as Markdown: tables with entity links, raw HTML as text, copyable web links.
    replies = [
      sse({ choices: [{ delta: { content: '| Who | Where |\n|---|---|\n| **[[Aria]]** | Keep |\n\n<script>window.hacked = 1</script>\n\nSee https://example.com' }, finish_reason: 'stop' }] }),
    ];
    await page.getByLabel('Ask the assistant').fill('Table please');
    await page.getByLabel('Ask the assistant').press('Enter');
    const answer = page.locator('.log div.answer .md').last();
    await expect(answer.locator('td').first()).toHaveText('Aria');
    await expect(answer).toContainText('<script>window.hacked = 1</script>');
    expect(await page.evaluate(() => (window as any).hacked)).toBeUndefined();
    await expect(answer.getByTitle('Copy link')).toBeVisible();
    await answer.locator('td .link', { hasText: 'Aria' }).click();
    await expect(page.getByLabel('Entity title')).toHaveValue('Aria');
    // Change sets: one answer proposes several changes; the GM ticks which to apply and the rest stay pending.
    const call = (index: number, name: string, args: object) => ({ index, id: 'p' + index, function: { name, arguments: JSON.stringify(args) } });
    // The newest tool result in a request body, parsed.
    const toolResult = (body: string) => JSON.parse((JSON.parse(body) as { messages: { content: string }[] }).messages.at(-1)!.content);
    let odo = '';
    replies = [
      sse({ choices: [{ delta: { tool_calls: [call(0, 'list_entities', { type: 'Character' })] }, finish_reason: 'tool_calls' }] }),
      (body) => {
        odo = (toolResult(body) as { id: string; name: string }[]).find((e) => e.name === 'Odo Brask')!.id;
        return sse({ choices: [{ delta: { tool_calls: [call(0, 'propose_entity', { type: 'Character', markdown: '---\nname: Saltmere Warden\n---\nKeeps the lighthouse.' })] }, finish_reason: 'tool_calls' }] });
      },
      () => sse({ choices: [{ delta: { tool_calls: [
        call(0, 'propose_rename', { items: [{ entity: 'ref:e1', name: 'Saltmere Keeper' }] }),
        call(1, 'propose_trash', { items: [{ entity: odo }], note: 'Odo is no longer needed' }),
      ] }, finish_reason: 'tool_calls' }] }),
      sse({ choices: [{ delta: { content: 'Proposed.' }, finish_reason: 'stop' }] }),
    ];
    await page.getByLabel('Ask the assistant').fill('Tidy up the harbour');
    await page.getByLabel('Ask the assistant').press('Enter');
    await expect(page.locator('.assistant .log')).toContainText('Proposed.');
    // Proposals pop up above the composer with one Accept / Deny decision for the whole set.
    const changes = page.locator('.assistant .proposal');
    await expect(changes.locator('h3')).toHaveText('1 new entity, 1 rename, 1 move to trash');
    await changes.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(page.locator('.assistant .log')).toContainText('Accepted: 1 new entity, 1 rename, 1 move to trash');
    await expect(page.locator('nav').getByText('Saltmere Keeper', { exact: true })).toBeVisible();
    await expect(page.locator('nav').getByText('Odo Brask', { exact: true })).toHaveCount(0);
    await expect(changes).toHaveCount(0);
    // Pins: a new entity and its pin in one change set; the GM nudges the pin before accepting.
    let starter = '';
    replies = [
      sse({ choices: [{ delta: { tool_calls: [call(0, 'list_maps', {})] }, finish_reason: 'tool_calls' }] }),
      (body) => {
        starter = (toolResult(body) as { id: string; name: string }[]).find((m) => m.name === 'Starter map')!.id;
        return sse({ choices: [{ delta: { tool_calls: [call(0, 'propose_entity', { type: 'Character', markdown: '---\nname: Pier Warden\n---\n' })] }, finish_reason: 'tool_calls' }] });
      },
      () => sse({ choices: [{ delta: { tool_calls: [call(0, 'propose_pins', { map: starter, add: [{ entity: 'ref:e1', x: 0.2, y: 0.2 }] })] }, finish_reason: 'tool_calls' }] }),
      sse({ choices: [{ delta: { content: 'Pinned.' }, finish_reason: 'stop' }] }),
    ];
    await page.getByLabel('Ask the assistant').fill('Put a warden on the pier');
    await page.getByLabel('Ask the assistant').press('Enter');
    await expect(page.locator('.assistant .log')).toContainText('Pinned.');
    await expect(changes.locator('h3')).toHaveText('1 new entity, 1 pin');
    await changes.getByText('Details').click();
    await expect(changes.locator('.pin-preview img')).toBeVisible();
    await expect(changes.locator('.pin-preview .pin.keep')).toHaveCount(1);
    const newPin = changes.getByLabel(/^Pier Warden: new pin/);
    await newPin.press('Shift+ArrowRight');
    await expect(newPin).toHaveAttribute('style', /left: 25%/);
    await newPin.press('Shift+ArrowRight');
    await expect(newPin).toHaveAttribute('style', /left: 30%/);
    await changes.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(page.locator('.assistant .log')).toContainText('Accepted: 1 new entity, 1 pin');
    await expect(changes).toHaveCount(0);
    // Vision: view_map sends the drawn map to the model and shows what it saw.
    replies = [
      sse({ choices: [{ delta: { tool_calls: [call(0, 'view_map', { map: starter })] }, finish_reason: 'tool_calls' }] }),
      sse({ choices: [{ delta: { content: 'I see the map.' }, finish_reason: 'stop' }] }),
    ];
    await page.getByLabel('Ask the assistant').fill('Look at the starter map');
    await page.getByLabel('Ask the assistant').press('Enter');
    await expect(page.locator('.assistant .log')).toContainText('I see the map.');
    await expect(page.locator('.assistant .tool', { hasText: 'Viewed' }).locator('img')).toBeVisible();
    expect(bodies.at(-1)).toContain('"image_url":{"url":"data:image/jpeg;base64,');
    await page.locator('.assistant .tool', { hasText: 'Viewed' }).getByTitle('Show the image').click();
    await expect(page.getByRole('dialog', { name: 'Image' }).locator('img')).toBeVisible();
    await page.getByTitle('Close image').click();
    // A pasted image goes out with the message; a provider that rejects images gets a text note instead.
    await page.getByLabel('Attach images').setInputFiles('src-tauri/icons/icon.png');
    await expect(page.locator('.assistant .attachments img')).toHaveCount(1);
    await page.getByLabel('Attach images').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
    await expect(page.locator('.assistant .attachments [role=alert]')).toContainText('not a PNG, JPEG, WebP or GIF');
    replies = ['THROW:Provider error 400: image input is not supported by this model', sse({ choices: [{ delta: { content: 'Text only.' }, finish_reason: 'stop' }] })];
    const sentBefore = bodies.length;
    await page.getByLabel('Ask the assistant').fill('What is this?');
    await page.getByLabel('Ask the assistant').press('Enter');
    await expect(page.locator('.assistant .log')).toContainText('Text only.');
    expect(bodies[sentBefore]).toContain('data:image/');
    expect(bodies[sentBefore + 1]).toContain('[image omitted: this model cannot read images]');
    expect(bodies[sentBefore + 1]).not.toContain('data:image/');
    await expect(page.locator('.assistant .note', { hasText: "This model can't read images" })).toBeVisible();
    // The model is now text-only: no view tools are offered.
    replies = [sse({ choices: [{ delta: { content: 'Ok.' }, finish_reason: 'stop' }] })];
    await page.getByLabel('Ask the assistant').fill('Again');
    await page.getByLabel('Ask the assistant').press('Enter');
    await expect(page.locator('.assistant .log')).toContainText('Ok.');
    const offered = (JSON.parse(bodies.at(-1)!) as { tools: { function: { name: string } }[] }).tools.map((t) => t.function.name);
    expect(offered).toContain('read_map');
    expect(offered).not.toContain('view_map');
    // An answer that needs more model turns than the limit pauses; Continue resumes it where it stopped.
    const step = sse({ choices: [{ delta: { tool_calls: [call(0, 'list_maps', {})] }, finish_reason: 'tool_calls' }] });
    replies = [...Array<string>(31).fill(step), sse({ choices: [{ delta: { content: 'All done.' }, finish_reason: 'stop' }] })];
    await page.getByLabel('Ask the assistant').fill('Survey every map');
    await page.getByLabel('Ask the assistant').press('Enter');
    await expect(page.locator('.assistant .note').last()).toContainText('Paused after 30 steps');
    const resumeAt = bodies.length;
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.locator('.assistant .log')).toContainText('All done.');
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
    // The resumed request carries no new user message: it picks up after the last tool result.
    expect((JSON.parse(bodies[resumeAt]!) as { messages: { role: string }[] }).messages.at(-1)!.role).toBe('tool');
    await page.getByTitle('Close world').click();
    await expect(page.getByText('Create a world', { exact: true })).toBeVisible();
    // The accepted pin is saved where the GM dropped it.
    const saved = await WorldStore.open(folder.dir, nodePlatform, { snapshotOnOpen: false });
    const pins = await saved.withEntity(starter, (doc) => doc.getMap('map').toJSON() as Record<string, { coordinates?: number[] }>);
    expect(Object.values(pins).map((p) => p.coordinates)).toContainEqual([0.3, 0.2]);
    await saved.close();
    expect(errors).toEqual([]);
  } finally {
    for (const db of dbs.values()) await db.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test('GM reveals to one player, previews and ends a session', async ({ page }) => {
  test.setTimeout(120_000);
  const { startServer, PASSWORD } = await import('../../server/test/sync-harness.js');
  const server = await startServer();
  const folder = await browserFolder(page);
  const { root, dbs, errors } = folder;
  const origin = new URL(server.syncUrl.replace('ws:', 'http:')).origin;
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click();
  const named = (s: string) => page.getByLabel(s, { exact: true });
  try {
    // The page is served from another origin, so answer CORS for the temporary server only.
    await page.route(origin + '/**', async (route) => {
      const headers = {
        'access-control-allow-origin': 'http://127.0.0.1:4173',
        'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
        'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? 'authorization,content-type',
      };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), ...headers } });
    });
    const owner = (await server.api('POST', '/api/auth/register', {
      username: 'keeper', password: PASSWORD, setupToken: 'test-setup',
    })).json;
    await page.goto('/');
    await page.locator('input[name=server]').fill(origin);
    await page.getByPlaceholder('Username').fill('keeper');
    await page.getByPlaceholder('Password', { exact: true }).fill(PASSWORD);
    await click('Sign in or resume');
    await expect(page.getByText(origin, { exact: true })).toBeVisible();
    await page.getByText('Create a world', { exact: true }).click();
    await page.getByPlaceholder('World name').fill('Harbor');
    await named('Include starter types').uncheck();
    await click('Choose folder and create');
    await click('Types');
    await page.getByPlaceholder('Type name').fill('Agent');
    await click('Add type');
    await page.getByPlaceholder('Field name').fill('Motive');
    await page.getByLabel('GM only').check();
    await click('Add field');
    await page.getByTitle('Close settings').click();
    await click('Settings');
    await click('Data');
    await click('Put online');
    if (await page.getByRole('dialog').isVisible()) await page.getByTitle('Close settings').click();
    const worlds = async () => (await server.api('GET', '/api/worlds', undefined, owner.accessToken)).json;
    await expect.poll(async () => (await worlds()).length).toBe(1);
    const id = (await worlds())[0].id;
    const token = (await server.api('POST', '/api/worlds/' + id + '/invites', { role: 'player' }, owner.accessToken)).json.token;
    await server.api('POST', '/api/auth/register', { username: 'mara', password: PASSWORD, invite: token });
    // Members are listed on focus; the new player joined after the world opened.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await click('New entity');
    await named('Type').selectOption({ label: 'Agent' });
    await page.getByPlaceholder('Entity name').fill('Wren');
    await click('Create entity');
    await expect(named('Entity title')).toHaveValue('Wren');
    await expect(page.getByText('🔒 Secret').first()).toBeVisible();
    await named('Motive').fill('Find the crown');
    await named('Motive').blur();
    const reveal = page.getByRole('group', { name: 'Reveal to players' });
    await reveal.getByLabel('mara').check();
    await click('Share entity snapshot');
    await expect(page.getByRole('status')).toHaveText('Shared');
    // A successful share clears the recipient choice.
    await reveal.getByLabel('mara').check();
    await click('Share Motive');
    await expect(page.getByText('Revealed to')).toBeVisible();
    await click('Reveal to everyone');
    await expect(page.getByRole('button', { name: 'Make secret again' })).toBeVisible();
    await page.getByRole('group', { name: 'Played by' }).getByLabel('mara').check();
    await named('View as').selectOption({ label: 'mara' });
    const wren = page.locator('nav').getByRole('button', { name: 'Wren', exact: true });
    await expect(page.locator('nav').getByText('Your characters')).toBeVisible();
    await wren.first().click();
    await expect(page.locator('aside').filter({ hasText: 'Find the crown' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New entity' })).toHaveCount(0);
    await expect(page.locator('nav').getByRole('button', { name: 'Notes', exact: true })).toHaveCount(0);
    await named('View as').selectOption({ label: 'Viewer' });
    await expect(page.locator('nav').getByRole('button', { name: 'Notes', exact: true })).toHaveCount(0);
    await named('View as').selectOption({ label: 'GM' });
    await click('Notes');
    await expect(page.getByLabel('GM can read my notes')).not.toBeChecked();
    await click('Sessions');
    await named('Real date').fill('2026-12-16');
    await click('New session');
    await click('Run');
    await page.locator('[data-body="Scratch"] .tiptap').fill('The bell rang.');
    await click('End session');
    await click('Finish session');
    await page.getByRole('button', { name: /^(Skip|Done)$/ }).click();
    await expect(page.locator('[data-body="Recap"]')).toContainText('The bell rang.');
    await click('Journal');
    await expect(page.getByRole('region', { name: 'Journal' })).toContainText('Session 1 · 2026-12-16');
    await page.getByTitle('New map').click();
    await page.getByPlaceholder('Map name').fill('Islands');
    await click('Create map');
    await named('Map image').setInputFiles('src-tauri/icons/icon.png');
    await expect(page.locator('.atlas .leaflet-image-layer')).toBeVisible();
    await page.getByTitle('Map details').click();
    await click('Reveal to everyone');
    await expect(page.getByRole('button', { name: 'Make secret again' })).toBeVisible();
    await page.getByTitle('Close panel').click();
    await named('Secret pin').check();
    await named('Place secret pin').selectOption({ label: 'Wren' });
    await page.locator('.map-view').click();
    await expect(named('Open Wren')).toBeVisible();
    await page.locator('.atlas-layers summary').first().click();
    await named('Draw').selectOption('Fog');
    const box = (await page.locator('.map-view').boundingBox())!;
    for (const [x, y] of [[0.56, 0.4], [0.64, 0.4], [0.64, 0.6]] as const)
      await page.mouse.click(box.x + x * box.width, box.y + y * box.height);
    await click('Finish fog');
    await named('Reveal to').selectOption({ label: 'mara' });
    page.once('dialog', d => d.accept());
    await click('Lift fog');
    await expect(page.getByText('Fog lifted for mara')).toBeVisible();
    page.once('dialog', d => d.accept());
    await click('Reveal');
    await expect(page.getByText('Feature revealed to mara')).toBeVisible();
    await named('View as').selectOption({ label: 'mara' });
    await expect(named('Open Wren')).toBeVisible();
    await expect(page.locator('.leaflet-fog-pane path')).toHaveCount(0);
    await named('View as').selectOption({ label: 'Viewer' });
    await expect(page.locator('.atlas .leaflet-image-layer')).toBeVisible();
    await expect(named('Open Wren')).toHaveCount(0);
    await expect(page.locator('.leaflet-fog-pane path')).toHaveAttribute('fill-opacity', '1');
    await page.getByTitle('Close world').click();
    await expect(page.getByText('Create a world', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    for (const db of dbs.values()) await db.close().catch(() => {});
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('interactive atlas tiles, measurements, hidden layers and nested maps', async ({ page }) => {
  page.setDefaultTimeout(5000);
  const { root, dbs, errors } = await browserFolder(page);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click();
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const canvas = page.locator('.atlas .map-view');
  const layers = page.locator('.atlas-layers');
  try {
    await page.goto('/');
    await page.getByText('Create a world', { exact: true }).click();
    await page.getByPlaceholder('World name').fill('Atlas test');
    await click('Choose folder and create');
    for (const name of ['Port', 'Coast']) {
      await page.getByTitle('New map').click();
      await page.getByPlaceholder('Map name').fill(name);
      await click('Create map');
      await expect(field('Map image')).toBeVisible();
    }
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 2304;
      c.height = 1536;
      c.getContext('2d')!.fillRect(0, 0, c.width, c.height);
      return c.toDataURL().split(',')[1]!;
    });
    await field('Map image').setInputFiles({ name: 'coast.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await expect(canvas.locator('.leaflet-tile-loaded').first()).toBeVisible();
    await layers.locator('summary').first().click();
    await layers.getByText('Scale and grid', { exact: true }).click();
    await field('Unit').fill('km');
    await field('Pixels per unit').fill('10');
    await field('Grid').selectOption('hex');
    await click('Apply scale and grid');
    await expect(canvas.locator('.atlas-grid path')).toHaveAttribute('d', /Z/);
    await field('Show grid').uncheck();
    await expect(canvas.locator('.atlas-grid')).toHaveCount(0);
    await layers.getByText('Scale and grid', { exact: true }).click();
    const box = (await canvas.boundingBox())!;
    const place = (x: number, y: number) => page.mouse.click(box.x + box.width * x, box.y + box.height * y);
    await field('Draw').selectOption('LineString');
    await field('Speed (km/h)').fill('5');
    await place(0.55, 0.4);
    await place(0.7, 0.4);
    await click('Finish path');
    await expect(layers).toContainText(/km · [\d.]+ h/);
    await field('Draw').selectOption('Polygon');
    await field('Region entity').selectOption({ label: 'Port' });
    await place(0.52, 0.6);
    await place(0.65, 0.6);
    await place(0.65, 0.7);
    await click('Finish region');
    await expect(layers.getByText('Region · Port')).toBeVisible();
    await expect(canvas.locator('.atlas-region')).toHaveCount(1);
    await field('Draw').selectOption('Territory');
    await field('Claimed by').selectOption({ label: 'Port' });
    await place(0.55, 0.55);
    await place(0.64, 0.55);
    await place(0.64, 0.7);
    await click('Finish territory');
    await field('Regions').uncheck();
    await expect(canvas.locator('.atlas-region')).toHaveCount(0);
    await expect(canvas.locator('.atlas-territory')).toHaveCount(1);
    await field('Territories').uncheck();
    await field('Regions').check();
    await expect(canvas.locator('.atlas-region')).toHaveCount(1);
    await expect(canvas.locator('.atlas-territory')).toHaveCount(0);
    await field('Draw').selectOption('Label');
    await field('Label text').fill('Lost cave');
    await field('GM only').check();
    await place(0.6, 0.5);
    await click('Finish label');
    await expect(canvas.getByText('Lost cave')).toBeVisible();
    // Drag and drop: an entity dragged from the navigator onto the map becomes a pin where it lands.
    const pins = await canvas.locator('.atlas-pin').count();
    await page.locator('nav').getByRole('button', { name: /^Port/ }).dragTo(canvas, {
      targetPosition: { x: box.width * 0.45, y: box.height * 0.3 },
    });
    await expect(canvas.locator('.atlas-pin')).toHaveCount(pins + 1);
    await expect(page.locator('.pins summary')).toContainText('Pins · ' + (pins + 1));
    await page.locator('.pins summary').click();
    await page.getByRole('button', { name: 'Remove pin for Port' }).click();
    await expect(canvas.locator('.atlas-pin')).toHaveCount(pins);
    await field('Draw').selectOption('Fog');
    await place(0.5, 0.35);
    await place(0.6, 0.35);
    await place(0.6, 0.6);
    await click('Finish fog');
    await field('Labels').uncheck();
    await expect(canvas.getByText('Lost cave')).toHaveCount(0);
    await field('Labels').check();
    await expect(canvas.locator('.leaflet-fog-pane path')).toHaveCount(1);
    await layers.locator('summary').first().click();
    await field('Place public pin').selectOption({ label: 'Port' });
    const cave = canvas.getByText('Lost cave');
    const original = (await cave.boundingBox())!;
    const anchor = original.y + original.height / 2;
    await page.mouse.click(original.x + original.width / 2, anchor);
    await expect.poll(async () => (await cave.boundingBox())?.y ?? 0).toBeGreaterThan(anchor);
    await field('Open Port').click();
    await expect(field('Map image')).toBeVisible();
    await page.locator('.map-trail').getByRole('button', { name: 'Coast ›' }).click();
    await expect(canvas.getByText('Lost cave')).toBeVisible();
    await page.getByTitle('Map details').click();
    await click('Reveal to everyone');
    await expect(page.getByText('Make secret again', { exact: true })).toBeVisible();
    await page.getByTitle('Close panel').click();
    await page.getByRole('combobox', { name: 'View as' }).selectOption('viewer');
    await expect(canvas.locator('.leaflet-fog-pane path')).toHaveAttribute('fill-opacity', '1');
    await expect(canvas.getByText('Lost cave')).toHaveCount(0);
    await page.getByRole('combobox', { name: 'View as' }).selectOption('gm');
    await page.locator('nav').getByText('Coast', { exact: true }).click();
    await layers.locator('summary').first().click();
    page.on('dialog', dialog => dialog.accept());
    await click('Lift fog');
    await click('Reveal');
    await page.getByRole('combobox', { name: 'View as' }).selectOption('viewer');
    await expect(canvas.getByText('Lost cave')).toBeVisible();
    await expect(canvas.locator('.leaflet-fog-pane path')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    for (const db of dbs.values()) await db.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test('procedural world: region edits, biome override and claims', async ({ page }) => {
  page.setDefaultTimeout(5000);
  const { root, dbs, errors } = await browserFolder(page);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click();
  try {
    await page.goto('/');
    await page.getByText('Create a world', { exact: true }).click();
    await page.getByPlaceholder('World name').fill('Terrain test');
    await click('Choose folder and create');
    for (const name of ['Varn', 'Highlands']) {
      await page.getByTitle('New map').click();
      await page.getByPlaceholder('Map name').fill(name);
      await click('Create map');
    }
    await page.getByText('Generate world', { exact: true }).click();
    await page.getByLabel('Seed', { exact: true }).fill('1234');
    await page.getByLabel('Detail', { exact: true }).selectOption('10000');
    await click('Create world');
    const info = page.locator('.terrain-info'),
      canvas = page.locator('.atlas .map-view');
    await expect(info).toHaveText('Hover to inspect terrain', { timeout: 15000 });
    await expect(canvas.locator('img.world-image')).toBeAttached();
    await page.locator('.terrain-tools summary').first().click();
    const tools = page.locator('.terrain-tools');
    await tools.getByLabel('Style').selectOption('Natural');
    await expect(canvas.locator('img.world-image[data-style="natural"]')).toBeAttached();
    await canvas.hover();
    await expect(info).toContainText('mm/yr');
    const before = await info.innerText();
    await tools.getByLabel('Tool', { exact: true }).selectOption('Raise');
    await page.mouse.down();
    await page.mouse.up();
    await expect(info).toHaveAttribute('aria-busy', 'false');
    await canvas.hover({ position: { x: 5, y: 5 } });
    await canvas.hover();
    await expect(info).not.toHaveText(before);
    await tools.getByLabel('Tool', { exact: true }).selectOption('Biome');
    await tools.getByLabel('Biome', { exact: true }).selectOption({ label: 'Glacier' });
    await canvas.click();
    await expect(info).toHaveAttribute('aria-busy', 'false');
    await canvas.hover({ position: { x: 5, y: 5 } });
    await canvas.hover();
    await expect(info).toContainText('Glacier');
    // Detailed: set an exact height; Change biome: fill the connected patch.
    await tools.getByLabel('Tool', { exact: true }).selectOption('Height');
    await tools.getByLabel('Height', { exact: true }).fill('4321');
    await canvas.click();
    await expect(info).toHaveAttribute('aria-busy', 'false');
    await canvas.hover({ position: { x: 5, y: 5 } });
    await canvas.hover();
    await expect(info).toContainText('4321 m');
    await tools.getByLabel('Mode', { exact: true }).selectOption('Change biome');
    await tools.getByLabel('Select', { exact: true }).selectOption('Fill');
    await tools.getByLabel('Biome', { exact: true }).selectOption({ label: 'Dunes' });
    await canvas.click();
    await expect(info).toHaveAttribute('aria-busy', 'false');
    await canvas.hover({ position: { x: 5, y: 5 } });
    await canvas.hover();
    await expect(info).toContainText('Dunes');
    // A plane renames the sea and brings its own biomes; back to Material for the rest.
    await tools.locator('.world-rules > summary').click();
    await tools.getByLabel('Preset', { exact: true }).selectOption('Plane of Fire');
    await tools.locator('.world-rules > summary').click();
    await expect(info).toHaveAttribute('aria-busy', 'false');
    const box = (await canvas.boundingBox())!, seen: string[] = [];
    for (const [fx, fy] of [[0.2, 0.3], [0.7, 0.3], [0.3, 0.7], [0.8, 0.7], [0.5, 0.2]] as const) {
      await canvas.hover({ position: { x: box.width * fx, y: box.height * fy } });
      seen.push(await info.innerText());
    }
    expect(seen.join(' | ')).toMatch(/Magma sea|Ash waste|Cinder dunes|Obsidian peaks/);
    await tools.locator('.world-rules > summary').click();
    await tools.getByLabel('Preset', { exact: true }).selectOption('Material plane');
    await tools.locator('.world-rules > summary').click();
    await tools.getByLabel('Mode', { exact: true }).selectOption('Detailed');
    await tools.getByLabel('Tool', { exact: true }).selectOption('Claim');
    await tools.getByLabel('Entity', { exact: true }).selectOption({ label: 'Varn' });
    await tools.getByRole('button', { name: /^New claim/ }).click();
    await canvas.click();
    await expect(canvas.locator('svg.world-map path.claim')).toBeAttached();
    const layers = page.locator('.atlas-layers:not(.terrain-tools)');
    await layers.locator('summary').first().click();
    await layers.getByLabel('Territories').uncheck();
    await expect(canvas.locator('svg.world-map path.claim')).toHaveCount(0);
    await layers.getByLabel('Territories').check();
    await layers.locator('summary').first().click();
    await expect(canvas.locator('svg.world-map path.claim')).toBeAttached();
    await canvas.hover({ position: { x: 5, y: 5 } });
    await canvas.hover();
    await expect(info).toContainText('Claimed by Varn');
    await page.getByTitle('Close world').click();
    await click('Open world folder');
    await page.locator('nav').getByText('Highlands', { exact: true }).click();
    await expect(info).toHaveAttribute('aria-busy', 'false', { timeout: 15000 });
    await canvas.hover();
    await expect(info).toContainText('Dunes');
    await expect(info).toContainText('Claimed by Varn');
    expect(errors).toEqual([]);
  } finally {
    for (const db of dbs.values()) await db.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test('place city, promote a building and rezone its ward', async ({ page }) => {
  const { root, dbs, errors } = await browserFolder(page);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click();
  try {
    await page.goto('/');
    await page.getByText('Create a world', { exact: true }).click();
    await page.getByPlaceholder('World name').fill('City test');
    await click('Choose folder and create');
    await click('New entity');
    await page.getByLabel('Type', { exact: true }).selectOption({ label:'Location' });
    await page.getByPlaceholder('Entity name').fill('Testford');
    await click('Create entity');
    await expect(page.getByRole('button',{name:'Place on a map first'})).toBeDisabled();
    await page.getByLabel('Population',{exact:true}).fill('2400');
    await page.getByLabel('Population',{exact:true}).blur();
    await page.getByTitle('New map').click();
    await page.getByPlaceholder('Map name').fill('Highlands');
    await click('Create map');
    await page.getByText('Generate world', { exact: true }).click();
    await page.getByLabel('Seed', { exact: true }).fill('1234');
    await page.getByLabel('Detail', { exact: true }).selectOption('10000');
    await click('Create world');
    const info = page.locator('.terrain-info'), canvas = page.locator('.atlas .map-view');
    await expect(info).toHaveText('Hover to inspect terrain', { timeout: 15000 });
    const bounds = (await canvas.boundingBox())!;
    const cx=bounds.x+bounds.width/2, cy=bounds.y+bounds.height/2;
    await page.getByText('Layers & scale',{exact:true}).click();
    await page.getByLabel('Draw',{exact:true}).selectOption('LineString');
    await page.mouse.click(cx-85,cy);
    await page.mouse.click(cx+85,cy);
    await click('Finish path');
    await page.getByText('Layers & scale',{exact:true}).click();
    await click('Place city');
    await page.mouse.move(cx,cy+8);
    await expect(canvas.locator('.snap-ring')).toBeVisible();
    await page.screenshot({path:'/tmp/city-ui-snap.png'});
    await page.keyboard.down('Alt');
    await page.mouse.move(cx+1,cy+8);
    await expect(canvas.locator('.snap-ring')).toHaveCount(0);
    await page.keyboard.up('Alt');
    await page.mouse.click(cx,cy+8);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('2 roads: W, E');
    await click('Cancel');
    await page.getByLabel('Place public pin',{exact:true}).selectOption({label:'Testford'});
    await page.mouse.click(cx,cy+8);
    await canvas.getByLabel('Open Testford').click({button:'right'});
    await page.getByRole('menuitem',{name:'Open page'}).click();
    await click('Create city');
    await expect(dialog.getByLabel('Population')).toHaveValue('2400');
    await dialog.getByRole('button',{name:'Cancel'}).click();
    await canvas.getByLabel('Open Testford').click({button:'right'});
    await page.getByRole('menuitem',{name:'Create city here…'}).click();
    await expect(dialog.getByLabel('Name',{exact:true})).toHaveValue('Testford');
    await expect(dialog).toContainText('2 roads: W, E');
    await dialog.getByLabel('Population').fill('3000');
    await click('Create');
    await expect(canvas.locator('img.city-image')).toBeAttached({ timeout: 20000 });
    await expect(canvas.locator('.atlas-pin').first()).toBeAttached();
    const panel = page.locator('.city-tools'), tool = panel.getByLabel('Tool', { exact: true });
    await expect(page.locator('.city-info')).toHaveAttribute('aria-busy','false');
    await canvas.locator('img.city-image').evaluate(img => (img as HTMLImageElement).decode());
    await panel.locator('summary').click();
    await click('City data');
    await click('Advanced');
    await dialog.getByRole('button',{name:'Remove',exact:true}).first().click();
    await expect(dialog).toContainText('1 road: E');
    await click('Re-read site from world map');
    await expect(dialog).toContainText('2 roads: W, E');
    await dialog.getByRole('button',{name:'Cancel'}).click();

    await expect(info).toHaveAttribute('aria-busy','false');
    const box = (await canvas.boundingBox())!;
    let point;
    for (let i = 0; i < 160; i++) {
      const r = Math.sqrt(i)*7;
      const x = box.x + box.width/2 + r*Math.cos(i*2.4), y = box.y + box.height/2 + r*Math.sin(i*2.4);
      await page.mouse.move(x,y);
      if (/storey.*ward.*right-click/.test(await info.innerText()) && await page.evaluate(([x,y]) =>
        !!document.elementFromPoint(x!,y!)?.classList.contains('map-view'),[x,y])) {
        point = {x,y};
        break;
      }
    }
    expect(point).toBeTruthy();
    await expect(info).toContainText('storey');
    await page.mouse.dblclick(point!.x,point!.y);
    await expect(dialog.getByText('Promote to entity',{exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.mouse.click(point!.x,point!.y,{button:'right'});
    await page.getByRole('menuitem',{name:'Promote to entity…'}).click();
    await dialog.getByLabel('Name',{exact:true}).fill('Testford House');
    await expect(dialog.getByLabel('Link to Testford as Region')).toBeChecked();
    await dialog.getByLabel('Secret',{exact:true}).check();
    await page.screenshot({path:'/tmp/city-ui-promote.png',animations:'disabled'});
    await click('Create');
    await expect(canvas.getByLabel('Open Testford House')).toBeAttached();
    await expect(dialog.getByRole('button',{name:'Open'})).toBeVisible();
    await dialog.getByRole('button',{name:'Close'}).click();
    await panel.getByLabel('Search buildings').fill('Testford House');
    await expect(panel.locator('.building-list button')).toContainText('Testford House');
    await page.screenshot({path:'/tmp/city-ui-buildings.png',animations:'disabled'});
    await expect(page.locator('.pins')).toContainText('🔒 Testford House');
    await expect(info).toHaveAttribute('aria-busy','false');
    await tool.selectOption('Rezone');
    await panel.getByLabel('Ward').selectOption('rich');
    const before = Number((await panel.locator('small').textContent())!.match(/(\d+) edits?/)![1]);
    await page.mouse.move(point!.x,point!.y);

    await expect(page.locator('.city-info')).toContainText('ward');
    await page.mouse.click(point!.x,point!.y);
    await expect(panel.locator('small')).toContainText((before+1)+' edits');
    await expect(info).toHaveAttribute('aria-busy','false');
    await tool.selectOption('Add building');
    await expect(panel.getByText(/Drag a rectangle/)).toBeVisible();
    await page.mouse.move(point!.x,point!.y);
    await page.mouse.down();
    await page.mouse.move(point!.x+12,point!.y+10);
    await page.mouse.up();
    await expect(panel.locator('small')).toContainText((before+2)+' edits');
    await page.getByRole('group',{name:'Map breadcrumbs'}).getByText(/Highlands/).click();
    await expect(canvas.locator('.atlas-pin')).toHaveCount(1);
    await canvas.getByLabel('Open Testford').click();
    await expect(canvas.locator('img.city-image')).toBeAttached({timeout:20000});
    expect(errors).toEqual([]);
  } finally {
    for (const db of dbs.values()) await db.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
