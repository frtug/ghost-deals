# Ghost Game Deals

A Discord bot on AWS Lambda that checks game stores every 12 hours and posts:

- 🎁 **free-to-keep games** (Steam 100%-off giveaways, Epic weekly freebies, any console giveaway)
- 🔥 **paid games discounted by more than 60%**

Deals go to **two Discord channels**, each with its own webhook:

| Channel | Stores | Webhook variable |
| --- | --- | --- |
| 👻 PC deals | Steam, Epic Games Store | `DISCORD_WEBHOOK_URL` |
| 🎮 Console deals | Xbox (India + US prices), Nintendo eShop (US prices; there is no Indian eShop) | `DISCORD_CONSOLE_WEBHOOK_URL` |

A channel without a webhook is skipped. Every store is still checked, so the public API always has the full list. PlayStation is not supported yet (see Notes).

Each game is posted **once**. The bot remembers every game it posts and does not post it again for 30 days. On PC, the same game on Steam and Epic counts as one game. On consoles, each platform counts separately: Hades on Xbox and Hades on Switch are two posts, because each one reaches different players. The one exception to the 30-day rule is a game that goes from discounted to free, which is worth a new post.

## How it works

| Step | Where |
| --- | --- |
| Steam: store search (`specials`, games only, top 100 by relevance) + free-to-keep search, India and US prices | `src/collectors/steam.ts` |
| Epic: `freeGamesPromotions` feed, keeps only offers live right now | `src/collectors/epic.ts` |
| Xbox: public xbox.com "Sales & Specials" page (en-IN, plus en-US for USD), games only | `src/collectors/xbox.ts` |
| Nintendo: public nintendo.com "Sales & deals" page (US), games and bundles only, no DLC | `src/collectors/nintendo.ts` |
| Filter (free or >60% off), one entry per game (per platform on consoles), free first | `src/services/deals.ts` |
| Skip anything posted within the cooldown | `src/database/history.ts` |
| Discord embeds (10 per message, rate-limit aware, `@mentions` disabled) | `src/services/discord.ts` |
| Posted history: DynamoDB on Lambda, JSON file locally | `src/database/dynamodb.ts`, `src/database/localStore.ts` |
| Latest deal list for the public API (saved every run) | `src/database/snapshot.ts` |

Every Discord message is recorded as soon as it is accepted. If Discord fails halfway through, the next run posts only the games that never went out. If one store is down, the others are still posted. If one channel's webhook is broken, the other channel still posts. A run fails only when every store is down, or a webhook rejects the post; either way the failure shows up in Lambda's error metrics.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `DISCORD_WEBHOOK_URL` | — | PC channel webhook (Steam and Epic). Without it, that channel is skipped and nothing is recorded for it. |
| `DISCORD_CONSOLE_WEBHOOK_URL` | — | Console channel webhook (Xbox and Nintendo). |
| `MIN_DISCOUNT_PERCENT` | `60` | Paid games must be discounted by *more than* this. |
| `REPOST_COOLDOWN_DAYS` | `30` | Days before the same game may be posted again. |
| `MAX_POSTS_PER_RUN` | `25` | Cap per channel per run. The rest are posted on the next run. |
| `DEALS_TABLE_NAME` | — | DynamoDB table (set by SAM). Unset → local files `data/posted-deals.json` and `data/deals-snapshot.json` (`DEALS_FILE` / `DEALS_SNAPSHOT_FILE` override). |

## Run locally

```sh
npm install
npm run dev:dry   # print what qualifies right now, post nothing
npm run dev       # post to the webhooks set in .env
```

## Tests

```sh
npm test            # unit + end-to-end, fully offline (network is mocked)
npm run test:live   # smoke test against the real Steam, Epic, Xbox and Nintendo stores
```

The end-to-end tests run the real handler against fake stores and fake Discord webhooks. They cover:

- no repeats across runs, the cross-store duplicate on PC, and per-platform posts on consoles
- PC and console deals going to the right channel and never mixed
- a broken console webhook not blocking PC posts
- discount → free re-posts and the cooldown expiring
- stores down, Discord failing mid-run, the per-channel cap and missing webhooks
- Discord embed limits
- the public `GET /deals`: served from the saved list, filters, bad input and errors

Run `npm run test:live` before deploying to catch store page changes.

## Deploy with AWS SAM

```sh
sam validate --lint
npm run sam:build   # typecheck + tests + sam build
sam deploy --guided   # asks for DiscordWebhookUrl and DiscordConsoleWebhookUrl
```

The template creates the Lambda (12-hour schedule), a DynamoDB table (posted-games history with TTL, plus the latest deal list), and a public `GET /deals` API. Deploy settings:

| Parameter | Default | Meaning |
| --- | --- | --- |
| `DiscordWebhookUrl` / `DiscordConsoleWebhookUrl` | blank | Discord channels. Blank turns that channel off. |
| `AllowedOrigins` | `*` | Websites allowed to call the API from a browser (CORS), comma-separated, e.g. `https://mysite.com`. |
| `ApiRateLimitPerSecond` / `ApiBurstLimit` | `5` / `20` | Requests allowed per second, and in short bursts. Extra requests get HTTP 429. |

## Public API: `GET /deals`

Anyone can call it, from a browser, another service or `curl`, with no key. It is read-only and never posts to Discord.

```sh
curl https://<api-id>.execute-api.<region>.amazonaws.com/deals
```

It returns the deal list saved by the last scheduled run (every 12 hours), so responses are fast and a busy website never triggers store scraping. Deals whose offer has ended are left out. Responses can be cached for 5 minutes. Only on the very first request after a fresh deploy, before any scheduled run, does it check the stores once and save the result.

Every deal has a `type`: `"pc"` (Steam, Epic) or `"console"` (Xbox, Nintendo).

| Query | Example | Meaning |
| --- | --- | --- |
| `type` | `?type=pc` | `pc` (Steam + Epic) or `console` (Xbox + Nintendo). `channel` works as an older alias. |
| `store` | `?store=Steam,Xbox` | One or more of `Steam`, `Epic`, `Xbox`, `Nintendo` (case-insensitive). |
| `free` | `?free=true` | `true`: only free-to-keep games. `false`: only discounted ones. |

Filters combine:

| You want | Call |
| --- | --- |
| All PC deals | `/deals?type=pc` |
| Only Steam | `/deals?type=pc&store=Steam` (or just `?store=Steam`) |
| All console deals | `/deals?type=console` |
| Only Xbox | `/deals?type=console&store=Xbox` |
| Free console games | `/deals?type=console&free=true` |

Typos and impossible combinations return HTTP 400 with a message instead of a wrong list: an unknown parameter, `?type=pc&store=Xbox` ("Xbox is a console store"), an unknown store.

```json
{
  "status": "ok",
  "updatedAt": "2026-12-17T05:30:00.000Z",
  "filters": { "type": "pc", "stores": ["Steam"] },
  "count": 1,
  "counts": { "total": 1, "pc": 1, "console": 0, "free": 0, "byStore": { "Steam": 1, "Epic": 0, "Xbox": 0, "Nintendo": 0 } },
  "deals": [{
    "id": "2208920", "store": "Steam", "type": "pc", "title": "Assassin's Creed Valhalla",
    "url": "https://store.steampowered.com/app/2208920/", "imageUrl": "https://…/header.jpg",
    "regularPrice": "₹2,999.00", "salePrice": "₹299.00", "regularPriceUSD": "$59.99", "salePriceUSD": "$5.99",
    "discountPercent": 90, "isFree": false, "endsAt": "2026-12-20T17:00:00.000Z"
  }]
}
```

`counts` describes the filtered list. Fields that a store doesn't provide are left out: Nintendo has no `regularPrice`/`salePrice` (India), and `endsAt`/`platforms` (e.g. `["Xbox Series X|S", "PC"]` on console deals) are optional. Errors: `400` for a bad filter, `429` when rate-limited, `503` if the list is temporarily unavailable.

From a web page:

```js
const { deals } = await fetch("https://<api-id>.execute-api.<region>.amazonaws.com/deals?free=true").then((r) => r.json());
```

Upgrading from the previous version is safe. On the first run, games in the old `CURRENT_SNAPSHOT` item are treated as already posted, so your channel is not flooded with repeats.

Do not commit the webhook URLs. For production, store them in AWS Secrets Manager.

## Notes

- **Store pages can change.** Xbox and Nintendo are read from the data embedded in their public sales pages. If either site is redesigned, that collector fails with a clear error ("…no longer contains product data"), and the other stores keep posting. `npm run test:live` catches this before a deploy.
- **The console stores only list the deals on their sales pages:** about 25 on Xbox and about 95 on Nintendo. These are the deals each store chooses to feature, not every discounted game.
- **PlayStation is not included.** The PlayStation Store's deals page loads its list in the browser from Sony's private API; there is no public page or API with prices to read. Adding it means either a third-party price API with your own key, or Sony's private web API, which is unofficial and can break or be blocked at any time.

## Automatic deploys

[`deploy.yml`](.github/workflows/deploy.yml) runs on GitHub Actions:

- **Pull request to `main`:** typecheck and tests only.
- **Push to `main`:** typecheck and tests, then `sam build`, `sam deploy` and a check of the live API. If a test fails, nothing is deployed. If the deploy fails, CloudFormation rolls back.

GitHub signs in to AWS with short-lived credentials, so no AWS keys are stored. The Discord webhooks aren't in GitHub either: each deploy keeps the values already in the stack.

One-time setup:

1. Create the AWS role: `aws cloudformation deploy --region ap-south-1 --stack-name github-deploy-role --template-file infra/github-deploy-role.yaml --capabilities CAPABILITY_IAM`
2. Copy the stack's `DeployRoleArn` output into a GitHub repository secret named `AWS_DEPLOY_ROLE_ARN`.

To change a webhook, run `sam deploy --guided` on your own machine.
