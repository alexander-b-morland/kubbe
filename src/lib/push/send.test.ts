import { createECDH, createPublicKey, createVerify, generateKeyPairSync, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
// The package web-push encrypts with. Here it decrypts, as the browser would.
import ece from "http_ece";

vi.mock("@/lib/env", () => ({ env: {} }));

import { sendPush } from "./send";

// The app's keys, made the way `web-push generate-vapid-keys` makes them.
const jwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
const config = {
  publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url"),
  privateKey: jwk.d!,
  subject: "mailto:someone@example.com",
};

// A browser: its key pair and its secret.
const browser = createECDH("prime256v1");
browser.generateKeys();
const auth = randomBytes(16).toString("base64url");
const target = { endpoint: "https://fcm.googleapis.com/fcm/send/abc123", p256dh: browser.getPublicKey().toString("base64url"), auth };
const message = { title: "Kollektivet", body: "You cook today at 18:00: Tacos.", url: "/dinner/1", tag: "dinner:1:cook" };

function answerWith(status: number) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(null, { status });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("handing a reminder to a push service", () => {
  it("posts it signed with the app's key and readable only by that browser", async () => {
    const calls = answerWith(201);
    expect(await sendPush(config, target, message, 3600)).toBe("ok");
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe(target.endpoint);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    const headers = init.headers as Record<string, string>;
    expect(headers["Content-Encoding"]).toBe("aes128gcm");
    expect(String(headers.TTL)).toBe("3600");

    // The signature: a token for this push service, signed by the private key.
    const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(headers.Authorization)!;
    expect(key).toBe(config.publicKey);
    const [head, claims, signature] = token.split(".");
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({ aud: "https://fcm.googleapis.com", sub: config.subject });
    const verifier = createVerify("SHA256").update(`${head}.${claims}`);
    const publicKey = createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, format: "jwk" });
    expect(verifier.verify({ key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);

    // The body: nothing readable in it, and the browser's key opens it.
    const body = Buffer.from(init.body as Uint8Array);
    expect(body.toString("latin1")).not.toContain("Tacos");
    const plain = ece.decrypt(body, { version: "aes128gcm", privateKey: browser, authSecret: auth });
    expect(JSON.parse(plain.toString("utf8"))).toEqual(message);
  });

  it("keeps the time a reminder is held for a phone that is off between a minute and a day", async () => {
    const calls = answerWith(201);
    await sendPush(config, target, message, 5);
    await sendPush(config, target, message, 500_000);
    expect(calls.map((call) => String((call.init.headers as Record<string, string>).TTL))).toEqual(["60", "86400"]);
  });

  it("says a subscription is gone when the push service no longer knows it", async () => {
    answerWith(410);
    expect(await sendPush(config, target, message, 60)).toBe("gone");
    answerWith(404);
    expect(await sendPush(config, target, message, 60)).toBe("gone");
  });

  it("says it failed on anything else, without logging where it was sent", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    answerWith(500);
    expect(await sendPush(config, target, message, 60)).toBe("failed");
    vi.stubGlobal("fetch", async () => {
      throw new Error(`connect ECONNREFUSED ${target.endpoint}`);
    });
    expect(await sendPush(config, target, message, 60)).toBe("failed");
    expect(logged).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/abc123|googleapis/);
  });

  it("never calls an address that is not a push service, whatever a row holds", async () => {
    const calls = answerWith(201);
    expect(await sendPush(config, { ...target, endpoint: "https://internal.example/admin" }, message, 60)).toBe("gone");
    expect(calls).toHaveLength(0);
  });
});
