-- Apply only after the matching Vercel release has passed its authenticated dry-run.
-- Uses the existing Vault credential without copying it into cron.job or this file.
select cron.schedule(
  'cross_market_signal_daily_channel_v1',
  '5,20,35 0 * * *',
  $job$
  select net.http_get(
    url := 'https://cross-market-signal-alerts.vercel.app/api/cron?group=daily-channel-alerts',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (
        select decrypted_secret from vault.decrypted_secrets
        where name = 'cross_market_cron_secret'
      )
    ),
    timeout_milliseconds := 60000
  );
  $job$
);
