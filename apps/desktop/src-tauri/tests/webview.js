(async () => {
  const wait = async (selector) => {
    for (let i = 0; i < 100; i++) {
      const node = document.querySelector(selector);
      if (node) return node;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!document.body.innerText)
      throw Error('Startup error ' + window.testError + ' ' + document.readyState);
    throw Error('Missing ' + selector + ' ' + (document.querySelector('[role=alert]')?.innerText ?? ''));
  };
  const waitButton = async (text) => {
    for (let i = 0; i < 100; i++) {
      const button = Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === text);
      if (button) return button;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error('Missing button ' + text);
  };
  const publish = async () => {
    (await waitButton('Reveal to everyone')).click();
    await waitButton('Make secret again');
  };
  const click = async (selector) => (await wait(selector)).click();
  await click('.library summary');
  const name = await wait('[name=name]');
  name.value = 'Smoke';
  name.form.requestSubmit();
  await click('nav .primary');
  const entity = await wait('dialog [name=name]');
  entity.value = 'River';
  entity.form.requestSubmit();
  const files = new DataTransfer();
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve));
  files.items.add(new File([blob], 'base.png', { type: 'image/png' }));
  const portrait = await wait('[aria-label="Portrait"]');
  portrait.files = files.files;
  portrait.dispatchEvent(new Event('change', { bubbles: true }));
  await wait('aside img');
  const body = await wait('.tiptap');
  body.focus();
  document.getSelection().collapse(body.firstChild, 0);
  body.firstChild.textContent = 'Flowing south';
  body.dispatchEvent(new InputEvent('input', { bubbles: true }));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (!body.innerText.includes('Flowing south'))
    throw Error('Edit failed ' + body.outerHTML + document.body.innerText);
  await click('nav .primary');
  const atlas = await wait('dialog [name=name]');
  atlas.value = 'Atlas';
  const types = atlas.form.elements.type;
  types.value = Array.from(types.options).find((o) => o.text === 'Map').value;
  atlas.form.requestSubmit();
  const upload = await wait('[aria-label="Map image"]');
  const base = new DataTransfer();
  base.items.add(new File([blob], 'map.png', { type: 'image/png' }));
  upload.files = base.files;
  upload.dispatchEvent(new Event('change', { bubbles: true }));
  await wait('.map-view .leaflet-image-layer');
  const target = await wait('[aria-label="Place public pin"]');
  target.selectedIndex = 1;
  target.dispatchEvent(new Event('change', { bubbles: true }));
  const map = await wait('.map-view.placing');
  const rect = map.getBoundingClientRect();
  map.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    }),
  );
  await wait('[aria-label="Open River"]');
  const pin = await wait('.atlas-pin img');
  const timeline = await wait('[aria-label="Viewing date"]');
  for (const day of [1, 28, 84, 0]) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(timeline, String(day));
    timeline.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (!pin.isConnected || timeline.valueAsNumber !== day) throw Error('Pin portrait lost on date change');
  }
  const glyph = pin.closest('button');
  const start = glyph.getBoundingClientRect();
  const mouse = (node, type, dx) =>
    node.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        button: 0,
        buttons: type === 'mouseup' ? 0 : 1,
        clientX: start.left + 20 + dx,
        clientY: start.top + 20,
      }),
    );
  mouse(glyph, 'mousedown', 0);
  for (let dx = 10; dx <= 170; dx += 10) {
    mouse(map, 'mousemove', dx);
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  mouse(map, 'mouseup', 170);
  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (
    !pin.isConnected ||
    glyph.getBoundingClientRect().left < start.left + 140 ||
    document.querySelectorAll('.atlas-pin').length !== 1
  )
    throw Error('Pin drag did not preserve the marker');
  const openAtlas = async () => {
    await wait('nav details button');
    Array.from(document.querySelectorAll('nav .tree button'))
      .find((b) => b.innerText.includes('Atlas'))
      .click();
    await wait('.map-view .leaflet-image-layer');
    await wait('[aria-label="Open River"]');
  };
  await click('header .seal');
  await click('.library .primary');
  await click('nav details button');
  const reopened = await wait('.tiptap');
  if (!reopened.innerText.includes('Flowing south')) throw Error('Lost edit: ' + reopened.innerText);
  // Maps and entities start private. Publish both fixtures for the viewer check below.
  await publish();
  await openAtlas();
  await click('[title="Map details"]');
  await publish();
  await click('[title="Close panel"]');
  await click('[aria-label="Open River"]');
  await wait('.drawer .tiptap');
  await click('header .seal');
  await wait('.library');
  if (port) {
    const server = await wait('[name=server]');
    server.value = 'http://127.0.0.1:' + port;
    const form = server.form;
    form.elements.username.value = 'smoke';
    form.elements.password.value = 'test-only-long-password';
    form.elements.signup.checked = true;
    form.elements.setup.value = 'test-setup';
    form.requestSubmit();
    await wait('[name=token]');
    await click('.library .primary');
    await click('nav button[data-world]');
    await click('[data-publish]');
    for (let i = 0; i < 500; i++) {
      if (document.querySelector('footer')?.innerText.includes('owner · online')) break;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    await click('header .seal');
    const button = async (label) => {
      const item = Array.from(document.querySelectorAll('button')).find((b) => b.innerText === label);
      if (!item) throw Error('Missing button ' + label);
      item.click();
    };
    await wait('[name=token]');
    await button('Refresh');
    const roles = await wait('select[aria-label^="Invite to"]');
    roles.value = 'gm';
    roles.dispatchEvent(new Event('change', { bubbles: true }));
    const invite = (await wait('input[readonly]')).value;
    await button('Disconnect');
    const guest = (await wait('[name=server]')).form;
    guest.elements.server.value = 'http://127.0.0.1:' + port;
    guest.elements.username.value = 'guest';
    guest.elements.password.value = 'test-only-long-password';
    guest.elements.signup.checked = true;
    guest.elements.invite.value = invite;
    guest.requestSubmit();
    await wait('.library section p button');
    await button('Download');
    await click('nav details button');
    const copy = await wait('.tiptap[contenteditable=true]');
    if (!copy.innerText.includes('Flowing south')) throw Error('Download lost text');
    await window.__TAURI_INTERNALS__.invoke('ready');
    // A role change remounts the workspace with the viewer's navigation.
    await wait('nav:not(:has(.primary)) details button');
    await click('nav details button');
    await wait('.tiptap[contenteditable=false]');
    await openAtlas();
    const slider = await wait('input[type=range]');
    if (
      slider.max !== '0' ||
      document.querySelector(
        'nav .primary, [aria-label="Place public pin"], [aria-label^="Remove pin for"], [title="New battle map"]',
      )
    )
      throw Error('Viewer permissions');
  }
})()
  .then(() => '', String)
  .then((error) => window.__TAURI_INTERNALS__.invoke('finish', { error }));
