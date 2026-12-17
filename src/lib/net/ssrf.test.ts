import { describe, expect, it } from "vitest";
import { isBlockedIp, safeFetch } from "./ssrf";

describe("isBlockedIp", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "198.18.0.1",
    "::1",
    "::",
    "fe80::1",
    "febf::1",
    "fd00::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::a9fe:a9fe",
    "64:ff9b::a9fe:a9fe",
    "2002:a9fe:a9fe::1",
  ])("blocks %s", (ip) => expect(isBlockedIp(ip)).toBe(true));

  it.each([
    "8.8.8.8",
    "93.184.216.34",
    "2606:4700:4700::1111",
    "2002:0808:0808::1",
  ])("allows %s", (ip) => expect(isBlockedIp(ip)).toBe(false));
});

describe("safeFetch", () => {
  it("refuses http and private literals before any request", async () => {
    await expect(safeFetch("http://example.com/")).rejects.toThrow();
    await expect(safeFetch("https://169.254.169.254/latest")).rejects.toThrow();
    await expect(safeFetch("https://[::1]:3000/")).rejects.toThrow();
  });

  it("refuses a name that resolves to loopback", async () => {
    await expect(
      safeFetch("https://localhost/", { signal: AbortSignal.timeout(5_000) }),
    ).rejects.toThrow();
  });
});
