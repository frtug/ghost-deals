# Ghost Game Deals

A TypeScript app that collects Steam specials and Epic Games Store free games. It can run locally or deploy with AWS SAM as an IAM-authenticated HTTP API backed by DynamoDB.

## Run locally

```sh
npm install
npm run dev
```

The checker calls the public Steam featured-categories endpoint and Epic's free-games catalog. If one store is temporarily unavailable, results from the other store are still shown. A run fails only when both collectors fail.

Local runs save the deal snapshot to `data/deals.json`. Set `DEALS_FILE=/path/to/file.json` to store it elsewhere. To post new and changed deals to Discord, set `DISCORD_WEBHOOK_URL` in `.env`. If the webhook is absent, local reporting still works and notifications are skipped.

## Deploy with AWS SAM

Requirements: AWS CLI, AWS SAM CLI, Node.js 24, and AWS credentials configured for the account and region where you want to deploy.

From this project directory:

```sh
sam validate --lint
npm run typecheck
npm run sam:build
sam deploy --guided
```

The template creates a Lambda function, an IAM-authenticated `GET /deals` HTTP API route, and a DynamoDB table for the deal snapshot. The table is retained if the CloudFormation stack is deleted. The Lambda role can read and write only that table. The API is not public: callers need AWS IAM permission to invoke it.

During guided deployment, `DiscordWebhookUrl` is optional. Leave it blank to deploy without Discord notifications. If you enter a webhook URL, do not save it in a local deployment configuration file or commit it. For production use, store the webhook in AWS Secrets Manager rather than as a deployment parameter.

SAM build uses the project's local `esbuild` dependency. Use `npm run sam:build` so npm adds `node_modules/.bin` to the command path.

## Development

```sh
npm run typecheck
npm run build
```

`src/collectors/` contains the store-specific HTTP collectors. `src/services/deals.ts` defines the shared deal shape and normalization. `src/database/dynamodb.ts` uses DynamoDB when `DEALS_TABLE_NAME` is set and falls back to the local JSON snapshot otherwise.

## Notes

- Store APIs and their response shapes can change; collector failures include the HTTP status where available.
- Deal availability is based on the India storefront for both Steam and Epic. Prices are shown in INR first, with the US storefront's USD price alongside when available. These are regional prices, not currency conversions.
