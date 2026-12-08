# @apiwings/cli

Publish to Instagram, Facebook, Threads, LinkedIn, TikTok, YouTube, Bluesky, X and Pinterest from the terminal, a script or an AI agent, with [APIWings](https://apiwings.com).

```bash
npm install -g @apiwings/cli

export APIWINGS_API_KEY=aw_test_...                       # from the dashboard; a test key posts nothing

apiwings post "Hello" --to linkedin,bluesky --media ./photo.jpg
apiwings post get <post-id>
apiwings accounts
apiwings connect tiktok --profile <profile-id>
```

| Command | What it does |
|---|---|
| `apiwings post "text" --to x,linkedin [--media ./file]... [--media-url https://…]... [--schedule ISO]` | Publish or schedule a post |
| `apiwings post get <post-id>` | Status, URL, visibility and error per network |
| `apiwings accounts [--profile ID]` / `apiwings profiles` | Connected accounts and profiles |
| `apiwings connect <network> --profile ID` | Link for the user to connect an account |
| `apiwings usage [--month YYYY-MM]` | Publications, video posts, X cost and accounts in a month |
| `apiwings webhooks [deliveries\|test\|redeliver]` | Check and retry your webhooks |

`--json` on any command gives machine-readable output and errors (exit code 1 on failure), which is what agents and scripts should use. `apiwings --help` lists every option.

Environment: `APIWINGS_API_KEY` (required), `APIWINGS_BASE_URL` (default `https://api.apiwings.com`), and `APIWINGS_PROFILE` (default profile id).

Documentation: [quickstart](https://apiwings.com/docs/quickstart) · support@apiwings.com

MIT License · LV Tech Labs, S.L.U.
