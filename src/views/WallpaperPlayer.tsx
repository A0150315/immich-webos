import { useEffect, useState, useRef, useCallback, useMemo } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { Asset } from '../api/assets';
import { loadBlobUrl, revoke, appliesExifOrientation } from '../api/media';
import { thumbnailUrl, videoStreamUrl, originalUrl, getAssetLocation, getAssetOrientation, trashAsset, setAssetFavorite, isAssetOwner, isPermissionError, describeError } from '../api/client';
import { Key, isBack, dirFromKey } from '../nav/keys';
import { fetchStations, Station } from '../api/radio';
import { keepAwake } from '../api/screensaver';
import { Icon } from '../components/Icon';
import { IconName } from '../components/icons';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { aimAtFaces } from './faceCrop';
import {
  WALLPAPER_INTERVALS,
  getWallpaperIntervalMs,
  setWallpaperIntervalMs,
  getWallpaperFit,
  getWallpaperQuality,
  getAllowDelete,
  WALLPAPER_BRIGHTNESS_LEVELS,
  getWallpaperBrightness,
  setWallpaperBrightness,
  getWallpaperAutoDimMinutes,
} from '../settings';
import { useI18n, formatDate, MessageKey } from '../i18n';

interface Props {
  assets: Asset[];
  // 'photos': muted stills slideshow with the dwell-speed + background-music
  // controls. 'videos': clips play with their ORIGINAL audio, and the speed +
  // music controls are hidden (webOS has one hardware media pipeline — a
  // radio stream and a video can't decode at the same time, the video plane
  // just goes black). 'mixed': stills + videos with original audio; speed
  // selector stays visible for stills, music controls stay hidden.
  mode: 'photos' | 'videos' | 'mixed';
  initialShuffle?: boolean;
  queueKey?: number;
  shuffleBusy?: boolean;
  onExit: () => void;
  // called when nearing the end of the loaded list so more items can load
  onNearEnd?: (currentId?: string) => void;
  // called when the user toggles shuffle
  onShuffleChange?: (on: boolean) => Promise<boolean> | boolean | void;
  onAssetDeleted?: (id: string) => void;
  onAssetFavoriteChange?: (id: string, isFavorite: boolean) => void;
}

const NON_BROWSER_IMAGE_RE = /\.(heic|heif|dng|raw|cr2|cr3|nef|arw|raf|orf|rw2|tif|tiff)$/i;
const NON_BROWSER_MIME_RE = /^image\/(heic|heif|x-adobe-dng|x-canon-cr2|x-canon-cr3|x-nikon-nef|x-sony-arw|x-fuji-raf|x-olympus-orf|x-panasonic-rw2|tiff)$/i;
function needsPreviewOnly(a: Asset): boolean {
  return (
    (!!a.originalFileName && NON_BROWSER_IMAGE_RE.test(a.originalFileName)) ||
    (!!a.originalMimeType && NON_BROWSER_MIME_RE.test(a.originalMimeType))
  );
}

const HIDE_MS = 3000;
const BAR_IDLE_MS = 8000; // hide the focused bar after this long with no input
const CAPTION_DELAY_MS = 1000; // location/date animate in this long after a transition
const GENRES: ReadonlyArray<{ labelKey: MessageKey; tag: string }> = [
  { labelKey: 'wallpaper.genreAmbient', tag: 'ambient' },
  { labelKey: 'wallpaper.genreLofi', tag: 'lofi' },
  { labelKey: 'wallpaper.genreJazz', tag: 'jazz' },
  { labelKey: 'wallpaper.genreClassical', tag: 'classical' },
];
const WINDOW = 2; // stills prefetched ahead at original quality (TV bandwidth/RAM)
const MAX_GEO_CACHE = 300;
const VIDEO_STALL_MS = 8000; // skip a video whose playback has frozen for this long
const VIDEO_FIRST_FRAME_MS = 20000; // ...but a clip still fetching frame one gets longer
const PREBUFFER_S = 5; // seconds of the NEXT video to pre-download

function setBounded<K, V>(map: Map<K, V>, key: K, val: V, max: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

interface Cached {
  src: string;
  isVideo: boolean;
  blob: boolean; // owns an object URL (still) that must be revoked
  // stills: ready === decoded === true once the blob resolves.
  // videos: ready (navigable) on `loadedmetadata` while only metadata is
  // buffered; decoded (safe to show) on `loadeddata`, after it promotes to
  // full buffering when it becomes current.
  ready: boolean;
  decoded: boolean;
  error?: boolean; // failed to load — advance past it
  el?: HTMLVideoElement; // for video: the buffering, reusable element
  img?: HTMLImageElement; // for still: the fully-decoded, reusable <img> element
}

interface Frame {
  key: number;
  asset: Asset;
  src: string;
  el?: HTMLVideoElement;
  img?: HTMLImageElement;
}

// Fullscreen auto-advancing wallpaper slideshow. Stills crossfade every 8s at
// original quality; videos buffer in chunks (progressive range streaming, like
// the grid) and play muted to the end, then advance. Navigation (auto or d-pad)
// only moves to an item whose media is loaded — never onto a black/unready
// frame. Loops forever. Owns its own key listener; the shell disables its
// remote handler while this is up.
export function WallpaperPlayer({
  assets: assetsProp,
  mode,
  initialShuffle = false,
  queueKey = 0,
  shuffleBusy = false,
  onExit,
  onNearEnd,
  onShuffleChange,
  onAssetDeleted,
  onAssetFavoriteChange,
}: Props) {
  const { t } = useI18n();
  const wallpaperFit = useMemo(() => getWallpaperFit(), []);
  const wallpaperQuality = useMemo(() => getWallpaperQuality(), []);
  const allowDelete = useMemo(() => getAllowDelete(), []);
  const [brightness, setBrightness] = useState(getWallpaperBrightness);
  const autoDimMin = useMemo(() => getWallpaperAutoDimMinutes(), []);
  const [iState, setIState] = useState(() => ({ key: queueKey, idx: 0 }));
  const i = iState.key === queueKey ? iState.idx : 0;
  const setI = useCallback(
    (next: number | ((prev: number) => number)) => {
      setIState((prev) => {
        const cur = prev.key === queueKey ? prev.idx : 0;
        return { key: queueKey, idx: typeof next === 'function' ? next(cur) : next };
      });
    },
    [queueKey],
  );
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => new Set());
  const [deleteTarget, setDeleteTarget] = useState<Asset | null>(null);
  const deleteTargetRef = useRef<Asset | null>(null);
  deleteTargetRef.current = deleteTarget;
  const wasPausedBeforeDeleteRef = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const [shuffle, setShuffle] = useState(initialShuffle);
  const shuffleRef = useRef(initialShuffle);
  shuffleRef.current = shuffle;
  const assets = useMemo(
    () => assetsProp.filter((a) => !deletedIds.has(a.id)),
    [assetsProp, deletedIds],
  );
  // Two persistent crossfade layers (A/B), long-lived DOM nodes that media
  // elements are reparented into (never recreated, so no re-decode). Showing a
  // frame drops it into the currently-hidden layer and flips `showA`; the new
  // current layer snaps opaque UNDERNEATH while the outgoing layer fades OUT on
  // top (see the render map for why fade-out, not fade-in, on webOS Cr79).
  const [layers, setLayers] = useState<{ a: Frame | null; b: Frame | null }>({ a: null, b: null });
  const [showA, setShowA] = useState(true);
  const showARef = useRef(true);
  // false = the outgoing layer still COVERS (opaque, no transition); true = its
  // 1->0 fade is running. Flipped true two painted frames after each showFrame
  // so the incoming frame's raster stall happens while covered — starting the
  // fade in the same commit let a long raster (big 4K originals) eat the whole
  // 0.9s transition window (transitions are timestamp-based) and pop.
  const [fading, setFading] = useState(false);
  const fadeRaf = useRef(0);
  const [paused, setPaused] = useState(false);
  const [overlay, setOverlay] = useState(true);
  const overlayRef = useRef(true);
  overlayRef.current = overlay;
  // when true, d-pad drives the options bar (left/right between buttons, Enter
  // activates) instead of the photo track. Entered with Up (or Down while the
  // bar is hidden), left with Down/Back — or Up from a button that has nothing
  // above it — all of which hide the bar again at once.
  const [focusBar, setFocusBar] = useState(false);
  const focusBarRef = useRef(false);
  focusBarRef.current = focusBar;
  const barRef = useRef<HTMLDivElement>(null);
  // true while d-pad focus sits on the music button or one of its genre pills;
  // gates the genre popover so it only shows when the music control is focused
  const [musicFocus, setMusicFocus] = useState(false);
  // transient feedback pill, shown briefly on play/pause, favorite, or delete
  const [pill, setPill] = useState<{ kind: 'paused' | 'playing' | 'trash' | 'favorite' | 'unfavorite' | 'error' | 'brightness'; text: string } | null>(null);
  const pillTimer = useRef<number | undefined>(undefined);
  const [favoriteOverrides, setFavoriteOverrides] = useState<Record<string, boolean>>({});
  const favoriteOverridesRef = useRef(favoriteOverrides);
  favoriteOverridesRef.current = favoriteOverrides;
  const favInFlightRef = useRef<Set<string>>(new Set());
  const inFlight = useRef<Map<number, Promise<Cached | null>>>(new Map());
  // caption (place + date) committed together so a switch animates it ONCE.
  // Date is on the asset immediately but the place is reverse-geocoded async;
  // setting them separately re-keyed the caption twice (date now, place later)
  // and it animated in twice. Commit both once the lookup resolves.
  const [meta, setMeta] = useState<{ loc: string | null; date: string }>({ loc: null, date: '' });
  const metaRef = useRef<{ loc: string | null; date: string }>({ loc: null, date: '' });
  metaRef.current = meta;
  // pre-geocoded results keyed by asset id so transitions can compare old vs new
  // meta before the new image shows, clearing the caption only when it changes.
  const geoCache = useRef(new Map<string, { loc: string | null }>());
  // the asset of the frame currently ON SCREEN (in the visible layer). The caption
  // keys off THIS, not the target index, so it only appears once the image has
  // actually loaded and been revealed — never over a still-loading frame.
  const [shownAsset, setShownAsset] = useState<Asset | null>(null);
  // slideshow speed for stills (videos advance on their own end)
  const [intervalMs, setIntervalMs] = useState(getWallpaperIntervalMs);
  const intervalRef = useRef(intervalMs);
  intervalRef.current = intervalMs;
  // background music (Radio Browser internet-radio streams)
  const [musicOn, setMusicOn] = useState(false);
  const [genre, setGenre] = useState(GENRES[0].tag);
  const [stations, setStations] = useState<Station[]>([]);
  const [stIdx, setStIdx] = useState(0);
  const audioRef = useRef<HTMLAudioElement>(null);
  const musicOnRef = useRef(false);
  musicOnRef.current = musicOn;
  const [, setTick] = useState(0);
  const bump = useCallback(() => setTick((t) => t + 1), []);

  // hold off the TV screen saver for as long as the player is open (no-op off
  // webOS); cleanup releases it so the saver resumes on the timeline
  useEffect(() => keepAwake(), []);

  // Idle auto-dim: after autoDimMin without input, settle the wallpaper into its
  // low-power OLED frame; any key or pointer activity wakes it right back up.
  const [idleDimmed, setIdleDimmed] = useState(false);
  const idleTimer = useRef<number | undefined>(undefined);
  const armIdleDim = useCallback(() => {
    window.clearTimeout(idleTimer.current);
    setIdleDimmed(false);
    if (autoDimMin > 0) {
      idleTimer.current = window.setTimeout(() => setIdleDimmed(true), autoDimMin * 60_000);
    }
  }, [autoDimMin]);

  useEffect(() => {
    if (autoDimMin <= 0) return;
    armIdleDim();
    window.addEventListener('keydown', armIdleDim);
    window.addEventListener('mousemove', armIdleDim);
    window.addEventListener('pointerdown', armIdleDim);
    return () => {
      window.clearTimeout(idleTimer.current);
      window.removeEventListener('keydown', armIdleDim);
      window.removeEventListener('mousemove', armIdleDim);
      window.removeEventListener('pointerdown', armIdleDim);
    };
  }, [autoDimMin, armIdleDim]);

  // A wallpaper already on the lowest 30% preset still steps down to 20%, so
  // going idle is always visible.
  const effectiveBrightness = idleDimmed ? (brightness > 30 ? 30 : 20) : brightness;

  const keyRef = useRef(0);
  // off-screen full-screen container used to lay out + raster a decoded still at
  // display size BEFORE it's shown, so the transition never hitches on a
  // first-composite resize (see fitOnStage / loadInto).
  const stageRef = useRef<HTMLDivElement>(null);
  const advanceTimer = useRef<number | undefined>(undefined);
  const hideTimer = useRef<number | undefined>(undefined);
  const iRef = useRef(0);
  iRef.current = i;
  const commitI = useCallback(
    (next: number) => {
      iRef.current = next;
      setI(next);
    },
    [setI],
  );
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  // latest "advance forward" fn, so video element listeners never go stale
  const advanceRef = useRef<() => void>(() => {});

  // play() with an autoplay-policy fallback: an UNMUTED play can be rejected
  // (desktop dev without a fresh gesture) — degrade that clip to muted rather
  // than letting it sit black until the stall watchdog skips it.
  const playEl = useCallback((el: HTMLVideoElement) => {
    // Only ever play a MOUNTED element. webOS composites <video> on a dedicated
    // hardware plane; play() on an element that isn't in the DOM yet leaves
    // that plane black for the clip's whole visit, and a second play() after
    // mounting can't recover it (the element is no longer paused, so it's a
    // no-op). mountLayer plays it the moment it has appended it.
    if (!el.isConnected) return;
    void el.play().catch(() => {
      if (!el.muted && el.isConnected) {
        el.muted = true;
        void el.play().catch(() => {});
      }
    });
  }, []);

  const asset = assets[i];
  const assetsRef = useRef(assets);
  assetsRef.current = assets;

  // Prefetch cache: index -> loaded item. Kept to a small sliding window so only
  // a handful of full-res stills / buffering videos live in TV memory at once.
  const cache = useRef<Map<number, Cached>>(new Map());
  const cacheEpochRef = useRef(0);
  const retiredRef = useRef<Cached[]>([]);
  const retireTimerRef = useRef<number | undefined>(undefined);
  const lastShowAtRef = useRef(0);
  const layersRef = useRef(layers);
  layersRef.current = layers;

  // tear down a cached element (release the blob, stop buffering, drop the DOM node)
  const teardown = useCallback((e: Cached) => {
    if (e.blob) revoke(e.src);
    if (e.el) {
      e.el.pause();
      e.el.removeAttribute('src');
      e.el.load();
      e.el.remove();
    }
    if (e.img) e.img.remove(); // pull the still off the stage / frame layer
  }, []);

  const isMountedInLayers = useCallback((e: Cached): boolean => {
    const el = e.el || e.img;
    if (!el) return false;
    const aEl = layersRef.current.a?.el || layersRef.current.a?.img;
    const bEl = layersRef.current.b?.el || layersRef.current.b?.img;
    return el === aEl || el === bEl;
  }, []);

  const flushRetired = useCallback(() => {
    if (!retiredRef.current.length) return;
    const vis = showARef.current ? layersRef.current.a : layersRef.current.b;
    const visEl = vis ? (vis.el || vis.img) : null;
    const fadeDone = Date.now() - lastShowAtRef.current >= 950;
    const keep: Cached[] = [];
    for (const e of retiredRef.current) {
      const el = e.el || e.img;
      if ((visEl && el === visEl) || (!fadeDone && isMountedInLayers(e))) {
        keep.push(e);
      } else {
        teardown(e);
      }
    }
    retiredRef.current = keep;
    if (keep.length) {
      window.clearTimeout(retireTimerRef.current);
      retireTimerRef.current = window.setTimeout(flushRetired, 1000);
    }
  }, [isMountedInLayers, teardown]);

  // Reveal a frame: put it in the hidden layer and flip which layer is shown, so
  // the incoming layer crossfades in and the outgoing one fades out.
  const showFrame = useCallback((f: Frame) => {
    // GUARD: never re-show an element that's already in the VISIBLE layer.
    // Each media element exists once; mountLayer reparents with appendChild, so
    // putting the same element into the hidden layer would STEAL it from the
    // visible one — the screen goes black while the incoming layer fades up.
    const visible = showARef.current ? layersRef.current.a : layersRef.current.b;
    const el = f.el || f.img;
    if (el && visible && (visible.el || visible.img) === el) return;
    const toA = !showARef.current;
    // Update refs synchronously so back-to-back calls before commit never see
    // a stale layer/visibility pair or steal an element across layers.
    const nextLayers = toA
      ? { a: f, b: layersRef.current.b }
      : { a: layersRef.current.a, b: f };
    layersRef.current = nextLayers;
    showARef.current = toA;
    lastShowAtRef.current = Date.now();
    // Flip commit: the incoming layer snaps visible underneath (attach + play
    // immediately — play() on a hidden/detached video blacks the TV's hardware
    // video plane) while the outgoing layer stays OPAQUE on top, covering the
    // incoming frame's first layout/raster. Two painted frames later, start the
    // outgoing 1->0 fade (see `fading`).
    window.cancelAnimationFrame(fadeRaf.current);
    setLayers(nextLayers);
    setShowA(toA);
    setFading(false);
    fadeRaf.current = requestAnimationFrame(() => {
      fadeRaf.current = requestAnimationFrame(() => setFading(true));
    });
    if (retiredRef.current.length) {
      window.clearTimeout(retireTimerRef.current);
      retireTimerRef.current = window.setTimeout(flushRetired, 1000);
    }
  }, [flushRetired]);

  // Mount a decoded <img> into the off-screen full-screen stage so the browser
  // lays it out and RASTERS it at display size, then resolves after two frames
  // (one to lay out, one to paint). The element is later reparented into the
  // visible layer already fitted — the transition can't hitch on a resize. If
  // the stage isn't mounted yet (first render), resolve immediately.
  const fitOnStage = useCallback((img: HTMLImageElement): Promise<void> => {
    return new Promise((res) => {
      const stage = stageRef.current;
      if (!stage) return res();
      img.style.width = '100%';
      img.style.height = '100%';
      img.style.objectFit = wallpaperFit;
      if (wallpaperFit === 'contain') img.style.objectPosition = '50% 50%';
      if (img.parentElement !== stage) stage.appendChild(img);
      void img.offsetWidth; // force synchronous layout at full-screen size
      requestAnimationFrame(() => requestAnimationFrame(() => res()));
    });
  }, [wallpaperFit]);

  // Load one item into the cache. Stills: fetch original (HEIC/RAW fall back to
  // the preview JPEG), ready once the blob resolves. Videos: a hidden <video>
  // that buffers in chunks; ready on its first decoded frame (loadeddata).
  const loadInto = useCallback(
    async (idx: number): Promise<Cached | null> => {
      const hit = cache.current.get(idx);
      if (hit) return hit;
      const pending = inFlight.current.get(idx);
      if (pending) return pending;
      const a = assetsRef.current[idx];
      if (!a) return null;
      const epoch = cacheEpochRef.current;

      if (a.isVideo) {
        const el = document.createElement('video');
        el.src = videoStreamUrl(a.id);
        // 'videos' and 'mixed' modes play clips with their original audio;
        // 'photos' mode keeps any video muted
        el.muted = mode === 'photos';
        el.playsInline = true;
        el.style.objectFit = wallpaperFit;
        el.style.objectPosition = '50% 50%';
        // only metadata while it's a lookahead/behind; promoted to 'auto' when
        // it becomes the current clip (keeps at most one clip fully buffering).
        el.preload = 'metadata';
        el.setAttribute('playsinline', '');
        if (el.muted) el.setAttribute('muted', '');
        const e: Cached = { src: el.src, isVideo: true, blob: false, ready: false, decoded: false, el };
        cache.current.set(idx, e);
        // NOTE: no aimAtFaces on videos. webOS composites <video> on its own
        // hardware plane; a non-center object-position breaks the hole-punch
        // and the video renders black (fine on desktop). Face boxes for videos
        // are also detected on the thumbnail, so the data is unreliable anyway.
        el.addEventListener('loadedmetadata', () => {
          if (cacheEpochRef.current !== epoch) return;
          e.ready = true;
          bump();
        }, { once: true });
        el.addEventListener('loadeddata', () => {
          if (cacheEpochRef.current !== epoch) return;
          e.decoded = true;
          bump();
        }, { once: true });
        el.addEventListener('ended', () => {
          if (cacheEpochRef.current !== epoch) return;
          if (iRef.current === idx) advanceRef.current();
        });
        el.addEventListener('waiting', () => {
          if (cacheEpochRef.current !== epoch) return;
          if (!pausedRef.current) playEl(el);
        });
        el.addEventListener('error', () => {
          if (cacheEpochRef.current !== epoch) return;
          e.ready = true; // let nav move onto it so it can be skipped
          e.error = true;
          bump();
          if (iRef.current === idx) advanceRef.current();
        });
        el.load();
        return e;
      }

      let p: Promise<Cached | null> | undefined;
      p = (async (): Promise<Cached | null> => {
        try {
          // On sets that don't auto-apply EXIF orientation (Chromium < 81, i.e.
          // webOS 4.x), an original carrying an orientation tag paints rotated.
          // Only those assets fall back to the preview, which Immich re-encodes
          // upright — everything else keeps full original resolution. The lookup
          // is free: /assets/{id} is already fetched and cached for the caption.
          let bakeRotation = false;
          if (!appliesExifOrientation) {
            bakeRotation = await getAssetOrientation(a.id)
              .then((o) => o !== 1)
              .catch(() => false); // unreachable info: keep today's behaviour
          }
          if (cacheEpochRef.current !== epoch) return null;
          const usePreview = wallpaperQuality === 'preview' || bakeRotation || needsPreviewOnly(a);
          const src = await loadBlobUrl(
            usePreview ? thumbnailUrl(a.id, 'preview') : originalUrl(a.id),
          );
          if (cacheEpochRef.current !== epoch) {
            revoke(src);
            return null;
          }
          // Build and fully DECODE the actual <img> element before caching, then
          // reuse THAT element on screen (mounted via ref, like videos). A still
          // is "loaded" only once its real element can paint instantly. Decoding a
          // throwaway Image wasn't enough: the rendered element re-decoded async
          // and the fade reached full opacity over a still-blank layer = black pop.
          let img: HTMLImageElement;
          try {
            img = await decodeStill(src);
          } catch (decodeErr) {
            revoke(src); // undecodable original (e.g. HEIC/RAW) — drop it, try preview
            throw decodeErr;
          }
          if (wallpaperFit === 'cover') await aimAtFaces(img, a.id); // aim cover crop BEFORE stage raster
          await fitOnStage(img); // lay out + raster at full-screen before it's eligible
          if (cacheEpochRef.current !== epoch || inFlight.current.get(idx) !== p) {
            revoke(src);
            img.remove();
            return null;
          }
          const e: Cached = { src, isVideo: false, blob: true, ready: true, decoded: true, img };
          cache.current.set(idx, e);
          return e;
        } catch {
          if (cacheEpochRef.current !== epoch || inFlight.current.get(idx) !== p) return null;
          try {
            const src = await loadBlobUrl(thumbnailUrl(a.id, 'preview'));
            if (cacheEpochRef.current !== epoch || inFlight.current.get(idx) !== p) {
              revoke(src);
              return null;
            }
            const img = await decodeStill(src); // preview is always a browser-decodable JPEG
            if (wallpaperFit === 'cover') await aimAtFaces(img, a.id);
            await fitOnStage(img);
            if (cacheEpochRef.current !== epoch || inFlight.current.get(idx) !== p) {
              revoke(src);
              img.remove();
              return null;
            }
            const e: Cached = { src, isVideo: false, blob: true, ready: true, decoded: true, img };
            cache.current.set(idx, e);
            return e;
          } catch {
            return null;
          }
        }
      })().finally(() => {
        if (inFlight.current.get(idx) === p) inFlight.current.delete(idx);
      });
      inFlight.current.set(idx, p);
      return p;
    },
    [bump, fitOnStage, mode, playEl, wallpaperFit, wallpaperQuality],
  );

  // Pre-download ~PREBUFFER_S of a NEIGHBOUR video, then back off so it doesn't
  // keep filling. Download-only (never play()) so it won't grab the TV's HW
  // video decoder from the current clip. Once this item becomes current the
  // show effect flips it back to full 'auto' buffering.
  const capPrebuffer = useCallback((idx: number, e: Cached) => {
    const el = e.el;
    if (!el) return;
    el.preload = 'auto';
    const onProgress = () => {
      if (iRef.current === idx) {
        el.removeEventListener('progress', onProgress); // it's current now — let it buffer fully
        return;
      }
      let end = 0;
      try {
        if (el.buffered.length) end = el.buffered.end(el.buffered.length - 1);
      } catch {
        /* buffered not readable yet */
      }
      if (end >= PREBUFFER_S) {
        el.preload = 'metadata'; // best-effort: signal the browser to stop topping up
        el.removeEventListener('progress', onProgress);
      }
    };
    el.addEventListener('progress', onProgress);
    el.load();
  }, []);

  // Drop cached items outside the [i-1, i+WINDOW] window (1 behind, current, 2 ahead).
  // Elements still mounted in either crossfade layer are retired until overwritten
  // so rapid switching never tears down an active or outgoing layer mid-fade.
  const evict = useCallback((center: number) => {
    let retiredAny = false;
    for (const [idx, e] of cache.current) {
      if (idx < center - 1 || idx > center + WINDOW) {
        cache.current.delete(idx);
        if (isMountedInLayers(e)) {
          retiredRef.current.push(e);
          retiredAny = true;
        } else {
          teardown(e);
        }
      }
    }
    for (const idx of inFlight.current.keys()) {
      if (idx < center - 1 || idx > center + WINDOW) {
        inFlight.current.delete(idx);
      }
    }
    if (retiredAny) {
      window.clearTimeout(retireTimerRef.current);
      retireTimerRef.current = window.setTimeout(flushRetired, 1000);
    }
  }, [flushRetired, isMountedInLayers, teardown]);

  // Drop cached elements when the queue is replaced. Keep any element still
  // mounted in the crossfade layers alive until the next frame fades over it
  // (retiredRef) so toggling shuffle never flashes black, while bumping
  // cacheEpochRef invalidates any in-flight fetches.
  const clearCache = useCallback(() => {
    cacheEpochRef.current++;
    for (const [, e] of cache.current) {
      if (isMountedInLayers(e)) {
        e.el?.pause();
        retiredRef.current.push(e);
      } else {
        teardown(e);
      }
    }
    cache.current.clear();
    inFlight.current.clear();
  }, [isMountedInLayers, teardown]);

  // Reset cache and index synchronously when the parent replaces the queue
  // (e.g. toggling shuffle ON/OFF). Must run before the load+show effect below.
  const prevQueueKeyRef = useRef(queueKey);
  useEffect(() => {
    if (prevQueueKeyRef.current === queueKey) return;
    prevQueueKeyRef.current = queueKey;
    navToken.current++;
    setNavPending(false);
    clearCache();
    setDeletedIds(new Set());
    iRef.current = 0;
    setIState({ key: queueKey, idx: 0 });
  }, [queueKey, clearCache]);

  // An index is navigable only once its media is loaded: a still's blob is ready,
  // or a video has decoded its first frame (or errored, so it can be skipped).
  const isLoaded = useCallback((idx: number) => {
    const a = assetsRef.current[idx];
    if (!a) return false;
    const e = cache.current.get(idx);
    if (!e) return false;
    return e.isVideo ? e.ready : true;
  }, []);

  const targetIndex = useCallback((delta: number) => {
    const len = assetsRef.current.length;
    if (len <= 0) return 0;
    const n = iRef.current + delta;
    if (n < 0) return len - 1; // wrap to last
    if (n >= len) return 0; // wrap to first
    return n;
  }, []);

  // Move by delta, but ONLY onto a loaded frame (never a black/unready one).
  // Auto-advance (manual=false): if the target isn't loaded, kick its load and
  // report false so the caller's retry loop polls again. Manual d-pad presses
  // (manual=true) FOLLOW THROUGH instead: remember the intent, show the
  // spinner, and jump as soon as the load lands — a press is never silently
  // dropped (that read as a dead remote on the TV, where an original takes
  // seconds to fetch + decode). A newer press supersedes a pending one.
  const navToken = useRef(0);
  const [navPending, setNavPending] = useState(false);
  const advance = useCallback(
    (delta: number, manual = false) => {
      if (assetsRef.current.length === 0) return false;
      const n = targetIndex(delta);
      navToken.current++; // supersede any pending manual nav
      if (isLoaded(n)) {
        setNavPending(false);
        window.clearTimeout(advanceTimer.current);
        commitI(n);
        return true;
      }
      if (!manual) {
        void loadInto(n);
        return false;
      }
      const token = navToken.current;
      setNavPending(true);
      // stop the auto-advance timer so a dwell tick can't steal this intent
      window.clearTimeout(advanceTimer.current);
      void loadInto(n).then(() => {
        if (navToken.current !== token) return; // a newer press took over
        setNavPending(false);
        if (isLoaded(n)) commitI(n);
        else advanceRef.current(); // unloadable target — resume the show
      });
      return false;
    },
    [commitI, targetIndex, isLoaded, loadInto],
  );

  // Auto-advance: try to step forward; if the next frame isn't loaded yet, keep
  // retrying at a short interval rather than skipping or looping past it.
  const scheduleNext = useCallback(
    (ms: number) => {
      window.clearTimeout(advanceTimer.current);
      if (pausedRef.current) return;
      advanceTimer.current = window.setTimeout(() => {
        if (!advance(1)) scheduleNext(400);
      }, ms);
    },
    [advance],
  );
  advanceRef.current = () => scheduleNext(0);

  // Toggle shuffle: let the parent feed swap between true-random and
  // chronological queues; revert if the switch fails or is superseded.
  const shuffleTokenRef = useRef(0);
  const toggleShuffle = useCallback(() => {
    const next = !shuffleRef.current;
    shuffleRef.current = next;
    setShuffle(next);
    if (onShuffleChange) {
      const tok = ++shuffleTokenRef.current;
      window.clearTimeout(advanceTimer.current);
      void Promise.resolve(onShuffleChange(next)).then((ok) => {
        if (shuffleTokenRef.current !== tok) return;
        if (ok === false) {
          shuffleRef.current = !next;
          setShuffle(!next);
          if (!pausedRef.current && !assetsRef.current[iRef.current]?.isVideo) {
            scheduleNext(intervalRef.current);
          }
        }
      });
      return;
    }
    clearCache();
    commitI(0);
  }, [clearCache, commitI, onShuffleChange, scheduleNext]);

  const prefetchGeoFor = useCallback((a: Asset) => {
    if (geoCache.current.has(a.id)) return;
    getAssetLocation(a.id)
      .then((r) => {
        const parts = [r.city, r.state, r.country].filter(Boolean) as string[];
        const deduped = parts.filter((p, k) => p !== parts[k - 1]);
        setBounded(
          geoCache.current,
          a.id,
          { loc: deduped.length ? deduped.join(', ') : null },
          MAX_GEO_CACHE,
        );
      })
      .catch(() => {
        setBounded(geoCache.current, a.id, { loc: null }, MAX_GEO_CACHE);
      });
  }, []);

  // load + show the current asset, prefetch ahead, evict the rest
  useEffect(() => {
    if (!asset) return;
    let alive = true;
    const key = ++keyRef.current;
    let stallTimer: number | undefined;
    window.clearTimeout(advanceTimer.current);

    // Prefetch upcoming items sequentially ONLY AFTER the current item resolves
    // so lookahead never steals bandwidth or decode CPU from the active frame.
    const prefetchAhead = async () => {
      let vids = 0;
      for (let k = i + 1; k <= i + WINDOW && k < assets.length; k++) {
        if (!alive) return;
        void prefetchGeoFor(assets[k]);
        if (assets[k].isVideo) {
          if (vids < 1) {
            const idx = k;
            vids++;
            const ve = await loadInto(idx);
            if (!alive) return;
            if (ve?.el) capPrebuffer(idx, ve); // ~5s prebuffer
          }
        } else {
          await loadInto(k);
        }
      }
    };

    loadInto(i)
      .then((e) => {
        if (!alive) return;
        if (!e) {
          scheduleNext(500); // unloadable still — skip quickly
          void prefetchAhead();
          return;
        }
        if (!e.isVideo) {
          showFrame({ key, asset, src: e.src, img: e.img });
          scheduleNext(intervalRef.current); // stills auto-advance on a timer
          void prefetchAhead();
          return;
        }
        // Video: promote to full buffering now that it's current, and only
        // REVEAL it once it has a decoded frame — until then the previous frame
        // stays up (no black flash mid-crossfade). Advance is driven by 'ended'.
        const el = e.el!;
        el.preload = 'auto';
        if (e.error) return scheduleNext(0); // failed — advance past
        let revealed = false;
        const reveal = () => {
          if (revealed || !alive) return;
          revealed = true;
          if (el.ended || el.currentTime > 0) {
            try {
              el.currentTime = 0;
            } catch {
              /* not seekable yet */
            }
          }
          // Reveal on the first decodable frame and let mountLayer play it the
          // moment it's in the DOM. webOS runs <video> through a hardware
          // pipeline that expects the element to be mounted — playing the
          // detached element first (or deferring the reparent until after
          // play() begins, an earlier requestVideoFrameCallback/rAF scheme)
          // left the TV's video plane black.
          showFrame({ key, asset, src: e.src, el });
        };
        if (e.decoded) reveal();
        else {
          // Raising preload alone doesn't reliably resume a fetch the browser
          // already suspended at metadata, so a clip with no first frame yet
          // could wait here forever. Restart it — only when there is no frame
          // to lose, it isn't already fetching, and the source hasn't failed.
          if (
            el.readyState < HTMLMediaElement.HAVE_CURRENT_DATA &&
            el.networkState !== HTMLMediaElement.NETWORK_LOADING &&
            !el.error
          ) {
            el.load();
          }
          el.addEventListener('loadeddata', reveal, { once: true });
          el.addEventListener('canplay', reveal, { once: true });
        }
        // watchdog: forward auto-advance rides on the 'ended' event, so a clip
        // that never starts OR freezes mid-playback (buffer stall) would hang the
        // show forever ('ended' never fires). Poll the playback position: while
        // playing, if it stops advancing for VIDEO_STALL_MS, skip to the next.
        let lastT = -1;
        let strikes = 0;
        const ticks = Math.max(1, Math.round(VIDEO_STALL_MS / 2000));
        const firstFrameBy = Date.now() + VIDEO_FIRST_FRAME_MS;
        stallTimer = window.setInterval(() => {
          if (!alive || iRef.current !== i) return;
          if (pausedRef.current) { lastT = -1; return; } // don't skip a paused clip
          // Frame one of a big clip can take a while to fetch + decode; that
          // isn't a stall while data is still arriving. Hold the strikes until
          // the fetch stops or the grace period runs out.
          if (!revealed && Date.now() < firstFrameBy && el.networkState === HTMLMediaElement.NETWORK_LOADING) return;
          const t = el.currentTime || 0;
          if (t > lastT) { lastT = t; strikes = 0; return; }
          if (++strikes >= ticks) { window.clearInterval(stallTimer); scheduleNext(0); }
        }, 2000);
        void prefetchAhead();
      })
      .catch(() => {
        if (!alive) return;
        scheduleNext(500);
        void prefetchAhead();
      });

    evict(i);
    const nearEndThreshold = assets.length > 3 ? assets.length - 3 : assets.length - 1;
    if (onNearEnd && i >= nearEndThreshold) onNearEnd(asset.id);

    return () => {
      alive = false;
      window.clearInterval(stallTimer);
      // pause the outgoing video and demote it back to metadata-only so it stops
      // buffering while it's just a neighbour again
      const out = cache.current.get(i)?.el;
      if (out) {
        out.pause();
        out.preload = 'metadata';
      }
    };
    // NOTE: keyed on the index and the identity of the asset AT that index —
    // NOT assets.length. onNearEnd appends to the live list, and a length dep
    // re-ran this whole effect at the SAME index: the second showFrame moved
    // the already-visible element into the other layer (appendChild = steal),
    // blacking out the screen. Deterministically hit the same photos (the ones
    // on screen when a bucket load landed). asset?.id covers the one case a
    // re-run IS wanted: assets[i] itself changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i, asset?.id, queueKey]);

  // track which asset is actually on screen (the frame in the visible layer)
  useEffect(() => {
    const shown = showA ? layers.a : layers.b;
    if (shown) setShownAsset(shown.asset);
  }, [layers, showA]);

  // Reverse-geocode the SHOWN asset and commit place+date together, once BOTH
  // the lookup has resolved AND a short beat (CAPTION_DELAY_MS) has passed since
  // the image was revealed. Keying on the shown asset (not the target index)
  // guarantees the caption never fades in before its image is loaded. Committing
  // the pair as one metaKey means the caption is keyed on its content: identical
  // place+date reuses the DOM node and does NOT re-fade; only a genuine change
  // remounts and fades in.
  useEffect(() => {
    if (!shownAsset) return;
    let alive = true;
    const date = fmtDate(shownAsset.createdAt);

    const cached = geoCache.current.get(shownAsset.id);
    if (cached) {
      const nextMeta = { loc: cached.loc, date };
      // We already know the new meta. Clear the old caption now only when the
      // content is actually changing — same place/date stays visible throughout.
      const newKey = `${nextMeta.loc ?? ''}|${nextMeta.date}`;
      const curKey = `${metaRef.current.loc ?? ''}|${metaRef.current.date}`;
      if (newKey !== curKey) setMeta({ loc: null, date: '' });
      const t = window.setTimeout(() => { if (alive) setMeta(nextMeta); }, CAPTION_DELAY_MS);
      return () => { alive = false; window.clearTimeout(t); };
    }

    // Not pre-geocoded yet — clear immediately (unknown whether same or different)
    // and run the lookup now, caching the result for future transitions.
    setMeta({ loc: null, date: '' });
    let loc: string | null = null;
    let resolved = false;
    let delayed = false;
    const commit = () => {
      if (alive && resolved && delayed) {
        setBounded(geoCache.current, shownAsset.id, { loc }, MAX_GEO_CACHE);
        setMeta({ loc, date });
      }
    };
    const t = window.setTimeout(() => { delayed = true; commit(); }, CAPTION_DELAY_MS);
    getAssetLocation(shownAsset.id)
      .then((r) => {
        const parts = [r.city, r.state, r.country].filter(Boolean) as string[];
        const deduped = parts.filter((p, k) => p !== parts[k - 1]);
        loc = deduped.length ? deduped.join(', ') : null;
      })
      .catch(() => { loc = null; })
      .finally(() => { resolved = true; commit(); });
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [shownAsset?.id]);

  // release everything held when the player unmounts
  useEffect(() => {
    return () => {
      cacheEpochRef.current++;
      window.clearTimeout(advanceTimer.current);
      window.clearTimeout(hideTimer.current);
      window.clearTimeout(pillTimer.current);
      window.clearTimeout(retireTimerRef.current);
      for (const e of cache.current.values()) teardown(e);
      cache.current.clear();
      inFlight.current.clear();
      for (const e of retiredRef.current) teardown(e);
      retiredRef.current = [];
    };
  }, [teardown]);

  // pause/resume: stop the timer + current video, or resume playback/rotation
  useEffect(() => {
    const cur = cache.current.get(iRef.current);
    if (paused) {
      window.clearTimeout(advanceTimer.current);
      cur?.el?.pause();
    } else if (cur?.isVideo) {
      if (cur.el) playEl(cur.el);
    } else if (cur?.ready) {
      scheduleNext(intervalRef.current);
    }
  }, [paused, scheduleNext, playEl]);

  // changing the speed while a still is showing restarts its timer at the new rate
  useEffect(() => {
    if (paused) return;
    if (!assets[iRef.current]?.isVideo) scheduleNext(intervalMs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs]);

  const poke = useCallback(() => {
    setOverlay(true);
    window.clearTimeout(hideTimer.current);
    if (focusBarRef.current) {
      // focused but idle: after a longer window, hide the bar AND drop focus
      hideTimer.current = window.setTimeout(() => {
        setFocusBar(false);
        focusBarRef.current = false;
        (document.activeElement as HTMLElement | null)?.blur();
        setOverlay(false);
      }, BAR_IDLE_MS);
      return;
    }
    hideTimer.current = window.setTimeout(() => setOverlay(false), HIDE_MS);
  }, []);

  // Walk a live list of buttons, wrapping at both ends, moving focus by `delta`.
  const walk = (btns: HTMLButtonElement[], delta: number) => {
    if (!btns.length) return;
    const cur = btns.indexOf(document.activeElement as HTMLButtonElement);
    const next = cur < 0 ? 0 : (cur + delta + btns.length) % btns.length;
    btns[next].focus();
  };
  // bottom-row buttons (genre pills live in a popover ABOVE, walked separately)
  const barBtns = () =>
    Array.from(barRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []).filter(
      (b) => !b.closest('.wp-genres'),
    );
  const genreBtns = () =>
    Array.from(barRef.current?.querySelectorAll<HTMLButtonElement>('.wp-genres button') ?? []);
  // Move d-pad focus among the option-bar buttons (live query — the button set
  // changes with mode and whether music is on). Wraps at both ends.
  const focusBarBtn = useCallback((delta: number) => walk(barBtns(), delta), []);
  const focusGenreBtn = useCallback((delta: number) => walk(genreBtns(), delta), []);
  const focusMusicBtn = useCallback(() => {
    barRef.current
      ?.querySelector<HTMLButtonElement>('button[data-music-btn]')
      ?.focus();
  }, []);

  const enterBar = useCallback(() => {
    setFocusBar(true);
    focusBarRef.current = true; // sync: poke() below arms the focused-idle timer
    setOverlay(true);
    // focus the first button after the overlay has painted
    requestAnimationFrame(() => focusBarBtn(1));
    poke(); // arm the 8s idle-hide (resets on every subsequent key)
  }, [focusBarBtn, poke]);

  // Clear the screen now, cancelling any pending auto-hide: pressing Down or
  // Back must make the bar go away, not linger for another HIDE_MS.
  const hideOverlay = useCallback(() => {
    window.clearTimeout(hideTimer.current);
    setOverlay(false);
  }, []);

  const leaveBar = useCallback(() => {
    setFocusBar(false);
    focusBarRef.current = false; // sync: poke() reads the ref, not state
    (document.activeElement as HTMLElement | null)?.blur();
    hideOverlay();
  }, [hideOverlay]);

  const flashPill = useCallback((kind: 'paused' | 'playing' | 'trash' | 'favorite' | 'unfavorite' | 'error' | 'brightness', text: string) => {
    setPill({ kind, text });
    window.clearTimeout(pillTimer.current);
    pillTimer.current = window.setTimeout(() => setPill(null), 1500);
  }, []);

  // Step 100 -> 75 -> 50 -> 30 -> 100 and persist, so the next session opens dimmed.
  const cycleBrightness = useCallback(() => {
    const next =
      WALLPAPER_BRIGHTNESS_LEVELS[
        (WALLPAPER_BRIGHTNESS_LEVELS.indexOf(brightness) + 1) % WALLPAPER_BRIGHTNESS_LEVELS.length
      ];
    setWallpaperBrightness(next);
    setBrightness(next);
    armIdleDim();
    flashPill('brightness', t('player.brightness', { level: next }));
    poke();
  }, [armIdleDim, brightness, flashPill, poke, t]);

  const toggleFavorite = useCallback(async () => {
    const target = assetsRef.current[iRef.current];
    if (!target || favInFlightRef.current.has(target.id)) return;
    if (!isAssetOwner(target)) {
      flashPill('error', t('player.favoriteOwnerOnly'));
      return;
    }
    const prev = favoriteOverridesRef.current[target.id] ?? !!target.isFavorite;
    const next = !prev;
    favInFlightRef.current.add(target.id);
    setFavoriteOverrides((m) => ({ ...m, [target.id]: next }));
    onAssetFavoriteChange?.(target.id, next);
    flashPill(
      next ? 'favorite' : 'unfavorite',
      t(next ? 'player.addedToFavorites' : 'player.removedFromFavorites'),
    );
    try {
      await setAssetFavorite(target.id, next);
    } catch (e) {
      setFavoriteOverrides((m) => ({ ...m, [target.id]: prev }));
      onAssetFavoriteChange?.(target.id, prev);
      const msg = isPermissionError(e)
        ? t('player.favoriteForbidden')
        : `${t('player.favoriteError')} (${describeError(e)})`;
      flashPill('error', msg);
    } finally {
      favInFlightRef.current.delete(target.id);
    }
  }, [flashPill, onAssetFavoriteChange, t]);

  const requestDelete = useCallback(() => {
    if (!allowDelete || deleteTargetRef.current) return;
    const target = assetsRef.current[iRef.current];
    if (!target) return;
    if (!isAssetOwner(target)) {
      flashPill('error', t('player.deleteOwnerOnly'));
      return;
    }
    wasPausedBeforeDeleteRef.current = pausedRef.current;
    setPaused(true);
    setDeleteTarget(target);
  }, [allowDelete, flashPill, t]);

  const cancelDelete = useCallback(() => {
    setDeleteTarget(null);
    setPaused(wasPausedBeforeDeleteRef.current);
    poke();
  }, [poke]);

  const confirmDelete = useCallback(async () => {
    const target = deleteTargetRef.current;
    if (!target || deleting) return;
    setDeleting(true);
    try {
      await trashAsset(target.id);
      cacheEpochRef.current++;
      const curIdx = iRef.current;
      const nextCache = new Map<number, Cached>();
      for (const [idx, entry] of cache.current) {
        if (idx === curIdx) {
          teardown(entry);
        } else if (idx > curIdx) {
          nextCache.set(idx - 1, entry);
        } else {
          nextCache.set(idx, entry);
        }
      }
      cache.current = nextCache;
      inFlight.current.clear();

      setDeleteTarget(null);
      setDeleting(false);
      if (assets.length <= 1) {
        onAssetDeleted?.(target.id);
        onExit();
        return;
      }
      setDeletedIds((prev) => {
        const next = new Set(prev);
        next.add(target.id);
        return next;
      });
      if (curIdx >= assets.length - 1) {
        commitI(0);
      }
      setPaused(wasPausedBeforeDeleteRef.current);
      flashPill('trash', t('player.movedToTrash'));
      onAssetDeleted?.(target.id);
    } catch (e) {
      setDeleteTarget(null);
      setDeleting(false);
      setPaused(wasPausedBeforeDeleteRef.current);
      flashPill(
        'error',
        isPermissionError(e)
          ? t('player.deleteError')
          : `${t('player.deleteFailed')} (${describeError(e)})`,
      );
    }
  }, [assets.length, commitI, deleting, flashPill, onAssetDeleted, onExit, t]);

  // --- background music ---
  const loadGenre = useCallback(async (tag: string) => {
    const st = await fetchStations(tag);
    setStations(st);
    setStIdx(0);
  }, []);

  const toggleMusic = useCallback(async () => {
    poke();
    if (musicOn) {
      setMusicOn(false);
      return;
    }
    setMusicOn(true);
    if (stations.length === 0) await loadGenre(genre);
  }, [musicOn, stations.length, genre, loadGenre, poke]);

  const selectGenre = useCallback(
    (tag: string) => {
      poke();
      if (tag === genre) return;
      setGenre(tag);
      if (musicOn) void loadGenre(tag);
    },
    [genre, musicOn, loadGenre, poke],
  );

  const nextStation = useCallback(() => {
    poke();
    setStIdx((n) => (stations.length ? (n + 1) % stations.length : 0));
  }, [stations.length, poke]);

  // drive the <audio> element from music state / selected station
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    if (musicOn && stations[stIdx]) {
      if (a.src !== stations[stIdx].url) a.src = stations[stIdx].url;
      void a.play().catch(() => {});
    } else {
      a.pause();
    }
  }, [musicOn, stIdx, stations]);

  // stop music when the player closes
  useEffect(() => () => audioRef.current?.pause(), []);
  // cancel a pending fade kick-off when the player closes
  useEffect(() => () => window.cancelAnimationFrame(fadeRaf.current), []);

  // show the overlay briefly at start; afterwards it appears only on interaction
  // (pointer, or a key that asks for the bar), never on an automatic photo change
  useEffect(() => {
    poke();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // own key listener (the shell's remote handler is disabled while we're up)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (deleteTargetRef.current) return;
      const code = e.keyCode;
      const dir = dirFromKey(code);

      // options bar has focus. Two rows: the bottom button row, and the genre
      // popover ABOVE the music button. Up from the music button climbs into the
      // genres; Down drops back; Down/Back from the bottom row exits the bar.
      if (focusBarRef.current) {
        const active = document.activeElement as HTMLElement | null;
        const inGenres = !!active?.closest('.wp-genres');
        // Any key that keeps the bar open resets its idle countdown; the ones
        // that leave (below) cancel it again.
        poke();
        if (inGenres) {
          if (dir === 'left') {
            e.preventDefault();
            focusGenreBtn(-1);
          } else if (dir === 'right') {
            e.preventDefault();
            focusGenreBtn(1);
          } else if (dir === 'down' || isBack(code)) {
            e.preventDefault();
            focusMusicBtn();
          } else if (code === Key.Enter) {
            e.preventDefault();
            active?.click();
          }
          return;
        }
        if (dir === 'left') {
          e.preventDefault();
          focusBarBtn(-1);
        } else if (dir === 'right') {
          e.preventDefault();
          focusBarBtn(1);
        } else if (dir === 'up') {
          // on any music control (toggle or next-station) with the genre popover
          // open: climb into it; from any other button Up exits the bar
          e.preventDefault();
          if (active?.closest('.wp-music') && genreBtns().length) focusGenreBtn(1);
          else leaveBar();
        } else if (dir === 'down' || isBack(code)) {
          e.preventDefault();
          leaveBar();
        } else if (code === Key.Enter) {
          e.preventDefault();
          active?.click();
        }
        return;
      }

      // Clean slideshow: keys act on the photo and leave the screen clear. The
      // bar only comes up when asked for.
      if (isBack(code)) {
        e.preventDefault();
        onExit();
        return;
      }
      if (dir === 'up') {
        e.preventDefault();
        enterBar(); // raise + focus the options bar
      } else if (dir === 'down') {
        e.preventDefault();
        // bar up but unfocused (start of the show, pointer hover): dismiss it;
        // hidden: raise + focus it
        if (overlayRef.current) hideOverlay();
        else enterBar();
      } else if (dir === 'left') {
        e.preventDefault();
        hideOverlay();
        advance(-1, true); // follows through once the previous frame loads
      } else if (dir === 'right') {
        e.preventDefault();
        hideOverlay();
        advance(1, true); // follows through once the next frame loads
      } else if (code === Key.Enter || code === Key.PlayPause) {
        e.preventDefault();
        setPaused((p) => {
          const next = !p;
          flashPill(next ? 'paused' : 'playing', t(next ? 'player.paused' : 'player.playing'));
          return next;
        });
      } else if (
        code === Key.Yellow ||
        (code === 70 && !e.ctrlKey && !e.metaKey && !e.altKey)
      ) {
        e.preventDefault();
        void toggleFavorite();
      } else if (allowDelete && (code === Key.Red || code === Key.Delete)) {
        e.preventDefault();
        requestDelete();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [allowDelete, advance, onExit, poke, flashPill, enterBar, leaveBar, hideOverlay, focusBarBtn, focusGenreBtn, focusMusicBtn, requestDelete, toggleFavorite, t]);

  if (!asset) return null;

  const cur = cache.current.get(i);
  const isOwner = isAssetOwner(asset);
  const isCurFavorite = favoriteOverrides[asset.id] ?? !!asset.isFavorite;
  const pillIcon: IconName =
    pill?.kind === 'paused'
      ? 'pause'
      : pill?.kind === 'playing'
        ? 'play'
        : pill?.kind === 'favorite'
          ? 'favoriteFilled'
          : pill?.kind === 'unfavorite'
            ? 'favorite'
            : pill?.kind === 'error'
              ? 'info'
              : pill?.kind === 'brightness'
                ? 'brightness'
                : 'trash';
  // spinner: current video still decoding, a manual d-pad nav waiting on its
  // target frame to load, or a shuffle batch fetch in flight
  const buffering = (!!asset.isVideo && !(cur?.decoded)) || navPending || !!shuffleBusy;
  // key on the caption CONTENT so it only re-animates when the text changes
  // (consecutive shots from the same place/day won't re-trigger the animation)
  const metaKey = `${meta.loc ?? ''}|${meta.date}`;

  // Mount a frame's reused element (pre-decoded <img> or buffering <video>) as
  // the sole child of a persistent crossfade layer. The element is reparented,
  // never recreated, so it never re-decodes/re-downloads or flashes black. Only
  // the visible layer's video plays — play() runs HERE, right after appendChild,
  // because a <video> played before it's in the DOM blacks the TV's hardware
  // video plane (see playEl); the outgoing one freezes as it fades.
  const mountLayer = (node: HTMLDivElement | null, f: Frame | null, on: boolean) => {
    if (!node) return;
    const want = (f && (f.el || f.img)) || null;
    if (node.firstChild !== want) {
      while (node.firstChild) node.removeChild(node.firstChild); // detach prior element (still cached)
      if (want) node.appendChild(want);
    }
    if (f?.el) {
      if (on && !pausedRef.current) {
        // A freshly appended <video> isn't laid out until the next frame, so
        // play() would otherwise start the clip before the compositor has
        // placed it — the same shape as playing it detached. Force layout
        // first, like the stills' stage does.
        void f.el.offsetWidth;
        playEl(f.el);
      } else f.el.pause();
    }
  };

  // Portal to <body>: rendered inside the shell's .view-enter, whose lingering
  // transform (animation ... both) would otherwise trap position:fixed inside
  // the content box, leaving the sidebar visible instead of a true fullscreen.
  return createPortal(
    <div class={'wp-player ' + (overlay ? 'show-ui' : '')} onMouseMove={poke}>
      {/* off-screen full-screen stage: stills are laid out + rastered here at
          display size before they're shown, then reparented into a frame layer */}
      <div class="wp-stage" ref={stageRef} />
      {(['a', 'b'] as const).map((slot) => {
        const f = layers[slot];
        const on = (slot === 'a') === showA; // this layer is the current one
        // Crossfade = fade the OUTGOING layer OUT, never the incoming one IN.
        // The current frame snaps to opacity 1 underneath (z1, no transition);
        // the previous frame sits opaque on top (z2) until `fading` flips (two
        // painted frames later), then transitions 1->0 to reveal it. A 0->1
        // fade-in is unreliable on webOS Cr79: a layer parked at opacity 0 may
        // never be rastered, so the transition has no painted start state and
        // snaps. The outgoing layer has been on screen for seconds — its 1->0
        // always animates, and delaying its start keeps the incoming frame's
        // raster stall from eating the transition window. Inline styles, not
        // classes, so each layer's opacity/z-index/transition commit atomically.
        return (
          <div
            key={slot}
            class="wp-frame"
            style={
              on
                ? { opacity: 1, zIndex: 1, transition: 'none' }
                : fading
                  ? { opacity: 0, zIndex: 2, transition: 'opacity 0.9s ease' }
                  : { opacity: 1, zIndex: 2, transition: 'none' }
            }
            ref={(node) => mountLayer(node, f, on)}
          />
        );
      })}

      {/* OLED-safe dimmer: a plain black layer, never a CSS brightness filter (a
          filter on the <video> breaks webOS's hardware hole-punch plane). Keep it
          after both frames in the DOM — at z 2 it only beats the outgoing layer
          by tree order. */}
      <div
        class={'wp-dimmer' + (idleDimmed ? ' wp-dimmer--idle' : '')}
        style={{ opacity: (100 - effectiveBrightness) / 100 }}
      />

      {buffering && (
        <div class="wp-player-spin">
          <div class="fs-spinner" />
        </div>
      )}

      {/* feedback pill: outside the auto-hiding bar, so play/pause and favorite
          confirmations still show in clean slideshow mode */}
      {pill && (
        <span class={'wp-player-pill' + (pill.kind === 'favorite' ? ' is-fav' : pill.kind === 'error' ? ' is-err' : '')}>
          <Icon name={pillIcon} size={22} />
          {pill.text}
        </span>
      )}

      {/* bottom-left caption, animates in fresh for each wallpaper (keyed by id) */}
      {meta.date && (
        <div class="wp-player-meta" key={metaKey}>
          {meta.loc && <div class="wp-player-loc">{meta.loc}</div>}
          {meta.date && <div class="wp-player-date">{meta.date}</div>}
        </div>
      )}

      <div class="wp-player-ui">
        <div class={'wp-player-top' + (focusBar ? ' bar-focus' : '')} ref={barRef}>
          {mode === 'photos' && <div
            class="wp-music"
            onFocus={() => setMusicFocus(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMusicFocus(false);
            }}
          >
            {musicOn && musicFocus && (
              <div class="wp-genres wp-speed">
                {GENRES.map((g) => (
                  <button
                    key={g.tag}
                    class={'wp-speed-btn' + (g.tag === genre ? ' active' : '')}
                    onClick={() => selectGenre(g.tag)}
                  >
                    {t(g.labelKey)}
                  </button>
                ))}
              </div>
            )}
            {musicOn && stations[stIdx] && (
              <span class="wp-music-name">{stations[stIdx].name}</span>
            )}
            {musicOn && stations.length > 1 && (
              <button class="wp-icon-btn" onClick={nextStation} title={t('player.nextStation')}>
                <Icon name="skipNext" size={22} />
              </button>
            )}
            <button
              data-music-btn
              class={'wp-icon-btn' + (musicOn ? ' active' : '')}
              onClick={toggleMusic}
              title={t('player.backgroundMusic')}
            >
              <Icon name="music" size={22} />
            </button>
          </div>}
          {(mode === 'photos' || mode === 'mixed') && (
            <div class="wp-speed">
              {WALLPAPER_INTERVALS.map((s) => (
                <button
                  key={s.ms}
                  class={'wp-speed-btn' + (s.ms === intervalMs ? ' active' : '')}
                  onClick={() => {
                    setIntervalMs(s.ms);
                    setWallpaperIntervalMs(s.ms);
                    poke();
                  }}
                >
                  {t(s.labelKey)}
                </button>
              ))}
            </div>
          )}
          <button
            class={'wp-icon-btn' + (mode === 'videos' ? ' wp-shuffle' : '') + (shuffle ? ' active' : '')}
            onClick={() => { toggleShuffle(); poke(); }}
            title={t('player.shuffle')}
          >
            <Icon name="shuffle" size={22} />
          </button>
          <button
            class={'wp-icon-btn wp-brightness' + (brightness < 100 ? ' active' : '')}
            onClick={cycleBrightness}
            title={t('player.brightnessLabel')}
            aria-label={t('player.brightnessLabel')}
          >
            <Icon name="brightness" size={22} />
            <span class="wp-brightness-pct">{brightness}%</span>
          </button>
          {isOwner && (
            <>
              <span class="wp-bar-sep" aria-hidden="true" />
              <button
                class={'wp-icon-btn wp-icon-btn--fav' + (isCurFavorite ? ' favorited' : '')}
                onClick={() => {
                  void toggleFavorite();
                  poke();
                }}
                title={isCurFavorite ? t('player.removeFromFavorites') : t('player.addToFavorites')}
                aria-label={isCurFavorite ? t('player.removeFromFavorites') : t('player.addToFavorites')}
              >
                <Icon name={isCurFavorite ? 'favoriteFilled' : 'favorite'} size={22} />
              </button>
              {allowDelete && (
                <button
                  class="wp-icon-btn wp-icon-btn--danger"
                  onClick={() => { requestDelete(); }}
                  title={t('player.moveToTrash')}
                >
                  <Icon name="trash" size={22} />
                </button>
              )}
            </>
          )}
        </div>
        {mode === 'photos' && <audio
          ref={audioRef}
          onError={nextStation}
          // a muted video can still steal audio focus on webOS and pause the
          // stream — resume it if music is meant to be on
          onPause={() => {
            if (musicOnRef.current) {
              window.setTimeout(() => {
                if (musicOnRef.current) void audioRef.current?.play().catch(() => {});
              }, 400);
            }
          }}
        />}
      </div>
      {deleteTarget && (
        <ConfirmDialog
          title={t('trash.title')}
          message={t('trash.message')}
          confirmLabel={t('trash.confirm')}
          cancelLabel={t('common.cancel')}
          destructive
          defaultFocus="cancel"
          onConfirm={confirmDelete}
          onCancel={cancelDelete}
        />
      )}
    </div>,
    document.body,
  );
}

// Build an <img> element and fully decode its bitmap off-screen, resolving with
// the SAME element once it's ready to paint. The caller caches and mounts this
// exact element, so it never re-decodes on screen. A decode REJECTION is
// propagated (not swallowed): the byte fetch can succeed while the format is
// undecodable on the TV (HEIC/RAW original), and the caller must fall back to
// the preview JPEG rather than cache a broken element that renders black.
function decodeStill(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = src;
  if (!img.decode) return Promise.resolve(img); // can't verify — assume paintable
  return img.decode().then(() => img);
}

function fmtDate(iso: string): string {
  return formatDate(iso, { year: 'numeric', month: 'long', day: 'numeric' });
}
