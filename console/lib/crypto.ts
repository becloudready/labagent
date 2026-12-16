// RSA-OAEP (SHA-256) decryption of the secrets labagent seals to our public key. WebCrypto only.
// The private key comes from the environment (CREDENTIALS_PRIVATE_KEY, PKCS8 PEM; made on first start under /data/keys). It never reaches the browser or a log.

function pemToDer(pem: string): ArrayBuffer {
  const b64 = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function decryptSecret(ciphertextB64: string, privateKeyPem = process.env.CREDENTIALS_PRIVATE_KEY): Promise<string> {
  if (!privateKeyPem) throw new Error('CREDENTIALS_PRIVATE_KEY is not set');
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(privateKeyPem), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, key, base64ToBytes(ciphertextB64));
  return new TextDecoder().decode(plain);
}

/** The public half, sent to labagent in every job that mints credentials. */
export function publicKeyPem(): string | undefined {
  return process.env.CREDENTIALS_PUBLIC_KEY?.replace(/\\n/g, '\n');
}
