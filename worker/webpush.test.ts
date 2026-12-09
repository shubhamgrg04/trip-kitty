import { describe, expect, it } from 'vitest';
import { fromBase64Url, toBase64Url } from './util';
import { encryptPayload, generateVapidKeys, importVapidKeys, isPushEndpoint, vapidAuthorization } from './webpush';

describe('encryptPayload', () => {
  // RFC 8291, Appendix A: the worked example, with its fixed salt and sender key.
  const rfc = {
    plaintext: 'When I grow up, I want to be a watermelon',
    asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
    salt: 'DGv6ra1nlYgDCS1FRnbzlw',
    body:
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT' +
      'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  };

  it('matches the RFC 8291 example byte for byte', async () => {
    const pub = fromBase64Url(rfc.asPublic);
    const jwk = { kty: 'EC', crv: 'P-256', d: rfc.asPrivate, x: toBase64Url(pub.slice(1, 33)), y: toBase64Url(pub.slice(33)) };
    const senderKeys = {
      privateKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']),
      publicKey: await crypto.subtle.importKey('raw', pub, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
    };
    const body = await encryptPayload(
      { endpoint: 'https://push.example.net/x', p256dh: rfc.uaPublic, auth: rfc.authSecret },
      new Uint8Array(new TextEncoder().encode(rfc.plaintext)),
      { salt: fromBase64Url(rfc.salt), senderKeys },
    );
    expect(toBase64Url(body)).toBe(rfc.body);
  });

  it('turns down keys of the wrong size', async () => {
    await expect(encryptPayload({ endpoint: 'https://x', p256dh: 'AAAA', auth: rfc.authSecret }, new Uint8Array(1))).rejects.toThrow();
  });
});

describe('vapidAuthorization', () => {
  it('signs a token for the push service the endpoint is on, which our public key verifies', async () => {
    const stored = await generateVapidKeys();
    const keys = await importVapidKeys(stored);
    const header = await vapidAuthorization(keys, 'https://fcm.googleapis.com/fcm/send/abc', 'https://trips.example.com', 1_700_000_000_000);
    const [, token, k] = header.match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(k).toBe(stored.publicKey);

    const [head, claims, signature] = token.split('.');
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(head)))).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(claims)))).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: 1_700_000_000 + 12 * 3600,
      sub: 'https://trips.example.com',
    });
    const verifyKey = await crypto.subtle.importKey('raw', fromBase64Url(k), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      fromBase64Url(signature),
      new TextEncoder().encode(`${head}.${claims}`),
    );
    expect(ok).toBe(true);
  });
});

describe('isPushEndpoint', () => {
  it('takes the big push services', () => {
    expect(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(isPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=abc')).toBe(true);
  });

  it('turns down anywhere else', () => {
    expect(isPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isPushEndpoint('https://evil.example.com/?fcm.googleapis.com')).toBe(false);
    expect(isPushEndpoint('https://googleapis.com.evil.example/abc')).toBe(false);
    expect(isPushEndpoint('https://localhost/abc')).toBe(false);
    expect(isPushEndpoint(42)).toBe(false);
  });
});
