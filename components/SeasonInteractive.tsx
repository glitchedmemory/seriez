"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ReviewSection, type Review, type RatingStatsData } from "@/components/ReviewSection";
import { StarInput } from "@/components/StarInput";
import { createClient } from "@/lib/supabase/client";
import { useTranslations } from "next-intl";
import PosterImage from "@/components/PosterImage";
import { stripHtml } from "@/lib/strip-html";

// ─── Shared request helpers ────────────────────────────────────────────────
// The season page renders three SeasonInteractive instances (buttons-only /
// episodes-only / reviews-only) and each one loads the same data on mount, so a
// single page view used to fire the same GET three times. Collapse identical
// in-flight GETs into one request (retrying a 429/5xx once) so a page view costs
// a handful of API calls instead of a dozen.
const inflightGets = new Map<string, Promise<any>>();

function getJsonOnce(url: string): Promise<any> {
  const existing = inflightGets.get(url);
  if (existing) return existing;
  const p = (async () => {
    let res = await fetch(url, { cache: "no-cache" });
    if (!res.ok && (res.status === 429 || res.status >= 500)) {
      await new Promise((r) => setTimeout(r, 1200));
      res = await fetch(url, { cache: "no-cache" });
    }
    if (!res.ok) throw new Error("GET " + url + " -> " + res.status);
    return res.json();
  })().finally(() => {
    inflightGets.delete(url);
  });
  inflightGets.set(url, p);
  return p;
}

// A user's own write must never be lost to a transient 429/5xx (the API is rate
// limited per IP). Retry with backoff and return the real outcome so the UI can
// revert the optimistic change instead of showing a save that never happened.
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

async function sendJson(
  method: "POST" | "DELETE",
  url: string,
  body: unknown,
  attempts = 3
): Promise<boolean> {
  return (await sendJsonData(method, url, body, attempts)).ok;
}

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

function formatRuntime(minutes: number) {
  if (!minutes) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatDate(iso: string) {
  const d = new Date(iso);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

interface SeasonData {
  id: number;
  title: string;
  seasonNumber: number;
  seasonName: string;
  seasonPoster: string | null;
  daysUntil?: number | null;
  episodes: {
    number: number;
    name: string;
    overview: string;
    still: string | null;
    rating: number;
    voteCount: number;
    airDate: string;
    runtime: number;
  }[];
}

export default function SeasonInteractive({ data, mode, initialReviews, initialTotal, initialStats }: { data: SeasonData; mode?: "buttons-only" | "reviews-only" | "episodes-only"; initialReviews?: Review[]; initialTotal?: number; initialStats?: RatingStatsData | null; }) {
  const t = useTranslations();
  const [trackStatus, setTrackStatus] = useState<string | null>(null);
  const [trackLoading, setTrackLoading] = useState(false);
  const [rating, setRating] = useState(0);
  const [trackVersion, setTrackVersion] = useState(0);
  const [trackedAt, setTrackedAt] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const [watchedEpisodes, setWatchedEpisodes] = useState<Set<string>>(new Set());
  const [epToggleLoading, setEpToggleLoading] = useState<string | null>(null);
  const [epSaveError, setEpSaveError] = useState(false);
  const [authUser, setAuthUser] = useState<{ email?: string; user_metadata?: { username?: string } } | null>(null);
  const supabase = createClient();
  const router = useRouter();

  const [currentPage, setCurrentPage] = useState(1);
  const EPISODES_PER_PAGE = 30;

  const [collections, setCollections] = useState<{ id: string; name: string; itemCount: number }[]>([]);
  const [showCollDropdown, setShowCollDropdown] = useState(false);
  const [addingCollId, setAddingCollId] = useState<string | null>(null);
  const [collFeedback, setCollFeedback] = useState<string | null>(null);
  const [noteText, setNoteText] = useState("");
  const [activeNoteCollId, setActiveNoteCollId] = useState<string | null>(null);
  const [activeNoteCollName, setActiveNoteCollName] = useState("");
  const dropdownRef = useRef<HTMLDivElement>(null);

  const totalEpPages = Math.ceil(data.episodes.length / EPISODES_PER_PAGE);
  const visibleEpisodes = data.episodes.slice((currentPage - 1) * EPISODES_PER_PAGE, currentPage * EPISODES_PER_PAGE);

  useEffect(() => {
    setMounted(true);
    supabase.auth.getSession().then(({ data: { session } }) => {
      setAuthUser(session?.user ?? null);
      const uname = session?.user?.user_metadata?.username || localStorage.getItem("seriez-username");
      if (!uname) return;
      const username = uname;
    getJsonOnce(`/api/track?username=${encodeURIComponent(username)}&seasonNumber=${data.seasonNumber}`)
      .then((trackData) => {
        if (Array.isArray(trackData)) {
          const match = trackData.find(
            (t: { tmdbId: number; mediaType: string }) =>
              t.tmdbId === data.id && t.mediaType === "tv"
          );
          if (match) {
            setTrackStatus(match.status);
            setRating(match.rating || 0);
            setTrackedAt(match.updatedAt || null);
          }
        }
      })
      .catch(() => {});
    getJsonOnce(`/api/episodes?username=${encodeURIComponent(username)}&tmdbId=${data.id}&mediaType=tv`)
      .then((epData) => {
        if (epData.episodes) {
          const set = new Set<string>();
          epData.episodes.forEach((ep: { seasonNumber: number; episodeNumber: number }) => {
            set.add(`${ep.seasonNumber}-${ep.episodeNumber}`);
          });
          setWatchedEpisodes(set);
        }
      })
      .catch(() => {});
    getJsonOnce(`/api/collections?username=${encodeURIComponent(username)}`)
      .then((d) => { if (d.collections) setCollections(d.collections); })
      .catch(() => {});
    }).catch(() => {});
  }, [data.id]);

  useEffect(() => {
    if (!epSaveError) return;
    const timer = setTimeout(() => setEpSaveError(false), 7000);
    return () => clearTimeout(timer);
  }, [epSaveError]);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowCollDropdown(false);
      }
    }
    if (showCollDropdown) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showCollDropdown]);

  // Sync state across multiple instances via custom events
  const trackKey = `${data.id}-${data.seasonNumber}`;
  useEffect(() => {
    function onTrackChange(e: CustomEvent) {
      if (e.detail.key === trackKey) {
        if (e.detail.status !== undefined) setTrackStatus(e.detail.status);
        if (e.detail.rating !== undefined) setRating(e.detail.rating);
        if (e.detail.trackedAt !== undefined) setTrackedAt(e.detail.trackedAt);
        if (e.detail.watchedEpisodes) setWatchedEpisodes(new Set(e.detail.watchedEpisodes));
      }
    }
    window.addEventListener("seriez:season-track-change", onTrackChange as EventListener);
    return () => window.removeEventListener("seriez:season-track-change", onTrackChange as EventListener);
  }, [trackKey]);

  function syncTrackState(status: string | null, extra?: { rating?: number; trackedAt?: string; watchedEpisodes?: string[] }) {
    setTrackStatus(status);
    if (extra?.rating !== undefined) setRating(extra.rating);
    if (extra?.trackedAt !== undefined) setTrackedAt(extra.trackedAt);
    window.dispatchEvent(new CustomEvent("seriez:season-track-change", {
      detail: { key: trackKey, status, ...extra }
    }));
  }

  async function toggleEpisode(seasonNumber: number, episodeNumber: number) {
    if (!authUser) return;
    const key = `${seasonNumber}-${episodeNumber}`;
    const username = authUser.user_metadata?.username || "";
    const wasWatched = watchedEpisodes.has(key);

    setWatchedEpisodes((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setEpToggleLoading(key);

    // Save the episode FIRST and read the result: a rejected write (rate limit,
    // network hiccup) must never leave a check mark that is not in the database.
    const episodeSaved = await sendJson("POST", "/api/episodes", {
      username,
      tmdbId: data.id,
      mediaType: "tv",
      seasonNumber,
      episodeNumber,
    });

    if (!episodeSaved) {
      setWatchedEpisodes((prev) => {
        const reverted = new Set(prev);
        if (wasWatched) reverted.add(key);
        else reverted.delete(key);
        return reverted;
      });
      setEpSaveError(true);
      setEpToggleLoading(null);
      return;
    }

    // 이 시즌의 에피소드를 전부 해제하면 이 시즌의 'watching'도 함께 풀린다.
    // 이전 조건(watchedEpisodes.size > 1)은 마지막 1개를 해제할 때만 걸려서,
    // 시즌을 다 해제해도 watching이 남아 리스트에 계속 표시됐다.
    const remainingWatched = wasWatched ? Math.max(0, watchedEpisodes.size - 1) : watchedEpisodes.size + 1;

    if (remainingWatched > 0 && (!trackStatus || trackStatus === "plan_to_watch" || trackStatus === "completed")) {
      syncTrackState("watching");
      await sendJson("POST", "/api/track", {
        username,
        tmdbId: data.id,
        mediaType: "tv",
        seasonNumber: data.seasonNumber,
        status: "watching",
      });
    } else if (remainingWatched === 0 && (trackStatus === "watching" || trackStatus === "completed")) {
      // 시청 기록이 하나도 남지 않았으면 목록에서 사라져야 한다.
      syncTrackState(null);
      await sendJson("DELETE", "/api/track", {
        username,
        tmdbId: data.id,
        mediaType: "tv",
        seasonNumber: data.seasonNumber,
      });
    }

    setEpToggleLoading(null);
    if (trackStatus === "completed" && wasWatched && watchedEpisodes.size - 1 < data.episodes.length) {
      syncTrackState("watching");
      void sendJson("POST", "/api/track", {
        username,
        tmdbId: data.id,
        mediaType: "tv",
        seasonNumber: data.seasonNumber,
        status: "watching",
      });
    }
    const nowAllWatched = !wasWatched && watchedEpisodes.size + 1 >= data.episodes.length;
    if (nowAllWatched && trackStatus !== "completed") {
      syncTrackState("completed", { trackedAt: new Date().toISOString() });
      void sendJson("POST", "/api/track", {
        username,
        tmdbId: data.id,
        mediaType: "tv",
        seasonNumber: data.seasonNumber,
        status: "completed",
      });
    }
  }

  const watchedCount = data.episodes.filter((ep) => watchedEpisodes.has(`${data.seasonNumber}-${ep.number}`)).length;

  async function handleTrack(status: string, ratingOverride?: number) {
    if (!authUser) { router.push("/signup"); return; }
    const username = authUser.user_metadata?.username || "";
    const effectiveRating = ratingOverride ?? rating;
    const isResubmit = status === "completed" && trackStatus === "completed" && ratingOverride !== undefined;
    const newStatus = isResubmit ? "completed" : (trackStatus === status ? null : status);

    setTrackLoading(true);
    let json: any = null;
    try {
      if (newStatus) {
        const body: Record<string, unknown> = {
          username,
          tmdbId: data.id,
          mediaType: "tv",
          seasonNumber: data.seasonNumber,
          status: newStatus,
        };
        if (status === "completed" && effectiveRating > 0) {
          body.rating = effectiveRating;
        }
        const save = await sendJsonData("POST", "/api/track", body);
        if (!save.ok) {
          // 작품 상태 저장 실패: 화면 상태를 바꾸지 않고 사용자에게 알린다
          setEpSaveError(true);
          setTrackLoading(false);
          return;
        }
        json = save.data;
        setTrackedAt(json?.updatedAt || new Date().toISOString());
        if (newStatus === "completed" && trackStatus !== "completed") {
          // 모든 에피소드 저장이 실제로 성공한 뒤에만 체크를 표시한다
          const results = await Promise.all(
            data.episodes.map((ep) =>
              sendJson("POST", "/api/episodes", {
                username,
                tmdbId: data.id,
                mediaType: "tv",
                seasonNumber: data.seasonNumber,
                episodeNumber: ep.number,
              })
            )
          );
          if (results.every(Boolean)) {
            setWatchedEpisodes((prev) => {
              const all = new Set(prev);
              data.episodes.forEach((ep) => all.add(`${data.seasonNumber}-${ep.number}`));
              return all;
            });
          } else {
            setEpSaveError(true);
          }
        }
        if (newStatus === "watching" && !watchedEpisodes.has(`${data.seasonNumber}-1`)) {
          // ep1 체크는 서버 저장이 확인된 뒤에만 표시한다
          const epSaved = await sendJson("POST", "/api/episodes", {
            username,
            tmdbId: data.id,
            mediaType: "tv",
            seasonNumber: data.seasonNumber,
            episodeNumber: 1,
          });
          if (epSaved) {
            setWatchedEpisodes((prev) => {
              const next = new Set(prev);
              next.add(`${data.seasonNumber}-1`);
              return next;
            });
          } else {
            setEpSaveError(true);
          }
        }
      } else {
        const removed = await sendJson("DELETE", "/api/track", {
          username,
          tmdbId: data.id,
          mediaType: "tv",
          seasonNumber: data.seasonNumber,
        });
        if (!removed) {
          setEpSaveError(true);
          setTrackLoading(false);
          return;
        }
        setTrackedAt(null);
        if ((trackStatus === "watching" || trackStatus === "completed") && watchedEpisodes.size > 0) {
          setWatchedEpisodes(new Set());
          for (const key of watchedEpisodes) {
            const [sn, en] = key.split("-").map(Number);
            void sendJson("POST", "/api/episodes", {
              username,
              tmdbId: data.id,
              mediaType: "tv",
              seasonNumber: sn,
              episodeNumber: en,
            });
          }
        }
      }
      syncTrackState(newStatus, { trackedAt: newStatus ? (json?.updatedAt || new Date().toISOString()) : null });
      setTrackVersion(v => v + 1);
    } catch {}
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
        body: JSON.stringify({ username, tmdbId: data.id, mediaType: "tv", seasonNumber: data.seasonNumber, note: note.trim() }),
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
      {mode !== "reviews-only" && mode !== "episodes-only" && (
      <>
      {/* Star rating — only when Watched */}
      {isWatched && (
        <div className="flex justify-center md:justify-start mt-3">
          <StarInput value={rating} onChange={handleRatingChange} />
        </div>
      )}
      {isWatched && trackedAt && (
        <p className="text-[10px] text-text-secondary mt-1 text-center md:text-left">
          Watched {formatDate(trackedAt)}
        </p>
      )}

      {/* Tracking buttons */}
      {mounted && (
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
          disabled={trackLoading || (data.daysUntil != null && data.daysUntil > 0)}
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
          disabled={trackLoading || (data.daysUntil != null && data.daysUntil > 0)}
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
      )}

      {/* Add to Collection */}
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
                  <button
                    onClick={() => { setActiveNoteCollId(null); setActiveNoteCollName(""); setNoteText(""); }}
                    className="text-[10px] text-text-secondary hover:text-text-primary mb-2 border-none bg-transparent cursor-pointer"
                  >
                    ← Back
                  </button>
                  <p className="text-[11px] text-text-secondary mb-1.5">Your thought</p>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      placeholder="e.g. Best season finale ever"
                      className="flex-1 px-2 py-1.5 text-xs bg-bg-surface border border-border rounded-lg text-text-primary placeholder:text-text-secondary outline-none focus:border-accent"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && noteText.trim()) {
                          addToCollection(activeNoteCollId, activeNoteCollName, noteText.trim());
                          setNoteText("");
                          setActiveNoteCollId(null);
                          setActiveNoteCollName("");
                          setShowCollDropdown(false);
                        }
                      }}
                    />
                    <button
                      onClick={() => {
                        if (noteText.trim()) {
                          addToCollection(activeNoteCollId, activeNoteCollName, noteText.trim());
                          setNoteText("");
                          setActiveNoteCollId(null);
                          setActiveNoteCollName("");
                          setShowCollDropdown(false);
                        }
                      }}
                      disabled={!noteText.trim() || addingCollId !== null}
                      className="px-2.5 py-1.5 text-xs bg-accent text-white rounded-lg font-medium hover:bg-accent-hover disabled:opacity-40 transition-colors border-none cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                </div>
              ) : collections.length === 0 ? (
                <div className="px-3 py-3 text-[11px] text-text-secondary text-center">
                  No collections yet.
                  <a href="/library?tab=collections" className="block mt-1 text-accent hover:underline">Create one →</a>
                </div>
              ) : (
                collections.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => { setActiveNoteCollId(c.id); setActiveNoteCollName(c.name); }}
                    disabled={addingCollId === c.id}
                    className="w-full text-left px-3 py-2.5 text-xs text-text-primary hover:bg-bg-surface flex justify-between items-center transition-colors disabled:opacity-50 border-none cursor-pointer"
                  >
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

      {/* Reviews */}
      {mode !== "buttons-only" && mode !== "episodes-only" && (
      <section className="mt-6">
        <ReviewSection tmdbId={data.id} mediaType="tv" trackStatus={trackStatus} trackVersion={trackVersion} trackRating={rating} authUser={authUser} initialReviews={initialReviews} initialTotal={initialTotal} initialStats={initialStats} />
      </section>
      )}

      {/* Episodes */}
      {mode !== "buttons-only" && mode !== "reviews-only" && data.episodes.length > 0 && (
        <section className="mt-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-lg font-semibold text-text-primary">
              Episodes · {data.episodes.length}
            </h2>
            <div className="flex items-center gap-3">
              {totalEpPages > 1 && (
                <span className="text-[11px] text-text-secondary">
                  {(currentPage - 1) * EPISODES_PER_PAGE + 1}–{Math.min(currentPage * EPISODES_PER_PAGE, data.episodes.length)}
                </span>
              )}
              {watchedCount > 0 && (
                <span className="text-xs text-text-secondary">
                  Watched {watchedCount}/{data.episodes.length}
                </span>
              )}
            </div>
          </div>
          {epSaveError && (
            <div className="mb-3 rounded-md bg-red-500/15 px-3 py-2 text-xs text-red-400">
              Couldn&apos;t save that change — it wasn&apos;t stored. Please tap the circle again.
            </div>
          )}
          <div className="space-y-3">
            {visibleEpisodes.map((ep) => {
              const epKey = `${data.seasonNumber}-${ep.number}`;
              const isWatchedEp = watchedEpisodes.has(epKey);
              const isLoading = epToggleLoading === epKey;
              return (
              <div
                key={ep.number}
                className={`flex gap-3 bg-bg-card rounded-xl p-3 transition-all ${isWatchedEp ? "opacity-50" : "hover:bg-bg-surface"}`}
              >
                <button
                  onClick={() => toggleEpisode(data.seasonNumber, ep.number)}
                  disabled={isLoading}
                  className={`flex-shrink-0 w-6 h-6 rounded-full border-2 flex items-center justify-center transition-all mt-2 ${
                    isWatchedEp
                      ? "bg-accent border-accent"
                      : "border-[#3d3d5c] hover:border-accent"
                  } ${isLoading ? "animate-pulse" : ""}`}
                >
                  {isWatchedEp && (
                    <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12"/>
                    </svg>
                  )}
                </button>
                {ep.still ? (
                  <div className="flex-shrink-0 w-28 md:w-40 aspect-video rounded-lg overflow-hidden bg-bg-primary relative">
                    <PosterImage
                      src={ep.still}
                      alt={ep.name}
                      fill
                      className="rounded-lg"
                      sizes="(max-width: 768px) 112px, 160px"
                    />
                  </div>
                ) : (
                  <div className="flex-shrink-0 w-28 md:w-40 aspect-video rounded-lg overflow-hidden bg-bg-primary flex items-center justify-center">
                    <span className="text-2xl text-[#25253a] font-bold">{ep.number}</span>
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-semibold text-accent">{ep.number}</span>
                    <h3 className="text-sm font-medium text-text-primary truncate">{ep.name}</h3>
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-[10px] text-text-secondary">
                    {ep.runtime > 0 && <span>{formatRuntime(ep.runtime)}</span>}
                    {ep.airDate && <span>{ep.airDate}</span>}
                    {ep.rating > 0 && <span className="text-gold"><span className="sr-only">Seriez Rating: </span>★ {ep.rating}/10</span>}
                  </div>
                  {ep.overview && (
                    <p className="mt-1 text-xs text-text-secondary leading-relaxed line-clamp-2">
                      {stripHtml(ep.overview)}
                    </p>
                  )}
                </div>
              </div>
            )})}
          </div>
          {data.episodes.length > EPISODES_PER_PAGE && (
            <div className="mt-4 flex items-center justify-center gap-1 flex-wrap">
              <button
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="px-2 py-1 text-xs rounded bg-bg-card text-text-secondary hover:text-text-primary disabled:opacity-30 transition-colors"
              >
                ← Prev
              </button>
              {Array.from({ length: totalEpPages }, (_, i) => i + 1)
                .filter(p => p === 1 || p === totalEpPages || Math.abs(p - currentPage) <= 2)
                .reduce<(number | "...")[]>((acc, p, idx, arr) => {
                  if (idx > 0 && p - (arr[idx - 1] as number) > 1) acc.push("...");
                  acc.push(p);
                  return acc;
                }, [])
                .map((item, i) =>
                  item === "..." ? (
                    <span key={`dots-${i}`} className="px-1 text-[10px] text-text-secondary">…</span>
                  ) : (
                    <button
                      key={item}
                      onClick={() => setCurrentPage(item as number)}
                      className={`w-7 h-7 text-xs rounded-full transition-colors ${
                        currentPage === item
                          ? "bg-accent text-white"
                          : "bg-bg-card text-text-secondary hover:text-text-primary"
                      }`}
                    >
                      {item}
                    </button>
                  )
                )}
              <button
                onClick={() => setCurrentPage(p => Math.min(totalEpPages, p + 1))}
                disabled={currentPage === totalEpPages}
                className="px-2 py-1 text-xs rounded bg-bg-card text-text-secondary hover:text-text-primary disabled:opacity-30 transition-colors"
              >
                Next →
              </button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
