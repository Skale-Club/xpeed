import {
  constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  privateDecrypt, publicEncrypt, randomBytes, X509Certificate,
} from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';

const SCOPE = Object.freeze({
  app: 'club.skale.xpeed',
  purpose: 'android-signing-recovery',
  version: 1,
  certificateSha256: '87870436a7fe7607f5748ed77898e84e63e16201a812a6a434af334c73ae17ff',
});
const OAEP_LABEL = Buffer.from('club.skale.xpeed/android-signing-recovery/v1', 'utf8');
const MAX_KEYSTORE_BYTES = 128 * 1024;
const MAX_JSON_BYTES = 256 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const encode = (bytes) => bytes.toString('base64url');

function exactFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

function decode(field, max, encoding = 'base64url') {
  if (typeof field !== 'string' || !field.length || field.length > Math.ceil(max / 3) * 4) {
    throw new Error('Invalid encoded value');
  }
  const decoded = Buffer.from(field, encoding);
  if (!decoded.length || decoded.length > max || decoded.toString(encoding) !== field) {
    throw new Error('Invalid encoded value');
  }
  return decoded;
}

function requireRsaKey(key, type) {
  const { modulusLength, publicExponent } = key.asymmetricKeyDetails ?? {};
  if (key.type !== type || key.asymmetricKeyType !== 'rsa' ||
      modulusLength < 4096 || modulusLength > 8192 || publicExponent !== 65537n) {
    throw new Error('Recovery requires a 4096–8192-bit RSA key with exponent 65537');
  }
}

function recipient(jwk, expectedSha256) {
  if (!exactFields(jwk, ['kty', 'n', 'e']) || jwk.kty !== 'RSA' || jwk.e !== 'AQAB' ||
      typeof expectedSha256 !== 'string' || !SHA256.test(expectedSha256)) {
    throw new Error('Invalid recovery recipient');
  }
  const modulus = decode(jwk.n, 1024);
  if (modulus.length < 512 || modulus[0] === 0) throw new Error('Invalid recovery recipient');
  const key = createPublicKey({ key: jwk, format: 'jwk' });
  requireRsaKey(key, 'public');
  if (sha256(key.export({ format: 'der', type: 'spki' })) !== expectedSha256) {
    throw new Error('Recovery recipient fingerprint mismatch');
  }
  return key;
}

function requirePayload(payload) {
  if (!exactFields(payload, ['keystoreBase64', 'password', 'alias']) ||
      typeof payload.keystoreBase64 !== 'string' || payload.keystoreBase64.length > MAX_JSON_BYTES ||
      typeof payload.password !== 'string' || !payload.password.length || payload.password.length > 1024 ||
      payload.password.includes('\0') || typeof payload.alias !== 'string' || !payload.alias.trim() ||
      payload.alias.length > 256 || /[\r\n\0]/.test(payload.alias)) throw new Error('Invalid Android signing material');
  const keystoreBase64 = payload.keystoreBase64.replace(/[\r\n]/g, '');
  decode(keystoreBase64, MAX_KEYSTORE_BYTES, 'base64').fill(0);
  return { keystoreBase64, password: payload.password, alias: payload.alias };
}

const wrapOptions = (key) => ({
  key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', oaepLabel: OAEP_LABEL,
});
const associatedData = (recipientSha256) => Buffer.from(JSON.stringify({ ...SCOPE, recipientSha256 }), 'utf8');

export function encryptAndroidSigningRecovery(payload, publicJwk, recipientSha256) {
  const key = recipient(publicJwk, recipientSha256);
  const plaintext = Buffer.from(JSON.stringify(requirePayload(payload)), 'utf8');
  const encryptedKey = randomBytes(32);
  const iv = randomBytes(12);
  try {
    const cipher = createCipheriv('aes-256-gcm', encryptedKey, iv, { authTagLength: 16 });
    cipher.setAAD(associatedData(recipientSha256));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return {
      ...SCOPE, recipientSha256,
      wrappedKey: encode(publicEncrypt(wrapOptions(key), encryptedKey)),
      iv: encode(iv), tag: encode(cipher.getAuthTag()), ciphertext: encode(ciphertext),
    };
  } finally {
    encryptedKey.fill(0);
    plaintext.fill(0);
  }
}

/** Returns recovered material in memory only. Pass a local private KeyObject or PEM. */
export function decryptAndroidSigningRecovery(envelope, privateKey) {
  let symmetricKey;
  let intermediate;
  let plaintext;
  try {
    if (!exactFields(envelope, [...Object.keys(SCOPE), 'recipientSha256', 'wrappedKey', 'iv', 'tag', 'ciphertext']) ||
        Object.entries(SCOPE).some(([field, value]) => envelope[field] !== value) ||
        typeof envelope.recipientSha256 !== 'string' || !SHA256.test(envelope.recipientSha256)) {
      throw new Error('Invalid envelope scope');
    }
    const key = privateKey?.type === 'private' ? privateKey : createPrivateKey(privateKey);
    requireRsaKey(key, 'private');
    const publicDer = createPublicKey(key).export({ format: 'der', type: 'spki' });
    if (sha256(publicDer) !== envelope.recipientSha256) throw new Error('Wrong private key');
    const wrappedKey = decode(envelope.wrappedKey, 1024);
    const iv = decode(envelope.iv, 12);
    const tag = decode(envelope.tag, 16);
    const ciphertext = decode(envelope.ciphertext, MAX_JSON_BYTES);
    if (wrappedKey.length !== key.asymmetricKeyDetails.modulusLength / 8 || iv.length !== 12 || tag.length !== 16) {
      throw new Error('Invalid envelope sizes');
    }
    symmetricKey = privateDecrypt(wrapOptions(key), wrappedKey);
    if (symmetricKey.length !== 32) throw new Error('Invalid symmetric key');
    const decipher = createDecipheriv('aes-256-gcm', symmetricKey, iv, { authTagLength: 16 });
    decipher.setAAD(associatedData(envelope.recipientSha256));
    decipher.setAuthTag(tag);
    intermediate = decipher.update(ciphertext);
    plaintext = Buffer.concat([intermediate, decipher.final()]);
    return requirePayload(JSON.parse(plaintext.toString('utf8')));
  } catch {
    throw new Error('Android signing recovery could not be authenticated');
  } finally {
    symmetricKey?.fill(0);
    intermediate?.fill(0);
    plaintext?.fill(0);
  }
}

function requireAndroidCertificate(payload) {
  const keyStore = decode(payload.keystoreBase64, MAX_KEYSTORE_BYTES, 'base64');
  let result;
  try {
    result = spawnSync('openssl', ['pkcs12', '-passin', 'env:RECOVERY_STORE_PASSWORD', '-clcerts', '-nokeys'], {
      input: keyStore,
      env: { PATH: process.env.PATH, RECOVERY_STORE_PASSWORD: payload.password },
      maxBuffer: 64 * 1024, timeout: 10_000, windowsHide: true,
    });
    if (result.status !== 0 || result.error) throw new Error('Could not inspect the PKCS12 certificate');
    const output = result.stdout.toString('utf8');
    const bags = [...output.matchAll(/friendlyName:[ \t]*([^\r\n]+)[\s\S]*?(-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----)/g)];
    const matching = bags.filter(([, alias]) => alias.trim().toLowerCase() === payload.alias.toLowerCase());
    if (matching.length !== 1) throw new Error('Expected signing alias is absent');
    const certificate = new X509Certificate(matching[0][2]);
    if (certificate.fingerprint256.replaceAll(':', '').toLowerCase() !== SCOPE.certificateSha256) {
      throw new Error('Unexpected signing certificate');
    }
  } finally {
    keyStore.fill(0);
    result?.stdout?.fill(0);
    result?.stderr?.fill(0);
  }
}

function run() {
  const rawJwk = process.env.RECOVERY_PUBLIC_JWK;
  const fingerprint = process.env.RECOVERY_PUBLIC_SHA256;
  if (!rawJwk || rawJwk.length > 1800 || !process.env.RUNNER_TEMP) throw new Error('Invalid recovery job configuration');
  const jwk = JSON.parse(rawJwk);
  recipient(jwk, fingerprint);
  const payload = requirePayload({
    keystoreBase64: process.env.ANDROID_KEYSTORE_BASE64,
    password: process.env.ANDROID_KEYSTORE_PASSWORD,
    alias: process.env.ANDROID_KEY_ALIAS,
  });
  requireAndroidCertificate(payload);
  const envelope = encryptAndroidSigningRecovery(payload, jwk, fingerprint);
  const bytes = Buffer.from(JSON.stringify(envelope) + '\n', 'utf8');
  writeFileSync(join(process.env.RUNNER_TEMP, 'xpeed-android-signing-recovery.json'), bytes, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({
    app: SCOPE.app, version: SCOPE.version, certificateSha256: SCOPE.certificateSha256,
    recipientSha256: fingerprint, envelopeSha256: sha256(bytes),
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    run();
  } catch {
    console.error('Android signing recovery failed. Check the recipient parameters and configured Android signing inputs.');
    process.exitCode = 1;
  }
}
