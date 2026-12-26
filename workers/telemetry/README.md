# ChunZen telemetry Worker

1. Enable Workers Analytics Engine in your Cloudflare account. From this directory, use Wrangler with an authenticated account (`wrangler login`). For multiple accounts, set the account ID locally as indicated in `wrangler.toml`. Never commit credentials.
2. Run `wrangler dev` for local checks. Launch the extension host with `CHUNZEN_TELEMETRY_ENDPOINT=http://127.0.0.1:8787/v1/events` to direct events there. An empty value disables the client. VS Code may suppress delivery in extension development mode.
3. Run `wrangler deploy`. After deployment, set `DEFAULT_TELEMETRY_ENDPOINT` in [src/telemetry/index.ts](../../src/telemetry/index.ts) to the Worker’s HTTPS `workers.dev` URL or a custom domain you own, including the `/v1/events` path. Verify routing before publishing the extension. The empty default disables telemetry and the notice unless a test override is set. Keep request logging, tracing and Logpush off. The dataset is created on first write.
4. Use the account's [Analytics Engine SQL API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/) with a read-only Analytics token. See the [SQL reference](https://developers.cloudflare.com/analytics/analytics-engine/sql-reference/).

POST JSON `{"events":[...]}` to `/v1/events`. The [shared schema](../../src/telemetry/schema.ts) accepts 1–20 events within 16 KiB. A valid batch returns 204. Invalid JSON or fields return 400, oversized bodies 413 and other media types 415. No headers or IP addresses are written. This public endpoint cannot authenticate installations. Consider edge rate limits for abuse.

`index1` is the random installation UUID. Blobs 1–7 hold event, extension version, platform, app name, UI language, engine/error type/feature (otherwise empty), and editor version. `double1` is client Unix time in milliseconds. SQL `timestamp` is ingestion time. [Retention is three months](https://developers.cloudflare.com/analytics/analytics-engine/limits/). Sampling, opt-outs and dropped batches limit accuracy. Installations are not people.

## CI deployment

1. Enable Workers Analytics Engine for the target Cloudflare account. Create a dedicated [API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) scoped to that account only. Grant **Account > Workers Scripts > Edit** for deployment and **Account > Account Analytics > Read** for analytics queries. The [Analytics Engine dataset](https://developers.cloudflare.com/analytics/analytics-engine/get-started/) is created automatically on the first write.
2. In the GitHub repository, open **Settings > Secrets and variables > Actions > New repository secret**. Add the token as `CLOUDFLARE_API_TOKEN` and the Cloudflare account ID as `CLOUDFLARE_ACCOUNT_ID`. Leave `account_id` commented out in `wrangler.toml`. The [Wrangler action](https://github.com/cloudflare/wrangler-action) supplies the account ID and installs the pinned CLI.
3. GitHub requires the [workflow file on the default branch](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) before manual runs are available. To deploy before merging the feature, land the workflow file on `main` first. That push also triggers deployment, which requires the Worker and its shared schema on `main` to succeed.
4. Open **Actions > Deploy Telemetry Worker > Run workflow**, select a trusted branch such as `feat/telemetry`, then click **Run workflow**. This deploys to the same Worker as `main`. Copy the HTTPS `workers.dev` URL from the deploy step and verify it belongs to your account.
5. Set `DEFAULT_TELEMETRY_ENDPOINT` in [src/telemetry/index.ts](../../src/telemetry/index.ts) to `<url>/v1/events` before building the extension. Leave it empty until the URL is verified.

Pushes to `main` that change `workers/telemetry/**` or [the deployment workflow](../../.github/workflows/deploy-telemetry.yml) trigger deployment. Pull requests do not. If only [the shared schema](../../src/telemetry/schema.ts) changes, run the workflow manually to update the Worker.

## Daily active installations (any event, UTC)

```sql
SELECT formatDateTime(timestamp, '%Y-%m-%d') AS day, count(DISTINCT index1) AS dau
FROM chunzen_events
WHERE timestamp >= NOW() - INTERVAL '30' DAY
GROUP BY day ORDER BY day
```

## Activation → configured engine → first translation

Group by installation to avoid counting repeated activations or tests. For a 30-day observation window, use the following query. The sentinel exceeds any current Unix millisecond time.

```sql
SELECT activated_count, configured_count, translated_count,
  configured_count / activated_count AS setup_rate,
  translated_count / configured_count AS translation_rate,
  translated_count / activated_count AS overall_rate
FROM (
  SELECT count() AS activated_count,
    sum(if(activated <= configured AND configured < 9999999999999, 1, 0)) AS configured_count,
    sum(if(activated <= configured AND configured <= translated AND translated < 9999999999999, 1, 0)) AS translated_count
  FROM (
    SELECT index1,
      min(if(blob1 = 'activate', double1, 9999999999999)) AS activated,
      min(if(blob1 = 'key_config_success', double1, 9999999999999)) AS configured,
      min(if(blob1 = 'translate_first_success', double1, 9999999999999)) AS translated
    FROM chunzen_events
    WHERE timestamp >= NOW() - INTERVAL '30' DAY
      AND blob1 IN ('activate', 'key_config_success', 'translate_first_success')
    GROUP BY index1
  )
  WHERE activated < 9999999999999
)
```

Ignore rates with zero denominators. These are first observed steps in the window. Existing installations can already have working credentials.

## Host distribution

```sql
SELECT blob4 AS app, count(DISTINCT index1) AS installs
FROM chunzen_events
WHERE blob1 = 'activate' AND timestamp >= NOW() - INTERVAL '30' DAY
GROUP BY app ORDER BY installs DESC
```
