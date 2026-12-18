import { useEffect, useState } from 'preact/hooks';
import { getPartners, Partner } from '../api/client';
import { UserAvatar } from '../components/UserInitial';
import {
  getShowPartners,
  setShowPartners,
  getHiddenPartnerIds,
  setPartnerVisible,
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
  getWallpaperBrightness,
  setWallpaperBrightness,
  WALLPAPER_BRIGHTNESS_LEVELS,
  WallpaperBrightness,
  WALLPAPER_AUTO_DIM_MINUTES,
  WallpaperAutoDimMinutes,
  getWallpaperAutoDimMinutes,
  setWallpaperAutoDimMinutes,
  getVideoQuality,
  setVideoQuality,
  VideoQuality,
  getLivePlay,
  setLivePlay,
} from '../settings';
import { useI18n, LocaleSetting, MessageKey } from '../i18n';

interface Props {
  onShowPartnersChanged?: () => void;
}

const AUTO_DIM_LABELS: Record<WallpaperAutoDimMinutes, MessageKey> = {
  0: 'common.off',
  5: 'settings.autoDim5m',
  15: 'settings.autoDim15m',
  30: 'settings.autoDim30m',
  60: 'settings.autoDim60m',
};

export function Settings({ onShowPartnersChanged }: Props) {
  const { setting: localeSetting, setLocale, t } = useI18n();
  const [showPartners, setShowPartnersState] = useState(getShowPartners);
  const [hiddenPartnerIds, setHiddenPartnerIdsState] = useState(getHiddenPartnerIds);
  const [partners, setPartners] = useState<Partner[] | null>(null);
  const [partnersError, setPartnersError] = useState(false);
  const [allowDelete, setAllowDeleteState] = useState(getAllowDelete);
  const [intervalMs, setIntervalState] = useState(getWallpaperIntervalMs);
  const [fit, setFitState] = useState<WallpaperFit>(getWallpaperFit);
  const [wpQuality, setWpQualityState] = useState<WallpaperQuality>(getWallpaperQuality);
  const [brightness, setBrightnessState] = useState<WallpaperBrightness>(getWallpaperBrightness);
  const [autoDimMin, setAutoDimState] = useState<WallpaperAutoDimMinutes>(getWallpaperAutoDimMinutes);
  const [videoQuality, setVideoQualityState] = useState<VideoQuality>(getVideoQuality);
  const [livePlay, setLivePlayState] = useState(getLivePlay);

  useEffect(() => {
    if (!showPartners) return;
    let alive = true;
    setPartnersError(false);
    getPartners()
      .then((list) => {
        if (alive) setPartners(list);
      })
      .catch(() => {
        if (alive) setPartnersError(true);
      });
    return () => {
      alive = false;
    };
  }, [showPartners]);

  const chooseShowPartners = (next: boolean) => {
    if (next === showPartners) return;
    setShowPartners(next);
    setShowPartnersState(next);
    onShowPartnersChanged?.();
  };

  const choosePartnerVisible = (partnerId: string, next: boolean) => {
    const currentlyVisible = !hiddenPartnerIds.includes(partnerId);
    if (next === currentlyVisible) return;
    setPartnerVisible(partnerId, next);
    setHiddenPartnerIdsState(getHiddenPartnerIds());
    onShowPartnersChanged?.();
  };

  const timelinePartners = (partners ?? []).filter((p) => p.inTimeline !== false);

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

  const chooseBrightness = (next: WallpaperBrightness) => {
    setWallpaperBrightness(next);
    setBrightnessState(next);
  };

  const chooseAutoDim = (next: WallpaperAutoDimMinutes) => {
    setWallpaperAutoDimMinutes(next);
    setAutoDimState(next);
  };

  const chooseVideoQuality = (next: VideoQuality) => {
    setVideoQuality(next);
    setVideoQualityState(next);
  };

  const chooseLivePlay = (next: boolean) => {
    setLivePlay(next);
    setLivePlayState(next);
  };

  const languageOptions: ReadonlyArray<{ value: LocaleSetting; label: string }> = [
    { value: 'auto', label: t('settings.languageAuto') },
    { value: 'zh-CN', label: t('settings.languageZhCN') },
    { value: 'en', label: t('settings.languageEn') },
  ];

  return (
    <div class="st-page">
      <header class="st-head">
        <h1 class="st-title">{t('settings.title')}</h1>
        <p class="st-sub">{t('settings.subtitle')}</p>
      </header>

      <div class="st-list">
        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.language')}</div>
            <div class="st-hint">{t('settings.languageHint')}</div>
          </div>
          <div class="st-opts">
            {languageOptions.map((opt) => (
              <button
                key={opt.value}
                data-focusable
                class={'st-pill focusable' + (localeSetting === opt.value ? ' active' : '')}
                onClick={() => setLocale(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.partnerSharing')}</div>
            <div class="st-hint">{t('settings.partnerSharingHint')}</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (showPartners ? ' active' : '')}
              onClick={() => chooseShowPartners(true)}
            >
              {t('common.on')}
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (!showPartners ? ' active' : '')}
              onClick={() => chooseShowPartners(false)}
            >
              {t('common.off')}
            </button>
          </div>
        </div>

        {showPartners && (
          partnersError ? (
            <div class="st-note">{t('settings.partnersLoadError')}</div>
          ) : partners === null ? (
            <div class="st-note">{t('settings.partnersLoading')}</div>
          ) : timelinePartners.length === 0 ? (
            <div class="st-note">
              {partners.length === 0
                ? t('settings.noPartners')
                : t('settings.noTimelinePartners')}
            </div>
          ) : (
            timelinePartners.map((p) => {
              const enabled = !hiddenPartnerIds.includes(p.id);
              const displayName = p.name || p.email;
              return (
                <div class="st-row st-subrow" key={p.id}>
                  <div class="st-partner">
                    <UserAvatar
                      id={p.id}
                      name={p.name}
                      email={p.email}
                      avatarColor={p.avatarColor}
                      profileImagePath={p.profileImagePath}
                      profileChangedAt={p.profileChangedAt}
                      class="st-avatar"
                    />
                    <div class="st-info">
                      <div class="st-label">{t('settings.showPartnerPhotos', { name: displayName })}</div>
                      {p.email && p.email !== displayName && <div class="st-hint">{p.email}</div>}
                    </div>
                  </div>
                  <div class="st-opts">
                    <button
                      data-focusable
                      class={'st-pill focusable' + (enabled ? ' active' : '')}
                      onClick={() => choosePartnerVisible(p.id, true)}
                    >
                      {t('common.on')}
                    </button>
                    <button
                      data-focusable
                      class={'st-pill focusable' + (!enabled ? ' active' : '')}
                      onClick={() => choosePartnerVisible(p.id, false)}
                    >
                      {t('common.off')}
                    </button>
                  </div>
                </div>
              );
            })
          )
        )}

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.allowDelete')}</div>
            <div class="st-hint">{t('settings.allowDeleteHint')}</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (allowDelete ? ' active' : '')}
              onClick={() => chooseAllowDelete(true)}
            >
              {t('common.on')}
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (!allowDelete ? ' active' : '')}
              onClick={() => chooseAllowDelete(false)}
            >
              {t('common.off')}
            </button>
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.slideshowInterval')}</div>
            <div class="st-hint">{t('settings.slideshowIntervalHint')}</div>
          </div>
          <div class="st-opts">
            {WALLPAPER_INTERVALS.map((s) => (
              <button
                key={s.ms}
                data-focusable
                class={'st-pill focusable' + (intervalMs === s.ms ? ' active' : '')}
                onClick={() => chooseInterval(s.ms)}
              >
                {t(s.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.slideshowFit')}</div>
            <div class="st-hint">{t('settings.slideshowFitHint')}</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (fit === 'contain' ? ' active' : '')}
              onClick={() => chooseFit('contain')}
            >
              {t('settings.fitContain')}
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (fit === 'cover' ? ' active' : '')}
              onClick={() => chooseFit('cover')}
            >
              {t('settings.fitCover')}
            </button>
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.slideshowQuality')}</div>
            <div class="st-hint">{t('settings.slideshowQualityHint')}</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (wpQuality === 'preview' ? ' active' : '')}
              onClick={() => chooseWpQuality('preview')}
            >
              {t('quality.preview')}
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (wpQuality === 'original' ? ' active' : '')}
              onClick={() => chooseWpQuality('original')}
            >
              {t('quality.original')}
            </button>
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.wallpaperBrightness')}</div>
            <div class="st-hint">{t('settings.wallpaperBrightnessHint')}</div>
          </div>
          <div class="st-opts">
            {WALLPAPER_BRIGHTNESS_LEVELS.map((level) => (
              <button
                key={level}
                data-focusable
                class={'st-pill focusable' + (brightness === level ? ' active' : '')}
                onClick={() => chooseBrightness(level)}
              >
                {level}%
              </button>
            ))}
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.autoDim')}</div>
            <div class="st-hint">{t('settings.autoDimHint')}</div>
          </div>
          <div class="st-opts">
            {WALLPAPER_AUTO_DIM_MINUTES.map((mins) => (
              <button
                key={mins}
                data-focusable
                class={'st-pill focusable' + (autoDimMin === mins ? ' active' : '')}
                onClick={() => chooseAutoDim(mins)}
              >
                {t(AUTO_DIM_LABELS[mins])}
              </button>
            ))}
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.videoQuality')}</div>
            <div class="st-hint">{t('settings.videoQualityHint')}</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (videoQuality === 'transcoded' ? ' active' : '')}
              onClick={() => chooseVideoQuality('transcoded')}
            >
              {t('quality.transcoded')}
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (videoQuality === 'original' ? ' active' : '')}
              onClick={() => chooseVideoQuality('original')}
            >
              {t('quality.original')}
            </button>
          </div>
        </div>

        <div class="st-row">
          <div class="st-info">
            <div class="st-label">{t('settings.livePlay')}</div>
            <div class="st-hint">{t('settings.livePlayHint')}</div>
          </div>
          <div class="st-opts">
            <button
              data-focusable
              class={'st-pill focusable' + (livePlay ? ' active' : '')}
              onClick={() => chooseLivePlay(true)}
            >
              {t('common.on')}
            </button>
            <button
              data-focusable
              class={'st-pill focusable' + (!livePlay ? ' active' : '')}
              onClick={() => chooseLivePlay(false)}
            >
              {t('common.off')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
