"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ReviewSection, type Review, type RatingStatsData } from "@/components/ReviewSection";
import { StarInput } from "@/components/StarInput";
import { createClient } from "@/lib/supabase/client";

// ─── Shared request helpers ────────────────────────────────────────────────
// The API is rate limited per IP, so a user's own write can come back as
// 429/5xx. Retry with backoff and report the real outcome, so the button state
// on screen never claims a save that did not happen.
async function sendJsonData(
  method: "POST" | "DELETE",
  url: string,
  body: unknown,
  attempts = 3
): Promise<{ ok: boolean; data: any }> {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        let data: any = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        return { ok: true, data };
      }
      if (res.status !== 429 && res.status < 500) return { ok: false, data: null };
    } catch {
      // network hiccup — retry
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
  }
  return { ok: false, data: null };
}

async function getJsonRetry(url: string, attempts = 2): Promise<any> {
  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { cache: "no-cache" });
      if (res.ok) return res.json();
      lastErr = new Error(String(res.status));
      if (res.status !== 429 && res.status < 500) break;
    } catch (e) {
      lastErr = e;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1200));
  }
  throw lastErr;
}
import { useTranslations } from "next-intl";

function HeartIcon({ active }: { active: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill={active ? "#14b8a6" : "none"} stroke={active ? "#14b8a6" : "var(--color-text-secondary)"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78l1.06-1.06a5.5 5.5 0 0 0 0-7.78"/>
    </svg>
  );
}

function PlayIcon({ active }: { active: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill={active ? "#14b8a6" : "none"} stroke={active ? "#14b8a6" : "var(--color-text-secondary)"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="5 3 19 12 5 21 5 3"/>
    </svg>
  );
}

function CheckIcon({ active }: { active: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={active ? "#14b8a6" : "var(--color-text-secondary)"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12"/>
    </svg>
  );
}

function formatDate(iso: string) {
  const d = new Date(iso);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

interface DetailData {
  id: number;
  type: "movie" | "tv";
  daysUntil?: number | null;
}

export default function DetailInteractive({ detail, mode, initialReviews, initialTotal, initialStats }: { detail: DetailData; mode?: "buttons-only" | "reviews-only"; initialReviews?: Review[]; initialTotal?: number; initialStats?: RatingStatsData | null; }) {
  const t = useTranslations();
  const [trackStatus, setTrackStatus] = useState<string | null>(null);
  const [trackLoading, setTrackLoading] = useState(false);
  const [rating, setRating] = useState(0);
  const [trackVersion, setTrackVersion] = useState(0);
  const [trackedAt, setTrackedAt] = useState<string | null>(null);
  // Preserve the season_number of the existing tracking row so status
  // updates (POST) and removals (DELETE) hit the same row instead of
  // creating a duplicate with season 0 (the upsert key includes
  // season_number, so a missing seasonNumber silently diverges rows).
  const [trackedSeason, setTrackedSeason] = useState<number | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [authUser, setAuthUser] = useState<{ email?: string; user_metadata?: { username?: string } } | null>(null);
  const supabase = createClient();
  const router = useRouter();

  const [collections, setCollections] = useState<{ id: string; name: string; itemCount: number }[]>([]);
  const [showCollDropdown, setShowCollDropdown] = useState(false);
  const [addingCollId, setAddingCollId] = useState<string | null>(null);
  const [collFeedback, setCollFeedback] = useState<string | null>(null);
  const [noteText, setNoteText] = useState("");
  const [activeNoteCollId, setActiveNoteCollId] = useState<string | null>(null);
  const [activeNoteCollName, setActiveNoteCollName] = useState("");
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
    supabase.auth.getSession().then(({ data: { session } }) => {
      setAuthUser(session?.user ?? null);
      const uname = session?.user?.user_metadata?.username || localStorage.getItem("seriez-username");
      if (!uname) return;
      const username = uname;

    getJsonRetry(`/api/track?username=${encodeURIComponent(username)}`)
      .then((data) => {
        if (Array.isArray(data)) {
          const match = data.find(
            (t: { tmdbId: number; mediaType: string }) =>
              t.tmdbId === detail.id && t.mediaType === detail.type
          );
          if (match) {
            setTrackStatus(match.status);
            setRating(match.rating || 0);
            setTrackedAt(match.updatedAt || null);
            setTrackedSeason(match.seasonNumber ?? null);
          }
        }
      })
      .catch(() => {});

    fetch(`/api/collections?username=${encodeURIComponent(username)}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.collections) setCollections(data.collections);
      })
      .catch(() => {});
    }).catch(() => {});
  }, [detail.id, detail.type]);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowCollDropdown(false);
      }
    }
    if (showCollDropdown) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showCollDropdown]);

  useEffect(() => {
    if (!saveError) return;
    const timer = setTimeout(() => setSaveError(false), 7000);
    return () => clearTimeout(timer);
  }, [saveError]);

  async function handleTrack(status: string, ratingOverride?: number) {
    if (!authUser) { router.push("/signup"); return; }
    const username = authUser.user_metadata?.username || "";
    const effectiveRating = ratingOverride ?? rating;
    const isResubmit = status === "completed" && trackStatus === "completed" && ratingOverride !== undefined;
    const newStatus = isResubmit ? "completed" : (trackStatus === status ? null : status);

    setTrackLoading(true);
    if (newStatus) {
      const body: Record<string, unknown> = {
        username,
        tmdbId: detail.id,
        mediaType: detail.type,
        status: newStatus,
        // Keep the same season_number as the existing row so the upsert
        // updates it in place instead of creating a season-0 duplicate.
        ...(trackedSeason != null ? { seasonNumber: trackedSeason } : {}),
      };
      if (status === "completed" && effectiveRating > 0) {
        body.rating = effectiveRating;
      }
      const save = await sendJsonData("POST", "/api/track", body);
      if (!save.ok) {
        // 저장이 확인되지 않았으므로 버튼 상태를 바꾸지 않고 알린다
        setSaveError(true);
        setTrackLoading(false);
        return;
      }
      setTrackedAt(save.data?.updatedAt || new Date().toISOString());
    } else {
      const removed = await sendJsonData("DELETE", "/api/track", {
        username,
        tmdbId: detail.id,
        mediaType: detail.type,
        // Match the existing row's season_number so the delete removes
        // the right row instead of a season-0 miss.
        ...(trackedSeason != null ? { seasonNumber: trackedSeason } : {}),
      });
      if (!removed.ok) {
        setSaveError(true);
        setTrackLoading(false);
        return;
      }
      setTrackedAt(null);
    }
    setTrackStatus(newStatus);
    setTrackVersion(v => v + 1);
    setTrackLoading(false);
  }

  const isWanted = trackStatus === "plan_to_watch";
  const isWatching = trackStatus === "watching";
  const isWatched = trackStatus === "completed";

  async function addToCollection(listId: string, listName: string, note: string) {
    if (!authUser) return;
    if (!note.trim()) return;
    const username = authUser.user_metadata?.username || "";
    setAddingCollId(listId);
    setCollFeedback(null);
    try {
      const res = await fetch(`/api/collections/${listId}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, tmdbId: detail.id, mediaType: detail.type, note: note.trim() }),
      });
      const json = await res.json();
      if (res.ok) {
        setCollFeedback(`Added to "${listName}" ✓`);
        setCollections(prev => prev.map(c => c.id === listId ? { ...c, itemCount: c.itemCount + 1 } : c));
      } else {
        setCollFeedback(json.error || "Failed to add");
      }
    } catch {
      setCollFeedback("Failed to add");
    }
    setAddingCollId(null);
    setTimeout(() => setCollFeedback(null), 3500);
  }

  function handleRatingChange(newRating: number) {
    setRating(newRating);
    if (trackStatus === "completed" && newRating > 0) {
      handleTrack("completed", newRating);
    }
  }

  return (
    <>
      {mode !== "reviews-only" && (
      <>
      {authUser && isWatched && (
        <div className="flex justify-center md:justify-start mt-2">
          <StarInput value={rating} onChange={handleRatingChange} />
        </div>
      )}
      {isWatched && trackedAt && (
        <p className="text-[10px] text-text-secondary mt-1 text-center md:text-left">
          Watched {formatDate(trackedAt)}
        </p>
      )}

      {mounted && (
      <>
      {saveError && (
        <div className="mt-4 rounded-md bg-red-500/15 px-3 py-2 text-xs text-red-400">
          Couldn&apos;t save that change — it wasn&apos;t stored. Please try again.
        </div>
      )}
      <div className="flex gap-2 mt-4 justify-center md:justify-start">
        <button
          onClick={() => handleTrack("plan_to_watch")}
          disabled={trackLoading}
          className={`flex flex-col items-center gap-1 px-3 py-2 rounded-xl text-[10px] font-semibold transition-all border ${
            isWanted
              ? "text-[#14b8a6] border-[#14b8a640] bg-[#14b8a610]"
              : "text-text-secondary border-border bg-bg-card hover:text-text-primary hover:border-accent"
          }`}
        >
          <HeartIcon active={isWanted} />
          TO WATCH
        </button>
        <button
          onClick={() => handleTrack("watching")}
          disabled={trackLoading || (detail.daysUntil != null && detail.daysUntil > 0)}
          className={`flex flex-col items-center gap-1 px-3 py-2 rounded-xl text-[10px] font-semibold transition-all border ${
            isWatching
              ? "text-[#14b8a6] border-[#14b8a640] bg-[#14b8a610]"
              : "text-text-secondary border-border bg-bg-card hover:text-text-primary hover:border-accent"
          }`}
        >
          <PlayIcon active={isWatching} />
          WATCHING
        </button>
        <button
          onClick={() => handleTrack("completed")}
          disabled={trackLoading || (detail.daysUntil != null && detail.daysUntil > 0)}
          className={`flex flex-col items-center gap-1 px-3 py-2 rounded-xl text-[10px] font-semibold transition-all border ${
            isWatched
              ? "text-[#14b8a6] border-[#14b8a640] bg-[#14b8a610]"
              : "text-text-secondary border-border bg-bg-card hover:text-text-primary hover:border-accent"
          }`}
        >
          <CheckIcon active={isWatched} />
          WATCHED
        </button>
      </div>
      </>
      )}

      {mounted && (
        <div className="flex justify-center md:justify-start mt-2 relative" ref={dropdownRef}>
          <button
            onClick={() => setShowCollDropdown(!showCollDropdown)}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all border border-border bg-bg-card text-text-secondary hover:text-text-primary hover:border-accent"
          >
            <span className="text-sm font-bold mr-0.5">+</span>
            Add to Collection
          </button>
          {collFeedback && (
            <span className={`text-[12px] font-medium ml-2 self-center px-2.5 py-1 rounded-full inline-flex items-center gap-1 ${
              collFeedback.includes("✓") ? "bg-green-500/15 text-green-400" :
              collFeedback.includes("Failed") ? "bg-red-500/15 text-red-400" :
              "text-accent"
            }`}>{collFeedback}</span>
          )}
          {showCollDropdown && (
            <div className="absolute mt-8 w-52 bg-bg-card border border-border rounded-xl shadow-2xl z-50 overflow-hidden">
              {activeNoteCollId ? (
                <div className="p-2.5">
                  <button onClick={() => { setActiveNoteCollId(null); setActiveNoteCollName(""); setNoteText(""); }}
                    className="text-[10px] text-text-secondary hover:text-text-primary mb-2 border-none bg-transparent cursor-pointer">← Back</button>
                  <p className="text-[11px] text-text-secondary mb-1.5">Your thought</p>
                  <div className="flex gap-1.5">
                    <input type="text" value={noteText} onChange={(e) => setNoteText(e.target.value)}
                      placeholder="e.g. Best action movie of 2025"
                      className="flex-1 px-2 py-1.5 text-xs bg-bg-surface border border-border rounded-lg text-text-primary placeholder:text-text-secondary outline-none focus:border-accent"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && noteText.trim()) {
                          addToCollection(activeNoteCollId, activeNoteCollName, noteText.trim());
                          setNoteText(""); setActiveNoteCollId(null); setActiveNoteCollName(""); setShowCollDropdown(false);
                        }
                      }}
                    />
                    <button onClick={() => {
                        if (noteText.trim()) {
                          addToCollection(activeNoteCollId, activeNoteCollName, noteText.trim());
                          setNoteText(""); setActiveNoteCollId(null); setActiveNoteCollName(""); setShowCollDropdown(false);
                        }
                      }}
                      disabled={!noteText.trim() || addingCollId !== null}
                      className="px-2.5 py-1.5 text-xs bg-accent text-white rounded-lg font-medium hover:bg-accent-hover disabled:opacity-40 transition-colors border-none cursor-pointer">Add</button>
                  </div>
                </div>
              ) : collections.length === 0 ? (
                <div className="px-3 py-3 text-[11px] text-text-secondary text-center">
                  No collections yet.
                  <a href="/library?tab=collections" className="block mt-1 text-accent hover:underline">Create one →</a>
                </div>
              ) : (
                collections.map((c) => (
                  <button key={c.id} onClick={() => { setActiveNoteCollId(c.id); setActiveNoteCollName(c.name); }}
                    disabled={addingCollId === c.id}
                    className="w-full text-left px-3 py-2.5 text-xs text-text-primary hover:bg-bg-surface flex justify-between items-center transition-colors disabled:opacity-50 border-none cursor-pointer">
                    <span>{c.name}</span>
                    <span className="text-[10px] text-text-secondary">{c.itemCount}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}
      </>
      )}

      {mode !== "buttons-only" && (
      <section className="mt-6">
        <ReviewSection tmdbId={detail.id} mediaType={detail.type} trackStatus={trackStatus} trackVersion={trackVersion} trackRating={rating} authUser={authUser} initialReviews={initialReviews} initialTotal={initialTotal} initialStats={initialStats} />
      </section>
      )}
    </>
  );
}
