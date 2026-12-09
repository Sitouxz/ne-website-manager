import { createServerClient } from '@supabase/ssr';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { proxy } from './proxy';

const { getUser } = vi.hoisted(() => ({
  getUser: vi.fn<() => Promise<{ data: { user: { id: string } | null } }>>(),
}));

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({ auth: { getUser } })),
}));

function request(path: string, headers?: HeadersInit) {
  return new NextRequest(`https://cms.example.com${path}`, { headers });
}

beforeEach(() => {
  vi.clearAllMocks();
  getUser.mockResolvedValue({ data: { user: null } });
});

describe('proxy — cron authentication boundary', () => {
  it.each([
    '/api/cron/publish-scheduled',
    '/api/cron/rollup-analytics',
  ])('passes %s to its route without creating a session client', async (path) => {
    getUser.mockRejectedValue(new Error('Supabase Auth unavailable'));

    const response = await proxy(request(path, { authorization: 'Bearer cron-secret' }));

    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.get('location')).toBeNull();
    expect(createServerClient).not.toHaveBeenCalled();
    expect(getUser).not.toHaveBeenCalled();
  });

  it.each([undefined, 'Bearer wrong-secret'])('leaves missing or invalid cron credentials to the route', async (authorization) => {
    const response = await proxy(request(
      '/api/cron/publish-scheduled',
      authorization ? { authorization } : undefined,
    ));

    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.get('location')).toBeNull();
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it.each([
    '/dashboard',
    '/api/publish/notify',
    '/api/cron-publish',
    '/api/cron',
  ])('still requires a session for %s, even with a cron bearer token', async (path) => {
    const response = await proxy(request(path, { authorization: 'Bearer cron-secret' }));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('https://cms.example.com/login');
    expect(getUser).toHaveBeenCalledTimes(1);
  });
});

describe('proxy — existing session flows', () => {
  it.each([
    '/login',
    '/accept-invite',
    '/api/client/zhenghe/posts',
  ])('keeps %s reachable without a session', async (path) => {
    const response = await proxy(request(path));

    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.get('location')).toBeNull();
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it('allows an authenticated user onto a private page', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

    const response = await proxy(request('/dashboard'));

    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.get('location')).toBeNull();
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it('redirects an authenticated user from login to the dashboard', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

    const response = await proxy(request('/login'));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('https://cms.example.com/dashboard');
    expect(getUser).toHaveBeenCalledTimes(1);
  });
});
