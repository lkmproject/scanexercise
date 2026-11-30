import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Image,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { cacheDirectory, downloadAsync, readAsStringAsync } from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import * as Sharing from 'expo-sharing';

import { ApiCode, createJob, failFromEnvelope, getJob, getMe, isApiError, isUnauthorized, type Job } from './src/api';
import AuthModal from './src/AuthModal';
import { API_BASE_URL, MAX_PAGES } from './src/config';
import { uriBytes } from './src/fileBytes';
import { copy, loadLocale, localeFromDevice, localizeApiMessage, LOCALES, saveLocale, type Copy, type Locale } from './src/i18n';
import {
  isOpenStatus,
  loadJobHistory,
  patchJob,
  prependJob,
  saveJobHistory,
  type HistoryJob,
} from './src/jobHistory';
import { writeExamPdf } from './src/pdf';
import { fitForUpload } from './src/prepareImage';
import { authHeaders, clearAccessToken, loadSession, notifyUnauthorized, saveCurrentSession, subscribeUnauthorized } from './src/session';

type Tab = 'home' | 'me';
type AuthProvider = 'google' | 'apple';
type Sheet = {
  id: string;
  original: string;
  bytes: number;
};

const PREVIEW_JOBS = 3;

const FAKE_ACCOUNT = {
  name: 'Kwongming',
  email: 'kwongming@gmail.com',
  remaining: 0,
  provider: null as AuthProvider | null,
};

let sheetSeq = 0;
function nextSheetId(): string {
  sheetSeq += 1;
  return `s${sheetSeq}`;
}

function GoogleMark() {
  return (
    <View style={styles.googleGWrap} accessibilityElementsHidden>
      <View style={styles.googleGRing} />
      <View style={styles.googleGGap} />
      <View style={styles.googleGBar} />
    </View>
  );
}

function RefreshMark() {
  return (
    <View style={styles.meRefresh} accessibilityElementsHidden>
      <View style={styles.meRefreshArc} />
      <View style={styles.meRefreshArrow} />
    </View>
  );
}

function FlagSwitch({
  label,
  value,
  disabled,
  onToggle,
  onHelp,
  helpLabel,
  rowStyle,
  labelStyle,
}: {
  label: string;
  value: boolean;
  disabled?: boolean;
  onToggle: () => void;
  onHelp?: () => void;
  helpLabel?: string;
  rowStyle: object;
  labelStyle: object;
}) {
  return (
    <View style={rowStyle}>
      <View style={styles.flagLabelRow}>
        {onHelp ? (
          <Pressable
            onPress={onHelp}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={helpLabel ?? label}
          >
            <View style={styles.helpDot}>
              <Text style={styles.helpMark}>?</Text>
            </View>
          </Pressable>
        ) : null}
        <Text style={labelStyle}>{label}</Text>
      </View>
      <Pressable
        disabled={disabled}
        onPress={onToggle}
        hitSlop={8}
        accessibilityRole="switch"
        accessibilityState={{ checked: value }}
        accessibilityLabel={label}
        style={styles.flagSwitch}
      >
        <View style={[styles.switchTrack, value ? styles.switchOn : null]}>
          <View style={[styles.switchThumb, value ? styles.switchThumbOn : null]} />
        </View>
      </Pressable>
    </View>
  );
}

function usePopupProgress(visible: boolean) {
  const [mounted, setMounted] = useState(visible);
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const wasVisible = useRef(visible);

  useEffect(() => {
    const closing = wasVisible.current && !visible;
    wasVisible.current = visible;
    let alive = true;
    if (visible) {
      setMounted(true);
      progress.stopAnimation();
      progress.setValue(0);
      Animated.spring(progress, {
        toValue: 1,
        friction: 8,
        tension: 72,
        useNativeDriver: true,
      }).start();
      return () => {
        alive = false;
        progress.stopAnimation();
      };
    }
    if (!closing) {
      return;
    }
    Animated.timing(progress, { toValue: 0, duration: 180, useNativeDriver: true }).start(({ finished }) => {
      if (finished && alive) {
        setMounted(false);
      }
    });
    return () => {
      alive = false;
      progress.stopAnimation();
    };
  }, [progress, visible]);

  return { mounted: mounted || visible, progress };
}

function PopupLayer({
  visible,
  onClose,
  placement,
  scrimStyle,
  cardStyle,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  placement: 'center' | 'bottom';
  scrimStyle: object;
  cardStyle: object;
  children: ReactNode;
}) {
  const { mounted, progress } = usePopupProgress(visible);
  if (!mounted) {
    return null;
  }
  const cardMotion = {
    opacity: progress,
    transform: [
      {
        translateY: progress.interpolate({
          inputRange: [0, 1],
          outputRange: [placement === 'bottom' ? 56 : 20, 0],
        }),
      },
      {
        scale: progress.interpolate({
          inputRange: [0, 1],
          outputRange: [placement === 'center' ? 0.92 : 1, 1],
        }),
      },
    ],
  };
  return (
    <Modal transparent visible={mounted} animationType="none" onRequestClose={onClose}>
      <View style={styles.popupRoot} pointerEvents="box-none">
        <Animated.View pointerEvents="none" style={[styles.popupDim, { opacity: progress }]} />
        <View style={scrimStyle}>
          {placement === 'bottom' ? (
            <>
              <Pressable style={styles.aboutDismiss} onPress={onClose} />
              <Animated.View style={[cardStyle, cardMotion]}>{children}</Animated.View>
            </>
          ) : (
            <>
              <Pressable style={styles.confirmDismiss} onPress={onClose} />
              <Animated.View style={[cardStyle, cardMotion]}>{children}</Animated.View>
              <Pressable style={styles.confirmDismiss} onPress={onClose} />
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

function FlashBanner({
  message,
  style,
  from = -18,
  children,
}: {
  message: string | null;
  style: object;
  from?: number;
  children: (text: string) => ReactNode;
}) {
  const hold = useRef(message);
  if (message != null) {
    hold.current = message;
  }
  const { mounted, progress } = usePopupProgress(message != null);
  const text = hold.current;
  if (!mounted || text == null) {
    return null;
  }
  return (
    <Animated.View
      style={[
        style,
        {
          opacity: progress,
          transform: [
            {
              translateY: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [from, 0],
              }),
            },
          ],
        },
      ]}
    >
      {children(text)}
    </Animated.View>
  );
}

function GridCell({ children, style }: { children: ReactNode; style: object }) {
  const enter = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(enter, {
      toValue: 1,
      friction: 7,
      tension: 80,
      useNativeDriver: true,
    }).start();
  }, [enter]);
  return (
    <Animated.View
      style={[
        style,
        {
          opacity: enter,
          transform: [
            {
              scale: enter.interpolate({
                inputRange: [0, 1],
                outputRange: [0.82, 1],
              }),
            },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

export default function App() {
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [history, setHistory] = useState<HistoryJob[]>([]);
  const [openJobId, setOpenJobId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [savingPage, setSavingPage] = useState<number | null>(null);
  const [imageNotice, setImageNotice] = useState<string | null>(null);
  const [imageNoticeOk, setImageNoticeOk] = useState(false);
  const [photoSaved, setPhotoSaved] = useState<string | null>(null);
  const [selectedPage, setSelectedPage] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>('home');
  const tabIndicatorX = useRef(new Animated.Value(36)).current;
  const tabIndicatorStretch = useRef(new Animated.Value(1)).current;
  const homeBump = useRef(new Animated.Value(1)).current;
  const meBump = useRef(new Animated.Value(1)).current;
  const paneOpacity = useRef(new Animated.Value(1)).current;
  const paneX = useRef(new Animated.Value(0)).current;
  const albumBump = useRef(new Animated.Value(1)).current;
  const tabSlots = useRef({ home: 36, me: 220 });
  const [crop, setCrop] = useState(true);
  const [binarization, setBinarization] = useState(true);
  const [optionHelp, setOptionHelp] = useState<{ title: string; copy: string } | null>(null);
  const helpHold = useRef(optionHelp);
  if (optionHelp != null) {
    helpHold.current = optionHelp;
  }
  const [aboutOpen, setAboutOpen] = useState(false);
  const [locale, setLocale] = useState<Locale>(localeFromDevice);
  const [signedIn, setSignedIn] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [account, setAccount] = useState(FAKE_ACCOUNT);
  const [remainingBusy, setRemainingBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const pendingAuth = useRef(null as 'me' | 'erase' | null);
  const t = copy[locale];
  const tRef = useRef(t);
  tRef.current = t;
  const sheetsRef = useRef(sheets);
  sheetsRef.current = sheets;
  const historyRef = useRef(history);
  historyRef.current = history;
  const previewBusy = useRef(new Set<string>());
  const preparingIds = useRef(new Set<string>());
  const fittedUri = useRef(new Map<string, { uri: string; bytes: number }>());

  useEffect(() => {
    if (tab !== 'me') {
      setHistoryOpen(false);
    }
  }, [tab]);

  useEffect(() => {
    void loadLocale().then(setLocale);
    void loadJobHistory().then((jobs) => {
      historyRef.current = jobs;
      setHistory(jobs);
    });
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeUnauthorized(openLogin);
    void loadSession().then(async (session) => {
      if (session == null) {
        return;
      }
      setSignedIn(true);
      setAccount({
        ...FAKE_ACCOUNT,
        name: session.name,
        email: session.email,
        remaining: session.remaining ?? 0,
        provider: session.provider,
      });
      try {
        const me = await getMe();
        setAccount((current) => ({
          ...current,
          name: me.name,
          email: me.email,
          remaining: me.remaining,
        }));
      } catch (error) {
        if (!isUnauthorized(error)) {
          return;
        }
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!signedIn || tab !== 'me') {
      return;
    }
    refreshRemaining();
  }, [signedIn, tab]);

  useEffect(() => {
    const x = tab === 'home' ? tabSlots.current.home : tabSlots.current.me;
    const bump = tab === 'home' ? homeBump : meBump;
    Animated.parallel([
      Animated.spring(tabIndicatorX, {
        toValue: x,
        friction: 7,
        tension: 86,
        useNativeDriver: true,
      }),
      Animated.sequence([
        Animated.timing(tabIndicatorStretch, { toValue: 1.55, duration: 90, useNativeDriver: true }),
        Animated.spring(tabIndicatorStretch, {
          toValue: 1,
          friction: 6,
          tension: 90,
          useNativeDriver: true,
        }),
      ]),
    ]).start();
    bump.setValue(0.88);
    Animated.spring(bump, { toValue: 1, friction: 5, tension: 160, useNativeDriver: true }).start();
  }, [homeBump, meBump, tab, tabIndicatorStretch, tabIndicatorX]);

  function goTab(next: Tab) {
    if (next === tab) {
      return;
    }
    const dir = next === 'me' ? 1 : -1;
    paneX.setValue(22 * dir);
    paneOpacity.setValue(0);
    setTab(next);
    Animated.parallel([
      Animated.spring(paneX, {
        toValue: 0,
        friction: 8,
        tension: 72,
        useNativeDriver: true,
      }),
      Animated.timing(paneOpacity, { toValue: 1, duration: 200, useNativeDriver: true }),
    ]).start();
  }

  function placeTab(which: Tab, x: number, width: number) {
    const barWidth = 22;
    tabSlots.current[which] = x + (width - barWidth) / 2;
    if (which === tab) {
      tabIndicatorX.setValue(tabSlots.current[which]);
    }
  }

  const needsPoll = signedIn && history.some((item) => shouldPollJob(item));

  useEffect(() => {
    if (!needsPoll) {
      return;
    }
    let cancelled = false;
    const tick = () => {
      void (async () => {
        const targets = historyRef.current.filter((item) => shouldPollJob(item));
        for (const item of targets) {
          if (cancelled || previewBusy.current.has(item.id)) {
            continue;
          }
          previewBusy.current.add(item.id);
          try {
            await refreshHistoryJob(item.id, cancelled);
          } finally {
            previewBusy.current.delete(item.id);
          }
        }
      })();
    };
    tick();
    const timer = setInterval(tick, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [needsPoll]);

  function addPages(uris: string[]) {
    setError(null);
    goTab('home');
    const room = MAX_PAGES - sheetsRef.current.length;
    const incoming = uris.slice(0, Math.max(room, 0));
    if (incoming.length === 0) {
      return;
    }
    const extras = incoming.map((uri) => {
      const sheet = {
        id: nextSheetId(),
        original: uri,
        bytes: 0,
      };
      preparingIds.current.add(sheet.id);
      return sheet;
    });
    const next = [...sheetsRef.current, ...extras];
    sheetsRef.current = next;
    setSheets(next);
    void fitAdded(extras);
  }

  async function fitAdded(extras: Sheet[]) {
    await Promise.all(
      extras.map(async (sheet) => {
        try {
          const prepared = await fitForUpload(sheet.original);
          if (!preparingIds.current.has(sheet.id)) {
            return;
          }
          const bytes = await uriBytes(prepared);
          if (!preparingIds.current.has(sheet.id)) {
            return;
          }
          fittedUri.current.set(sheet.id, { uri: prepared, bytes });
          setSheets((list) =>
            list.map((item) => (item.id === sheet.id ? { ...item, original: prepared, bytes } : item)),
          );
        } catch {
          // The selected photo stays on screen even if shrinking it fails.
        } finally {
          preparingIds.current.delete(sheet.id);
        }
      }),
    );
  }

  async function waitUntilFitted() {
    while (preparingIds.current.size > 0) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }

  function changeLocale(next: Locale) {
    setLocale(next);
    void saveLocale(next);
  }

  async function scan() {
    if (sheets.length >= MAX_PAGES) {
      setError(t.tooManyPages(MAX_PAGES));
      return;
    }
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      setError(t.cameraDenied);
      return;
    }
    let room = MAX_PAGES - sheets.length;
    try {
      while (room > 0) {
        const result = await ImagePicker.launchCameraAsync({
          mediaTypes: ['images'],
          quality: 0.97,
          allowsEditing: false,
        });
        if (result.canceled || result.assets.length === 0) {
          return;
        }
        addPages(result.assets.map((asset) => asset.uri));
        room -= result.assets.length;
      }
    } catch (caught) {
      if (!isCancel(caught)) {
        setError(caught instanceof Error ? caught.message : t.scanFailed);
      }
    }
  }

  async function pickFromLibrary() {
    if (sheets.length >= MAX_PAGES) {
      setError(t.tooManyPages(MAX_PAGES));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: MAX_PAGES - sheets.length,
      quality: 1,
      preferredAssetRepresentationMode:
        ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
    });
    if (!result.canceled) {
      addPages(result.assets.map((asset) => asset.uri));
    }
  }

  async function submit() {
    if (sheetsRef.current.length === 0) {
      setError(t.noPages);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await waitUntilFitted();
      const pending = sheetsRef.current.map(
        (sheet) => fittedUri.current.get(sheet.id)?.uri ?? sheet.original,
      );
      const created = await createJob(pending, crop, binarization);
      applyRemaining(created.remaining);
      rememberHistory(
        prependJob(historyRef.current, {
          id: created.id,
          pageCount: pending.length,
          createdAt: new Date().toISOString(),
          status: created.status,
          error: null,
          previewUris: [],
          savedPages: [],
        }),
      );
      resetCapture();
      setHistoryOpen(false);
      setOpenJobId(created.id);
      goTab('me');
    } catch (caught) {
      if (isUnauthorized(caught)) {
        openLogin();
        return;
      }
      const message = caught instanceof Error ? localizeApiMessage(t, caught.message) : t.serverFailed;
      setError(message);
    } finally {
      setSubmitting(false);
    }
  }

  function openLogin() {
    pendingAuth.current = null;
    setSignedIn(false);
    setAccount(FAKE_ACCOUNT);
    goTab('home');
    setAuthOpen(true);
  }

  function closeAuth() {
    pendingAuth.current = null;
    setAuthOpen(false);
  }

  function rememberHistory(next: HistoryJob[]) {
    historyRef.current = next;
    setHistory(next);
    void saveJobHistory(next);
  }

  async function refreshHistoryJob(jobId: string, cancelled = false) {
    try {
      const next = await getJob(jobId);
      if (cancelled) {
        return;
      }
      applyRemaining(next.remaining);
      const partial = next.status === 'failed' && (next.previews?.length ?? 0) > 0;
      rememberHistory(
        patchJob(historyRef.current, jobId, {
          status: next.status,
          error: next.error,
          pageCount: next.page_count,
        }),
      );
      if ((next.status === 'succeeded' || partial) && (next.previews?.length ?? 0) > 0) {
        const current = historyRef.current.find((item) => item.id === jobId);
        if (current != null && current.previewUris.length > 0) {
          return;
        }
        try {
          const uris = await loadPreviews(next);
          if (cancelled) {
            return;
          }
          rememberHistory(patchJob(historyRef.current, jobId, { previewUris: uris, error: next.error }));
        } catch (caught) {
          if (cancelled) {
            return;
          }
          if (isUnauthorized(caught)) {
            openLogin();
            return;
          }
          rememberHistory(
            patchJob(historyRef.current, jobId, {
              error: tRef.current.previewFailed,
            }),
          );
        }
      }
    } catch (caught) {
      if (cancelled) {
        return;
      }
      if (isUnauthorized(caught)) {
        openLogin();
        return;
      }
      if (isApiError(caught, ApiCode.JobNotFound)) {
        rememberHistory(
          patchJob(historyRef.current, jobId, { status: 'expired', error: null, previewUris: [] }),
        );
      }
    }
  }

  function applyRemaining(remaining?: number) {
    if (remaining == null || !Number.isFinite(remaining)) {
      return;
    }
    setAccount((current) => ({ ...current, remaining }));
  }

  function refreshRemaining(showBusy = false) {
    if (showBusy) {
      if (remainingBusy) {
        return;
      }
      setRemainingBusy(true);
    }
    void getMe()
      .then((me) => {
        setAccount((current) => ({
          ...current,
          name: me.name,
          email: me.email,
          remaining: me.remaining,
        }));
      })
      .catch((error) => {
        if (!isUnauthorized(error)) {
          return;
        }
      })
      .finally(() => {
        if (showBusy) {
          setRemainingBusy(false);
        }
      });
  }

  function finishAuth(next?: { name: string; email: string; remaining: number; provider: AuthProvider }) {
    setSignedIn(true);
    setAccount(
      next == null
        ? FAKE_ACCOUNT
        : {
            ...FAKE_ACCOUNT,
            name: next.name,
            email: next.email,
            remaining: next.remaining,
            provider: next.provider,
          },
    );
    setAuthOpen(false);
    if (next != null) {
      saveCurrentSession({
        name: next.name,
        email: next.email,
        remaining: next.remaining,
        provider: next.provider,
      });
    }
    const action = pendingAuth.current;
    pendingAuth.current = null;
    if (action === 'me') {
      goTab('me');
    }
    if (action === 'erase') {
      void submit();
    }
  }

  function requestAuth(action: 'me' | 'erase') {
    if (signedIn && authHeaders().Authorization != null) {
      if (action === 'me') {
        goTab('me');
      }
      if (action === 'erase') {
        void submit();
      }
      return;
    }
    pendingAuth.current = action;
    if (signedIn) {
      notifyUnauthorized();
      return;
    }
    setAuthOpen(true);
  }

  async function shareImage(uri: string, index: number, inViewer = false, historyId?: string) {
    if (sharing || savingPage != null) {
      return;
    }
      setSavingPage(index);
    setError(null);
    setImageNotice(null);
    setImageNoticeOk(false);
    setPhotoSaved(null);
    const fail = (message: string) => {
      setError(message);
      setPhotoSaved(null);
      if (inViewer) {
        setImageNotice(message);
        setImageNoticeOk(false);
      }
    };
    try {
      const permission = await requestPermissionsAsync(true);
      if (!permission.granted) {
        fail(t.photoDenied);
        return;
      }
      await Asset.create(uri);
      if (historyId != null) {
        const job = historyRef.current.find((item) => item.id === historyId);
        if (job != null && !job.savedPages.includes(index)) {
          rememberHistory(patchJob(historyRef.current, historyId, { savedPages: [...job.savedPages, index] }));
        }
      }
      setPhotoSaved(t.savedToPhotos);
      if (inViewer) {
        setImageNotice(t.savedToPhotos);
        setImageNoticeOk(true);
      }
    } catch (caught) {
      if (isCancel(caught)) {
        return;
      }
      fail(t.imageFailed);
    } finally {
      setSavingPage(null);
    }
  }

  async function sharePdfFrom(uris: string[]) {
    if (uris.length === 0) {
      setError(t.noPages);
      return;
    }
    if (savingPage != null) {
      return;
    }
    setSharing(true);
    setError(null);
    try {
      const directory = cacheDirectory;
      if (directory == null) {
        setError(t.saveFailed);
        return;
      }
      const destination = `${directory}exam.pdf`;
      await writeExamPdf(uris, destination);
      if (!(await Sharing.isAvailableAsync())) {
        setError(t.shareUnavailable);
        return;
      }
      await Sharing.shareAsync(destination, {
        mimeType: 'application/pdf',
        UTI: 'com.adobe.pdf',
      });
    } catch (caught) {
      if (isUnauthorized(caught)) {
        openLogin();
        return;
      }
      setError(caught instanceof Error ? localizeApiMessage(t, caught.message) : t.pdfFailed);
    } finally {
      setSharing(false);
    }
  }

  function resetCapture() {
    preparingIds.current.clear();
    fittedUri.current.clear();
    sheetsRef.current = [];
    setSheets([]);
    setError(null);
    setImageNotice(null);
    setImageNoticeOk(false);
    setPhotoSaved(null);
    setSelectedPage(null);
  }

  function removeSheet(index: number) {
    const removed = sheets[index];
    if (removed != null) {
      preparingIds.current.delete(removed.id);
      fittedUri.current.delete(removed.id);
    }
    const next = sheets.filter((_, item) => item !== index);
    sheetsRef.current = next;
    setSheets(next);
  }

  const totalBytes = sheets.reduce((sum, sheet) => sum + sheet.bytes, 0);
  const totalKb = Math.max(0, Math.round(totalBytes / 1024));
  const shownPages = sheets.map((sheet) => sheet.original);
  const openJob = history.find((item) => item.id === openJobId) ?? null;
  const showBanner = tab === 'home' && !submitting;
  const showTiles = tab === 'home' && !submitting;
  const meList = tab === 'me' && openJob == null;

  function addFromAlbum() {
    if (Platform.OS === 'ios') {
      void pickFromLibrary();
      return;
    }
    void scan();
  }

  if (selectedPage != null) {
    const historyPages = openJob?.previewUris ?? [];
    const fromHistory = openJob != null && historyPages.length > 0 && tab === 'me';
    const viewerPages = fromHistory ? historyPages : shownPages;
    const viewerSaved = fromHistory
      ? historyPages.map((_, index) => openJob.savedPages.includes(index))
      : viewerPages.map(() => false);
    return (
      <ImageViewer
        key={fromHistory ? openJob.id : sheets.map((sheet) => sheet.id).join('|')}
        pages={viewerPages}
        startIndex={selectedPage}
        backLabel={t.back}
        pageLabel={t.pageCount}
        downloadLabel={savingPage != null ? t.preparingImage : t.downloadImage}
        saving={savingPage != null}
        notice={imageNotice}
        noticeOk={imageNoticeOk}
        saved={viewerSaved}
        onPageChange={() => {
          setImageNotice(null);
          setImageNoticeOk(false);
        }}
        onDownload={(index) => {
          const uri = viewerPages[index];
          if (uri == null) {
            return;
          }
          void shareImage(uri, index, true, fromHistory ? openJob.id : undefined);
        }}
        onBack={() => {
          setImageNotice(null);
          setImageNoticeOk(false);
          setSelectedPage(null);
        }}
      />
    );
  }

  const BodyWrap = meList ? View : ScrollView;
  const paneMotion = {
    opacity: paneOpacity,
    transform: [{ translateX: paneX }],
  };
  const bodyWrapProps = meList
    ? { style: [styles.body, styles.meScreen] }
    : {
        style: styles.body,
        contentContainerStyle: styles.bodyScroll,
        showsVerticalScrollIndicator: false,
        stickyHeaderIndices: showTiles ? [showBanner ? 2 : 1] : [],
      };

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <View style={styles.blobYellow} />
      <View style={styles.blobPink} />
      <View style={styles.blobPeach} />

      <FlashBanner message={error} style={styles.errorBanner}>
        {(text) => (
          <>
            <View style={styles.errorBannerCopy}>
              <Text style={styles.errorBannerText}>{text}</Text>
              {openJobId ? (
                <Text selectable style={styles.errorBannerJob}>
                  {t.jobId(openJobId)}
                </Text>
              ) : null}
            </View>
            <Pressable
              onPress={() => setError(null)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t.close}
            >
              <Text style={styles.errorBannerClose}>×</Text>
            </Pressable>
          </>
        )}
      </FlashBanner>

      <FlashBanner message={error == null ? photoSaved : null} style={styles.savedBanner}>
        {(text) => (
          <>
            <Text style={styles.savedBannerText}>{text}</Text>
            <Pressable
              onPress={() => setPhotoSaved(null)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t.close}
            >
              <Text style={styles.savedBannerClose}>×</Text>
            </Pressable>
          </>
        )}
      </FlashBanner>

      <BodyWrap {...bodyWrapProps}>
        <View style={styles.headerBlock}>
          <View style={styles.brandRow}>
            <View style={styles.logo}>
              <View style={styles.logoFace}>
                <View style={styles.logoEye} />
                <View style={styles.logoEye} />
              </View>
              <View style={styles.logoSmile} />
            </View>
            <Text style={styles.title}>空白卷</Text>
          </View>
          <View style={styles.subtitleRow}>
            <Text style={styles.subtitle}>{t.subtitle}</Text>
            <View style={styles.langRow}>
              {LOCALES.map((item) => {
                const on = item.id === locale;
                return (
                  <Pressable
                    key={item.id}
                    style={[styles.langChip, on ? styles.langChipOn : null]}
                    onPress={() => changeLocale(item.id)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={item.label}
                  >
                    <Text style={[styles.langChipLabel, on ? styles.langChipLabelOn : null]}>{item.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>

        {showBanner ? (
          <Animated.View style={[styles.bannerWrap, paneMotion]}>
            <Pressable style={styles.banner} onPress={() => setAboutOpen(true)}>
              <View style={styles.bannerCopy}>
                <Text style={styles.bannerTitle}>{t.bannerTitle}</Text>
                <Text style={styles.bannerHint}>{t.bannerHint}</Text>
                <View style={styles.bannerChip}>
                  <Text style={styles.bannerChipLabel}>{t.learnMore}</Text>
                </View>
              </View>
              <View style={styles.bannerPage}>
                <View style={styles.bannerLineWide} />
                <View style={styles.bannerLine} />
                <View style={styles.bannerLineShort} />
                <View style={styles.bannerRule} />
                <View style={styles.bannerRule} />
              </View>
            </Pressable>
          </Animated.View>
        ) : null}

        {showTiles ? (
          <Animated.View style={[styles.tilesSticky, paneMotion]}>
            <View style={styles.tiles}>
                <Animated.View style={[styles.tileSlot, { transform: [{ scale: albumBump }] }]}>
                <Pressable
                  style={({ pressed }) => [styles.tile, pressed ? styles.tilePressed : null]}
                  disabled={submitting}
                  onPress={addFromAlbum}
                  onPressIn={() => {
                    Animated.spring(albumBump, {
                      toValue: 0.94,
                      friction: 6,
                      tension: 180,
                      useNativeDriver: true,
                    }).start();
                  }}
                  onPressOut={() => {
                    Animated.spring(albumBump, {
                      toValue: 1,
                      friction: 5,
                      tension: 160,
                      useNativeDriver: true,
                    }).start();
                  }}
                >
                  <View>
                    <Text style={styles.tileTitle}>{t.album}</Text>
                    <Text style={styles.tileCopy}>
                      {Platform.OS === 'ios' ? t.maxPages(MAX_PAGES) : t.albumAndroid}
                    </Text>
                  </View>
                  <View style={[styles.iconBtn, styles.pillPink]}>
                    <View style={styles.plusH} />
                    <View style={styles.plusV} />
                  </View>
                </Pressable>
                </Animated.View>
                <View style={styles.tileSlot}>
                <View style={[styles.tile, sheets.length === 0 || submitting ? styles.tileDisabled : null]}>
                  <View style={styles.tileHead}>
                    <Pressable disabled={submitting} onPress={() => requestAuth('erase')} style={styles.tileHeadCopy}>
                      <Text style={styles.tileTitle}>{t.erase}</Text>
                      <Text style={styles.tileCopy}>{t.keepPrint}</Text>
                    </Pressable>
                    <Pressable
                      style={[styles.iconBtn, styles.pillPurple, styles.tileHeadAction]}
                      disabled={submitting}
                      onPress={() => requestAuth('erase')}
                    >
                      <View style={styles.play} />
                    </Pressable>
                  </View>
                  <FlagSwitch
                    label={t.crop}
                    value={crop}
                    disabled={submitting}
                    onToggle={() => setCrop((current) => !current)}
                    onHelp={() => setOptionHelp({ title: t.cropHelpTitle, copy: t.cropHelp })}
                    helpLabel={t.cropHelpTitle}
                    rowStyle={styles.cropRow}
                    labelStyle={styles.cropLabel}
                  />
                  <FlagSwitch
                    label={t.binarization}
                    value={binarization}
                    disabled={submitting}
                    onToggle={() => setBinarization((current) => !current)}
                    onHelp={() => setOptionHelp({ title: t.binarizationHelpTitle, copy: t.binarizationHelp })}
                    helpLabel={t.binarizationHelpTitle}
                    rowStyle={styles.cropRow}
                    labelStyle={styles.cropLabel}
                  />
                </View>
                </View>
            </View>
          </Animated.View>
        ) : null}

        <Animated.View style={[styles.mainBlock, meList ? styles.mainFill : null, paneMotion]}>
          {tab === 'me' ? (
            <View style={[styles.mePage, meList ? styles.mePageFill : null]}>
              {openJob != null ? (
                <HistoryDetail
                  job={openJob}
                  locale={locale}
                  t={t}
                  sharing={sharing}
                  savingPage={savingPage}
                  onBack={() => setOpenJobId(null)}
                  onOpenPage={(index) => {
                    setImageNotice(null);
                    setSelectedPage(index);
                  }}
                  onSavePage={(index, uri) => void shareImage(uri, index, false, openJob.id)}
                  onPdf={() => void sharePdfFrom(openJob.previewUris)}
                  onRetry={() => void refreshHistoryJob(openJob.id)}
                />
              ) : historyOpen ? (
                <HistoryList
                  jobs={history}
                  locale={locale}
                  t={t}
                  onBack={() => setHistoryOpen(false)}
                  onOpen={(item) => openHistoryJob(item, setOpenJobId, (id) => void refreshHistoryJob(id))}
                />
              ) : (
                <>
              <View style={styles.meProfile}>
                <View style={styles.meAvatarWrap}>
                  <View style={styles.meAvatar}>
                    <View style={styles.meFace}>
                      <View style={styles.logoEye} />
                      <View style={styles.logoEye} />
                    </View>
                    <View style={styles.meSmile} />
                  </View>
                  {account.provider != null ? (
                    <View
                      style={[
                        styles.meProviderBadge,
                        account.provider === 'apple' ? styles.meAppleBadge : null,
                      ]}
                      accessibilityLabel={account.provider === 'apple' ? 'Apple' : 'Google'}
                    >
                      {account.provider === 'apple' ? (
                        <Text style={styles.meAppleMark}></Text>
                      ) : (
                        <GoogleMark />
                      )}
                    </View>
                  ) : null}
                </View>
                <View style={styles.meProfileCopy}>
                  <Text style={styles.meName}>{account.name}</Text>
                  <Text style={styles.meEmail}>{account.email}</Text>
                  <View style={styles.meBadge}>
                    <Text style={styles.meBadgeLabel}>{t.signedInBadge}</Text>
                  </View>
                </View>
              </View>
              <View style={[styles.meTable, styles.meFooter]}>
                <Pressable
                  style={styles.meRow}
                  onPress={() => refreshRemaining(true)}
                  disabled={remainingBusy}
                  accessibilityRole="button"
                  accessibilityLabel={t.remainingErase}
                >
                  <Text style={styles.meRowLabel}>{t.remainingErase}</Text>
                  <View style={styles.meRefreshWrap}>
                    {remainingBusy ? (
                      <ActivityIndicator color="#6E6E6E" size="small" />
                    ) : (
                      <RefreshMark />
                    )}
                  </View>
                  <View style={styles.meRowValue}>
                    <Text style={styles.meCount}>{account.remaining}</Text>
                    {t.remainingTimes.length > 0 ? (
                      <Text style={styles.meCountUnit}>{t.remainingTimes}</Text>
                    ) : null}
                    <Text style={styles.meChevron}>›</Text>
                  </View>
                </Pressable>
                <View style={styles.meDivider} />
                <Pressable
                  style={styles.meRow}
                  onPress={() => {
                    clearAccessToken();
                    setSignedIn(false);
                    setAccount(FAKE_ACCOUNT);
                    rememberHistory([]);
                    setOpenJobId(null);
                    setHistoryOpen(false);
                    goTab('home');
                  }}
                >
                  <Text style={styles.meRowLabel}>{t.logout}</Text>
                </Pressable>
              </View>
                <View style={styles.meTable}>
                  <View style={styles.meRow}>
                    <Text style={styles.meRowLabel}>{t.recentJobs}</Text>
                  </View>
                  {history.length === 0 ? (
                    <>
                      <View style={styles.meDivider} />
                      <Text style={styles.historyEmpty}>{t.noRecentJobs}</Text>
                      <Text style={styles.historyHint}>{t.historyHint}</Text>
                    </>
                  ) : (
                    <>
                      {history.slice(0, PREVIEW_JOBS).map((item) => (
                        <View key={item.id}>
                          <View style={styles.meDivider} />
                          <HistoryJobRow
                            item={item}
                            t={t}
                            locale={locale}
                            onPress={() => openHistoryJob(item, setOpenJobId, (id) => void refreshHistoryJob(id))}
                          />
                        </View>
                      ))}
                      {history.length > PREVIEW_JOBS ? (
                        <>
                          <View style={styles.meDivider} />
                          <Pressable
                            style={({ pressed }) => [styles.meRow, pressed ? styles.historyRowPressed : null]}
                            onPress={() => setHistoryOpen(true)}
                            accessibilityRole="button"
                            accessibilityLabel={t.moreJobs}
                          >
                            <Text style={styles.meRowLabel}>{t.moreJobs}</Text>
                            <View style={styles.meRowValue}>
                              <Text style={styles.meChevron}>›</Text>
                            </View>
                          </Pressable>
                        </>
                      ) : (
                        <Text style={styles.historyHint}>{t.historyHint}</Text>
                      )}
                    </>
                  )}
                </View>
                </>
              )}
            </View>
          ) : (
            <>
              {shownPages.length === 0 ? (
                <Text style={styles.empty}>{t.empty}</Text>
              ) : null}

              {shownPages.length > 0 && totalKb > 0 ? (
                <Text style={styles.pageSize}>{t.totalSize(totalKb)}</Text>
              ) : null}

              {shownPages.length > 0 ? (
                <View style={styles.pageGrid}>
                  {shownPages.map((uri, index) => {
                    const sheet = sheets[index];
                    if (sheet == null) {
                      return null;
                    }
                    return (
                    <GridCell key={sheet.id} style={styles.gridCell}>
                      <Pressable
                        style={styles.gridThumb}
                        onPress={() => {
                          setImageNotice(null);
                          setSelectedPage(index);
                        }}
                      >
                        <Image source={{ uri }} style={styles.gridImage} resizeMode="cover" />
                        <View style={styles.gridIndex}>
                          <Text style={styles.gridIndexLabel}>{index + 1}</Text>
                        </View>
                      </Pressable>
                      <Pressable
                        style={styles.gridRemove}
                        onPress={() => removeSheet(index)}
                        hitSlop={6}
                      >
                        <Text style={styles.gridRemoveLabel}>×</Text>
                      </Pressable>
                    </GridCell>
                    );
                  })}
                </View>
              ) : null}

              {submitting ? (
                <View style={styles.statusRow}>
                  <ActivityIndicator color="#111111" />
                  <Text style={styles.status}>{t.submitting}</Text>
                </View>
              ) : null}

            </>
          )}
        </Animated.View>
      </BodyWrap>

      <View style={styles.tabDock}>
        <View style={styles.tabBar}>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.tabIndicator,
              {
                transform: [{ translateX: tabIndicatorX }, { scaleX: tabIndicatorStretch }],
              },
            ]}
          />
          <Pressable
            style={styles.tabItem}
            onPress={() => goTab('home')}
            onLayout={(event) => {
              const { x, width } = event.nativeEvent.layout;
              placeTab('home', x, width);
            }}
          >
            <Animated.View style={{ transform: [{ scale: homeBump }] }}>
              <View style={styles.homeGrid}>
                <View style={[styles.homeDot, tab === 'home' ? styles.tabIconOn : styles.tabIconOff]} />
                <View style={[styles.homeDot, tab === 'home' ? styles.tabIconOn : styles.tabIconOff]} />
                <View style={[styles.homeDot, tab === 'home' ? styles.tabIconOn : styles.tabIconOff]} />
                <View style={[styles.homeDot, tab === 'home' ? styles.tabIconOn : styles.tabIconOff]} />
              </View>
            </Animated.View>
            <Text style={[styles.tabLabel, tab === 'home' ? styles.tabOn : null]}>{t.home}</Text>
          </Pressable>
          <View style={styles.tabCamSlot} />
          <Pressable
            style={styles.tabItem}
            onPress={() => requestAuth('me')}
            onLayout={(event) => {
              const { x, width } = event.nativeEvent.layout;
              placeTab('me', x, width);
            }}
          >
            <Animated.View style={{ transform: [{ scale: meBump }] }}>
              <View style={styles.personIcon}>
                <View style={[styles.personHead, tab === 'me' ? styles.tabIconOnBorder : styles.tabIconOffBorder]} />
                <View style={[styles.personBody, tab === 'me' ? styles.tabIconOnBorder : styles.tabIconOffBorder]} />
              </View>
            </Animated.View>
            <Text style={[styles.tabLabel, tab === 'me' ? styles.tabOn : null]}>{t.me}</Text>
          </Pressable>
        </View>
        <Pressable style={styles.tabCamWrap} disabled={submitting} onPress={() => void scan()}>
          <View style={styles.tabCam}>
            <View style={styles.tabCamGlyph}>
              <View style={styles.tabCamFlash} />
              <View style={styles.tabCamBody}>
                <View style={styles.tabCamLens} />
              </View>
            </View>
          </View>
        </Pressable>
      </View>

      <PopupLayer
        visible={optionHelp != null}
        onClose={() => setOptionHelp(null)}
        placement="center"
        scrimStyle={styles.helpScrim}
        cardStyle={styles.helpCard}
      >
        <Text style={styles.helpTitle}>{optionHelp?.title ?? helpHold.current?.title}</Text>
        <Text style={styles.helpCopy}>{optionHelp?.copy ?? helpHold.current?.copy}</Text>
        <Pressable style={styles.helpClose} onPress={() => setOptionHelp(null)}>
          <Text style={styles.confirmOkLabel}>{t.aboutClose}</Text>
        </Pressable>
      </PopupLayer>

      <PopupLayer
        visible={aboutOpen}
        onClose={() => setAboutOpen(false)}
        placement="bottom"
        scrimStyle={styles.aboutScrim}
        cardStyle={styles.aboutPanel}
      >
        <View style={styles.aboutHandle} />
        <Text style={styles.aboutTitle}>{t.aboutTitle}</Text>
        <ScrollView
          style={styles.aboutList}
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          {t.aboutFeatures(MAX_PAGES).map((item) => (
            <View key={item} style={styles.aboutRow}>
              <View style={styles.aboutDot} />
              <Text style={styles.aboutItem}>{item}</Text>
            </View>
          ))}
        </ScrollView>
        <Pressable style={styles.aboutClose} onPress={() => setAboutOpen(false)}>
          <Text style={styles.aboutCloseLabel}>{t.aboutClose}</Text>
        </Pressable>
      </PopupLayer>

      <AuthModal
        visible={authOpen}
        locale={locale}
        onChangeLocale={changeLocale}
        onClose={closeAuth}
        onSignedIn={finishAuth}
      />
    </View>
  );
}

function shouldPollJob(job: HistoryJob): boolean {
  if (isOpenStatus(job.status)) {
    return true;
  }
  return job.status === 'succeeded' && job.previewUris.length === 0;
}

function historyStatusLabel(t: Copy, status: HistoryJob['status']): string {
  switch (status) {
    case 'pending':
      return t.jobQueued;
    case 'running':
      return t.jobRunning;
    case 'succeeded':
      return t.jobDone;
    case 'failed':
      return t.jobFailedStatus;
    case 'expired':
      return t.jobExpired;
    default:
      return status;
  }
}

function openHistoryJob(
  item: HistoryJob,
  setOpenJobId: (id: string) => void,
  refreshHistoryJob: (id: string) => void,
) {
  setOpenJobId(item.id);
  if (shouldPollJob(item) || (item.status === 'succeeded' && item.previewUris.length === 0)) {
    refreshHistoryJob(item.id);
  }
}

function HistoryJobRow({
  item,
  t,
  locale,
  onPress,
}: {
  item: HistoryJob;
  t: Copy;
  locale: Locale;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [styles.historyRow, pressed ? styles.historyRowPressed : null]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t.recentJobs}
    >
      <View style={styles.historyCopy}>
        <Text style={styles.historyTitle}>{t.jobPages(item.pageCount)}</Text>
        <Text style={styles.historyMeta}>{formatJobTime(item.createdAt, locale)}</Text>
      </View>
      <View style={styles.historyStatus}>
        {isOpenStatus(item.status) ? <ActivityIndicator color="#111111" size="small" /> : null}
        <Text style={styles.historyStatusLabel}>{historyStatusLabel(t, item.status)}</Text>
        <Text style={styles.meChevron}>›</Text>
      </View>
    </Pressable>
  );
}

function formatJobTime(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  if (locale === 'en') {
    return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${hour}:${minute}`;
}

function HistoryList({
  jobs,
  locale,
  t,
  onBack,
  onOpen,
}: {
  jobs: HistoryJob[];
  locale: Locale;
  t: Copy;
  onBack: () => void;
  onOpen: (item: HistoryJob) => void;
}) {
  const enter = useRef(new Animated.Value(0)).current;
  const rowAnims = useRef(jobs.map(() => new Animated.Value(0))).current;
  const closing = useRef(false);

  useEffect(() => {
    closing.current = false;
    enter.setValue(0);
    rowAnims.forEach((anim) => anim.setValue(0));
    Animated.spring(enter, {
      toValue: 1,
      friction: 8,
      tension: 72,
      useNativeDriver: true,
    }).start();
    Animated.stagger(
      36,
      rowAnims.slice(0, 12).map((anim) =>
        Animated.spring(anim, {
          toValue: 1,
          friction: 8,
          tension: 80,
          useNativeDriver: true,
        }),
      ),
    ).start(({ finished }) => {
      if (finished) {
        rowAnims.forEach((anim) => anim.setValue(1));
      }
    });
  }, [enter, rowAnims]);

  function dismiss() {
    if (closing.current) {
      return;
    }
    closing.current = true;
    Animated.timing(enter, { toValue: 0, duration: 160, useNativeDriver: true }).start(({ finished }) => {
      if (finished) {
        onBack();
      } else {
        closing.current = false;
      }
    });
  }

  return (
    <Animated.View
      style={[
        styles.meTable,
        styles.meJobsCard,
        {
          opacity: enter,
          transform: [
            {
              translateY: enter.interpolate({
                inputRange: [0, 1],
                outputRange: [16, 0],
              }),
            },
          ],
        },
      ]}
    >
      <View style={styles.historyCardRow}>
        <Pressable
          onPress={dismiss}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t.back}
          style={({ pressed }) => [styles.historyBackHit, pressed ? styles.historyBackPressed : null]}
        >
          <Text style={styles.historyBackMark}>‹</Text>
        </Pressable>
        <Text style={styles.meRowLabel}>{t.recentJobs}</Text>
      </View>
      <ScrollView
        style={styles.meJobsScroll}
        contentContainerStyle={styles.meJobsContent}
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
      >
        {jobs.map((item, index) => {
          const row = rowAnims[index];
          return (
            <Animated.View
              key={item.id}
              style={
                row == null
                  ? null
                  : {
                      opacity: row,
                      transform: [
                        {
                          translateY: row.interpolate({
                            inputRange: [0, 1],
                            outputRange: [12, 0],
                          }),
                        },
                      ],
                    }
              }
            >
              <View style={styles.meDivider} />
              <HistoryJobRow item={item} t={t} locale={locale} onPress={() => onOpen(item)} />
            </Animated.View>
          );
        })}
        <Text style={styles.historyHint}>{t.historyHint}</Text>
      </ScrollView>
    </Animated.View>
  );
}

function HistoryDetail({
  job,
  locale,
  t,
  sharing,
  savingPage,
  onBack,
  onOpenPage,
  onSavePage,
  onPdf,
  onRetry,
}: {
  job: HistoryJob;
  locale: Locale;
  t: Copy;
  sharing: boolean;
  savingPage: number | null;
  onBack: () => void;
  onOpenPage: (index: number) => void;
  onSavePage: (index: number, uri: string) => void;
  onPdf: () => void;
  onRetry: () => void;
}) {
  const open = isOpenStatus(job.status);
  const enter = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(1)).current;
  const previews = useRef(new Animated.Value(job.previewUris.length > 0 ? 1 : 0)).current;
  const closing = useRef(false);

  useEffect(() => {
    closing.current = false;
    enter.setValue(0);
    Animated.spring(enter, {
      toValue: 1,
      friction: 8,
      tension: 72,
      useNativeDriver: true,
    }).start();
  }, [enter, job.id]);

  useEffect(() => {
    if (!open) {
      pulse.stopAnimation();
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.42, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [open, pulse]);

  useEffect(() => {
    if (job.previewUris.length === 0) {
      previews.setValue(0);
      return;
    }
    Animated.timing(previews, { toValue: 1, duration: 320, useNativeDriver: true }).start();
  }, [job.previewUris.length, previews]);

  function dismiss() {
    if (closing.current) {
      return;
    }
    closing.current = true;
    Animated.timing(enter, { toValue: 0, duration: 160, useNativeDriver: true }).start(({ finished }) => {
      if (finished) {
        onBack();
      } else {
        closing.current = false;
      }
    });
  }

  return (
    <Animated.View
      style={[
        styles.historyDetail,
        {
          opacity: enter,
          transform: [
            {
              translateY: enter.interpolate({
                inputRange: [0, 1],
                outputRange: [16, 0],
              }),
            },
          ],
        },
      ]}
    >
      <View style={styles.meTable}>
        <View style={styles.historyCardRow}>
          <Pressable
            onPress={dismiss}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t.back}
            style={({ pressed }) => [styles.historyBackHit, pressed ? styles.historyBackPressed : null]}
          >
            <Text style={styles.historyBackMark}>‹</Text>
          </Pressable>
          <View style={styles.historyCopy}>
            <Text style={styles.historyTitle}>{t.jobPages(job.pageCount)}</Text>
            <Text style={styles.historyMeta}>{formatJobTime(job.createdAt, locale)}</Text>
          </View>
          <View style={styles.historyStatus}>
            {open ? (
              <Animated.View style={[styles.historyPulseDot, { opacity: pulse }]} />
            ) : null}
            <Text style={styles.historyStatusLabel}>{historyStatusLabel(t, job.status)}</Text>
          </View>
        </View>
      </View>
      {job.error != null && job.error !== '' && job.error !== t.previewFailed ? (
        <Text style={styles.historyError}>{localizeApiMessage(t, job.error)}</Text>
      ) : null}
      {job.status === 'expired' ? <Text style={styles.historyError}>{t.jobNotFound}</Text> : null}
      {open ? (
        <Animated.View style={[styles.statusRow, { opacity: pulse }]}>
          <ActivityIndicator color="#111111" />
          <Text style={styles.status}>{job.status === 'pending' ? t.jobQueued : t.jobRunning}</Text>
        </Animated.View>
      ) : null}
      {job.status === 'succeeded' && job.previewUris.length === 0 && (job.error == null || job.error === '') ? (
        <View style={styles.statusRow}>
          <ActivityIndicator color="#111111" />
          <Text style={styles.status}>{t.loadingPreview}</Text>
        </View>
      ) : null}
      {job.previewUris.length > 0 ? (
        <Animated.View style={{ opacity: previews }}>
          <View style={styles.pageGrid}>
            {job.previewUris.map((uri, index) => (
              <View key={`${job.id}-${index}`} style={styles.gridCell}>
                <Pressable
                  style={({ pressed }) => [styles.gridThumb, pressed ? styles.historyRowPressed : null]}
                  onPress={() => onOpenPage(index)}
                >
                  <Image source={{ uri }} style={styles.gridImage} resizeMode="cover" />
                  <View style={styles.gridIndex}>
                    <Text style={styles.gridIndexLabel}>{index + 1}</Text>
                  </View>
                </Pressable>
                {job.savedPages.includes(index) ? null : (
                  <Pressable
                    style={({ pressed }) => [styles.gridDownload, pressed ? styles.historyBackPressed : null]}
                    disabled={sharing || savingPage != null}
                    onPress={() => onSavePage(index, uri)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={t.downloadImage}
                  >
                    {savingPage === index ? (
                      <ActivityIndicator color="#111111" size="small" />
                    ) : (
                      <Text style={styles.gridDownloadLabel}>↓</Text>
                    )}
                  </Pressable>
                )}
              </View>
            ))}
          </View>
          <Pressable
            style={({ pressed }) => [styles.resultPrimary, pressed ? styles.historyRowPressed : null]}
            disabled={sharing}
            onPress={onPdf}
          >
            <Text style={styles.resultPrimaryLabel}>{sharing ? t.preparingPdf : t.downloadPdf}</Text>
          </Pressable>
        </Animated.View>
      ) : job.status === 'succeeded' && job.error != null && job.error !== '' ? (
        <Pressable onPress={onRetry} style={styles.historyRetry}>
          <Text style={styles.historyRetryLabel}>{t.previewFailed}</Text>
        </Pressable>
      ) : null}
    </Animated.View>
  );
}

async function loadPreviews(job: Job): Promise<string[]> {
  const paths = job.previews ?? [];
  if (cacheDirectory == null) {
    throw new Error('無法儲存檔案');
  }
  const uris: string[] = [];
  for (const [index, path] of paths.entries()) {
    const destination = `${cacheDirectory}exam-${job.id}-${index}.jpg`;
    const downloaded = await downloadAsync(`${API_BASE_URL}${path}`, destination, {
      headers: authHeaders(),
    });
    const contentType =
      downloaded.mimeType ??
      downloaded.headers?.['Content-Type'] ??
      downloaded.headers?.['content-type'] ??
      '';
    if (contentType.includes('application/json')) {
      const raw = await readAsStringAsync(downloaded.uri);
      failFromEnvelope(JSON.parse(raw) as { code?: number; reason?: string });
    }
    uris.push(downloaded.uri);
  }
  return uris;
}

function isCancel(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /cancel/i.test(message);
}

const VIEWABILITY = { itemVisiblePercentThreshold: 60 };
const THUMB_WIDTH = 56;
const THUMB_GAP = 8;
const THUMB_STRIDE = THUMB_WIDTH + THUMB_GAP;

function ImageViewer({
  pages,
  startIndex,
  backLabel,
  pageLabel,
  downloadLabel,
  saving,
  notice,
  noticeOk,
  saved,
  onPageChange,
  onDownload,
  onBack,
}: {
  pages: string[];
  startIndex: number;
  backLabel: string;
  pageLabel: (n: number, total: number) => string;
  downloadLabel: string;
  saving: boolean;
  notice: string | null;
  noticeOk: boolean;
  saved: boolean[];
  onPageChange: () => void;
  onDownload: (index: number) => void;
  onBack: () => void;
}) {
  const { width } = useWindowDimensions();
  const [current, setCurrent] = useState(startIndex);
  const pagerRef = useRef(null as FlatList<string> | null);
  const thumbRef = useRef(null as FlatList<string> | null);
  const skipThumbSync = useRef(true);
  const pageChangeRef = useRef(onPageChange);
  pageChangeRef.current = onPageChange;
  const noticeMotion = usePopupProgress(notice != null);
  const pageRef = useRef(startIndex);
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
    const next = viewableItems[0]?.index;
    if (next != null) {
      if (next !== pageRef.current) {
        pageRef.current = next;
        pageChangeRef.current();
      }
      setCurrent(next);
    }
  }).current;

  useEffect(() => {
    if (skipThumbSync.current) {
      skipThumbSync.current = false;
      return;
    }
    if (current < 0 || current >= pages.length) {
      return;
    }
    try {
      thumbRef.current?.scrollToIndex({
        index: current,
        animated: true,
        viewPosition: 0.5,
      });
    } catch {
      // List may not be measured yet.
    }
  }, [current, pages.length]);

  function jumpTo(index: number) {
    if (index < 0 || index >= pages.length) {
      return;
    }
    setCurrent(index);
    try {
      pagerRef.current?.scrollToIndex({ index, animated: true });
    } catch {
      // Ignore a jump before layout is ready.
    }
  }

  return (
    <View style={styles.viewer}>
      <StatusBar style="light" />
      <View style={styles.viewerHeader}>
        <Pressable style={styles.backButton} onPress={onBack}>
          <Text style={styles.backLabel}>{backLabel}</Text>
        </Pressable>
        <Text style={styles.viewerTitle}>{pageLabel(current + 1, pages.length)}</Text>
        <View style={styles.backSpacer} />
      </View>
      <FlatList
        ref={pagerRef}
        style={styles.viewerPager}
        data={pages}
        horizontal
        pagingEnabled
        initialScrollIndex={startIndex}
        getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
        keyExtractor={(_, index) => String(index)}
        renderItem={({ item }) => (
          <View style={{ width, flex: 1 }} collapsable={false}>
            <ZoomableImage uri={item} />
          </View>
        )}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY}
        showsHorizontalScrollIndicator={false}
        bounces={pages.length > 1}
        initialNumToRender={pages.length}
        windowSize={Math.max(3, pages.length)}
        removeClippedSubviews={false}
        onScrollToIndexFailed={() => undefined}
      />
      {pages[current] != null && (saved[current] !== true || notice != null || noticeMotion.mounted) ? (
        <View style={styles.viewerDownloadWrap}>
          <FlashBanner message={notice} from={10} style={styles.viewerDownloadNoticeWrap}>
            {(text) => (
              <Text style={[styles.viewerDownloadNotice, noticeOk ? styles.viewerDownloadSaved : null]}>
                {text}
              </Text>
            )}
          </FlashBanner>
          {saved[current] === true ? null : (
            <Pressable
              style={styles.viewerDownload}
              disabled={saving}
              onPress={() => onDownload(current)}
              accessibilityRole="button"
              accessibilityLabel={downloadLabel}
            >
              <Text style={styles.viewerDownloadLabel}>{downloadLabel}</Text>
            </Pressable>
          )}
        </View>
      ) : null}
      <FlatList
        ref={thumbRef}
        data={pages}
        horizontal
        style={styles.thumbStrip}
        contentContainerStyle={styles.thumbStripContent}
        initialScrollIndex={startIndex}
        getItemLayout={(_, index) => ({ length: THUMB_STRIDE, offset: THUMB_STRIDE * index, index })}
        extraData={pages}
        keyExtractor={(_, index) => `thumb-${index}`}
        showsHorizontalScrollIndicator={false}
        initialNumToRender={pages.length}
        onScrollToIndexFailed={() => undefined}
        renderItem={({ item, index }) => {
          const on = index === current;
          return (
            <Pressable
              onPress={() => jumpTo(index)}
              style={[styles.thumb, on ? styles.thumbOn : null]}
            >
              <Image source={{ uri: item }} style={styles.thumbImage} resizeMode="cover" />
              <View style={styles.thumbIndex}>
                <Text style={styles.thumbIndexLabel}>{index + 1}</Text>
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

function pinchDistance(event: GestureResponderEvent): number {
  const touches = event.nativeEvent.touches;
  if (touches.length < 2) {
    return 0;
  }
  return Math.hypot(touches[0].pageX - touches[1].pageX, touches[0].pageY - touches[1].pageY);
}

function ZoomableImage({ uri }: { uri: string }) {
  const [box, setBox] = useState({ width: 0, height: 0 });

  return (
    <View
      style={styles.viewerStage}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setBox((current) =>
          current.width === width && current.height === height ? current : { width, height },
        );
      }}
    >
      {box.width === 0 ? null : <PinchImage uri={uri} width={box.width} height={box.height} />}
    </View>
  );
}

function PinchImage({ uri, width, height }: { uri: string; width: number; height: number }) {
  const scale = useRef(1);
  const tx = useRef(0);
  const ty = useRef(0);
  const start = useRef({ scale: 1, x: 0, y: 0, distance: 0 });
  const [transform, setTransform] = useState({ scale: 1, x: 0, y: 0 });

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: (event) => event.nativeEvent.touches.length >= 2,
      onMoveShouldSetPanResponder: (event) =>
        event.nativeEvent.touches.length >= 2 || scale.current > 1,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        start.current = {
          scale: scale.current,
          x: tx.current,
          y: ty.current,
          distance: pinchDistance(event),
        };
      },
      onPanResponderMove: (event, gesture) => {
        const distance = pinchDistance(event);
        let nextScale = scale.current;
        let nextX = tx.current;
        let nextY = ty.current;
        if (distance > 0) {
          if (start.current.distance === 0) {
            start.current.distance = distance;
            start.current.scale = scale.current;
          }
          nextScale = start.current.scale * (distance / start.current.distance);
          nextX = start.current.x;
          nextY = start.current.y;
        } else if (scale.current > 1) {
          nextScale = scale.current;
          nextX = start.current.x + gesture.dx;
          nextY = start.current.y + gesture.dy;
        }
        nextScale = Math.min(5, Math.max(1, nextScale));
        if (nextScale === 1) {
          nextX = 0;
          nextY = 0;
        }
        scale.current = nextScale;
        tx.current = nextX;
        ty.current = nextY;
        setTransform({ scale: nextScale, x: nextX, y: nextY });
      },
      onPanResponderRelease: () => {
        if (scale.current <= 1.02) {
          scale.current = 1;
          tx.current = 0;
          ty.current = 0;
          setTransform({ scale: 1, x: 0, y: 0 });
        }
      },
    }),
  ).current;

  return (
    <View style={styles.viewerZoom} {...responder.panHandlers}>
      <Image
        source={{ uri }}
        style={{
          width,
          height,
          transform: [
            { translateX: transform.x },
            { translateY: transform.y },
            { scale: transform.scale },
          ],
        }}
        resizeMode="contain"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#FFF7EC',
  },
  blobYellow: {
    position: 'absolute',
    top: -80,
    left: -60,
    width: 280,
    height: 280,
    borderRadius: 140,
    backgroundColor: '#FFD600',
    opacity: 0.55,
  },
  blobPink: {
    position: 'absolute',
    top: -40,
    right: -90,
    width: 300,
    height: 300,
    borderRadius: 150,
    backgroundColor: '#FF7A59',
    opacity: 0.28,
  },
  blobPeach: {
    position: 'absolute',
    top: 220,
    right: -70,
    width: 240,
    height: 240,
    borderRadius: 120,
    backgroundColor: '#FF5AAF',
    opacity: 0.12,
  },
  body: {
    flex: 1,
  },
  meScreen: {
    paddingBottom: 112,
  },
  bodyScroll: {
    paddingBottom: 140,
  },
  bodyFill: {
    flexGrow: 1,
  },
  headerBlock: {
    paddingTop: 64,
    paddingHorizontal: 20,
  },
  tilesSticky: {
    paddingTop: 30,
    paddingHorizontal: 20,
    paddingBottom: 8,
    backgroundColor: '#FFF7EC',
  },
  mainBlock: {
    paddingHorizontal: 20,
  },
  mainFill: {
    flex: 1,
  },
  paneFill: {
    flex: 1,
  },
  bannerWrap: {
    paddingHorizontal: 20,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  logo: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: '#111111',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoFace: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#FFD600',
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    alignItems: 'center',
    paddingTop: 4,
  },
  logoEye: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#111111',
  },
  logoSmile: {
    width: 10,
    height: 5,
    borderBottomLeftRadius: 8,
    borderBottomRightRadius: 8,
    borderWidth: 2,
    borderTopWidth: 0,
    borderColor: '#111111',
    marginTop: -8,
  },
  title: {
    fontSize: 34,
    fontWeight: '800',
    color: '#111111',
  },
  subtitleRow: {
    marginTop: 8,
    marginBottom: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  subtitle: {
    flex: 1,
    fontSize: 16,
    color: '#5A5A5A',
    paddingRight: 8,
  },
  langRow: {
    flexDirection: 'row',
    gap: 8,
  },
  langChip: {
    minWidth: 44,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  langChipOn: {
    backgroundColor: '#FFD600',
  },
  langChipLabel: {
    fontSize: 15,
    fontWeight: '700',
    color: '#6E6E6E',
  },
  langChipLabelOn: {
    color: '#111111',
  },
  banner: {
    backgroundColor: '#111111',
    borderRadius: 28,
    minHeight: 168,
    paddingHorizontal: 22,
    paddingVertical: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  bannerCopy: {
    flex: 1,
    paddingRight: 12,
  },
  bannerTitle: {
    color: '#FFFFFF',
    fontSize: 32,
    fontWeight: '800',
  },
  bannerHint: {
    marginTop: 8,
    color: '#FFD600',
    fontSize: 15,
    fontWeight: '700',
  },
  bannerChip: {
    marginTop: 16,
    alignSelf: 'flex-start',
    backgroundColor: '#FFD600',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  bannerChipLabel: {
    color: '#111111',
    fontWeight: '800',
    fontSize: 14,
  },
  bannerPage: {
    width: 88,
    height: 108,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    padding: 12,
    justifyContent: 'flex-start',
    gap: 8,
  },
  bannerLineWide: {
    height: 8,
    borderRadius: 4,
    backgroundColor: '#EEEEEE',
  },
  bannerLine: {
    height: 8,
    width: '70%',
    borderRadius: 4,
    backgroundColor: '#EEEEEE',
  },
  bannerLineShort: {
    height: 8,
    width: '50%',
    borderRadius: 4,
    backgroundColor: '#EEEEEE',
  },
  bannerRule: {
    height: 2,
    backgroundColor: '#DDDDDD',
    marginTop: 6,
  },
  tiles: {
    flexDirection: 'row',
    gap: 12,
  },
  tileSlot: {
    flex: 1,
  },
  tilePressed: {
    opacity: 0.92,
  },
  tile: {
    flex: 1,
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 18,
    minHeight: 150,
    justifyContent: 'space-between',
  },
  tileDisabled: {
    opacity: 0.55,
  },
  tileTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: '#111111',
  },
  tileCopy: {
    marginTop: 8,
    fontSize: 14,
    color: '#6E6E6E',
  },
  tileHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  tileHeadCopy: {
    flex: 1,
  },
  tileHeadAction: {
    marginTop: 0,
  },
  cropRow: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  flagLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  flagSwitch: {
    flexShrink: 0,
  },
  helpDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: '#111111',
    alignItems: 'center',
    justifyContent: 'center',
  },
  helpMark: {
    color: '#111111',
    fontSize: 11,
    fontWeight: '800',
    marginTop: -0.5,
  },
  cropLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#111111',
  },
  switchTrack: {
    width: 44,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#E4E4E4',
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  switchOn: {
    backgroundColor: '#FFD600',
  },
  switchThumb: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#FFFFFF',
    alignSelf: 'flex-start',
  },
  switchThumbOn: {
    alignSelf: 'flex-end',
  },
  iconBtn: {
    marginTop: 22,
    width: 44,
    height: 44,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillPink: {
    backgroundColor: '#FF4FA3',
  },
  pillPurple: {
    backgroundColor: '#7C4DFF',
  },
  plusH: {
    position: 'absolute',
    width: 16,
    height: 3,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  plusV: {
    position: 'absolute',
    width: 3,
    height: 16,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  play: {
    width: 0,
    height: 0,
    marginLeft: 3,
    borderTopWidth: 8,
    borderBottomWidth: 8,
    borderLeftWidth: 13,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderLeftColor: '#FFFFFF',
  },
  empty: {
    marginTop: 22,
    fontSize: 15,
    color: '#6E6E6E',
  },
  pageSize: {
    marginTop: 18,
    fontSize: 14,
    color: '#6E6E6E',
  },
  pageGrid: {
    marginTop: 16,
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  gridCell: {
    width: '33.333%',
    aspectRatio: 1,
    padding: 4,
  },
  gridThumb: {
    flex: 1,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#FFFFFF',
  },
  gridImage: {
    width: '100%',
    height: '100%',
  },
  gridIndex: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    backgroundColor: 'rgba(17, 17, 17, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridIndexLabel: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  gridRemove: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#111111',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridRemoveLabel: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    marginTop: -1,
  },
  gridDownload: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#FFD600',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridDownloadLabel: {
    color: '#111111',
    fontSize: 16,
    fontWeight: '800',
    marginTop: -1,
  },
  errorBanner: {
    position: 'absolute',
    top: 58,
    left: 20,
    right: 20,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    paddingLeft: 16,
    paddingRight: 12,
    paddingVertical: 12,
    zIndex: 8,
    elevation: 8,
    shadowColor: '#111111',
    shadowOpacity: 0.1,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  errorBannerCopy: {
    flex: 1,
  },
  errorBannerClose: {
    color: '#111111',
    fontSize: 22,
    fontWeight: '700',
    lineHeight: 24,
  },
  errorBannerText: {
    color: '#111111',
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 21,
  },
  errorBannerJob: {
    marginTop: 6,
    color: '#5A5A5A',
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  savedBanner: {
    position: 'absolute',
    top: 58,
    left: 20,
    right: 20,
    backgroundColor: '#FFD600',
    borderRadius: 18,
    paddingLeft: 16,
    paddingRight: 12,
    paddingVertical: 12,
    zIndex: 8,
    elevation: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  savedBannerText: {
    flex: 1,
    color: '#111111',
    fontSize: 15,
    fontWeight: '800',
  },
  savedBannerClose: {
    color: '#111111',
    fontSize: 22,
    fontWeight: '700',
    lineHeight: 24,
  },
  statusRow: {
    marginTop: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  status: {
    color: '#111111',
    fontSize: 16,
    fontWeight: '700',
  },
  resultPrimary: {
    marginTop: 16,
    backgroundColor: '#FFD600',
    borderRadius: 22,
    paddingVertical: 14,
    alignItems: 'center',
  },
  resultPrimaryLabel: {
    color: '#111111',
    fontWeight: '800',
    fontSize: 18,
  },
  mePage: {
    gap: 14,
  },
  mePageFill: {
    flex: 1,
  },
  meJobsCard: {
    flex: 1,
    minHeight: 0,
    overflow: 'hidden',
  },
  meJobsScroll: {
    flex: 1,
  },
  meJobsContent: {
    paddingBottom: 12,
  },
  meProfile: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    flexShrink: 0,
  },
  meAvatarWrap: {
    width: 56,
    height: 56,
  },
  meAvatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#111111',
    alignItems: 'center',
    justifyContent: 'center',
  },
  meProviderBadge: {
    position: 'absolute',
    right: -3,
    bottom: -3,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#111111',
    shadowOpacity: 0.12,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  meAppleBadge: {
    backgroundColor: '#111111',
    borderColor: '#FFFFFF',
  },
  meAppleMark: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    marginTop: -1,
  },
  googleGWrap: {
    width: 14,
    height: 14,
  },
  googleGRing: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 3,
    borderTopColor: '#EA4335',
    borderRightColor: '#4285F4',
    borderBottomColor: '#34A853',
    borderLeftColor: '#FBBC05',
  },
  googleGGap: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 8,
    height: 7,
    backgroundColor: '#FFFFFF',
  },
  googleGBar: {
    position: 'absolute',
    top: 5.5,
    right: 0,
    width: 8,
    height: 3,
    backgroundColor: '#4285F4',
    borderTopRightRadius: 1,
    borderBottomRightRadius: 1,
  },
  meFace: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#FFD600',
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    alignItems: 'center',
    paddingTop: 6,
  },
  meSmile: {
    width: 12,
    height: 6,
    borderBottomLeftRadius: 8,
    borderBottomRightRadius: 8,
    borderWidth: 2,
    borderTopWidth: 0,
    borderColor: '#111111',
    marginTop: -8,
  },
  meProfileCopy: {
    flex: 1,
  },
  meName: {
    fontSize: 20,
    fontWeight: '800',
    color: '#111111',
  },
  meEmail: {
    marginTop: 4,
    fontSize: 14,
    color: '#6E6E6E',
  },
  meBadge: {
    marginTop: 8,
    alignSelf: 'flex-start',
    backgroundColor: '#FFD600',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  meBadgeLabel: {
    color: '#111111',
    fontSize: 12,
    fontWeight: '800',
  },
  meTable: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    paddingHorizontal: 18,
  },
  meRow: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
  },
  meRowLabel: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111111',
  },
  meRefreshWrap: {
    marginLeft: 8,
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  meRefresh: {
    width: 14,
    height: 14,
  },
  meRefreshArc: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#6E6E6E',
    borderTopColor: 'transparent',
    transform: [{ rotate: '20deg' }],
  },
  meRefreshArrow: {
    position: 'absolute',
    top: 0,
    right: 1,
    width: 0,
    height: 0,
    borderLeftWidth: 3.5,
    borderRightWidth: 3.5,
    borderBottomWidth: 5,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: '#6E6E6E',
  },
  meRowValue: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  meCount: {
    fontSize: 28,
    fontWeight: '800',
    color: '#111111',
  },
  meCountUnit: {
    fontSize: 15,
    fontWeight: '700',
    color: '#111111',
  },
  meChevron: {
    marginLeft: 4,
    fontSize: 22,
    color: '#C8C8C8',
    fontWeight: '500',
  },
  meDivider: {
    height: 1,
    backgroundColor: '#EFEFEF',
  },
  historyHint: {
    marginTop: 8,
    paddingTop: 10,
    paddingBottom: 18,
    fontSize: 14,
    lineHeight: 20,
    color: '#8A8A8A',
    flexShrink: 0,
  },
  meFooter: {
    flexShrink: 0,
  },
  historyRow: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
  },
  historyRowPressed: {
    opacity: 0.55,
  },
  historyCardRow: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  historyBackHit: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F4F4F4',
  },
  historyBackPressed: {
    transform: [{ scale: 0.9 }],
  },
  historyBackMark: {
    fontSize: 28,
    fontWeight: '500',
    color: '#111111',
    marginTop: -2,
  },
  historyPulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#FFD600',
  },
  historyCopy: {
    flex: 1,
    paddingRight: 12,
  },
  historyTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#111111',
  },
  historyMeta: {
    marginTop: 4,
    fontSize: 13,
    color: '#8A8A8A',
  },
  historyStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  historyStatusLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: '#6E6E6E',
  },
  historyEmpty: {
    paddingVertical: 16,
    fontSize: 14,
    color: '#8A8A8A',
  },
  historyDetail: {
    gap: 14,
  },
  historyError: {
    fontSize: 14,
    lineHeight: 20,
    color: '#C62828',
  },
  historyRetry: {
    alignSelf: 'flex-start',
  },
  historyRetryLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: '#111111',
    textDecorationLine: 'underline',
  },
  confirmDismiss: {
    flex: 1,
  },
  popupRoot: {
    flex: 1,
  },
  popupDim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(17, 17, 17, 0.22)',
  },
  helpScrim: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  helpCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 28,
    paddingHorizontal: 22,
    paddingTop: 24,
    paddingBottom: 20,
    overflow: 'hidden',
  },
  helpTitle: {
    color: '#111111',
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'center',
  },
  helpCopy: {
    marginTop: 10,
    color: '#5A5A5A',
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 22,
  },
  helpClose: {
    marginTop: 20,
    backgroundColor: '#FFD600',
    borderRadius: 18,
    paddingVertical: 14,
    alignItems: 'center',
  },
  confirmOkLabel: {
    color: '#111111',
    fontSize: 16,
    fontWeight: '800',
  },
  aboutScrim: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  aboutDismiss: {
    flex: 1,
  },
  aboutPanel: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 22,
    paddingTop: 10,
    paddingBottom: 28,
    maxHeight: '78%',
    shadowColor: '#111111',
    shadowOpacity: 0.1,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: -6 },
    elevation: 16,
  },
  aboutHandle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#E8E0D4',
    marginBottom: 16,
  },
  aboutTitle: {
    fontSize: 24,
    fontWeight: '800',
    color: '#111111',
    marginBottom: 16,
  },
  aboutList: {
    flexGrow: 0,
  },
  aboutRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: 14,
  },
  aboutDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#FFD600',
    marginTop: 7,
  },
  aboutItem: {
    flex: 1,
    fontSize: 16,
    lineHeight: 24,
    color: '#333333',
  },
  aboutClose: {
    marginTop: 8,
    backgroundColor: '#FFD600',
    borderRadius: 18,
    paddingVertical: 14,
    alignItems: 'center',
  },
  aboutCloseLabel: {
    color: '#111111',
    fontSize: 16,
    fontWeight: '800',
  },
  tabDock: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 92,
    overflow: 'visible',
  },
  tabBar: {
    height: 92,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: 36,
    paddingBottom: 18,
  },
  tabIndicator: {
    position: 'absolute',
    left: 0,
    bottom: 12,
    width: 22,
    height: 3,
    borderRadius: 2,
    backgroundColor: '#FFD600',
  },
  tabItem: {
    width: 72,
    alignItems: 'center',
    gap: 6,
    paddingBottom: 4,
  },
  tabLabel: {
    fontSize: 13,
    color: '#8A8A8A',
    fontWeight: '600',
  },
  tabOn: {
    color: '#111111',
    fontWeight: '800',
  },
  homeGrid: {
    width: 22,
    height: 22,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
  },
  homeDot: {
    width: 9,
    height: 9,
    borderRadius: 3,
  },
  tabIconOn: {
    backgroundColor: '#111111',
  },
  tabIconOff: {
    backgroundColor: '#8A8A8A',
  },
  personIcon: {
    width: 22,
    height: 22,
    alignItems: 'center',
  },
  personHead: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 2,
  },
  personBody: {
    marginTop: 2,
    width: 18,
    height: 10,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    borderWidth: 2,
    borderBottomWidth: 0,
  },
  tabIconOnBorder: {
    borderColor: '#111111',
  },
  tabIconOffBorder: {
    borderColor: '#8A8A8A',
  },
  tabCamSlot: {
    width: 72,
  },
  tabCamWrap: {
    position: 'absolute',
    top: -16,
    alignSelf: 'center',
    zIndex: 2,
  },
  tabCam: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#FFD600',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabCamGlyph: {
    alignItems: 'center',
  },
  tabCamFlash: {
    width: 16,
    borderBottomWidth: 7,
    borderBottomColor: '#111111',
    borderLeftWidth: 5,
    borderRightWidth: 5,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    marginBottom: -1,
  },
  tabCamBody: {
    width: 30,
    height: 20,
    borderRadius: 6,
    backgroundColor: '#111111',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabCamLens: {
    width: 11,
    height: 11,
    borderRadius: 6,
    borderWidth: 2.5,
    borderColor: '#FFD600',
  },
  viewer: {
    flex: 1,
    backgroundColor: '#111111',
    paddingTop: 56,
  },
  viewerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  backButton: {
    minWidth: 64,
    paddingVertical: 8,
  },
  backLabel: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  backSpacer: {
    minWidth: 64,
  },
  viewerTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  viewerPager: {
    flex: 1,
  },
  viewerDownloadWrap: {
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 8,
    gap: 8,
  },
  viewerDownloadNoticeWrap: {
    alignSelf: 'stretch',
  },
  viewerDownloadNotice: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  viewerDownloadSaved: {
    color: '#FFD600',
    fontWeight: '800',
  },
  viewerDownload: {
    backgroundColor: '#FFD600',
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  viewerDownloadLabel: {
    color: '#111111',
    fontSize: 14,
    fontWeight: '800',
  },
  viewerStage: {
    flex: 1,
    backgroundColor: '#111111',
    overflow: 'hidden',
  },
  viewerZoom: {
    flex: 1,
  },
  thumbStrip: {
    maxHeight: 102,
    backgroundColor: '#111111',
  },
  thumbStripContent: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 28,
    alignItems: 'center',
  },
  thumb: {
    width: THUMB_WIDTH,
    height: 74,
    borderRadius: 10,
    overflow: 'hidden',
    marginRight: THUMB_GAP,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: '#2A2A2A',
  },
  thumbOn: {
    borderColor: '#FFD600',
  },
  thumbImage: {
    width: '100%',
    height: '100%',
  },
  thumbIndex: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    backgroundColor: 'rgba(17, 17, 17, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbIndexLabel: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
});
