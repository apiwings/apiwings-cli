import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { ApiWings, ApiWingsError } from "@apiwings/sdk";

const PLATFORMS = ["bluesky", "linkedin", "instagram", "facebook", "threads", "tiktok", "youtube", "x", "pinterest"];
const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", mov: "video/quicktime",
};

export interface Io { out: (s: string) => void; err: (s: string) => void }
export interface RunOptions { fetch?: typeof fetch }

const HELP = `apiwings: publish to many networks with one command

Usage
  apiwings post "text" --to linkedin,x [--media ./v.mp4]... [--media-url https://…]... [--profile ID] [--schedule ISO]
  apiwings post get <post-id>
  apiwings accounts [--profile ID]
  apiwings profiles
  apiwings usage [--month YYYY-MM] [--profile ID]                    publications, video posts, X cost and accounts in a month (UTC)
  apiwings connect <network> --profile ID [--redirect-url URL]      (bluesky: --identifier HANDLE, password in APIWINGS_BLUESKY_APP_PASSWORD)
  apiwings webhooks                                                   your webhooks
  apiwings webhooks deliveries <webhook-id> [--limit N]               last 30 days of deliveries, newest first
  apiwings webhooks test <webhook-id>                                 send a webhook.test event
  apiwings webhooks redeliver <webhook-id> <delivery-id>              send a delivery again (same id and body)

Environment
  APIWINGS_API_KEY    your key (aw_live_… or aw_test_…), required
  APIWINGS_PROFILE    default profile id (otherwise the only profile of the account)
  APIWINGS_BASE_URL   API address (default https://api.apiwings.com)

Options
  --json              machine-readable output (for agents and scripts)
  --account ID        account to use when the profile has several of the same network
  --key KEY           idempotency key (reuse it to retry without posting twice)
  -h, --help
`;

/** Runs the CLI; returns the exit code (0 ok, 1 API or usage error). */
export async function run(argv: string[], env: Record<string, string | undefined>, io: Io, opts: RunOptions = {}): Promise<number> {
  const fetchFn = opts.fetch ?? fetch;
  let json = false;
  try {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        to: { type: "string" }, media: { type: "string", multiple: true }, "media-url": { type: "string", multiple: true },
        profile: { type: "string" }, schedule: { type: "string" }, account: { type: "string" }, key: { type: "string" },
        "redirect-url": { type: "string" }, identifier: { type: "string" }, month: { type: "string" }, limit: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
      },
    });
    json = !!values.json;
    const [cmd, ...rest] = positionals;
    if (values.help || !cmd || cmd === "help") { io.out(HELP); return cmd || values.help ? 0 : 1; }
    if (!env.APIWINGS_API_KEY) throw new UsageError("APIWINGS_API_KEY is not set. Create a key in the dashboard and export it.");
    const aw = new ApiWings({ apiKey: env.APIWINGS_API_KEY, baseUrl: env.APIWINGS_BASE_URL, fetch: fetchFn });
    const print = (data: unknown, human: () => string) => io.out(json ? JSON.stringify(data, null, 2) : human());

    const profileId = async () => {
      const id = values.profile ?? env.APIWINGS_PROFILE;
      if (id) return id;
      const list = (await aw.profiles.list()) as unknown as { data: { id: string }[] };
      if (list.data.length === 1) return list.data[0]!.id;
      throw new UsageError(list.data.length ? "You have several profiles: pass --profile ID or set APIWINGS_PROFILE (see `apiwings profiles`)." : "No profiles yet: create one in the dashboard.");
    };

    if (cmd === "profiles") {
      const r = (await aw.profiles.list()) as unknown as { data: { id: string; name?: string | null; external_id?: string | null }[] };
      print(r, () => r.data.map((p) => `${p.id}  ${p.name ?? p.external_id ?? ""}`).join("\n") || "No profiles.");
    } else if (cmd === "accounts") {
      const r = (await aw.profiles.accounts(await profileId())) as unknown as { data: { id: string; platform: string; display_name?: string | null; status: string }[] };
      print(r, () => r.data.map((a) => `${a.id}  ${a.platform.padEnd(10)} ${a.status.padEnd(8)} ${a.display_name ?? ""}`).join("\n") || "No connected accounts.");
    } else if (cmd === "usage") {
      // Whole account unless --profile is given (APIWINGS_PROFILE is not applied here)
      const r = (await aw.usage.get({ month: values.month, profile_id: values.profile })) as unknown as UsageView;
      print(r, () => describeUsage(r));
    } else if (cmd === "connect") {
      const platform = rest[0];
      if (!platform || !PLATFORMS.includes(platform)) throw new UsageError(`Usage: apiwings connect <${PLATFORMS.join("|")}> --profile ID`);
      const password = env.APIWINGS_BLUESKY_APP_PASSWORD;
      const body = {
        redirect_url: values["redirect-url"],
        ...(platform === "bluesky" && values.identifier && password ? { bluesky: { identifier: values.identifier, app_password: password } } : {}),
      };
      const r = (await aw.profiles.connect(await profileId(), platform, body as never)) as unknown as { url?: string; account?: { id: string } };
      print(r, () => (r.url ? `Open this link to connect ${platform}:\n${r.url}` : `Connected ${platform}${r.account ? `: ${r.account.id}` : ""}`));
    } else if (cmd === "webhooks") {
      const [sub, id, deliveryId] = rest;
      if (!sub) {
        const r = (await aw.webhooks.list()) as unknown as { data: { id: string; url: string; events: string[] }[] };
        print(r, () => r.data.map((w) => `${w.id}  ${w.url}  ${w.events.join(",")}`).join("\n") || "No webhooks.");
      } else if (sub === "deliveries" && id) {
        const r = (await aw.webhooks.deliveries(id, values.limit ? { limit: Number(values.limit) } : undefined)) as unknown as { data: DeliveryView[] };
        print(r, () => r.data.map(describeDelivery).join("\n") || "No deliveries in the last 30 days.");
      } else if (sub === "test" && id) {
        const r = (await aw.webhooks.test(id)) as unknown as DeliveryView;
        print(r, () => `Test event queued: ${r.id}\nCheck it: apiwings webhooks deliveries ${id}`);
      } else if (sub === "redeliver" && id && deliveryId) {
        const r = (await aw.webhooks.redeliver(id, deliveryId)) as unknown as DeliveryView;
        print(r, () => `Redelivery queued: ${r.id}`);
      } else {
        throw new UsageError("Usage: apiwings webhooks [deliveries <webhook-id> | test <webhook-id> | redeliver <webhook-id> <delivery-id>]");
      }
    } else if (cmd === "post" && rest[0] === "get") {
      if (!rest[1]) throw new UsageError("Usage: apiwings post get <post-id>");
      const r = (await aw.posts.get(rest[1])) as unknown as PostView;
      print(r, () => describePost(r));
    } else if (cmd === "post") {
      const text = rest[0];
      if (!text) throw new UsageError('Usage: apiwings post "text" --to linkedin,x');
      const to = (values.to ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!to.length) throw new UsageError("--to is required, e.g. --to linkedin,x");
      const bad = to.filter((p) => !PLATFORMS.includes(p));
      if (bad.length) throw new UsageError(`Unknown network: ${bad.join(", ")}. Use: ${PLATFORMS.join(", ")}`);
      const media: string[] = [];
      for (const file of values.media ?? []) media.push(await upload(aw, fetchFn, file));
      const created = (await aw.posts.create({
        profile_id: await profileId(), content: text, media, ...(values["media-url"]?.length ? { media_urls: values["media-url"] } : {}),
        platforms: to.map((platform) => ({ platform, ...(values.account ? { account_id: values.account } : {}) })),
        ...(values.schedule ? { scheduled_at: new Date(values.schedule).toISOString() } : {}),
        idempotency_key: values.key ?? randomUUID(),
      } as never)) as unknown as PostView;
      print(created, () => describePost(created) + `\nCheck later: apiwings post get ${created.id}`);
    } else {
      throw new UsageError(`Unknown command "${cmd}". Run apiwings --help`);
    }
    return 0;
  } catch (e) {
    const code = e instanceof ApiWingsError ? e.code : e instanceof UsageError ? "usage" : "error";
    const msg = e instanceof ApiWingsError
      ? `${e.message}${e.platformMessage ? ` (platform: ${e.platformMessage})` : ""}${e.requestId ? ` [request ${e.requestId}]` : ""}`
      : e instanceof Error ? e.message : String(e);
    io.err(json ? JSON.stringify({ code, error: msg }) : `Error (${code}): ${msg}`);
    return 1;
  }
}

class UsageError extends Error {}

interface PostView {
  id: string; status?: string; scheduled_at?: string | null;
  platforms?: { platform: string; status: string; url?: string | null; visibility?: string | null; error?: { code?: string; error?: string } | null }[];
}

interface UsageView {
  month: string; posts: { total: number; published: number; failed: number };
  by_platform: { platform: string; published: number; failed: number; video_posts: number; platform_cost_usd: number }[];
  connected_accounts: { total: number; by_platform: { platform: string; total: number }[] };
  platform_cost_usd_total: number; spend_cap_usd: number;
}

function describeUsage(u: UsageView): string {
  const rows = u.by_platform.map((p) =>
    `  ${p.platform.padEnd(10)} ${String(p.published).padStart(6)} published ${String(p.failed).padStart(5)} failed ${String(p.video_posts).padStart(5)} video${p.platform_cost_usd ? `  ${p.platform_cost_usd} USD` : ""}`);
  const accounts = u.connected_accounts.by_platform.map((a) => `${a.platform} ${a.total}`).join(", ");
  return [
    `Usage ${u.month} (UTC): ${u.posts.total} publications (${u.posts.published} published, ${u.posts.failed} failed)`,
    ...rows,
    `Paid networks (X): ${u.platform_cost_usd_total} USD of a ${u.spend_cap_usd} USD monthly cap`,
    `Connected accounts now: ${u.connected_accounts.total}${accounts ? ` (${accounts})` : ""}`,
  ].join("\n");
}

function describePost(p: PostView): string {
  const head = `Post ${p.id}${p.status ? ` · ${p.status}` : ""}${p.scheduled_at ? ` · scheduled ${p.scheduled_at}` : ""}`;
  const lines = (p.platforms ?? []).map((t) => {
    const err = t.error ? `${t.error.code}: ${t.error.error}` : "";
    return `  ${t.platform.padEnd(10)} ${t.status}${t.visibility ? ` (${t.visibility})` : ""}${t.url ? ` ${t.url}` : ""}${err ? ` — ${err}` : ""}`;
  });
  return [head, ...lines].join("\n");
}

async function upload(aw: ApiWings, fetchFn: typeof fetch, file: string): Promise<string> {
  const mime = MIME_BY_EXT[file.split(".").pop()?.toLowerCase() ?? ""];
  if (!mime) throw new UsageError(`Unsupported file type for ${basename(file)}; use ${Object.keys(MIME_BY_EXT).join(", ")}`);
  const body = await readFile(file);
  const up = (await aw.media.create({ mime, bytes: body.byteLength } as never)) as unknown as { id: string; upload_url: string };
  const res = await fetchFn(up.upload_url, { method: "PUT", headers: { "content-type": mime }, body });
  if (!res.ok) throw new Error(`Upload of ${basename(file)} failed (${res.status})`);
  return up.id;
}

interface DeliveryView { id: string; event: string; status: string; attempts: number; last_status_code: number | null; last_error: string | null; created_at: string; next_attempt_at: string | null }
function describeDelivery(d: DeliveryView) {
  const last = d.last_status_code != null ? `HTTP ${d.last_status_code}` : d.last_error ?? "";
  const next = d.next_attempt_at ? ` next ${d.next_attempt_at}` : "";
  return `${d.id}  ${d.created_at}  ${d.event.padEnd(20)} ${d.status.padEnd(9)} ${d.attempts} attempt${d.attempts === 1 ? "" : "s"}  ${last}${next}`.trimEnd();
}
