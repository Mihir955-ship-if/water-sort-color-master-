import { useCallback, useEffect, useState } from 'react';
import { Lightbulb, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import { I18N } from './constants/i18n';
import type { GameSaveData, GameSettings, LegalTab, LevelDef, Screen } from './types/game';
import { getDailyLevel, getLevel, getTodayDateKey } from './game/puzzleGenerator';
import { clearSave, loadSave, persistSave } from './services/storage';
import { soundService } from './services/sound';
import { adMobService } from './services/admob';
import {
  fetchUserProgressFromCloud,
  signInWithGoogle,
  signOutUser,
  subscribeAuth,
  syncProgressToCloud,
  testConnection,
} from './services/firebase';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HomeScreen } from './components/HomeScreen';
import { GameScreen } from './components/GameScreen';
import { LevelsScreen } from './components/LevelsScreen';
import { DailyScreen } from './components/DailyScreen';
import { LeaderboardScreen } from './components/LeaderboardScreen';
import { StatsScreen } from './components/StatsScreen';
import { SettingsScreen } from './components/SettingsScreen';
import { LegalModal } from './components/LegalModal';

function MainApp() {
  const [save, setSave] = useState<GameSaveData>(() => loadSave());
  const [screen, setScreen] = useState<Screen>('HOME');
  const [activeLevel, setActiveLevel] = useState<LevelDef>(() => getLevel(loadSave().currentLevel));
  const [user, setUser] = useState<User | null>(null);
  const [online, setOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [bannerHeightPx, setBannerHeightPx] = useState(0);
  const [showPrivacyOptions, setShowPrivacyOptions] = useState(false);
  const [legalTab, setLegalTab] = useState<LegalTab | null>(null);
  const [showHintAdModal, setShowHintAdModal] = useState(false);
  const [adBusy, setAdBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const t = I18N[save.settings.language];

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((curr) => (curr === message ? null : curr));
    }, 2800);
  }, []);

  // Persist save locally on every change (offline-first)
  useEffect(() => {
    persistSave(save);
  }, [save]);

  // Configure sound & haptics
  useEffect(() => {
    soundService.configure({
      sfxEnabled: save.settings.sfxEnabled,
      musicEnabled: save.settings.musicEnabled,
      vibrationEnabled: save.settings.vibrationEnabled,
    });
  }, [save.settings.sfxEnabled, save.settings.musicEnabled, save.settings.vibrationEnabled]);

  // Online/offline listeners
  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
      // Warm up native AdMob SDK when returning online on Android
      adMobService.initialize(save.settings.adConsentGiven).then((ready) => {
        if (ready) {
          setShowPrivacyOptions(adMobService.canShowPrivacyOptions());
          if (screen === 'HOME') {
            adMobService.showHomeBanner();
          }
        }
      });
    };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [save.settings.adConsentGiven, screen]);

  // Test Firebase connectivity & listen for optional auth
  useEffect(() => {
    testConnection();
    const unsub = subscribeAuth(async (u) => {
      setUser(u);
      if (u && navigator.onLine) {
        try {
          const remote = await fetchUserProgressFromCloud(u.uid);
          if (remote) {
            setSave((prev) => ({
              ...prev,
              playerName: remote.displayName || u.displayName || prev.playerName,
              maxUnlockedLevel: Math.max(prev.maxUnlockedLevel, remote.maxUnlockedLevel),
              currentLevel: Math.max(prev.currentLevel, remote.currentLevel),
              dailyStreak: Math.max(prev.dailyStreak, remote.dailyStreak),
              hintsRemaining: Math.max(prev.hintsRemaining, remote.hintsRemaining),
            }));
          }
        } catch {
          // Offline or unreachable — keep playing seamlessly
        }
      }
    });
    return unsub;
  }, []);

  // Initialize native Android AdMob SDK + UMP consent flow (no-op on web preview)
  useEffect(() => {
    const unsubHeight = adMobService.subscribeBannerHeight(setBannerHeightPx);

    adMobService.initialize(save.settings.adConsentGiven).then((ready) => {
      if (ready) {
        setShowPrivacyOptions(adMobService.canShowPrivacyOptions());
        if (screen === 'HOME') {
          adMobService.showHomeBanner();
        }
      }
    });

    return () => {
      unsubHeight();
    };
  }, []);

  // Keep AdMob personalization preference synced with Settings toggle
  useEffect(() => {
    if (save.settings.adConsentGiven !== null) {
      adMobService.setPersonalizedPreference(save.settings.adConsentGiven);
    }
  }, [save.settings.adConsentGiven]);

  // Adaptive banner appears strictly on the Home Screen, never during gameplay
  useEffect(() => {
    if (screen === 'HOME') {
      adMobService.showHomeBanner();
    } else {
      adMobService.hideBanner();
    }
  }, [screen]);

  const handlePlayLevel = useCallback((levelId: number) => {
    soundService.unlock();
    soundService.playClick();
    const def = getLevel(levelId);
    setActiveLevel(def);
    setSave((prev) => ({
      ...prev,
      currentLevel: levelId,
      updatedAtMs: Date.now(),
    }));
    setScreen('PLAYING');
  }, []);

  const handlePlayDaily = useCallback(() => {
    soundService.unlock();
    soundService.playClick();
    const daily = getDailyLevel(getTodayDateKey());
    setActiveLevel(daily);
    setScreen('PLAYING');
  }, []);

  const handleLevelComplete = useCallback(
    (result: { level: LevelDef; moves: number; stars: number; timeSec: number }) => {
      let nextSaveSnapshot: GameSaveData | null = null;
      setSave((prev) => {
        const updated: GameSaveData = {
          ...prev,
          totalWins: prev.totalWins + 1,
          totalMovesMade: prev.totalMovesMade + result.moves,
          totalPlayTimeSec: prev.totalPlayTimeSec + result.timeSec,
          completedSinceLastAd: prev.completedSinceLastAd + 1,
          updatedAtMs: Date.now(),
        };

        if (result.level.isDaily && result.level.dailyDate) {
          const dKey = result.level.dailyDate;
          const prevDaily = prev.dailyCompletedDates[dKey];
          const yesterday = new Date();
          yesterday.setDate(yesterday.getDate() - 1);
          const yKey = getTodayDateKey(yesterday);
          const wasNewToday = !prevDaily;

          updated.dailyCompletedDates = {
            ...prev.dailyCompletedDates,
            [dKey]: {
              moves: prevDaily ? Math.min(prevDaily.moves, result.moves) : result.moves,
              stars: prevDaily ? Math.max(prevDaily.stars, result.stars) : result.stars,
              timeSec: prevDaily ? Math.min(prevDaily.timeSec, result.timeSec) : result.timeSec,
            },
          };

          if (wasNewToday) {
            updated.dailyStreak = prev.lastDailyDate === yKey ? prev.dailyStreak + 1 : 1;
            updated.lastDailyDate = dKey;
            updated.hintsRemaining = Math.min(999, prev.hintsRemaining + 1);
          }
        } else {
          const existing = prev.completedLevels[result.level.id];
          updated.completedLevels = {
            ...prev.completedLevels,
            [result.level.id]: {
              completed: true,
              stars: existing ? Math.max(existing.stars, result.stars) : result.stars,
              bestMoves: existing ? Math.min(existing.bestMoves, result.moves) : result.moves,
              bestTimeSec: existing ? Math.min(existing.bestTimeSec, result.timeSec) : result.timeSec,
            },
          };
          const nextId = Math.min(500, result.level.id + 1);
          updated.maxUnlockedLevel = Math.max(prev.maxUnlockedLevel, nextId);
          updated.currentLevel = nextId;
        }

        nextSaveSnapshot = updated;
        return updated;
      });

      // Optional cloud backup when signed in and online
      if (nextSaveSnapshot && user && navigator.onLine) {
        syncProgressToCloud(nextSaveSnapshot).catch(() => {});
      }

      // Silently preload next interstitial in background (never interrupts victory screen)
      adMobService.preloadInterstitial().catch(() => {});
    },
    [user]
  );

  // Interstitial shows strictly at the natural transition when moving to the next level
  const handleNextLevelTransition = useCallback(async () => {
    const nextId = Math.min(500, activeLevel.id + 1);
    const shown = await adMobService.maybeShowInterstitial(save.completedSinceLastAd);
    if (shown) {
      setSave((prev) => ({ ...prev, completedSinceLastAd: 0 }));
    }
    handlePlayLevel(nextId);
  }, [activeLevel.id, handlePlayLevel, save.completedSinceLastAd]);

  const handleUpdateSettings = useCallback((patch: Partial<GameSettings>) => {
    soundService.playClick();
    setSave((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        ...patch,
      },
      updatedAtMs: Date.now(),
    }));
  }, []);

  const handleOpenPrivacyOptions = useCallback(async () => {
    const opened = await adMobService.showPrivacyOptionsForm();
    if (!opened) {
      notify(t.adUnavailable);
    }
  }, [notify, t.adUnavailable]);

  const handleResetProgress = useCallback(() => {
    soundService.playClick();
    const fresh = clearSave();
    setSave(fresh);
    setActiveLevel(getLevel(1));
    setScreen('HOME');
  }, []);

  const handleSignIn = useCallback(async () => {
    try {
      const signedUser = await signInWithGoogle();
      setUser(signedUser);
      setSave((prev) => ({
        ...prev,
        playerName: signedUser.displayName || prev.playerName,
      }));
      notify(t.cloudSynced);
    } catch {
      notify(t.offlineMode);
    }
  }, [notify, t.cloudSynced, t.offlineMode]);

  const handleSignOut = useCallback(async () => {
    await signOutUser();
    setUser(null);
  }, []);

  const handleStartRewardedHintAd = useCallback(async () => {
    if (adBusy) return;
    if (!adMobService.isNativeAndroid()) {
      setShowHintAdModal(false);
      notify(t.adUnavailable);
      return;
    }

    setAdBusy(true);
    try {
      const outcome = await adMobService.showRewardedForHints();
      setShowHintAdModal(false);
      switch (outcome.status) {
        case 'rewarded':
          setSave((prev) => ({
            ...prev,
            hintsRemaining: Math.min(999, prev.hintsRemaining + outcome.amount),
            updatedAtMs: Date.now(),
          }));
          notify(t.extraHintGranted);
          break;
        case 'dismissed':
          notify(t.adDismissed);
          break;
        case 'offline':
          notify(t.adOffline);
          break;
        case 'no_consent':
          notify(t.adNoConsent);
          break;
        case 'unavailable':
          notify(t.adUnavailable);
          break;
        case 'error':
          notify(outcome.message || t.adLoadError);
          break;
      }
    } finally {
      setAdBusy(false);
    }
  }, [
    adBusy,
    notify,
    t.adDismissed,
    t.adLoadError,
    t.adNoConsent,
    t.adOffline,
    t.adUnavailable,
    t.extraHintGranted,
  ]);

  const handleOpenRewardedHintPrompt = useCallback(() => {
    setShowHintAdModal(true);
  }, []);

  const isNativeAndroid = adMobService.isNativeAndroid();

  return (
    <div className="min-h-dvh bg-navy-mesh text-slate-100 relative">
      {screen === 'HOME' && (
        <HomeScreen
          t={t}
          save={save}
          user={user}
          online={online}
          bannerHeightPx={bannerHeightPx}
          onNavigate={setScreen}
          onPlayCurrent={() => handlePlayLevel(save.currentLevel)}
          onPlayDaily={handlePlayDaily}
          onSignIn={handleSignIn}
        />
      )}

      {screen === 'PLAYING' && (
        <GameScreen
          t={t}
          level={activeLevel}
          settings={save.settings}
          hintsRemaining={save.hintsRemaining}
          bestMovesForLevel={
            activeLevel.isDaily
              ? activeLevel.dailyDate && save.dailyCompletedDates[activeLevel.dailyDate]
                ? save.dailyCompletedDates[activeLevel.dailyDate].moves
                : null
              : save.completedLevels[activeLevel.id]?.bestMoves ?? null
          }
          onComplete={handleLevelComplete}
          onNextLevel={handleNextLevelTransition}
          onGoHome={() => setScreen('HOME')}
          onConsumeHint={() =>
            setSave((prev) => ({
              ...prev,
              hintsRemaining: Math.max(0, prev.hintsRemaining - 1),
            }))
          }
          onRequestMoreHints={handleOpenRewardedHintPrompt}
          onWatchAdForHint={handleOpenRewardedHintPrompt}
          onToggleSfx={() =>
            handleUpdateSettings({ sfxEnabled: !save.settings.sfxEnabled })
          }
          onToggleVibration={() =>
            handleUpdateSettings({ vibrationEnabled: !save.settings.vibrationEnabled })
          }
        />
      )}

      {screen === 'LEVELS' && (
        <LevelsScreen
          t={t}
          save={save}
          onSelectLevel={handlePlayLevel}
          onBack={() => setScreen('HOME')}
        />
      )}

      {screen === 'DAILY' && (
        <DailyScreen
          t={t}
          save={save}
          onPlayDaily={handlePlayDaily}
          onBack={() => setScreen('HOME')}
        />
      )}

      {screen === 'LEADERBOARD' && (
        <LeaderboardScreen
          t={t}
          save={save}
          user={user}
          online={online}
          onSignIn={handleSignIn}
          onBack={() => setScreen('HOME')}
        />
      )}

      {screen === 'STATS' && (
        <StatsScreen t={t} save={save} onBack={() => setScreen('HOME')} />
      )}

      {screen === 'SETTINGS' && (
        <SettingsScreen
          t={t}
          settings={save.settings}
          user={user}
          online={online}
          onUpdateSettings={handleUpdateSettings}
          onOpenLegal={setLegalTab}
          showPrivacyOptions={showPrivacyOptions}
          onOpenPrivacyOptions={handleOpenPrivacyOptions}
          onResetProgress={handleResetProgress}
          onSignIn={handleSignIn}
          onSignOut={handleSignOut}
          onBack={() => setScreen('HOME')}
        />
      )}

      {legalTab && (
        <LegalModal t={t} tab={legalTab} onClose={() => setLegalTab(null)} />
      )}

      {/* Optional Rewarded Ad Prompt (NO simulated fake ad callback on web) */}
      {showHintAdModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel rounded-3xl max-w-sm w-full p-6 space-y-4 animate-pop-in">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-cyan-300 font-display font-bold text-lg">
                <Lightbulb className="w-5 h-5" />
                {t.watchAdForHints}
              </div>
              <button
                type="button"
                onClick={() => setShowHintAdModal(false)}
                aria-label={t.cancel}
                className="w-9 h-9 rounded-xl glass-button flex items-center justify-center text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-slate-300 leading-relaxed">
              {isNativeAndroid
                ? online
                  ? t.watchAdDesc
                  : t.adOffline
                : t.adUnavailable}
            </p>
            <div className="flex flex-col gap-2.5">
              {isNativeAndroid && (
                <button
                  type="button"
                  disabled={!online || adBusy}
                  onClick={handleStartRewardedHintAd}
                  className="primary-cta h-12 rounded-2xl text-sm font-semibold text-white cursor-pointer disabled:opacity-45"
                >
                  {adBusy ? t.adLoading : t.watchAdButton}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowHintAdModal(false)}
                className="glass-button h-11 rounded-2xl text-sm font-medium text-slate-200 cursor-pointer"
              >
                {t.cancel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transient non-blocking toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-24 left-1/2 -translate-x-1/2 z-50 glass-panel px-4 py-2.5 rounded-2xl text-xs sm:text-sm font-medium text-cyan-200 shadow-lg animate-pop-in max-w-[90vw] text-center"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainApp />
    </ErrorBoundary>
  );
}
