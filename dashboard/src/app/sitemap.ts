import type { MetadataRoute } from 'next';

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://myai.bluegreyboxes.com').replace(/\/$/, '');

const PUBLIC_ROUTES = [
  { path: '', changeFrequency: 'weekly' as const, priority: 1.0 },
  { path: '/welcome', changeFrequency: 'weekly' as const, priority: 0.9 },
  { path: '/pricing', changeFrequency: 'monthly' as const, priority: 0.8 },
  { path: '/showcase', changeFrequency: 'weekly' as const, priority: 0.8 },
  { path: '/developers', changeFrequency: 'monthly' as const, priority: 0.7 },
  { path: '/proof', changeFrequency: 'weekly' as const, priority: 0.7 },
  { path: '/status', changeFrequency: 'daily' as const, priority: 0.6 },
  { path: '/privacy', changeFrequency: 'yearly' as const, priority: 0.3 },
  { path: '/terms', changeFrequency: 'yearly' as const, priority: 0.3 },
  { path: '/security', changeFrequency: 'yearly' as const, priority: 0.4 },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date('2026-11-27');
  return PUBLIC_ROUTES.map((r) => ({
    url: `${SITE_URL}${r.path}`,
    lastModified,
    changeFrequency: r.changeFrequency,
    priority: r.priority,
  }));
}
