// Server-side first page of reviews, rendered into the initial HTML so search
// crawlers can read review text without executing client-side fetches.
// The client ReviewSection still refetches after hydration to pick up fresh data.

import { createClient } from "@supabase/supabase-js";

const FROM_DB = (v: number) => (v >= 10 ? v / 10 : v);

export interface SSReview {
  id: string;
  username: string;
  content: string;
  rating: number;
  likes: number;
  liked: boolean;
  isHidden?: boolean;
  isPremium?: boolean;
  commentCount?: number;
  createdAt: string;
}

export interface SSStats {
  average: number;
  total: number;
  distribution: Record<number, number>;
}

export interface ReviewsSSR {
  reviews: SSReview[];
  total: number;
  stats: SSStats;
}

const EMPTY: ReviewsSSR = { reviews: [], total: 0, stats: { average: 0, total: 0, distribution: {} } };

export async function getReviewsForSSR(tmdbId: number, mediaType: string, limit = 7): Promise<ReviewsSSR> {
  try {
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } }
    );

    const [revRes, trackRes] = await Promise.all([
      supabase
        .from("reviews")
        .select("id, username, content, rating, likes_count, is_hidden, created_at")
        .eq("tmdb_id", tmdbId)
        .eq("media_type", mediaType)
        .eq("is_hidden", false),
      supabase
        .from("media_trackings")
        .select("rating")
        .eq("tmdb_id", tmdbId)
        .eq("media_type", mediaType)
        .eq("status", "completed")
        .not("rating", "is", null),
    ]);

    if (revRes.error) return EMPTY;

    const all = (revRes.data || []) as any[];

    // Same order as /api/reviews: top 2 by likes pinned, the rest newest first.
    const byLikes = [...all].sort((a, b) => (b.likes_count || 0) - (a.likes_count || 0));
    const pinned = new Set(byLikes.slice(0, 2).map((r) => r.id));
    const sorted = [...all].sort((a, b) => {
      const ap = pinned.has(a.id);
      const bp = pinned.has(b.id);
      if (ap && bp) return (b.likes_count || 0) - (a.likes_count || 0);
      if (ap) return -1;
      if (bp) return 1;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });

    // Same rating stats as /api/reviews?stats=true
    const distribution: Record<number, number> = {};
    for (let i = 1; i <= 10; i++) distribution[i / 2] = 0;
    let total = 0;
    let sum = 0;
    const allRatings = [
      ...all.map((r) => FROM_DB(r.rating || 0)),
      ...((trackRes.data || []) as any[]).map((t) => t.rating as number),
    ];
    for (const realRating of allRatings) {
      const bucket = Math.round(realRating * 2) / 2;
      if (bucket >= 0.5 && bucket <= 5.0) {
        distribution[bucket]++;
        total++;
        sum += realRating;
      }
    }

    return {
      reviews: sorted.slice(0, limit).map((r) => ({
        id: r.id,
        username: r.username || "Anonymous",
        content: r.content,
        rating: FROM_DB(r.rating || 0),
        likes: r.likes_count || 0,
        liked: false,
        isHidden: r.is_hidden || false,
        commentCount: 0,
        isPremium: false,
        createdAt: r.created_at,
      })),
      total: all.length,
      stats: { average: total > 0 ? Math.round((sum / total) * 10) / 10 : 0, total, distribution },
    };
  } catch {
    return EMPTY;
  }
}
