"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bookmark, Heart, Loader2, MapPin, Pause, Play, Share2, Volume2, VolumeX } from "lucide-react";
import { PLATFORM_LABEL, buildPlayerSrc, youtubeCommand, type YouTubeCommand } from "@/lib/videoFeed/embed";
import type { FeedVideo } from "@/lib/videoFeed/types";
import { createTracker, type Tracker } from "@/components/site/discover/tracker";
import { cn } from "@/lib/utils";

type Options = { categories: { key: string; label: string }[]; countries: { slug: string; name: string }[] };

function InterestBar({ onChange }: { onChange: () => void }) {
  const [opts, setOpts] = useState<Options | null>(null);
  const [cats, setCats] = useState<string[]>([]);
  const [ctrs, setCtrs] = useState<string[]>([]);

  useEffect(() => {
    fetch("/api/v1/videos/preferences", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) { setOpts(d.options); setCats(d.categories); setCtrs(d.countries); } })
      .catch(() => {});
  }, []);

  async function save(nc: string[], nco: string[]) {
    setCats(nc); setCtrs(nco);
    await fetch("/api/v1/videos/preferences", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ categories: nc, countries: nco }), credentials: "same-origin" }).catch(() => {});
    onChange();
  }
  if (!opts) return null;
  const chip = (on: boolean) => cn("shrink-0 rounded-full border px-3 py-1 text-xs backdrop-blur transition-colors", on ? "border-gold bg-gold/25 text-white" : "border-white/25 bg-black/30 text-white/80 hover:border-white/50");
  return (
    <div className="no-scrollbar absolute inset-x-0 top-0 z-30 flex gap-2 overflow-x-auto bg-gradient-to-b from-black/70 to-transparent px-3 pb-6 pt-3" aria-label="Choose your interests">
      {opts.categories.map((c) => (
        <button key={c.key} type="button" aria-pressed={cats.includes(c.key)} className={chip(cats.includes(c.key))}
          onClick={() => save(cats.includes(c.key) ? cats.filter((x) => x !== c.key) : [...cats, c.key].slice(0, 8), ctrs)}>{c.label}</button>
      ))}
      {opts.countries.map((c) => (
        <button key={c.slug} type="button" aria-pressed={ctrs.includes(c.slug)} className={chip(ctrs.includes(c.slug))}
          onClick={() => save(cats, ctrs.includes(c.slug) ? ctrs.filter((x) => x !== c.slug) : [...ctrs, c.slug].slice(0, 8))}>{c.name}</button>
      ))}
    </div>
  );
}

function RailButton({ label, onClick, pressed, children }: { label: string; onClick: () => void; pressed?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} aria-pressed={pressed} onClick={onClick} className="flex flex-col items-center gap-1 text-white drop-shadow">
      <span className={cn("flex h-11 w-11 items-center justify-center rounded-full bg-black/40 backdrop-blur transition-transform active:scale-90", pressed && "bg-gold/80")}>{children}</span>
    </button>
  );
}

function FeedItem({ video, index, active, muted, paused, onToggleMute, onTogglePause, tracker }: {
  video: FeedVideo; index: number; active: boolean; muted: boolean; paused: boolean;
  onToggleMute: () => void; onTogglePause: () => void; tracker: Tracker | null;
}) {
  const [ready, setReady] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [liked, setLiked] = useState(video.liked);
  const [saved, setSaved] = useState(video.saved);
  const [toast, setToast] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const isYT = video.platform === "YOUTUBE";
  const src = active && typeof window !== "undefined" ? buildPlayerSrc(video.platform, video.embedUrl, window.location.origin) : null;
  const poster = !posterFailed && video.thumbnailUrl ? video.thumbnailUrl : video.place.imageUrl;

  const post = useCallback((cmd: YouTubeCommand) => {
    if (isYT) iframeRef.current?.contentWindow?.postMessage(youtubeCommand(cmd), "https://www.youtube-nocookie.com");
  }, [isYT]);

  useEffect(() => { if (ready) post(muted ? "mute" : "unMute"); }, [muted, ready, post]);
  useEffect(() => { if (ready) post(paused ? "pauseVideo" : "playVideo"); }, [paused, ready, post]);
  useEffect(() => { if (!active) setReady(false); }, [active]);

  async function react(kind: "LIKE" | "SAVE") {
    const set = kind === "LIKE" ? setLiked : setSaved;
    const next = kind === "LIKE" ? !liked : !saved;
    set(next);
    try {
      const res = await fetch(`/api/v1/videos/${video.id}/reaction`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, active: next }), credentials: "same-origin" });
      if (!res.ok) throw new Error();
    } catch { set(!next); setToast("Couldn't save that. Try again."); setTimeout(() => setToast(null), 2000); }
  }

  async function share() {
    const url = `${window.location.origin}/explore?v=${video.id}`;
    tracker?.event("VIDEO_SHARE", video.id);
    try {
      if (navigator.share) await navigator.share({ title: video.title, text: `${video.place.name} on HorizonSpot`, url });
      else { await navigator.clipboard.writeText(url); setToast("Link copied"); setTimeout(() => setToast(null), 1500); }
    } catch { /* cancelled */ }
  }

  const initials = video.place.name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();

  return (
    <section data-index={index} className="relative flex h-full snap-start snap-always items-center justify-center" aria-label={`${video.title} — ${video.place.name}`}>
      <div className="relative h-full w-full overflow-hidden bg-black sm:h-[calc(100%-1rem)] sm:w-auto sm:max-w-full sm:aspect-[9/16] sm:rounded-2xl">
        {poster && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={poster} alt="" loading={index < 2 ? "eager" : "lazy"} onError={() => setPosterFailed(true)}
            className={cn("absolute inset-0 h-full w-full object-cover", video.format === "LONG" && "scale-110 opacity-50 blur-2xl")} />
        )}
        {src && (
          <div className={cn("absolute", video.format === "LONG" ? "inset-x-0 top-1/2 aspect-video -translate-y-1/2" : "inset-0")}>
            <iframe ref={iframeRef} key={video.id} src={src} title={video.title} onLoad={() => setReady(true)}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen" referrerPolicy="strict-origin-when-cross-origin"
              sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox allow-forms"
              className="h-full w-full border-0" />
          </div>
        )}
        {active && !ready && src && <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/30"><Loader2 className="h-8 w-8 animate-spin text-white" aria-label="Loading video" /></div>}
        {active && !src && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/60 p-6 text-center">
            <a href={video.sourceUrl} target="_blank" rel="noopener noreferrer" className="rounded-full bg-white px-4 py-2 text-sm font-medium text-black">Watch on {PLATFORM_LABEL[video.platform]}</a>
          </div>
        )}

        {/* YouTube: full-card tap toggles play (we control it via the player API). Others keep native controls. */}
        {active && isYT && ready && <button type="button" className="absolute inset-0 z-10" aria-label={paused ? "Play video" : "Pause video"} onClick={onTogglePause} />}
        {active && isYT && paused && ready && <Play className="pointer-events-none absolute left-1/2 top-1/2 z-10 h-16 w-16 -translate-x-1/2 -translate-y-1/2 fill-white text-white/90" />}
        {/* Edge strips keep vertical swiping working over embeds that capture touches */}
        {!isYT && <><div className="absolute inset-y-0 left-0 z-10 w-6 touch-pan-y" /><div className="absolute inset-y-0 right-0 z-10 w-6 touch-pan-y" /></>}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-4 pb-5 pt-24">
          <div className="pointer-events-auto max-w-[78%] space-y-1.5 text-white">
            <Link href={video.place.href} onClick={() => { tracker?.event("PLACE_PROFILE_CLICK", video.id); tracker?.flush({ beacon: true }); }} className="block text-base font-semibold leading-tight drop-shadow hover:underline">{video.place.name}</Link>
            <p className="flex items-center gap-1 text-xs text-white/85"><MapPin className="h-3 w-3" />{[video.place.city, video.place.country].filter(Boolean).join(", ")}</p>
            <p className="line-clamp-2 text-sm text-white/90">{video.title}</p>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="rounded bg-white/15 px-1.5 py-0.5">{video.place.categoryLabel}</span>
              <span className="rounded bg-white/15 px-1.5 py-0.5">{PLATFORM_LABEL[video.platform]}</span>
              <span className="rounded bg-white/15 px-1.5 py-0.5">{video.format === "SHORT" ? "Short" : "Long"}</span>
              <a href={video.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-white/80 underline-offset-2 hover:underline">via {PLATFORM_LABEL[video.platform]}{video.attribution ? ` · @${video.attribution.replace(/^@/, "")}` : ""}</a>
            </div>
          </div>
        </div>

        <div className="absolute bottom-24 right-3 z-20 flex flex-col items-center gap-4">
          <Link href={video.place.href} aria-label={`View ${video.place.name} on HorizonSpot`}
            onClick={() => { tracker?.event("PLACE_PROFILE_CLICK", video.id); tracker?.flush({ beacon: true }); }}
            className="block h-12 w-12 overflow-hidden rounded-full border-2 border-white bg-surface-raised shadow-lg">
            {video.place.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={video.place.imageUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
            ) : <span className="flex h-full w-full items-center justify-center text-sm font-semibold text-white">{initials}</span>}
          </Link>
          <RailButton label={liked ? "Unlike" : "Like"} pressed={liked} onClick={() => react("LIKE")}><Heart className={cn("h-5 w-5", liked && "fill-current")} /></RailButton>
          <RailButton label={saved ? "Remove from favourites" : "Save to favourites"} pressed={saved} onClick={() => react("SAVE")}><Bookmark className={cn("h-5 w-5", saved && "fill-current")} /></RailButton>
          <RailButton label="Share" onClick={share}><Share2 className="h-5 w-5" /></RailButton>
          <Link href={video.place.href} aria-label={`Explore ${video.place.name}`}
            onClick={() => { tracker?.event("EXPLORE_PLACE_CLICK", video.id); tracker?.flush({ beacon: true }); }}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-gold text-black shadow-lg"><MapPin className="h-5 w-5" /></Link>
          {isYT && <RailButton label={muted ? "Unmute" : "Mute"} onClick={onToggleMute}>{muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}</RailButton>}
          {isYT && ready && <RailButton label={paused ? "Play" : "Pause"} onClick={onTogglePause}>{paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}</RailButton>}
        </div>
        {toast && <div role="status" className="absolute left-1/2 top-16 z-30 -translate-x-1/2 rounded-full bg-black/80 px-3 py-1.5 text-xs text-white">{toast}</div>}
      </div>
    </section>
  );
}

export function DiscoverFeed({ initialItems, initialHasMore }: { initialItems: FeedVideo[]; initialHasMore: boolean }) {
  const [items, setItems] = useState(initialItems);
  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(true);
  const [paused, setPaused] = useState(false);
  const [empty, setEmpty] = useState(initialItems.length === 0);
  const containerRef = useRef<HTMLDivElement>(null);
  const trackerRef = useRef<Tracker | null>(null);
  const seen = useRef<string[]>(initialItems.map((i) => i.id));
  const loading = useRef(false);
  const hasMore = useRef(initialHasMore);

  useEffect(() => { trackerRef.current = createTracker(); return () => trackerRef.current?.destroy(); }, []);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting && e.intersectionRatio >= 0.6) setActive(Number((e.target as HTMLElement).dataset.index));
    }, { root, threshold: [0.6] });
    root.querySelectorAll("[data-index]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items.length]);

  const activeId = items[active]?.id;
  const activeDur = items[active]?.durationSeconds ?? null;
  useEffect(() => {
    if (!activeId) return;
    setPaused(false);
    trackerRef.current?.enter(activeId, activeDur);
    return () => trackerRef.current?.leave();
  }, [activeId, activeDur]);
  useEffect(() => { trackerRef.current?.setPlaying(!paused); }, [paused]);

  const loadMore = useCallback(async (reset = false) => {
    if (loading.current) return;
    loading.current = true;
    try {
      const qs = new URLSearchParams({ limit: "6" });
      const exclude = reset ? [] : seen.current.slice(-120);
      if (exclude.length) qs.set("exclude", exclude.join(","));
      const res = await fetch(`/api/v1/videos/feed?${qs}`, { credentials: "same-origin" });
      if (!res.ok) return;
      const data = (await res.json()) as { items: FeedVideo[]; hasMore: boolean };
      hasMore.current = data.hasMore;
      if (reset) {
        seen.current = data.items.map((i) => i.id);
        setItems(data.items); setActive(0); setEmpty(data.items.length === 0);
        containerRef.current?.scrollTo({ top: 0 });
      } else {
        const fresh = data.items.filter((i) => !seen.current.includes(i.id));
        seen.current.push(...fresh.map((i) => i.id));
        if (fresh.length) setItems((cur) => [...cur, ...fresh]);
      }
    } finally { loading.current = false; }
  }, []);

  useEffect(() => { if (items.length > 0 && items.length - active <= 3 && hasMore.current) void loadMore(); }, [active, items.length, loadMore]);

  function go(delta: number) {
    const el = containerRef.current?.querySelector<HTMLElement>(`[data-index="${Math.min(items.length - 1, Math.max(0, active + delta))}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); go(-1); }
    else if (e.key.toLowerCase() === "m") setMuted((m) => !m);
    else if (e.key === " " && items[active]?.platform === "YOUTUBE") { e.preventDefault(); setPaused((p) => !p); }
  }

  return (
    <div className="relative h-[calc(100dvh-4rem)] bg-black">
      <InterestBar onChange={() => void loadMore(true)} />
      {empty ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-white">
          <p className="font-display text-xl">No travel videos yet</p>
          <p className="max-w-sm text-sm text-white/70">We're still collecting videos for places across East Africa. Meanwhile, browse places directly.</p>
          <Link href="/hotel" className="rounded-full bg-gold px-4 py-2 text-sm font-medium text-black">Browse hotels</Link>
        </div>
      ) : (
        <div ref={containerRef} tabIndex={0} onKeyDown={onKey} role="feed" aria-label="HorizonSpot Discover travel videos"
          className="no-scrollbar h-full snap-y snap-mandatory overflow-y-scroll overscroll-contain outline-none">
          {items.map((v, i) => (
            <div key={v.id} className="h-full">
              <FeedItem video={v} index={i} active={i === active} muted={muted} paused={paused}
                onToggleMute={() => setMuted((m) => !m)} onTogglePause={() => setPaused((p) => !p)} tracker={trackerRef.current} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}