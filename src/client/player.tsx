import Hls from "hls.js";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { Chapter, SponsorAction, SponsorSegment, VideoDetails } from "../shared/types";
import { currentChapter } from "../shared/chapters";
import { embedSrcAt } from "../shared/embed";
import { formatDuration } from "../shared/time";
import { api } from "./api";
import { SPONSOR_CATEGORIES } from "./library";
import { absoluteOffset, behindLive, mediaTimeForOffset, seekableOf, streamStartMs } from "./live-resume";
import { allowPip, pipActive, prefersNativeHls, togglePip, type PipVideo } from "./pip";

const LABELS: Record<string, string> = Object.fromEntries(SPONSOR_CATEGORIES.map((item) => [item.id, item.label]));
const COLORS: Record<string, string> = Object.fromEntries(SPONSOR_CATEGORIES.map((item) => [item.id, item.color]));

export function Player({
  details,
  startAt,
  skipSeconds,
  sponsorModes,
  theater,
  onTheater,
  onProgress,
  onStreamFailed,
  chapters = [],
  seekTo,
  onClock,
  onLiveOffset,
  liveOffset = 0,
  sourceUrl,
  sourceMime,
  onNext,
}: {
  details: VideoDetails;
  startAt: number;
  skipSeconds: number;
  sponsorModes: Record<string, SponsorAction>;
  theater: boolean;
  onTheater: () => void;
  onProgress: (position: number, duration: number, completed: boolean) => void;
  onStreamFailed?: () => void;
  chapters?: Chapter[];
  seekTo?: { n: number; seconds: number } | null;
  onClock?: (seconds: number) => void;
  /** Broadcast offset, measured from streamStartedAt, while this is still live. */
  onLiveOffset?: (offsetSec: number) => void;
  /** Saved broadcast offset to restore when this live video is opened again. */
  liveOffset?: number;
  sourceUrl?: string;
  sourceMime?: string;
  /** Next video in a playlist, for the lock screen and picture-in-picture controls. */
  onNext?: () => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [audioOnly, setAudioOnly] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(details.durationSec || 0);
  const [segments, setSegments] = useState<SponsorSegment[]>([]);
  const [skipOffer, setSkipOffer] = useState<SponsorSegment | null>(null);
  const [toast, setToast] = useState<{ text: string; undo: () => void } | null>(null);
  const [flash, setFlash] = useState<"back" | "fwd" | null>(null);
  const [error, setError] = useState("");
  const [quality, setQuality] = useState(0);
  const ignored = useRef(new Set<string>());
  const lastTime = useRef(0);
  const toastTimer = useRef(0);
  const tap = useRef({ t: 0, side: "" as string });
  const usingProxy = useRef(false);
  const reported = useRef(false);
  const liveHold = useRef<{ currentTime: number; at: number; offsetSec: number } | null>(null);
  const liveOffsetRef = useRef(liveOffset);
  liveOffsetRef.current = liveOffset;
  const [behind, setBehind] = useState(0);
  const [pipOn, setPipOn] = useState(false);
  const failRef = useRef(onStreamFailed);
  failRef.current = onStreamFailed;
  function reportStreamFailure() {
    if (reported.current) return;
    reported.current = true;
    failRef.current?.();
  }

  const playable = details.streams.filter((stream) => stream.hasAudio && stream.hasVideo);
  const chosen = playable[quality] || playable[0] || details.streams[0];
  const hlsDirect = details.hlsUrl;
  const mediaUrl = chosen?.url || hlsDirect || "";

  useEffect(() => {
    if (details.source !== "youtube") {
      setSegments([]);
      return;
    }
    api.segments(details.id).then(setSegments).catch(() => setSegments([]));
  }, [details.id, details.source]);

  useEffect(() => {
    if (!seekTo) return;
    const el = (audioOnly ? audioRef.current : videoRef.current) as HTMLMediaElement | null;
    if (!el) return;
    el.currentTime = seekTo.seconds;
    el.play().catch(() => undefined);
  }, [seekTo?.n, audioOnly]);

  useEffect(() => {
    const video = videoRef.current;
    const audio = audioRef.current;
    if (!video || !audio || (!mediaUrl && !sourceUrl)) {
      setError(details.warning || "No playable stream was returned.");
      if (!sourceUrl) reportStreamFailure();
      return;
    }
    setError("");
    usingProxy.current = false;
    let hls: Hls | null = null;
    const target = () => (audioOnly ? audio : video);
    const nativeHls = prefersNativeHls(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
    allowPip(video);
    if (sourceUrl) {
      const localHls = /mpegurl|m3u8/i.test(sourceMime || "");
      const el = audioOnly ? audio : video;
      if (localHls && !nativeHls && Hls.isSupported()) {
        hls = new Hls();
        hls.loadSource(sourceUrl);
        hls.attachMedia(el);
      } else {
        el.src = sourceUrl;
      }
      const onMeta = () => {
        const length = el.duration || details.durationSec || 0;
        setDuration(length);
        if (startAt > 5 && startAt < length - 8) el.currentTime = startAt;
      };
      el.addEventListener("loadedmetadata", onMeta);
      return () => {
        el.removeEventListener("loadedmetadata", onMeta);
        hls?.destroy();
      };
    }
    const isHls = Boolean(hlsDirect) && (!chosen || /mpegurl|m3u8/i.test(chosen.mime + chosen.url));
    const direct = isHls ? hlsDirect! : chosen?.url || mediaUrl;
    const proxied = isHls ? details.hlsProxyUrl : chosen?.proxyUrl;
    const url = isHls && !nativeHls ? proxied || direct : direct;

    function attach(src: string, viaHls: boolean) {
      hls?.destroy();
      hls = null;
      video!.removeAttribute("src");
      audio!.removeAttribute("src");
      const el = audioOnly ? audio! : video!;
      if (viaHls && !nativeHls && Hls.isSupported()) {
        hls = new Hls({ enableWorker: true, startPosition: details.live ? -1 : 0, liveDurationInfinity: Boolean(details.live) });
        hls.loadSource(src);
        hls.attachMedia(el);
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (!usingProxy.current && proxied && src !== proxied) {
            usingProxy.current = true;
            attach(proxied, true);
            return;
          }
          setError("The stream stopped before it could play.");
          reportStreamFailure();
        });
      } else {
        el.src = src;
      }
    }

    attach(url, isHls);
    const el = target();
    const onMeta = () => {
      const length = Number.isFinite(el.duration) ? el.duration : details.durationSec || 0;
      setDuration(length);
      if (details.live) {
        const started = streamStartMs(details);
        if (started && liveOffsetRef.current > 8) {
          const place = mediaTimeForOffset(liveOffsetRef.current, started, Date.now(), seekableOf(el), el.duration);
          el.currentTime = place.time;
          if (place.clamped) setError("");
          if (place.clamped) setBehind(Math.max(0, seekableOf(el).end - place.time));
        }
        return;
      }
      if (startAt > 5 && length > startAt + 8) el.currentTime = startAt;
    };
    el.addEventListener("loadedmetadata", onMeta);
    return () => {
      el.removeEventListener("loadedmetadata", onMeta);
      hls?.destroy();
    };
    // restart only when the chosen file or audio mode changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [details.id, quality, audioOnly, mediaUrl, hlsDirect, sourceUrl, sourceMime, details.live]);

  useEffect(() => {
    if (!details.live) return;
    const el = (audioOnly ? audioRef.current : videoRef.current) as HTMLMediaElement | null;
    if (!el) return;
    const started = streamStartMs(details);
    const capture = () => {
      if (!started) return;
      const behind = behindLive(el);
      liveHold.current = { currentTime: el.currentTime, at: Date.now(), offsetSec: absoluteOffset(started, Date.now(), behind) };
    };
    const restore = () => {
      const hold = liveHold.current;
      if (!hold || !started) return;
      const restarted = el.currentTime < 1 && hold.currentTime > 2;
      if (!restarted && Math.abs(el.currentTime - hold.currentTime) < 1.5) return;
      const place = mediaTimeForOffset(hold.offsetSec, started, Date.now(), seekableOf(el), el.duration);
      el.currentTime = place.time;
      if (place.clamped) {
        setToast({ text: "That part of the live stream has scrolled off. Playing from the earliest point still available.", undo: () => undefined });
      }
    };
    const onVis = () => {
      if (pipActive(videoRef.current as PipVideo | null)) return;
      if (document.visibilityState === "hidden") capture();
      else restore();
    };
    el.addEventListener("pause", capture);
    el.addEventListener("play", restore);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pageshow", restore);
    return () => {
      el.removeEventListener("pause", capture);
      el.removeEventListener("play", restore);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pageshow", restore);
    };
  }, [details.live, details.streamStartedAt, details.publishedAt, audioOnly, details.id]);

  useEffect(() => {
    const video = videoRef.current;
    const audio = audioRef.current;
    const el = audioOnly ? audio : video;
    if (!el) return;
    const onTime = () => {
      const time = el.currentTime || 0;
      const length = el.duration || duration || 0;
      setCurrent(time);
      onClock?.(time);
      setPlaying(!el.paused);
      if (details.live) {
        const gap = behindLive(el);
        setBehind(gap);
        const started = streamStartMs(details);
        if (started && Math.floor(time) % 5 === 0) onLiveOffset?.(absoluteOffset(started, Date.now(), gap));
      }
      if (length > 0 && time - lastTime.current < 2 && time >= lastTime.current) {
        const active = segments.find((segment) => time >= segment.start && time < segment.end - 0.35 && !ignored.current.has(segment.id));
        const mode = active ? sponsorModes[active.category] || "off" : "off";
        if (active && mode === "auto") {
          const back = time;
          ignored.current.add(active.id);
          el.currentTime = active.end;
          showToast(`Skipped ${labelOf(active.category).toLowerCase()}`, () => {
            ignored.current.delete(active.id);
            el.currentTime = back;
            el.play().catch(() => undefined);
          });
        } else if (active && mode === "button") {
          setSkipOffer(active);
        } else if (!active) {
          setSkipOffer(null);
        }
      }
      lastTime.current = time;
      if (length > 0 && Math.floor(time) % 5 === 0) {
        onProgress(time, length, time / length >= 0.9);
        if ("mediaSession" in navigator && "setPositionState" in navigator.mediaSession) {
          try {
            navigator.mediaSession.setPositionState({
              duration: length,
              playbackRate: el.playbackRate || 1,
              position: Math.min(time, length),
            });
          } catch {
            /* a live stream has no finite duration */
          }
        }
      }
    };
    const onEnded = () => {
      const length = el.duration || duration || 0;
      onProgress(length, length, true);
      setPlaying(false);
    };
    const onError = () => {
      if (!usingProxy.current && chosen?.proxyUrl && el.src !== location.origin + chosen.proxyUrl && !el.src.endsWith(chosen.proxyUrl)) {
        usingProxy.current = true;
        el.src = chosen.proxyUrl;
        el.play().catch(() => undefined);
        return;
      }
      if (!el.error) return;
      setError("Playback failed. Try another quality, or the site may be blocking this server.");
      reportStreamFailure();
    };
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("ended", onEnded);
    el.addEventListener("error", onError);
    el.addEventListener("play", () => setPlaying(true));
    el.addEventListener("pause", () => setPlaying(false));
    return () => {
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("error", onError);
    };
  }, [audioOnly, segments, sponsorModes, duration, chosen, details.id, details.live, details.streamStartedAt, details.publishedAt, onProgress, onLiveOffset]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (event.target as HTMLElement)?.isContentEditable) return;
      const el = (audioOnly ? audioRef.current : videoRef.current) as HTMLMediaElement | null;
      if (!el) return;
      if (event.key === " " || event.key === "k" || event.key === "K") {
        event.preventDefault();
        toggle(el);
      } else if (event.key === "j" || event.key === "J") {
        event.preventDefault();
        nudge(el, -skipSeconds, "back");
      } else if (event.key === "l" || event.key === "L") {
        event.preventDefault();
        nudge(el, skipSeconds, "fwd");
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        nudge(el, -5, "back");
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        nudge(el, 5, "fwd");
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        el.volume = Math.min(1, el.volume + 0.05);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        el.volume = Math.max(0, el.volume - 0.05);
      } else if (event.key === "f" || event.key === "F") {
        event.preventDefault();
        fullscreen();
      } else if (event.key === "t" || event.key === "T") {
        event.preventDefault();
        onTheater();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [audioOnly, skipSeconds, onTheater]);

  useEffect(() => {
    const el = (audioOnly ? audioRef.current : videoRef.current) as HTMLMediaElement | null;
    if (!el || !("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: details.title,
      artist: details.channel.name,
      artwork: details.thumbnail ? [{ src: details.thumbnail }] : [],
    });
    const safe = (name: MediaSessionAction, fn: () => void) => {
      try {
        navigator.mediaSession.setActionHandler(name, fn);
      } catch {
        /* some browsers reject a handler */
      }
    };
    safe("play", () => {
      navigator.mediaSession.playbackState = "playing";
      void el.play();
    });
    safe("pause", () => {
      navigator.mediaSession.playbackState = "paused";
      el.pause();
    });
    safe("seekbackward", () => nudge(el, -skipSeconds, "back"));
    safe("seekforward", () => nudge(el, skipSeconds, "fwd"));
    try {
      navigator.mediaSession.setActionHandler("seekto", (info) => {
        if (typeof info.seekTime === "number") el.currentTime = info.seekTime;
      });
    } catch {
      /* seekto is missing on some phones */
    }
    try {
      navigator.mediaSession.setActionHandler("nexttrack", onNext ? () => onNext() : null);
    } catch {
      /* next is missing when there is no playlist */
    }
    const onPlay = () => { navigator.mediaSession.playbackState = "playing"; };
    const onPause = () => { navigator.mediaSession.playbackState = "paused"; };
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    return () => {
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      try { navigator.mediaSession.setActionHandler("nexttrack", null); } catch { /* ignore */ }
    };
  }, [details.title, details.channel.name, details.thumbnail, audioOnly, skipSeconds, onNext]);

  function showToast(text: string, undo: () => void) {
    setToast({ text, undo });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 5000);
  }

  function activeEl() {
    return (audioOnly ? audioRef.current : videoRef.current) as HTMLMediaElement | null;
  }

  function toggle(el = activeEl()) {
    if (!el) return;
    if (el.paused) el.play().catch(() => setError("The browser blocked playback."));
    else el.pause();
  }

  function nudge(el: HTMLMediaElement, delta: number, side: "back" | "fwd") {
    const length = el.duration || duration || 0;
    el.currentTime = Math.max(0, Math.min(length || Infinity, el.currentTime + delta));
    setFlash(side);
    window.setTimeout(() => setFlash(null), 450);
  }

  function fullscreen() {
    const frame = frameRef.current;
    const video = videoRef.current as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
      return;
    }
    if (frame?.requestFullscreen) {
      frame.requestFullscreen().catch(() => video?.webkitEnterFullscreen?.());
    } else {
      video?.webkitEnterFullscreen?.();
    }
  }

  useEffect(() => {
    const video = videoRef.current as PipVideo | null;
    if (!video) return;
    allowPip(video);
    const sync = () => setPipOn(pipActive(video));
    video.addEventListener("enterpictureinpicture", sync);
    video.addEventListener("leavepictureinpicture", sync);
    video.addEventListener("webkitpresentationmodechanged", sync);
    return () => {
      video.removeEventListener("enterpictureinpicture", sync);
      video.removeEventListener("leavepictureinpicture", sync);
      video.removeEventListener("webkitpresentationmodechanged", sync);
    };
  }, [details.id]);

  function pip() {
    const video = videoRef.current as PipVideo | null;
    if (!video) return;
    allowPip(video);
    void togglePip(video).then(() => setPipOn(pipActive(video))).catch(() => {
      setError("Picture in picture isn't available for this video.");
    });
  }

  function onSurfaceTap(event: PointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("button, input, a")) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const side = x < rect.width * 0.35 ? "back" : x > rect.width * 0.65 ? "fwd" : "mid";
    const now = Date.now();
    if (side !== "mid" && tap.current.side === side && now - tap.current.t < 320) {
      const el = activeEl();
      if (el) nudge(el, side === "back" ? -skipSeconds : skipSeconds, side);
      tap.current = { t: 0, side: "" };
      return;
    }
    tap.current = { t: now, side };
    if (side === "mid") toggle();
  }

  const length = duration || details.durationSec || 0;
  const pct = length ? Math.min(100, (current / length) * 100) : 0;

  return (
    <div className={`player-shell ${theater ? "is-theater" : ""}`} ref={frameRef}>
      <div className="player-frame" onPointerUp={onSurfaceTap}>
        <video ref={videoRef} playsInline disablePictureInPicture={false} poster={details.thumbnail} className={audioOnly ? "hidden-media" : ""} />
        <audio ref={audioRef} className="hidden-media" />
        {audioOnly && details.thumbnail && <img className="audio-poster" src={details.thumbnail} alt="" referrerPolicy="no-referrer" />}
        {flash && <div className={`seek-flash ${flash}`}>{flash === "back" ? `−${skipSeconds}s` : `+${skipSeconds}s`}</div>}
        {skipOffer && (
          <button
            className="skip-offer"
            type="button"
            onClick={() => {
              const el = activeEl();
              if (!el) return;
              ignored.current.add(skipOffer.id);
              el.currentTime = skipOffer.end;
              setSkipOffer(null);
            }}
          >
            Skip {labelOf(skipOffer.category).toLowerCase()}
          </button>
        )}
        {error && <p className="player-error">{error}</p>}
        <div className="controls">
          <button type="button" className="icon-btn" onClick={() => toggle()} aria-label={playing ? "Pause" : "Play"}>
            {playing ? "❚❚" : "▶"}
          </button>
          {!audioOnly && (
            <button type="button" className={`icon-btn pip-btn ${pipOn ? "on" : ""}`} onClick={pip} aria-label="Picture in picture" aria-pressed={pipOn}>
              PiP
            </button>
          )}
          <button type="button" className="icon-btn" onClick={() => activeEl() && nudge(activeEl()!, -skipSeconds, "back")} aria-label="Back">
            −{skipSeconds}
          </button>
          <button type="button" className="icon-btn" onClick={() => activeEl() && nudge(activeEl()!, skipSeconds, "fwd")} aria-label="Forward">
            +{skipSeconds}
          </button>
          <div className="scrub">
            <div className="track">
              {length > 0 &&
                segments.map((segment) =>
                  (sponsorModes[segment.category] || "off") === "off" ? null : (
                    <i
                      key={segment.id}
                      className="mark"
                      style={{
                        left: `${(segment.start / length) * 100}%`,
                        width: `${((segment.end - segment.start) / length) * 100}%`,
                        background: COLORS[segment.category] || "#fff",
                      }}
                    />
                  ),
                )}
              <b style={{ width: `${pct}%` }} />
              {length > 0 &&
                chapters.map((chapter) => (
                  <i key={chapter.start} className="chapter-mark" style={{ left: `${(chapter.start / length) * 100}%` }} title={chapter.title} />
                ))}
            </div>
            <input
              aria-label="Seek"
              type="range"
              min={0}
              max={length || 0}
              step={0.1}
              value={Math.min(current, length || 0)}
              onChange={(event) => {
                const el = activeEl();
                if (!el) return;
                el.currentTime = Number(event.target.value);
              }}
            />
          </div>
          <span className="time">
            {details.live ? (behind > 12 ? `${Math.round(behind)}s behind` : "Live") : `${formatDuration(current) || "0:00"} / ${formatDuration(length) || "0:00"}`}
          </span>
          {details.live && behind > 12 && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                const el = activeEl();
                if (!el) return;
                const { end } = seekableOf(el);
                el.currentTime = Math.max(0, end - 1);
                liveHold.current = null;
                setBehind(0);
                el.play().catch(() => undefined);
              }}
            >
              Go live
            </button>
          )}
          {playable.length > 1 && (
            <select aria-label="Quality" value={quality} onChange={(event) => setQuality(Number(event.target.value))}>
              {playable.map((stream, index) => (
                <option key={stream.quality + index} value={index}>
                  {stream.quality}
                </option>
              ))}
            </select>
          )}
          <button type="button" className={`icon-btn ${audioOnly ? "on" : ""}`} onClick={() => setAudioOnly((value) => !value)} aria-label="Background audio">
            Audio
          </button>
          <button type="button" className="icon-btn desktop-only" onClick={onTheater} aria-label="Theater">
            {theater ? "Exit" : "Theater"}
          </button>
          <button type="button" className="icon-btn" onClick={fullscreen} aria-label="Fullscreen">
            Full
          </button>
        </div>
      </div>
      {chapters.length > 0 && <p className="chapter-now">{currentChapter(chapters, current)?.title || chapters[0].title}</p>}
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => {
              toast.undo();
              setToast(null);
            }}
          >
            Undo
          </button>
        </div>
      )}
      <p className="shortcut-hint">Space or K play · J / L skip · arrows seek and volume · F full screen · T theater · double-tap the picture</p>
    </div>
  );
}

function labelOf(category: string) {
  return LABELS[category] || category;
}

export function EmbedFrame({ title, src, seekTo, onTime, onProgress }: {
  title: string;
  src: string;
  seekTo?: { n: number; seconds: number } | null;
  onTime?: (seconds: number) => void;
  onProgress?: (seconds: number, duration: number, completed: boolean) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [liveSrc, setLiveSrc] = useState(src);
  const timeRef = useRef(onTime);
  const progressRef = useRef(onProgress);
  const lastReport = useRef(0);
  const ended = useRef(false);
  timeRef.current = onTime;
  progressRef.current = onProgress;
  const origin = new URL(src).origin;
  const youtube = origin === "https://www.youtube-nocookie.com" || origin === "https://www.youtube.com";
  useEffect(() => {
    setLiveSrc(src);
    lastReport.current = 0;
    ended.current = false;
  }, [src]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== frameRef.current?.contentWindow) return;
      let data = event.data as { info?: { currentTime?: number; duration?: number; playerState?: number }; event?: string };
      if (typeof event.data === "string") {
        try { data = JSON.parse(event.data); } catch { return; }
      }
      const time = data?.info?.currentTime;
      if (typeof time !== "number" || !Number.isFinite(time) || time <= 0) return;
      timeRef.current?.(time);
      const duration = data.info?.duration;
      if (!youtube || typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0 || ended.current) return;
      const completed = data.info?.playerState === 0 && time / duration >= .98;
      const moving = data.info?.playerState === 1 || data.info?.playerState === 2;
      if (completed || (moving && Math.abs(time - lastReport.current) >= 12)) {
        ended.current = completed;
        lastReport.current = time;
        progressRef.current?.(Math.min(duration, time), duration, completed);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, youtube]);
  useEffect(() => {
    if (!seekTo) return;
    const frame = frameRef.current;
    if (youtube && frame?.contentWindow) {
      frame.contentWindow.postMessage(JSON.stringify({ event: "command", func: "seekTo", args: [seekTo.seconds, true] }), origin);
    }
    const next = embedSrcAt(src, seekTo.seconds);
    if (next) setLiveSrc(next);
  }, [seekTo?.n, src, origin, youtube]);
  return (
    <div className="player-shell">
      <div className="player-frame embedded-player-frame">
        <iframe
          ref={frameRef}
          className="embed-frame"
          src={liveSrc}
          title={title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() => {
            if (youtube) frameRef.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1 }), origin);
          }}
        />
      </div>
    </div>
  );
}
