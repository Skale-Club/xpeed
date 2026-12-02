import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import sharp from 'sharp';

const here = (file) => new URL(file, import.meta.url);
const bytes = (file) => readFile(here(file));

for (const locale of ['en-US', 'pt-BR', 'es-419']) {
  test(locale + ' listing has valid copy and describes the hardware requirements', async () => {
    const fields = JSON.parse(await bytes('locales/' + locale + '.json'));
    assert.deepEqual(Object.keys(fields), ['title', 'shortDescription', 'fullDescription']);
    assert.equal(fields.title, 'Xpeed');
    assert.ok(fields.shortDescription.length > 0 && fields.shortDescription.length <= 80);
    assert.ok(fields.fullDescription.length > 0 && fields.fullDescription.length <= 4000);
    assert.match(fields.fullDescription, /\n\nReal\n/);
    assert.match(fields.fullDescription, /\n\nVirtual\n/);
    assert.match(fields.fullDescription, /separate BLE OBD2 adapter|OBD2 BLE (?:separado|por separado)/);
    assert.match(fields.fullDescription, /Xpeed Companion.*Windows/);
  });
}

test('the Play icon is a full-bleed 512 px RGBA PNG under 100 KiB', async () => {
  const file = await bytes('icon-512.png');
  const icon = sharp(file);
  const info = await icon.metadata();
  assert.equal(info.format, 'png');
  assert.deepEqual([info.width, info.height, info.depth, info.channels], [512, 512, 'uchar', 4]);
  assert.ok(file.length <= 100 * 1024);
  const { channels } = await icon.stats();
  assert.equal(channels[3].min, 255);
});

test('the Play icon preserves the canonical mark pixels and placement', async () => {
  const markRegion = { left: 100, top: 100, width: 312, height: 312 };
  const icon = await sharp(await bytes('icon-512.png')).extract(markRegion).raw().toBuffer();
  const canonical = await sharp(await bytes('../../public/icon-512.png')).extract(markRegion).raw().toBuffer();
  assert.ok(icon.equals(canonical));
});

test('the feature graphic is an RGB PNG under 200 KiB with the exact canonical tile', async () => {
  const file = await bytes('feature-graphic-1024x500.png');
  const info = await sharp(file).metadata();
  assert.equal(info.format, 'png');
  assert.deepEqual([info.width, info.height, info.depth, info.channels], [1024, 500, 'uchar', 3]);
  assert.ok(file.length <= 200 * 1024);

  const mark = (await bytes('../../branding/mark.svg')).toString('utf8');
  const logo = await bytes('../../public/logo.svg');
  assert.equal(/points="([^"]+)"/.exec(logo)[1], /points="([^"]+)"/.exec(mark)[1]);
  const tile = await sharp(logo).resize(256, 256).png().toBuffer();
  const expected = await sharp({ create: { width: 1024, height: 500, channels: 3, background: '#111214' } })
    .composite([{ input: tile, gravity: 'centre' }])
    .removeAlpha()
    .raw()
    .toBuffer();
  assert.ok((await sharp(file).raw().toBuffer()).equals(expected));
});
