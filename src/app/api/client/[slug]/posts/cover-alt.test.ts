import { expect, it, vi } from 'vitest';
import { mockSupabase } from '@/test/supabase-mock';
import { GET as listPosts } from './route';
import { GET as getPost } from './[postSlug]/route';
import { GET as preview } from '../preview/route';

const createClient = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createClient }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: createClient }));

const cover = { cover_url: 'https://example.com/port.jpg', cover_alt: 'A crane lifts a container' };
const params = Promise.resolve({ slug: 'acme', postSlug: 'port' });

it.each([
  { path: 'posts', get: listPosts, expected: [cover] },
  { path: 'posts/port', get: getPost, expected: cover },
  { path: 'preview?token=preview-post', get: preview, expected: { data: cover } },
])('selects and returns the saved cover description for $path', async ({ path, get, expected }) => {
  const db = mockSupabase({
    clients: [{ id: 'client-1', slug: 'acme' }],
    posts: [{ id: 'post-1', client_id: 'client-1', slug: 'port', status: 'published', ...cover }],
    preview_tokens: [{
      client_id: 'client-1', entity_type: 'post', entity_id: 'post-1',
      token: 'preview-post', expires_at: '2099-01-01T00:00:00Z',
    }],
  });

  // The shared mock returns full rows even when a column was omitted from select().
  type PostQuery = ReturnType<typeof db.from>;
  const select = vi.fn((...args: Parameters<PostQuery['select']>) => db.from('posts').select(...args));
  createClient.mockReturnValue({
    from: (table: string) => table === 'posts' ? { select } : db.from(table),
  });

  const response = await get(new Request(`https://example.com/api/client/acme/${path}`), { params });

  expect(response.status).toBe(200);
  expect(select).toHaveBeenCalledWith(expect.stringMatching(/\bcover_alt\b/));
  expect(await response.json()).toMatchObject(expected);
});
