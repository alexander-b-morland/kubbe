import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: {} }));

import { isPushEndpoint, readPushConfig } from "./config";

// A real pair, made the way `web-push generate-vapid-keys` makes one.
const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = pair.privateKey.export({ format: "jwk" });
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
const keys = { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: jwk.d!, VAPID_SUBJECT: "mailto:someone@example.com" };

describe("whether reminders are set up", () => {
  it("is off with nothing set, or with empty values", () => {
    expect(readPushConfig({})).toBeNull();
    expect(readPushConfig({ VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "", VAPID_SUBJECT: "" })).toBeNull();
  });

  it("is on with a pair of keys and a subject", () => {
    expect(readPushConfig(keys)).toEqual({ publicKey, privateKey: jwk.d, subject: "mailto:someone@example.com" });
    expect(readPushConfig({ ...keys, VAPID_SUBJECT: "https://example.com/contact" })).not.toBeNull();
  });

  it("is off when one is missing or not what it should be, instead of failing later", () => {
    expect(readPushConfig({ ...keys, VAPID_PRIVATE_KEY: undefined })).toBeNull();
    expect(readPushConfig({ ...keys, VAPID_SUBJECT: "someone@example.com" })).toBeNull();
    expect(readPushConfig({ ...keys, VAPID_PUBLIC_KEY: "not a key" })).toBeNull();
    // The two swapped.
    expect(readPushConfig({ ...keys, VAPID_PUBLIC_KEY: keys.VAPID_PRIVATE_KEY, VAPID_PRIVATE_KEY: keys.VAPID_PUBLIC_KEY })).toBeNull();
  });
});

describe("where the server is willing to send", () => {
  it("takes the push services browsers use", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-db5p.notify.windows.com/w/?token=abc",
      "https://web.push.apple.com/abc",
    ]) {
      expect(isPushEndpoint(endpoint, true), endpoint).toBe(true);
    }
  });

  it("refuses anything else, so nobody can make the server call an address they choose", () => {
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.example/abc",
      "https://evil.example/fcm.googleapis.com",
      "https://user:pass@fcm.googleapis.com/abc",
      "https://fcm.googleapis.com:8443/abc",
      "https://169.254.169.254/latest/meta-data",
      "http://127.0.0.1:9999/push",
      "http://localhost:5432/",
      "file:///etc/passwd",
      "not an address",
      "",
      null,
      42,
      `https://fcm.googleapis.com/${"a".repeat(1000)}`,
    ]) {
      expect(isPushEndpoint(endpoint, true), String(endpoint).slice(0, 60)).toBe(false);
    }
  });

  it("takes a stand-in on this machine outside production only, for the tests", () => {
    expect(isPushEndpoint("http://127.0.0.1:9999/push/abc", false)).toBe(true);
    expect(isPushEndpoint("http://127.0.0.1:9999/push/abc", true)).toBe(false);
    expect(isPushEndpoint("http://10.0.0.5:9999/push/abc", false)).toBe(false);
  });
});
