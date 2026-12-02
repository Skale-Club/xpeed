# Android signing recovery

The manual **Android signing recovery** workflow encrypts the existing Xpeed
CI signing material to an owner-held RSA recovery key. GitHub requires the
workflow file on the default branch before the first dispatch. Choose a
reviewed ref when starting the job.

Supply the public JWK with only **kty**, **n** and **e** and the lowercase
SHA-256 of its SPKI DER. RSA 4096–8192 bits with exponent 65537 is accepted.
Keep the private key outside GitHub, in the owner's protected storage.

The job checks that the PKCS12 alias has the pinned Xpeed certificate. The
only artifact is **xpeed-android-signing-recovery.json**, retained for seven
days. Its receipt records the envelope, recipient and certificate SHA-256
hashes. Compare the downloaded envelope's file hash with the receipt.

On the owner's machine, import **decryptAndroidSigningRecovery** from
**android-signing-recovery.mjs** and pass the parsed envelope and the
local private RSA KeyObject. It returns **keystoreBase64**, **password** and
**alias** to the caller. Keep the result in memory while wrapping it for
local backup, and verify the PKCS12 certificate using the restored password
through keytool's environment or prompt input. The expected certificate SHA-256
is **87:87:04:36:A7:FE:76:07:F5:74:8E:D7:78:98:E8:4E:63:E1:62:01:A8:12:A6:A4:34:AF:33:4C:73:AE:17:FF**.

Run **node --test scripts/ops/android-signing-recovery.test.mjs** to test
the envelope with synthetic material.

See [GitHub workflow dispatch rules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch).
