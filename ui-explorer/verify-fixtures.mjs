import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { phone: { type: 'boolean' } } });
const port = Number(process.env.UI_EXPLORER_PORT || 5200);
assert(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Invalid UI_EXPLORER_PORT.');
const origin = `http://127.0.0.1:${port}`;
const cli = process.env.AGENT_BROWSER_CLI || path.join(
  os.homedir(), 'AppData/Roaming/npm/node_modules/agent-browser/bin/agent-browser-win32-x64.exe',
);
const evidenceFile = fileURLToPath(new URL('../.local/ui-explorer/evidence/fixtures.json', import.meta.url));
const session = 'xpeed-fixtures-verify';
const devices = [[1440, 900], [768, 1024], [390, 844]];
const phoneWidths = [320, 360, 412, 768, 1280];
const languages = ['en', 'pt-BR', 'es-ES'];
const results = [];
const layoutFailures = [];
const interactions = [];
let usedBrowser = false;
let failure;

function browser(...args) {
  if (args[0] !== 'close') usedBrowser = true;
  let stdout;
  let commandError;
  try {
    stdout = execFileSync(cli, ['--session', session, '--json', ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 25_000,
      maxBuffer: 2_000_000,
    });
  } catch (error) {
    if (!error.stdout?.trim()) throw error;
    commandError = error;
    stdout = error.stdout;
  }
  let result;
  try {
    result = JSON.parse(stdout);
  } catch (error) {
    throw commandError ?? error;
  }
  if (!result.success) throw Error(result.error ?? `Browser command failed: ${args[0]}`);
  return result.data;
}

// Match the app's no-sideways check, including content hidden by the global
// edge clip. Treat controlled scrolling and clips inside a fitting box like
// the app's own guard does.
function measurePreview() {
  const width = document.documentElement.clientWidth;
  const fits = (rect) => rect.left >= -0.5 && rect.right <= width + 0.5;
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  const wide = [];
  for (const element of document.querySelectorAll('body *')) {
    if (!visible(element) || element.closest('.sr-only, [data-sideways-ok]')) continue;
    if (fits(element.getBoundingClientRect())) continue;
    let contained = false;
    for (let box = element.parentElement; box && box !== document.body; box = box.parentElement) {
      if (box.id === 'app' || box.id === 'root') continue;
      if (/^(?:auto|scroll|hidden|clip)$/.test(getComputedStyle(box).overflowX) &&
          fits(box.getBoundingClientRect())) {
        contained = true;
        break;
      }
    }
    if (!contained) wide.push(element);
  }
  const culprits = wide
    .filter((outer) => !wide.some((inner) => inner !== outer && outer.contains(inner)))
    .slice(0, 5)
    .map((element) => {
      const rect = element.getBoundingClientRect();
      const label = element.getAttribute('data-testid') ?? element.getAttribute('aria-label') ?? element.tagName.toLowerCase();
      return { label, text: element.textContent?.trim().slice(0, 48) ?? '',
        left: Math.round(rect.left), right: Math.round(rect.right) };
    });
  window.scrollTo({ left: 200, top: window.scrollY, behavior: 'instant' });
  const slid = window.scrollX;
  window.scrollTo({ left: 0, top: window.scrollY, behavior: 'instant' });
  const resources = performance.getEntriesByType('resource')
    .map(({ name }) => new URL(name))
    .filter((url) => /^https?:$/.test(url.protocol) &&
      (url.origin !== location.origin || url.pathname.startsWith('/api/')))
    .map((url) => url.origin + url.pathname);
  const testIds = [...document.querySelectorAll('[data-testid]')].filter(visible).map((element) => element.dataset.testid);
  return {
    width: innerWidth,
    height: innerHeight,
    language: document.documentElement.lang,
    pageWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    slid,
    culprits,
    resources,
    text: document.body.innerText.trim(),
    testIds,
    mounted: !!document.querySelector('#root > :not(.preview-header):not(.preview-load)'),
    canonicalLogo: [...document.querySelectorAll('img[src="/logo.svg"]')].some((image) => image.naturalWidth > 0),
    selectedTabs: [...document.querySelectorAll('[role=tab][aria-selected=true]')].filter(visible)
      .map((element) => element.innerText.trim()),
  };
}

const ready = `(async () => {
  const deadline = Date.now() + 18000;
  do {
    if (window.__UI_EXPLORER_ERROR__) throw Error(window.__UI_EXPLORER_ERROR__);
    if (window.__UI_EXPLORER_READY__ === true && document.fonts.status === 'loaded' &&
        [...document.querySelectorAll('img[src="/logo.svg"]')].every((image) => image.complete)) {
      return (${measurePreview.toString()})();
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw Error('Fixture readiness timeout');
})()`;

function includesTestIds(state, ...expected) {
  for (const id of expected) assert(state.testIds.includes(id), `Missing native UI marker ${id}.`);
}

const calendarLabel = { en: 'Calendar', 'pt-BR': 'Calend\u00e1rio', 'es-ES': 'Calendario' };
const screenChecks = {
  'real-dashboard': (state) => {
    assert.match(state.text, /2010 Toyota Prius/);
    includesTestIds(state, 'not-connected');
  },
  'real-cars': ({ text }) => assert.match(text, /2010 Toyota Prius/),
  'real-history': (state) => includesTestIds(state, 'trip-row'),
  'real-history-calendar': ({ language, selectedTabs }) => assert(selectedTabs.includes(calendarLabel[language])),
  'real-trip': (state) => includesTestIds(state, 'trip-problem'),
  'real-live': ({ language, text }) => {
    if (language === 'en') assert.match(text, /Live panel/i);
  },
  'virtual-overview': (state) => includesTestIds(state, 'overview-dashboard'),
  'virtual-overview-empty': (state) => includesTestIds(state, 'overview-empty'),
  'virtual-sessions': (state) => includesTestIds(state, 'session-groups'),
  'virtual-sessions-empty': (state) => includesTestIds(state, 'sessions-empty'),
  'virtual-sessions-loading': (state) => includesTestIds(state, 'sim-skeleton'),
  'virtual-session': (state) => {
    includesTestIds(state, 'session-page', 'session-advanced');
    assert.match(state.text, /Monza/);
  },
  'virtual-tracks': (state) => includesTestIds(state, 'tracks-grid'),
  'virtual-track': (state) => {
    includesTestIds(state, 'track-name');
    assert.match(state.text, /Monza/);
  },
  'virtual-cars': (state) => includesTestIds(state, 'cars-grid'),
  'virtual-car': (state) => {
    includesTestIds(state, 'car-header');
    assert.match(state.text, /Ferrari 499P/);
  },
  'virtual-compare': (state) => includesTestIds(state, 'compare', 'lap-analysis', 'track-map'),
  'virtual-compare-start': (state) => includesTestIds(state, 'compare-start'),
};

const componentChecks = {
  BrandLogo: ({ canonicalLogo }) => assert(canonicalLogo, 'The generated local Xpeed logo must render.'),
  BrandLockup: ({ canonicalLogo }) => assert(canonicalLogo, 'The Xpeed lockup must use the generated logo.'),
  TrackMap: (state) => includesTestIds(state, 'track-map', 'map-zoom'),
  AdvancedFold: (state) => includesTestIds(state, 'sample-advanced-fold'),
};

function previewUrl(item, lang = 'en') {
  const url = new URL('/ui-explorer/preview.html', origin);
  if (item.kind === 'screen') url.searchParams.set('scenario', item.scenario ?? item.id);
  else url.searchParams.set('name', item.name);
  url.searchParams.set('lang', lang);
  return url.href;
}

function verifyFixtures(items, widths, lang, category) {
  for (const [width, height] of widths) {
    browser('set', 'viewport', String(width), String(height));
    for (const item of items) {
      browser('open', previewUrl(item, lang));
      try {
        const state = browser('eval', ready).result;
        assert(state.mounted && state.text.length > 0, 'Fixture did not mount beyond the preview header.');
        assert.deepEqual([state.width, state.height], [width, height]);
        assert.equal(state.language, lang, 'Fixture language was not applied.');
        assert.deepEqual(state.resources, [], 'Fixture reached the network outside local preview assets.');
        if (item.kind === 'screen') screenChecks[item.id]?.(state);
        else componentChecks[item.name]?.(state);
        const measurement = { item: item.id, width, height, lang, pageWidth: state.pageWidth,
          slid: state.slid, culprits: state.culprits, textLength: state.text.length };
        results.push(measurement);
        if (state.pageWidth > width || state.slid || state.culprits.length) {
          layoutFailures.push(measurement);
          console.error(`WIDTH ${item.id} at ${width}px (${lang}): ${JSON.stringify(state.culprits)}`);
        }
      } catch (error) {
        throw Error(`${item.id} at ${width}px (${lang}) failed: ${error.message}`, { cause: error });
      }
    }
    console.log(`Mounted ${items.length} ${category} fixtures at ${width}px (${lang})`);
  }
}

try {
  const response = await fetch(origin + '/__ui-explorer/catalog', {
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
  });
  assert(response.ok, `Xpeed catalog returned HTTP ${response.status}.`);
  const catalog = await response.json();
  assert.equal(catalog.name, 'Xpeed');
  assert.equal(catalog.tokenWrite, false);
  const screens = catalog.screens.filter(({ fixture }) => fixture);
  const components = catalog.components.filter(({ fixture }) => fixture);
  for (const id of Object.keys(screenChecks)) assert(screens.some((item) => item.id === id), `Missing registered fixture ${id}.`);
  assert(components.some((item) => item.name === 'BrandLogo'), 'Missing the real brand fixture.');
  if (values.phone) {
    const widths = phoneWidths.map((width) => [width, 800]);
    for (const lang of languages) verifyFixtures(screens, widths, lang, 'screen');
  } else {
    verifyFixtures(screens, devices, 'en', 'screen');
  }
  verifyFixtures(components, devices, 'en', 'component');

  const button = components.find((item) => item.file === 'src/components/ui/button.tsx' && item.name === 'Button');
  assert(button, 'Missing the shared Button fixture.');
  browser('open', previewUrl(button));
  browser('eval', ready);
  browser('find', 'role', 'button', 'click', '--name', 'Add vehicle');
  assert.match(browser('eval', 'document.body.innerText').result, /Primary action selected/);
  interactions.push('Shared button click updates the local fixture.');

  assert(catalog.tokens.length > 0 && catalog.tokens.every(({ scope }) => scope === ':root'));
  browser('open', origin + '/ui-explorer/#tokens');
  const tokensReady = `(async () => {
    const end = Date.now() + 12000;
    while (Date.now() < end) {
      if (document.querySelectorAll('.ux-token input[type=color]').length === ${catalog.tokens.length}) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error('Canonical color inspectors did not finish mounting.');
  })()`;
  browser('eval', tokensReady);
  browser('fill', 'input[id="ux-token---primary"]', '50 80% 70%');
  const tokenState = browser('eval', `(async () => {
    const end = Date.now() + 12000;
    while (Date.now() < end) {
      const frame = document.querySelector('iframe[title="Token live preview"]');
      const root = frame?.contentDocument?.documentElement;
      const draft = document.querySelector('input[id="ux-token---primary"]').value;
      if (root && frame.contentWindow.getComputedStyle(root).getPropertyValue('--primary').trim() === draft) {
        return { draft, saveDisabled: document.querySelector('.ux-token-preview button.ux-primary')?.disabled };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error('The temporary color did not reach the live fixture.');
  })()`).result;
  assert.equal(tokenState.draft, '50 80% 70%');
  assert.equal(tokenState.saveDisabled, true, 'Canonical color writes must stay unavailable.');
  browser('find', 'role', 'button', 'click', '--name', 'Reset preview');
  interactions.push('Canonical palette accepts a temporary experiment without an enabled save control.');
  console.log(`PASS ${catalog.tokens.length} read-only canonical colors expose native pickers`);
  assert.equal(layoutFailures.length, 0, `${layoutFailures.length} fixtures exceeded their viewport.`);
} catch (error) {
  failure = error.message;
  throw error;
} finally {
  if (usedBrowser) {
    try { browser('close'); } catch (error) { console.warn(error.message); }
  }
  fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
  fs.writeFileSync(evidenceFile, JSON.stringify({
    phone: !!values.phone, results, layoutFailures, interactions, failure,
  }, null, 2) + '\n');
}
