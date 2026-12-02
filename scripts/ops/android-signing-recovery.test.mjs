import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { constants, createHash, generateKeyPair, publicEncrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { decryptAndroidSigningRecovery, encryptAndroidSigningRecovery } from './android-signing-recovery.mjs';

const generateRsa = promisify(generateKeyPair);
const fixture = { keystoreBase64: Buffer.from('synthetic fixture').toString('base64'), password: 'fake test passphrase', alias: 'fixture' };
let privateKey;
let publicKey;
let jwk;
let fingerprint;
let envelope;

before(async () => {
  ({ publicKey, privateKey } = await generateRsa('rsa', { modulusLength: 4096 }));
  jwk = publicKey.export({ format: 'jwk' });
  fingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
  envelope = encryptAndroidSigningRecovery(fixture, jwk, fingerprint);
});

test('valid recovery round trips with the owner key and fresh random encryption', () => {
  assert.deepEqual(decryptAndroidSigningRecovery(envelope, privateKey), fixture);
  assert.equal(envelope.recipientSha256, fingerprint);
  const next = encryptAndroidSigningRecovery(fixture, jwk, fingerprint);
  assert.notEqual(next.iv, envelope.iv);
  assert.notEqual(next.wrappedKey, envelope.wrappedKey);
  assert.doesNotMatch(JSON.stringify(envelope), /synthetic fixture|fake test passphrase|keystoreBase64/);
});

test('rejects raw private JWKs, JWK references, short recipient keys and mismatched fingerprints', async () => {
  assert.throws(() => encryptAndroidSigningRecovery(fixture, privateKey.export({ format: 'jwk' }), fingerprint));
  assert.throws(() => encryptAndroidSigningRecovery(fixture, { ...jwk, jku: 'https://example.invalid' }, fingerprint));
  assert.throws(() => encryptAndroidSigningRecovery(fixture, jwk, '0'.repeat(64)), /fingerprint mismatch/);
  const short = await generateRsa('rsa', { modulusLength: 2048 });
  assert.throws(() => encryptAndroidSigningRecovery(fixture, short.publicKey.export({ format: 'jwk' }), fingerprint));
  assert.throws(() => decryptAndroidSigningRecovery(envelope, short.privateKey), /could not be authenticated/);
});

test('rejects substituted application, purpose, version, certificate, and recipient labels', () => {
  const mutations = { app: 'club.skale.other', purpose: 'other-purpose', version: 2,
    certificateSha256: '0'.repeat(64), recipientSha256: '0'.repeat(64) };
  for (const [field, changed] of Object.entries(mutations)) {
    assert.throws(() => decryptAndroidSigningRecovery({ ...envelope, [field]: changed }, privateKey), /could not be authenticated/);
  }
});

test('rejects edits to ciphertext, tag and wrapped key, and a foreign OAEP label', () => {
  for (const field of ['ciphertext', 'tag', 'wrappedKey']) {
    const corrupt = Buffer.from(envelope[field], 'base64url');
    corrupt[0] ^= 1;
    assert.throws(() => decryptAndroidSigningRecovery({ ...envelope, [field]: corrupt.toString('base64url') }, privateKey),
      /could not be authenticated/);
  }
  const foreign = publicEncrypt({
    key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', oaepLabel: Buffer.from('other-app'),
  }, Buffer.alloc(32)).toString('base64url');
  assert.throws(() => decryptAndroidSigningRecovery({ ...envelope, wrappedKey: foreign }, privateKey),
    /could not be authenticated/);
});

test('refuses malformed or oversized signing inputs', () => {
  for (const bad of [
    { password: '' }, { alias: ' ' }, { alias: 'second\nline' }, { keystoreBase64: 'not base64' },
    { keystoreBase64: Buffer.alloc(128 * 1024 + 1).toString('base64') },
  ]) {
    assert.throws(() => encryptAndroidSigningRecovery({ ...fixture, ...bad }, jwk, fingerprint));
  }
});
