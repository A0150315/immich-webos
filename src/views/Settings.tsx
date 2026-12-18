import { useState } from 'preact/hooks';
import {
  getShowPartners,
  setShowPartners,
  getAllowDelete,
  setAllowDelete,
  getWallpaperIntervalMs,
  setWallpaperIntervalMs,
  WALLPAPER_INTERVALS,
  getWallpaperFit,
  setWallpaperFit,
  WallpaperFit,
  getWallpaperQuality,
  setWallpaperQuality,
  WallpaperQuality,
  getVideoQuality,
  setVideoQuality,
  VideoQuality,
  getLivePlay,
  setLivePlay,
} from '../settings';

interface Props {
  onShowPartnersChanged?: () => void;
}

export function Settings({ onShowPartnersChanged }: Props) {
  const [showPartners, setShowPartnersState] = useState(getShowPartners);
  const [allowDelete, setAllowDeleteState] = useState(getAllowDelete);
  const [intervalMs, setIntervalState] = useState(getWallpaperIntervalMs);
  const [fit, setFitState] = useState<WallpaperFit>(getWallpaperFit);
  const [wpQuality, setWpQualityState] = useState<WallpaperQuality>(getWallpaperQuality);
  const [videoQuality, setVideoQualityState] = useState<VideoQuality>(getVideoQuality);
  const [livePlay, setLivePlayState] = useState(getLivePlay);

  const chooseShowPartners = (next: boolean) => {
    if (next === showPartners) return;
    setShowPartners(next);
    setShowPartnersState(next);
    onShowPartnersChanged?.();
  };

  const chooseAllowDelete = (next: boolean) => {
    setAllowDelete(next);
    setAllowDeleteState(next);
  };

  const chooseInterval = (ms: number) => {
    setWallpaperIntervalMs(ms);
    setIntervalState(ms);
  };

  const chooseFit = (next: WallpaperFit) => {
    setWallpaperFit(next);
    setFitState(next);
  };

  const chooseWpQuality = (next: WallpaperQuality) => {
    setWallpaperQuality(next);
    setWpQualityState(next);
  };

  const chooseVideoQuality = (next: VideoQuality) => {
    setVideoQuality(next);
    setVideoQualityState(next);
  };

  const chooseLivePlay = (next: boolean) => {
    setLivePlay(next);
    setLivePlayState(next);
  };

  return (
    <div class="st-page">
      <header class="st-head">
        <h1 class="st-title">Settings</h1>
        <p class="st-sub">Preferences are saved on this TV.</p>
      </header>

      <div class="st-list">
        <div class="st-row">
          <div class="st-info">
            <div class="st-label">Partner Sharing</div>
            <div class="st-hint">Include partner timeline photos in Photos and Random wallpaper</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (showPartners ? ' active' : '')}
              onClick={() => chooseShowPartners(true)}
            >
              On
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (!showPartners ? ' active' : '')}
              onClick={() => chooseShowPartners(false)}
            >
              Off
            </button>
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">Allow Remote Delete</div>
            <div class="st-hint">Show Move to Trash button and Red / Delete remote shortcut</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (allowDelete ? ' active' : '')}
              onClick={() => chooseAllowDelete(true)}
            >
              On
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (!allowDelete ? ' active' : '')}
              onClick={() => chooseAllowDelete(false)}
            >
              Off
            </button>
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">Slideshow Interval</div>
            <div class="st-hint">Time each photo stays on screen in Wallpaper</div>
          </div>
          <div class="st-opts">
            {WALLPAPER_INTERVALS.map((s) => (
              <button
                key={s.ms}
                data-focusable
                class={'st-pill focusable' + (intervalMs === s.ms ? ' active' : '')}
                onClick={() => chooseInterval(s.ms)}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">Slideshow Fit</div>
            <div class="st-hint">Contain shows the whole frame; Cover fills the screen</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (fit === 'contain' ? ' active' : '')}
              onClick={() => chooseFit('contain')}
            >
              Contain
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (fit === 'cover' ? ' active' : '')}
              onClick={() => chooseFit('cover')}
            >
              Cover
            </button>
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">Slideshow Image Quality</div>
            <div class="st-hint">Original with HEIC/RAW fallback, or fast preview JPEG</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (wpQuality === 'original' ? ' active' : '')}
              onClick={() => chooseWpQuality('original')}
            >
              Original
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (wpQuality === 'preview' ? ' active' : '')}
              onClick={() => chooseWpQuality('preview')}
            >
              Preview
            </button>
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">Video Stream Quality</div>
            <div class="st-hint">Default stream for fullscreen video playback</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (videoQuality === 'transcoded' ? ' active' : '')}
              onClick={() => chooseVideoQuality('transcoded')}
            >
              Transcoded
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (videoQuality === 'original' ? ' active' : '')}
              onClick={() => chooseVideoQuality('original')}
            >
              Original
            </button>
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">Live Photos Autoplay</div>
            <div class="st-hint">Automatically play motion clips in the fullscreen viewer</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (livePlay ? ' active' : '')}
              onClick={() => chooseLivePlay(true)}
            >
              On
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (!livePlay ? ' active' : '')}
              onClick={() => chooseLivePlay(false)}
            >
              Off
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
