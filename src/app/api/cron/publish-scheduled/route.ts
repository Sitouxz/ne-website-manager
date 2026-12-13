import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { logActivity } from '@/lib/activity';
import { notifyPublish } from '@/lib/publish';
import { computeLivePath } from '@/lib/publish-client';

/**
 * Scheduled-publish cron: flips due `scheduled` posts to `published`.
 *
 * Triggered by Vercel Cron every minute (see `vercel.json`), which sends
 * `Authorization: Bearer ${CRON_SECRET}`. Requires the `CRON_SECRET`
 * environment variable to be set on the deployment (Vercel dashboard / CLI
 * env vars); see `.env.example` for what happens when it isn't.
 *
 * This cadence supports the editor's "within about 5 minutes" guidance.
 * If this schedule is ever relaxed, change that copy in
 * `src/app/(app)/cms/posts/[id]/page.tsx` to match.
 *
 * Uses the service-role admin client (bypasses RLS) because this operation
 * is intentionally cross-tenant — every client's due posts get published in
 * one pass — and runs with no per-request user session to scope RLS against.
 *
 * Task 7.1: also fires `notifyPublish` (`event: 'content.published'`) per
 * post actually published, in addition to the `activity_log` entry. Client
 * rows are batch-fetched once (by distinct `client_id`) rather than per
 * post, since this admin client already bypasses RLS and a scheduled batch
 * can publish several posts for the same client in one run.
 *
 * Post-Task-7.1 fix: `deploy_hook`/`revalidate_url`/`revalidate_secret`
 * moved off `clients` onto `client_publish_config` (migration 018) — the
 * former has a public-read RLS policy, which used to leak
 * `revalidate_secret` in plaintext to any unauthenticated caller. This route
 * now batch-fetches `client_publish_config` (keyed by `client_id`) instead
 * of `clients` for those columns.
 */
export async function GET(req: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = req.headers.get('authorization');

  // An unset/empty CRON_SECRET must never act as a wildcard match — require
  // a non-empty secret configured server-side AND an exact header match.
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const supabase = createAdminClient();
  const now = new Date().toISOString();

  const { data: duePosts, error: duePostsError } = await supabase
    .from('posts')
    .select('id, client_id')
    .eq('status', 'scheduled')
    .lte('scheduled_at', now);

  if (duePostsError) {
    return NextResponse.json({ error: duePostsError.message }, { status: 500 });
  }

  const dueRows = (duePosts ?? []) as Array<{ id: string; client_id: string }>;
  if (dueRows.length === 0) {
    return NextResponse.json({ published: 0, ids: [] });
  }

  // Resolve refresh paths/config before consuming scheduled rows, so a
  // failed lookup can be retried by the next cron invocation.
  const clientIds = Array.from(new Set(dueRows.map((row) => row.client_id)));
  const [clientsResult, configResult] = await Promise.all([
    supabase.from('clients').select('id, blog_path').in('id', clientIds),
    supabase.from('client_publish_config')
      .select('client_id, revalidate_url, revalidate_secret, deploy_hook')
      .in('client_id', clientIds),
  ]);
  const lookupError = clientsResult.error || configResult.error;
  if (lookupError) {
    return NextResponse.json({ error: lookupError.message }, { status: 500 });
  }

  const blogPathByClientId = new Map<string, string | null>();
  for (const client of (clientsResult.data ?? []) as Array<{ id: string; blog_path: string | null }>) {
    blogPathByClientId.set(client.id, client.blog_path);
  }
  if (clientIds.some((clientId) => !blogPathByClientId.has(clientId))) {
    return NextResponse.json({ error: 'Scheduled post client not found' }, { status: 500 });
  }
  const publishConfigByClientId = new Map<string, Record<string, unknown>>();
  for (const config of (configResult.data ?? []) as Array<Record<string, unknown>>) {
    publishConfigByClientId.set(config.client_id as string, config);
  }

  // Recheck eligibility in the UPDATE: another invocation may already have
  // published a row, or an editor may have cancelled/rescheduled it.
  const { data: publishedRows, error } = await supabase
    .from('posts')
    .update({ status: 'published', published_at: now, scheduled_at: null })
    .in('id', dueRows.map((row) => row.id))
    .in('client_id', clientIds)
    .eq('status', 'scheduled')
    .lte('scheduled_at', now)
    .select();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  const rows = (publishedRows ?? []) as Array<Record<string, unknown>>;

  // Activity logging + webhook notification per row don't need to be
  // transactional with the publish itself — both `logActivity` and
  // `notifyPublish` never throw, so a logging/delivery failure can't undo
  // or block the (already-committed) publish.
  for (const row of rows) {
    await logActivity(supabase, {
      clientId: row.client_id as string,
      actorId: null,
      action: 'published',
      entityType: 'post',
      entityId: row.id as string,
      summary: `Published "${row.title as string}" (scheduled)`,
    });

    const config = publishConfigByClientId.get(row.client_id as string);
    if (config) {
      await notifyPublish(
        { id: row.client_id as string, revalidate_url: config.revalidate_url as string | null, revalidate_secret: config.revalidate_secret as string | null, deploy_hook: config.deploy_hook as string | null },
        {
          event: 'content.published',
          entityType: 'post',
          entityId: row.id as string,
          slug: row.slug as string | undefined,
          path: computeLivePath('post', { slug: row.slug as string, blogPath: blogPathByClientId.get(row.client_id as string) }),
        },
        supabase
      );
    }
  }

  return NextResponse.json({ published: rows.length, ids: rows.map((r) => r.id) });
}
