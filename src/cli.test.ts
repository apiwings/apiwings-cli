import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "./cli.js";

const P1 = "11111111-1111-4111-8111-111111111111";
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
function setup(routes: (method: string, url: string, body: any) => Response, env: Record<string, string> = { APIWINGS_API_KEY: "aw_test_k", APIWINGS_BASE_URL: "https://api.test" }) {
  const calls: { method: string; url: string; body: any }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method: init.method ?? "GET", url, body });
    return routes(init.method ?? "GET", url, body);
  }) as unknown as typeof fetch;
  const out: string[] = []; const err: string[] = [];
  const go = (...argv: string[]) => run(argv, env, { out: (s) => out.push(s), err: (s) => err.push(s) }, { fetch: fetchFn });
  return { calls, out, err, go };
}

describe("apiwings CLI", () => {
  it("post: uses the only profile, sends an idempotency key and prints the targets", async () => {
    const { go, calls, out } = setup((m, url) =>
      url.endsWith("/v1/profiles") ? json({ data: [{ id: P1 }] })
      : m === "POST" ? json({ id: "p1", status: "queued", platforms: [{ platform: "x", status: "pending" }, { platform: "linkedin", status: "pending" }] }, 202)
      : json({}));
    expect(await go("post", "hello", "--to", "linkedin,x")).toBe(0);
    const post = calls.find((c) => c.url.endsWith("/v1/posts"))!;
    expect(post.body).toMatchObject({ profile_id: P1, content: "hello", platforms: [{ platform: "linkedin" }, { platform: "x" }] });
    expect(post.body.idempotency_key).toMatch(/[0-9a-f-]{36}/);
    expect(out.join("\n")).toContain("Post p1");
    expect(out.join("\n")).toContain("apiwings post get p1");
  });

  it("post: uploads --media files and passes --media-url, --account, --schedule and --key", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cli-")), "v.mp4");
    writeFileSync(file, Buffer.from([1, 2]));
    const { go, calls } = setup((m, url) =>
      url.endsWith("/v1/media") ? json({ id: "m1", upload_url: "https://s3.test/put" }, 201)
      : url.startsWith("https://s3.test") ? new Response(null, { status: 200 })
      : json({ id: "p2", platforms: [] }, 202));
    expect(await go("post", "hi", "--to", "x", "--profile", P1, "--media", file, "--media-url", "https://e.com/a.png", "--account", P1, "--schedule", "2030-01-01T10:00:00Z", "--key", "k1")).toBe(0);
    expect(calls[0]!.body).toEqual({ mime: "video/mp4", bytes: 2 });
    expect(calls[1]).toMatchObject({ method: "PUT", url: "https://s3.test/put" });
    expect(calls[2]!.body).toMatchObject({
      media: ["m1"], media_urls: ["https://e.com/a.png"], platforms: [{ platform: "x", account_id: P1 }],
      scheduled_at: "2030-01-01T10:00:00.000Z", idempotency_key: "k1",
    });
  });

  it("post get and accounts print readable lines; --json prints the raw response", async () => {
    const { go, out } = setup((m, url) =>
      url.includes("/accounts") ? json({ data: [{ id: "a1", platform: "bluesky", status: "active", display_name: "me" }] })
      : json({ id: "p1", status: "done", platforms: [{ platform: "x", status: "published", url: "https://x.com/1", visibility: "public" }] }));
    expect(await go("post", "get", "p1")).toBe(0);
    expect(out[0]).toContain("x          published (public) https://x.com/1");
    expect(await go("accounts", "--profile", P1)).toBe(0);
    expect(out[1]).toContain("bluesky");
    expect(await go("accounts", "--profile", P1, "--json")).toBe(0);
    expect(JSON.parse(out[2]!).data[0].id).toBe("a1");
  });

  it("usage: whole account by default, --month and --profile narrow it", async () => {
    const usage = {
      month: "2026-10", posts: { total: 3, published: 2, failed: 1 },
      by_platform: [{ platform: "x", published: 2, failed: 1, video_posts: 1, platform_cost_usd: 0.03 }],
      connected_accounts: { total: 2, by_platform: [{ platform: "linkedin", total: 1 }, { platform: "x", total: 1 }] },
      platform_cost_usd_total: 0.03, spend_cap_usd: 5,
    };
    const { go, out, calls } = setup(() => json(usage), { APIWINGS_API_KEY: "aw_test_k", APIWINGS_BASE_URL: "https://api.test", APIWINGS_PROFILE: P1 });
    expect(await go("usage", "--month", "2026-10")).toBe(0);
    expect(calls[0]!.url).toBe("https://api.test/v1/usage?month=2026-10");
    expect(out[0]).toContain("Usage 2026-10 (UTC): 3 publications (2 published, 1 failed)");
    expect(out[0]).toContain("0.03 USD of a 5 USD monthly cap");
    expect(out[0]).toContain("Connected accounts now: 2 (linkedin 1, x 1)");
    expect(await go("usage", "--profile", P1, "--json")).toBe(0);
    expect(calls[1]!.url).toBe(`https://api.test/v1/usage?profile_id=${P1}`);
    expect(JSON.parse(out[1]!).posts.total).toBe(3);
  });

  it("webhooks: list, deliveries, test and redeliver", async () => {
    const W = "22222222-2222-4222-8222-222222222222";
    const D = "33333333-3333-4333-8333-333333333333";
    const delivery = { id: D, webhook_id: W, event: "post.published", status: "pending", attempts: 2, last_status_code: 500, last_error: "HTTP 500", created_at: "2026-11-26T10:00:00.000Z", next_attempt_at: "2026-11-26T10:06:00.000Z", delivered_at: null, payload: {} };
    const { go, out, calls } = setup((method, url) => {
      if (url.endsWith("/v1/webhooks")) return json({ data: [{ id: W, url: "https://example.com/hook", events: ["post.published"], created_at: "2026-11-26T09:00:00.000Z" }] });
      if (url.includes("/deliveries?")) return json({ data: [delivery], next_before: null });
      return json(delivery, 202);
    });
    expect(await go("webhooks")).toBe(0);
    expect(out[0]).toBe(`${W}  https://example.com/hook  post.published`);
    expect(await go("webhooks", "deliveries", W, "--limit", "5")).toBe(0);
    expect(calls[1]!.url).toBe(`https://api.test/v1/webhooks/${W}/deliveries?limit=5`);
    expect(out[1]).toContain("pending   2 attempts  HTTP 500 next 2026-11-26T10:06:00.000Z");
    expect(await go("webhooks", "test", W)).toBe(0);
    expect(calls[2]).toMatchObject({ method: "POST", url: `https://api.test/v1/webhooks/${W}/test` });
    expect(await go("webhooks", "redeliver", W, D)).toBe(0);
    expect(calls[3]).toMatchObject({ method: "POST", url: `https://api.test/v1/webhooks/${W}/deliveries/${D}/redeliver` });
    expect(await go("webhooks", "redeliver", W)).toBe(1);
  });

  it("connect prints the hosted link", async () => {
    const { go, out, calls } = setup(() => json({ url: "https://connect.test/x" }));
    expect(await go("connect", "tiktok", "--profile", P1)).toBe(0);
    expect(calls[0]!.url).toBe(`https://api.test/v1/profiles/${P1}/connect/tiktok`);
    expect(out[0]).toContain("https://connect.test/x");
  });

  it("API errors exit 1 with the code; --json errors are JSON", async () => {
    const { go, err } = setup(() => json({ code: "validation_failed", error: "too long" }, 400));
    expect(await go("post", "x", "--to", "x", "--profile", P1)).toBe(1);
    expect(err[0]).toBe("Error (validation_failed): too long");
    expect(await go("post", "x", "--to", "x", "--profile", P1, "--json")).toBe(1);
    expect(JSON.parse(err[1]!)).toEqual({ code: "validation_failed", error: "too long" });
  });

  it("usage errors: missing key, unknown network, several profiles, no command", async () => {
    expect(await setup(() => json({}), {}).go("accounts")).toBe(1);
    const a = setup(() => json({}));
    expect(await a.go("post", "x", "--to", "myspace", "--profile", P1)).toBe(1);
    expect(a.err[0]).toContain("Unknown network: myspace");
    const b = setup(() => json({ data: [{ id: "1" }, { id: "2" }] }));
    expect(await b.go("accounts")).toBe(1);
    expect(b.err[0]).toContain("several profiles");
    const c = setup(() => json({}));
    expect(await c.go()).toBe(1);
    expect(c.out[0]).toContain("Usage");
    expect(await c.go("--help")).toBe(0);
  });
});
