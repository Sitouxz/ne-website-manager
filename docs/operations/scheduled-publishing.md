# Scheduled publishing

Scheduled posts are stored with an absolute UTC `scheduled_at` timestamp. The
editor converts the selected local time to UTC. Vercel calls
`GET /api/cron/publish-scheduled` every minute; only posts due at the time of
that call can become published. Publication normally occurs within about a
minute of the selected time, subject to scheduler and function latency.

## Production prerequisites

- Project: `ne-website-manager` (`prj_C2PWDVSyi5Dn4RB1npR8azmrrLN1`).
- Current team: `neu-entity` (`team_ecgJjBFAJKYAzu1kd3V7Wqdg`), confirmed Pro.
  Per-minute legacy Vercel Cron requires Pro or Enterprise. Do not change the
  schedule to daily to make a Hobby deployment pass: that breaks the editor's
  publishing-time promise.
- Configure a strong server-only `CRON_SECRET` in the Production environment,
  then deploy the reviewed commit. Vercel sends it in the Authorization header.
  Never put its value in the repository, a command argument, logs, or a report.
- Cron requests bypass browser-session middleware. The route itself must still
  reject missing or incorrect credentials with HTTP 401.
- Keep Cron Jobs enabled in the project's Schedules settings. Updating
  `vercel.json` requires a new production deployment.

The old local checkout's Vercel link points to the previous team. Confirm the
team and project before any CLI operation; do not use that stale link to deploy.

## Regression reproduced on 9 December 2026

Production commit `8afcf2a` redirected unauthenticated cron requests to `/login`
with HTTP 307 before the handler could authenticate them. Production environment
metadata also showed no `CRON_SECRET`. The published `vercel.json` invoked the
worker only once a day at 03:00 UTC, despite the editor allowing arbitrary times.
Blog 15 remained scheduled after its due time and required manual publication.

The repair lets cron requests reach their own credential check, runs the worker
every minute on the existing Pro team, and uses each client's `blog_path` when
refreshing its published article. Database mutations remain conditional on the
post still being scheduled and due, so repeated invocations cannot republish it.

## Release and acceptance

1. Confirm the intended team, project, reviewed commit and deployment environment.
   Configure the Production secret without printing it and deploy that commit.
2. Verify an ordinary request without Authorization returns HTTP 401 and has no
   redirect. Check the deployed publishing job is enabled with `* * * * *`.
3. Use synthetic content under an isolated QA client with no live client domain.
   Schedule one post a few minutes in the future. Record its ID and due time.
   Verify it stays scheduled before that time. To verify webhook delivery too,
   give that client an isolated signed refresh receiver and publish configuration;
   never point the QA client at a real client's site.
4. Wait for an ordinary Vercel invocation, without manually calling the worker.
   Verify the post becomes published, `scheduled_at` clears, `published_at` is
   set, exactly one publication activity is recorded, and the published post is
   returned by that client's content API. Confirm the scheduler invocation in
   Vercel logs. If a QA refresh receiver is configured, verify one successful
   delivery with its canonical path; otherwise report notification verification
   separately rather than claiming that an unconfigured webhook was delivered.
5. Wait for another ordinary invocation. Verify no duplicate publication or
   notification. Remove only the identified synthetic fixture after verification.
6. Confirm real published client articles and their public sitemap remain
   available. Do not edit or reschedule a real article as an acceptance test.

Passing unit tests or a manual handler call does not establish that the deployed
schedule runs automatically. Record deployment and ordinary-run evidence before
reporting production scheduling as verified.

## Diagnosis

- HTTP 307 to `/login`: a production proxy/session gate is intercepting cron.
- HTTP 401: missing or mismatched deployed `CRON_SECRET`.
- No invocation: inspect the active deployment, job enabled state and schedule.
- HTTP 500: inspect the worker's runtime logs and database configuration.
- A published post with stale public content: inspect `webhook_deliveries` and
  the client's configured refresh URL and `blog_path`.

References: [Vercel Cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing)
and [securing and managing Cron Jobs](https://vercel.com/docs/cron-jobs/manage-cron-jobs).
