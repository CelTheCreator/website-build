import { describe, expect, it } from 'vitest';
import { b64urlDecode, b64urlEncode, encryptPayload, isAllowedPushEndpoint, vapidAuthorization } from '../src/lib/webpush';

// RFC 8291, Section 5 and Appendix A (whitespace removed).
const RFC = {
  plaintext: 'V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  header: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  ciphertext: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
};

describe('Web Push encryption (RFC 8291)', () => {
  it('matches the RFC example byte for byte', async () => {
    const body = await encryptPayload(b64urlDecode(RFC.plaintext), RFC.uaPublic, RFC.auth, {
      asPublic: b64urlDecode(RFC.asPublic),
      asPrivate: b64urlDecode(RFC.asPrivate),
      salt: b64urlDecode(RFC.salt),
    });
    expect(new TextDecoder().decode(b64urlDecode(RFC.plaintext))).toBe('When I grow up, I want to be a watermelon');
    expect(body.length).toBe(86 + b64urlDecode(RFC.ciphertext).length);
    expect(b64urlEncode(body.slice(0, 86))).toBe(RFC.header);
    expect(b64urlEncode(body.slice(86))).toBe(RFC.ciphertext);
  });

  it('uses a fresh key and salt every time when not testing', async () => {
    const a = await encryptPayload(new TextEncoder().encode('hi'), RFC.uaPublic, RFC.auth);
    const b = await encryptPayload(new TextEncoder().encode('hi'), RFC.uaPublic, RFC.auth);
    expect(b64urlEncode(a)).not.toBe(b64urlEncode(b));
  });
});

describe('VAPID (RFC 8292)', () => {
  it('produces a JWT that verifies with the public key, for the push service origin', async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const pub = b64urlEncode((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
    const d = ((await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey).d!;
    const now = Date.UTC(2026, 11, 1);
    const h = await vapidAuthorization('https://web.push.apple.com/QGuQyavXutnMPSbDs1y', { publicKey: pub, privateKey: d, subject: 'mailto:hello@goldentwist.example' }, now);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    expect(m).not.toBeNull();
    expect(m[4]).toBe(pub);
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(m[2]!)));
    expect(claims).toEqual({ aud: 'https://web.push.apple.com', exp: now / 1000 + 12 * 3600, sub: 'mailto:hello@goldentwist.example' });
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, b64urlDecode(m[3]!), new TextEncoder().encode(`${m[1]}.${m[2]}`));
    expect(ok).toBe(true);
  });

  it('only allows real browser push services as endpoints', () => {
    expect(isAllowedPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe(true);
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://evil.example/fcm.googleapis.com')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.example/x')).toBe(false);
    expect(isAllowedPushEndpoint('not a url')).toBe(false);
  });
});
