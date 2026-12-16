// Batched, deduplicated, privacy-light event tracker. Playback inside third-party iframes can't be observed
// directly, so watch time = time the video was the active card while the tab was visible and not paused.
export type Tracker = {
  enter(videoId: string, durationSeconds: number | null): void;
  leave(): void;
  setPlaying(playing: boolean): void;
  event(type: string, videoId: string): void;
  flush(opts?: { beacon?: boolean }): void;
  destroy(): void;
};

type Ev = { type: string; videoId: string; durationMs?: number; clientEventId: string };
const uid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export function createTracker(): Tracker {
  const queue: Ev[] = [];
  const impressed = new Set<string>();
  let cur: { id: string; dur: number | null; start: number; acc: number; running: boolean; played: boolean; completed: boolean; timer: ReturnType<typeof setTimeout> | null } | null = null;

  const push = (type: string, videoId: string, durationMs?: number) => { queue.push({ type, videoId, durationMs, clientEventId: uid() }); if (queue.length >= 20) flush(); };

  function flush(opts?: { beacon?: boolean }) {
    while (queue.length) {
      const body = JSON.stringify({ events: queue.splice(0, 50) });
      if (opts?.beacon && navigator.sendBeacon) navigator.sendBeacon("/api/v1/videos/events", new Blob([body], { type: "application/json" }));
      else void fetch("/api/v1/videos/events", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true, credentials: "same-origin" }).catch(() => {});
    }
  }

  const tick = () => { if (cur?.running) { cur.acc += Date.now() - cur.start; cur.start = Date.now(); } };
  const setRunning = (r: boolean) => { if (!cur) return; tick(); cur.running = r && !document.hidden; cur.start = Date.now(); };

  function leave() {
    if (!cur) return;
    tick();
    if (cur.timer) clearTimeout(cur.timer);
    const ms = cur.acc;
    if (ms >= 1000) push("WATCH_DURATION", cur.id, ms);
    if (cur.dur && cur.dur <= 900) {
      if (!cur.completed && ms >= cur.dur * 900) push("VIDEO_COMPLETION", cur.id);
      if (ms >= cur.dur * 1800) push("VIDEO_REPLAY", cur.id);
    }
    cur = null;
  }

  const onVis = () => { if (document.hidden) { tick(); if (cur) cur.running = false; flush({ beacon: true }); } else if (cur) { cur.running = true; cur.start = Date.now(); } };
  const onHide = () => { leave(); flush({ beacon: true }); };
  const interval = setInterval(() => flush(), 5000);
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onHide);

  return {
    enter(id, dur) {
      leave();
      cur = { id, dur, start: Date.now(), acc: 0, running: !document.hidden, played: false, completed: false, timer: null };
      if (!impressed.has(id)) { impressed.add(id); push("VIDEO_IMPRESSION", id); }
      cur.timer = setTimeout(() => { if (cur && !cur.played) { cur.played = true; push("VIDEO_PLAY", cur.id); } }, 800);
    },
    leave,
    setPlaying(p) { setRunning(p); if (cur && !p) push("VIDEO_PAUSE", cur.id); },
    event(type, id) { push(type, id); },
    flush,
    destroy() { leave(); flush({ beacon: true }); clearInterval(interval); document.removeEventListener("visibilitychange", onVis); window.removeEventListener("pagehide", onHide); },
  };
}