import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { phone: { type: 'boolean' }, resume: { type: 'boolean' } } });
const port = Number(process.env.UI_EXPLORER_PORT || 5200);
assert(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Invalid UI_EXPLORER_PORT.');
const origin = `http://127.0.0.1:${port}`;
const evidenceFile = fileURLToPath(new URL('../.local/ui-explorer/evidence/fixtures-playwright.json', import.meta.url));
const failureImage = path.join(path.dirname(evidenceFile), 'failure.png');
const devices = [[1440, 900], [768, 1024], [390, 844]];
const phoneWidths = [320, 360, 412, 768, 1280];
const languages = ['en', 'pt-BR', 'es-ES'];
const results = [];
const layoutFailures = [];
const interactions = [];
const started = Date.now();
const maximumDuration = 10 * 60_000;
let browser;
let context;
let page;
let timedOut = false;
let failureScreenshot;
let failure;
let catalogRevision;
let prior;
if (values.resume) {
  prior = JSON.parse(fs.readFileSync(evidenceFile, 'utf8'));
  assert.equal(prior.phone, !!values.phone, 'Resume requires the same viewport matrix.');
  results.push(...prior.results);
  layoutFailures.push(...prior.layoutFailures);
  interactions.push(...prior.interactions);
  fs.copyFileSync(evidenceFile, evidenceFile.replace(/\.json$/, '-previous.json'));
}
const measurementKey = ({ item, width, height, lang }) => [item, width, height, lang].join('|');
const completed = new Set(results.map(measurementKey));

const timeout = setTimeout(() => {
  timedOut = true;
  void browser?.close().catch(() => {});
}, maximumDuration);
timeout.unref();

async function captureFailure() {
  if (!page || page.isClosed() || failureScreenshot || timedOut) return;
  try {
    await page.screenshot({ path: failureImage, timeout: 4000 });
    failureScreenshot = path.basename(failureImage);
  } catch (error) {
    console.warn('Could not capture the failing fixture: ' + error.message);
  }
}

function localPlaywright() {
  const require = createRequire(import.meta.url);
  try {
    return require('playwright');
  } catch (error) {
    throw Error('Playwright is unavailable in the existing node_modules. Run verify-fixtures.mjs with the local browser CLI.', {
      cause: error,
    });
  }
}

const blockedRequests = [];
async function open(url) {
  const start = blockedRequests.length;
  const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
  assert(response?.ok(), `Preview navigation returned HTTP ${response?.status() ?? 'unavailable'}.`);
  return () => assert.deepEqual(blockedRequests.slice(start), [], 'Fixture attempted a blocked network request.');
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

async function verifyFixtures(items, widths, lang, category) {
  for (const [width, height] of widths) {
    await page.setViewportSize({ width, height });
    for (const item of items) {
      if (completed.has(measurementKey({ item: item.id, width, height, lang }))) continue;
      try {
        const checkRequests = await open(previewUrl(item, lang));
        const state = await page.evaluate(ready);
        checkRequests();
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
          await captureFailure();
        }
      } catch (error) {
        throw Error(`${item.id} at ${width}px (${lang}) failed: ${error.message}`, { cause: error });
      }
    }
    console.log(`Mounted ${items.length} ${category} fixtures at ${width}px (${lang})`);
  }
}

try {
  fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
  const { chromium } = localPlaywright();
  const response = await fetch(origin + '/__ui-explorer/catalog', {
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
  });
  assert(response.ok, `Xpeed catalog returned HTTP ${response.status}.`);
  const catalog = await response.json();
  catalogRevision = catalog.revision;
  if (prior) {
    const attestation = JSON.parse(fs.readFileSync(path.join(path.dirname(evidenceFile), 'verification-revision.json'), 'utf8'));
    assert.equal(prior.revision ?? attestation.revision, catalogRevision, 'Source or renderer changed; run the complete matrix again.');
  }
  assert.equal(catalog.name, 'Xpeed');
  assert.equal(catalog.tokenWrite, false);
  const screens = catalog.screens.filter(({ fixture }) => fixture);
  const components = catalog.components.filter(({ fixture }) => fixture);
  for (const id of Object.keys(screenChecks)) assert(screens.some((item) => item.id === id), `Missing registered fixture ${id}.`);
  assert(components.some((item) => item.name === 'BrandLogo'), 'Missing the real brand fixture.');

  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined,
    timeout: 20_000,
  });
  context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route((url) => /^https?:$/.test(url.protocol) &&
    (url.origin !== origin || url.pathname.startsWith('/api/')), (route) => {
    const url = new URL(route.request().url());
    blockedRequests.push(url.origin + url.pathname);
    return route.abort('blockedbyclient');
  });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);

  if (values.phone) {
    const widths = phoneWidths.map((width) => [width, 800]);
    for (const lang of languages) await verifyFixtures(screens, widths, lang, 'screen');
  } else {
    await verifyFixtures(screens, devices, 'en', 'screen');
  }
  await verifyFixtures(components, devices, 'en', 'component');

  const button = components.find((item) => item.file === 'src/components/ui/button.tsx' && item.name === 'Button');
  assert(button, 'Missing the shared Button fixture.');
  const checkButtonRequests = await open(previewUrl(button));
  await page.evaluate(ready);
  await page.getByRole('button', { name: 'Add vehicle' }).click();
  await page.getByText('Primary action selected', { exact: true }).waitFor();
  checkButtonRequests();
  interactions.push('Shared button click updates the local fixture.');

  assert(catalog.tokens.length > 0 && catalog.tokens.every(({ scope }) => scope === ':root'));
  const checkTokenRequests = await open(origin + '/ui-explorer/#tokens');
  const tokensReady = `(async () => {
    const end = Date.now() + 12000;
    while (Date.now() < end) {
      if (document.querySelectorAll('.ux-token input[type=color]').length === ${catalog.tokens.length}) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error('Canonical color inspectors did not finish mounting.');
  })()`;
  await page.evaluate(tokensReady);
  await page.locator('input[id="ux-token---primary"]').fill('50 80% 70%');
  const tokenState = await page.evaluate(`(async () => {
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
  })()`);
  assert.equal(tokenState.draft, '50 80% 70%');
  assert.equal(tokenState.saveDisabled, true, 'Canonical color writes must stay unavailable.');
  await page.getByRole('button', { name: 'Reset preview' }).click();
  checkTokenRequests();
  interactions.push('Canonical palette accepts a temporary experiment without an enabled save control.');
  console.log(`PASS ${catalog.tokens.length} read-only canonical colors expose native pickers`);
  const finalCatalog = await fetch(origin + '/__ui-explorer/catalog').then(response => response.json());
  assert.equal(finalCatalog.revision, catalogRevision, 'The source or renderer changed during verification.');
  assert.equal(layoutFailures.length, 0, `${layoutFailures.length} fixtures exceeded their viewport.`);
} catch (error) {
  failure = timedOut ? 'The Playwright verification exceeded ten minutes.' : error.message;
  await captureFailure();
  if (timedOut) throw Error(failure, { cause: error });
  throw error;
} finally {
  clearTimeout(timeout);
  await page?.close().catch(() => {});
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  fs.writeFileSync(evidenceFile, JSON.stringify({
    phone: !!values.phone, results, layoutFailures, interactions, failure, failureScreenshot,
    elapsedMs: Date.now() - started, revision: catalogRevision, resumed: !!values.resume,
  }, null, 2) + '\n');
}
