import { Ionicons } from "@expo/vector-icons";
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Animated, AppState, KeyboardAvoidingView, Modal,
  PanResponder, Platform, RefreshControl, ScrollView, Share, StatusBar, StyleSheet,
  Switch, Text, TextInput, TouchableOpacity, Vibration, View
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import * as DocumentPicker from 'expo-document-picker';
import Constants from 'expo-constants';
import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import * as Updates from 'expo-updates';
import { File, Paths } from 'expo-file-system';
import { AudioPlayer, createAudioPlayer, setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import { s } from './src/styles';
import {
  getAuthCredentials, getAuthHeaders, isSafeHttpsUrl, loadProfilesEncrypted,
  safeOpenUrl, saveProfilesEncrypted, wipeAllLocalData
} from './src/security';
import { exportBackupToCloud, importBackupFromFile } from './src/backup';
import { buildAutoFillPairs, buildPrefilledUrl, buildWebViewFillScript, CustomRule } from './src/autofill';
import {
  AppSettings, BgSoundKey, buildAutoPayloadForForm, cleanNtfyTopic, DAY_NAMES, DAY_ORDER,
  DEFAULT_SETTINGS, FilterType, FormItem, formatNotifText, formatTrDateTime, generateToneFile, getLocalToday,
  getNotifChannelId, HOURS, isFormInScheduleNow, LogItem, MINUTES, ProfileItem, RepeatOption,
  scheduleSummary, SoundSourceType
} from './src/helpers';
import { FillHelperModal, LogsModal, ProfilesModal, SysTonesModal, WebFillModal } from './src/ExtraModals';
import { getSystemTones, openChannelSoundSettings } from './modules/ringtone-picker';

const API_URL = 'https://form-takip.yunusyasar375.workers.dev';
const BG_TASK = 'FORM_TAKIP_BG_CHECK';
const isExpoGo = String(Constants.executionEnvironment) === "storeClient";

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true }),
});

TaskManager.defineTask(BG_TASK, async () => {
  try {
    const hdrs = await getAuthHeaders();
    const res = await fetch(API_URL + '/api/forms', { headers: hdrs });
    if (!res.ok) return BackgroundTask.BackgroundTaskResult.Failed;
    const data = await res.json();
    const list: FormItem[] = data.forms || [];
    const sRaw = await AsyncStorage.getItem('@settings_v6');
    const cfg: AppSettings = sRaw ? { ...DEFAULT_SETTINGS, ...JSON.parse(sRaw) } : DEFAULT_SETTINGS;
    if (!cfg.pushSoundEnabled && !cfg.vibEnabled) return BackgroundTask.BackgroundTaskResult.Success;
    const today = getLocalToday(), ch = getNotifChannelId(cfg);
    for (const f of list) {
      if (f.is_paused === 1 || (cfg.snoozeEnabled && f.snoozed_date === today) || f.last_status !== 'OPEN') continue;
      if (f.notify_on_open !== 1 || !isFormInScheduleNow(f)) continue;
      await Notifications.scheduleNotificationAsync({
        identifier: 'BG_' + f.id + '_' + Date.now(),
        content: {
          title: formatNotifText(f.custom_title, cfg.defaultNotifTitle, '🚨 FORM AÇILDI: ' + f.name, f.name, f.last_message),
          body: formatNotifText(f.custom_body, cfg.defaultNotifBody, f.last_message, f.name, f.last_message),
          sound: cfg.pushSoundEnabled ? (isExpoGo ? true : `${cfg.bgSoundKey}.wav`) : false, priority: Notifications.AndroidNotificationPriority.MAX,
        },
        trigger: Platform.OS === 'android' ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: ch } : null,
      });
    }
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch { return BackgroundTask.BackgroundTaskResult.Failed; }
});

export default function App() {
  const pushTokenRef = useRef<string | null>(null);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const dismissedRef = useRef<Record<string, boolean>>({});
  const lastAlertAtRef = useRef<Record<string, number>>({});
  const vibTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const testTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activePlayerRef = useRef<AudioPlayer | null>(null);
  const settingsScrollRef = useRef<any>(null);
  const formScrollRef = useRef<any>(null);

  const settingsDragY = useRef(new Animated.Value(0)).current;
  const formDragY = useRef(new Animated.Value(0)).current;
  const closeSettingsRef = useRef<() => void>(() => {});
  const closeFormRef = useRef<() => void>(() => {});
  const makePan = (anim: Animated.Value, closeFn: React.MutableRefObject<() => void>) =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) => g.dy > 4 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_, g) => { if (g.dy > 0) anim.setValue(g.dy); },
      onPanResponderRelease: (_, g) => {
        if (g.dy > 65 || g.vy > 0.5) Animated.timing(anim, { toValue: 650, duration: 170, useNativeDriver: true }).start(() => { anim.setValue(0); closeFn.current(); });
        else Animated.spring(anim, { toValue: 0, useNativeDriver: true }).start();
      },
    });
  const settingsPan = useRef(makePan(settingsDragY, closeSettingsRef)).current;
  const formPan = useRef(makePan(formDragY, closeFormRef)).current;

  const [forms, setForms] = useState<FormItem[]>([]);
  const [filter, setFilter] = useState<FilterType>('ALL');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [checkToast, setCheckToast] = useState<{ text: string; color: string } | null>(null);
  const [updateReady, setUpdateReady] = useState(false);
  const [updateStatus, setUpdateStatus] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [soundPanelOpen, setSoundPanelOpen] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [testingAlarm, setTestingAlarm] = useState(false);
  const [bgTestStatus, setBgTestStatus] = useState('');
  const [ntfyStatus, setNtfyStatus] = useState('');
  const [backupStatus, setBackupStatus] = useState('');
  const [alarmForm, setAlarmForm] = useState<FormItem | null>(null);
  const [healthInfo, setHealthInfo] = useState<{ msg: string; bg: string } | null>(null);

  const [sysModalOpen, setSysModalOpen] = useState(false);
  const [sysToneType, setSysToneType] = useState(4);
  const [sysTones, setSysTones] = useState<{ title: string; uri: string }[]>([]);
  const [sysLoading, setSysLoading] = useState(false);

  const [profiles, setProfiles] = useState<ProfileItem[]>([]);
  const [profilesOpen, setProfilesOpen] = useState(false);
  const [fillForm, setFillForm] = useState<FormItem | null>(null);
  const [webQueue, setWebQueue] = useState<{ form: FormItem; prof: ProfileItem; url: string; script: string; idx: number; total: number }[]>([]); const webFill = webQueue[0] || null; const autoDoneRef = useRef<Record<string, boolean>>({}); const profilesRef = useRef<ProfileItem[]>([]); const [channelWarn, setChannelWarn] = useState(""); useEffect(() => { profilesRef.current = profiles; }, [profiles]);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  const pSiren = useAudioPlayer(require('./assets/alarm_siren.wav'));
  const pClock = useAudioPlayer(require('./assets/alarm_clock.wav'));
  const pBell = useAudioPlayer(require('./assets/alarm_bell.wav'));

  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [fName, setFName] = useState(''); const [fUrl, setFUrl] = useState('');
  const [fStart, setFStart] = useState('08:00'); const [fEnd, setFEnd] = useState('22:00');
  const [fStartDate, setFStartDate] = useState(''); const [fEndDate, setFEndDate] = useState('');
  const [activePicker, setActivePicker] = useState<'start' | 'end' | null>(null);
  const [fInterval, setFInterval] = useState('5');
  const [fRepeatOpt, setFRepeatOpt] = useState<RepeatOption>('daily');
  const [fWeekInt, setFWeekInt] = useState('2');
  const [fDays, setFDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [fNotifyOpen, setFNotifyOpen] = useState(true); const [fAlarmOpen, setFAlarmOpen] = useState(true);
  const [fNotifyErr, setFNotifyErr] = useState(false); const [fNotifyClosed, setFNotifyClosed] = useState(true);
  const [fNotifyOnce, setFNotifyOnce] = useState(false); const [fHelperEnabled, setFHelperEnabled] = useState(true);
  const [fHelperProfiles, setFHelperProfiles] = useState<string[]>([]); const [fAutoSubmit, setFAutoSubmit] = useState(false);
  const [fCustomTitle, setFCustomTitle] = useState(''); const [fCustomBody, setFCustomBody] = useState('');

  useEffect(() => {
    initApp();
    const timer = setInterval(() => { refreshForms(); }, 20000);
    const appSub = AppState.addEventListener('change', (st) => { if (st === 'active') refreshForms(); });
    return () => { clearInterval(timer); if (toastTimerRef.current) clearTimeout(toastTimerRef.current); if (countdownRef.current) clearInterval(countdownRef.current); appSub.remove(); stopAllEffects(); };
  }, []);

  function showToast(text: string, color: string) {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setCheckToast({ text, color });
    toastTimerRef.current = setTimeout(() => setCheckToast(null), 4500);
  }
  async function applyAudioMode(rs: boolean) { try { await setAudioModeAsync({ playsInSilentMode: !rs, shouldPlayInBackground: true, interruptionMode: 'doNotMix' }); } catch {} }

  async function initApp() {
    await getAuthCredentials();
    const sRaw = (await AsyncStorage.getItem('@settings_v6')) || (await AsyncStorage.getItem('@settings_v5'));
    const loaded = sRaw ? { ...DEFAULT_SETTINGS, ...JSON.parse(sRaw) } : DEFAULT_SETTINGS;
    settingsRef.current = loaded; setSettings(loaded);
    const lp = await loadProfilesEncrypted(); profilesRef.current = lp; setProfiles(lp); const adRaw = await AsyncStorage.getItem("@auto_done_v1"); if (adRaw) { try { autoDoneRef.current = JSON.parse(adRaw); } catch {} }
    await applyAudioMode(loaded.respectSilentMode);
    await setupLocalNotifications();
    try { if (!(await TaskManager.isTaskRegisteredAsync(BG_TASK))) await BackgroundTask.registerTaskAsync(BG_TASK, { minimumInterval: 15 }); } catch {}
    await syncPushToken();
    await refreshForms();
    setLoading(false);
    checkForUpdate(true);
  }

  async function syncPushToken() {
    try {
      if (String(Constants.executionEnvironment) !== 'storeClient' && Device.isDevice) {
        const pid = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
        if (pid) {
          const tk = await Notifications.getExpoPushTokenAsync({ projectId: pid });
          if (tk?.data) {
            pushTokenRef.current = tk.data;
            const hdrs = await getAuthHeaders();
            await fetch(API_URL + '/api/push-token', { method: 'POST', headers: hdrs, body: JSON.stringify({ pushToken: tk.data }) }).catch(() => {});
          }
        }
      }
    } catch {}
  }

  async function setupLocalNotifications() {
    try {
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('ch4-silent', { name: 'Sessiz Bildirim', importance: Notifications.AndroidImportance.DEFAULT, sound: null, enableVibrate: false });
        await Notifications.setNotificationChannelAsync('ch4-vib', { name: 'Sadece Titreşim', importance: Notifications.AndroidImportance.MAX, sound: null, vibrationPattern: [0, 500, 250, 500], bypassDnd: true });
        for (const k of ['alarm_siren', 'alarm_clock', 'alarm_bell'] as BgSoundKey[]) {
          for (const rs of [true, false]) for (const vib of [true, false]) {
            await Notifications.setNotificationChannelAsync((rs ? 'ch4-n-' : 'ch4-a-') + k + (vib ? '-v' : '-nv'), {
              name: (rs ? 'Bildirim: ' : 'Alarm: ') + k.replace('alarm_', ''), importance: Notifications.AndroidImportance.MAX,
              sound: isExpoGo ? "default" : `${k}.wav`, enableVibrate: vib, vibrationPattern: vib ? [0, 500, 250, 500] : undefined, bypassDnd: !rs,
              audioAttributes: { usage: rs ? Notifications.AndroidAudioUsage.NOTIFICATION : Notifications.AndroidAudioUsage.ALARM, contentType: Notifications.AndroidAudioContentType.SONIFICATION },
            });
          }
        }
      }
      if (Device.isDevice && (await Notifications.getPermissionsAsync()).status !== 'granted') await Notifications.requestPermissionsAsync(); await checkChannelHealth(settingsRef.current);
    } catch {}
  }

  async function checkForUpdate(silent: boolean) {
    if (!Updates.isEnabled || String(Constants.executionEnvironment) === 'storeClient') { if (!silent) setUpdateStatus('ℹ️ Kurulmuş .apk içindir.'); return; }
    if (!silent) { setCheckingUpdate(true); setUpdateStatus('⏳ Kontrol ediliyor...'); }
    try {
      const res = await Updates.checkForUpdateAsync();
      if (res.isAvailable) {
        if (!silent) setUpdateStatus('⏳ İndiriliyor...');
        await Updates.fetchUpdateAsync(); setUpdateReady(true);
        if (!silent) { setUpdateStatus('✅ İndirildi! Yenileniyor...'); setTimeout(() => { Updates.reloadAsync().catch(() => {}); }, 800); }
      } else if (!silent) setUpdateStatus('✅ Uygulaman güncel.');
    } catch (e: any) { if (!silent) setUpdateStatus('❌ Hata: ' + (e?.message || '')); }
    finally { if (!silent) setCheckingUpdate(false); }
  }

  async function checkHealth() {
    const t0 = Date.now(); setHealthInfo({ msg: '⏳ Kontrol ediliyor...', bg: '...' });
    try {
      await syncPushToken();
      const res = await fetch(API_URL + '/api/health'), ms = Date.now() - t0, d = await res.json().catch(() => ({}));
      const bgReg = await TaskManager.isTaskRegisteredAsync(BG_TASK).catch(() => false);
      setHealthInfo({ msg: res.ok ? `🟢 Sunucu Çevrimiçi (${ms} ms) • ${d.service || 'API'}` : `🔴 Hata (${res.status})`, bg: `Push: ${pushTokenRef.current ? '🟢 Bağlı' : '⚪ Token Yok'} • Arka Plan: ${bgReg ? '🟢 Aktif' : '⚪'} • 🔒` });
    } catch { setHealthInfo({ msg: '🔴 Sunucuya ulaşılamadı!', bg: 'Bağlantı yok' }); }
  }

  function startBgCountdown(label: string) {
    if (countdownRef.current) clearInterval(countdownRef.current);
    let sec = 5; setBgTestStatus(`⏱️ ${sec} sn sonra (${label}) — HEMEN ekranı kilitle / çık!`);
    countdownRef.current = setInterval(() => {
      sec--;
      if (sec <= 0) { if (countdownRef.current) clearInterval(countdownRef.current); countdownRef.current = null; setBgTestStatus(`✅ ${label} gönderildi!`); }
      else setBgTestStatus(`⏱️ ${sec} sn kaldı — ekranı kilitle / ana ekrana çık!`);
    }, 1000);
  }

  async function checkChannelHealth(cfg: AppSettings) { if (Platform.OS !== "android") return; try { const info = await Notifications.getNotificationChannelAsync(getNotifChannelId(cfg)); if (info && (info.importance < 4 || (cfg.pushSoundEnabled && !info.sound))) setChannelWarn("⚠️ Android bildirim kanalı sessizde/kısıtlı! Aşağıdaki zil sesi ayarından aç."); else setChannelWarn(""); } catch {} } async function testAndroidNotifNow() { try { if (Device.isDevice) { const p = await Notifications.getPermissionsAsync(); if (p.status !== "granted" && (await Notifications.requestPermissionsAsync()).status !== "granted") { setBgTestStatus("❌ Android bildirim izni kapalı!"); return; } } await checkChannelHealth(settings); const ch = getNotifChannelId(settings); await Notifications.scheduleNotificationAsync({ identifier: "ANDTEST_" + Date.now(), content: { title: formatNotifText(settings.defaultNotifTitle, "", "🔔 Android Bildirim Testi", "Örnek Form", "Açık"), body: formatNotifText(settings.defaultNotifBody, "", "Sesli bildirim ve titreşim aktif!", "Örnek Form", "Açık"), sound: settings.pushSoundEnabled ? (isExpoGo ? true : `${settings.bgSoundKey}.wav`) : false, priority: Notifications.AndroidNotificationPriority.MAX }, trigger: Platform.OS === "android" ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: ch } : null }); if (settings.vibEnabled) try { Vibration.vibrate(250); } catch {} setBgTestStatus("✅ Android sesli bildirim testi gönderildi!"); } catch (e: any) { setBgTestStatus("❌ Hata: " + (e?.message || "")); } } async function testLocalBg5s() {
    try {
      await Notifications.scheduleNotificationAsync({
        identifier: 'BGTEST_' + Date.now(),
        content: { title: formatNotifText(settings.defaultNotifTitle, '', '🔔 Arka Plan Bildirim Testi', 'Örnek Form', 'Açık'), body: formatNotifText(settings.defaultNotifBody, '', settings.respectSilentMode ? 'Sessizde sadece titreşim, seslide alarm!' : 'Sessizde bile yüksek alarm!', 'Örnek Form', 'Açık'), sound: settings.pushSoundEnabled ? (isExpoGo ? true : `${settings.bgSoundKey}.wav`) : false, priority: Notifications.AndroidNotificationPriority.MAX },
        trigger: Platform.OS === 'android' ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 5, channelId: getNotifChannelId(settings) } : { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 5 },
      });
      startBgCountdown('Yerel Arka Plan Testi');
    } catch (e: any) { setBgTestStatus('❌ Hata: ' + (e?.message || '')); }
  }

  async function testServerPush5s() {
    setBgTestStatus('⏳ Sunucuya istek gönderiliyor...');
    try {
      await syncPushToken();
      if (!pushTokenRef.current) { setBgTestStatus('❌ Cihazda Push Token yok. Yeni .apk kurulu olmalı.'); return; }
      startBgCountdown('Sunucu Firebase Push');
      const hdrs = await getAuthHeaders();
      const r = await fetch(API_URL + '/api/test-push', { method: 'POST', headers: hdrs, body: JSON.stringify({ pushToken: pushTokenRef.current, delaySeconds: 5, notifySound: settings.pushSoundEnabled, notifyVibrate: settings.vibEnabled, soundKey: settings.bgSoundKey, respectSilent: settings.respectSilentMode }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) setBgTestStatus('❌ ' + (d.error || d.expoResult || 'Hata: ' + r.status));
    } catch (e: any) { setBgTestStatus('❌ Hata: ' + (e?.message || '')); }
  }

  async function refreshForms(skipAlerts = false) {
    try {
      const hdrs = await getAuthHeaders(), res = await fetch(`${API_URL}/api/forms`, { headers: hdrs });
      if (!res.ok) return;
      const list: FormItem[] = (await res.json()).forms || [];
      setForms(list);
      const today = getLocalToday(), nowMs = Date.now();
      list.forEach((f) => {
        if (f.last_status !== 'OPEN' || f.snoozed_date === today || !isFormInScheduleNow(f)) {
          delete dismissedRef.current[f.id];
          if (f.last_status !== 'OPEN' || f.snoozed_date === today) delete lastAlertAtRef.current[f.id];
        }
      });
      for (const f of list) { if (f.is_paused === 1 || f.last_status !== "OPEN" || f.auto_submit !== 1 || !settingsRef.current.autoSubmitGlobal) continue; if (settingsRef.current.snoozeEnabled && f.snoozed_date === today) continue; if (!isFormInScheduleNow(f)) continue; const cyc = f.open_cycle_id || f.last_opened_at || f.id; const lk = f.id + ":" + cyc; if (f.last_auto_cycle_id === cyc || autoDoneRef.current[lk] || !isSafeHttpsUrl(f.url)) continue; let ids: string[] = []; try { ids = JSON.parse(f.helper_profile_ids || "[]"); } catch {} const targetProfs = ids.length > 0 ? profilesRef.current.filter((p) => ids.includes(p.id)) : profilesRef.current.slice(0, 1); if (targetProfs.length > 0) { autoDoneRef.current[lk] = true; AsyncStorage.setItem("@auto_done_v1", JSON.stringify(autoDoneRef.current)).catch(() => {}); fetch(`${API_URL}/api/forms/${f.id}/mark-auto-done`, { method: "POST", headers: hdrs, body: JSON.stringify({ cycleId: cyc }) }).catch(() => {}); launchAutoFillBatch(f, targetProfs, true); break; } } if (skipAlerts) return;
      const cfg = settingsRef.current;
      for (const f of list) {
        if (f.is_paused === 1 || (cfg.snoozeEnabled && f.snoozed_date === today) || f.last_status !== 'OPEN' || !isFormInScheduleNow(f)) continue;
        const lastAlert = lastAlertAtRef.current[f.id] || 0, intervalMs = Math.max(1, f.interval_minutes || 5) * 60000;
        if (f.notify_once_when_open === 1) { if (lastAlert > 0 || dismissedRef.current[f.id]) continue; }
        else {
          if (lastAlert > 0 && nowMs - lastAlert < intervalMs - 5000) continue;
          if (lastAlert > 0 && nowMs - lastAlert >= intervalMs - 5000) delete dismissedRef.current[f.id];
          if (dismissedRef.current[f.id]) continue;
        }
        lastAlertAtRef.current[f.id] = nowMs;
        if (cfg.globalAlarm && f.alarm_on_open === 1) { setAlarmForm(f); await startAlarm(cfg, f); }
        if ((cfg.pushSoundEnabled || cfg.vibEnabled) && f.notify_on_open === 1) await sendLocalAlert(f);
        break;
      }
    } catch {}
  }

  async function sendLocalAlert(f: FormItem) {
    try {
      const cfg = settingsRef.current;
      await Notifications.scheduleNotificationAsync({
        identifier: 'OPEN_' + f.id + '_' + Date.now(),
        content: { title: formatNotifText(f.custom_title, cfg.defaultNotifTitle, `🚨 FORM AÇILDI: ${f.name}`, f.name, f.last_message), body: formatNotifText(f.custom_body, cfg.defaultNotifBody, f.last_message, f.name, f.last_message), sound: cfg.pushSoundEnabled ? (isExpoGo ? true : `${cfg.bgSoundKey}.wav`) : false, priority: Notifications.AndroidNotificationPriority.MAX },
        trigger: Platform.OS === 'android' ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: getNotifChannelId(cfg) } : null,
      });
    } catch {}
  }

  function stopAllAudio() {
    [pSiren, pClock, pBell].forEach((p) => { try { p.pause(); p.seekTo(0); } catch {} });
    if (activePlayerRef.current) { try { activePlayerRef.current.pause(); activePlayerRef.current.release(); } catch {} activePlayerRef.current = null; }
  }
  function stopVibration() { if (vibTimerRef.current) { clearInterval(vibTimerRef.current); vibTimerRef.current = null; } try { Vibration.cancel(); } catch {} }
  function stopAllEffects() { if (testTimerRef.current) { clearTimeout(testTimerRef.current); testTimerRef.current = null; } setTestingAlarm(false); stopAllAudio(); stopVibration(); }
  function startVibration(cfg: AppSettings) {
    stopVibration(); if (!cfg.vibEnabled) return;
    const dur = Math.max(50, Math.min(3000, Number(cfg.vibDurationMs) || 400)), gap = Math.max(100, Math.min(5000, Number(cfg.vibGapMs) || 400));
    const pulse = () => { try { Vibration.vibrate(Platform.OS === 'android' ? dur : 400); } catch {} };
    pulse(); vibTimerRef.current = setInterval(pulse, dur + gap);
  }
  function playBuiltin(key: BgSoundKey, volume: number) { const p = key === 'alarm_clock' ? pClock : key === 'alarm_bell' ? pBell : pSiren; p.loop = true; p.volume = volume; try { p.seekTo(0); } catch {} p.play(); }
  async function resolveCustomUri(cfg: AppSettings): Promise<string | null> {
    try {
      if (cfg.soundSource === 'sys_list') return cfg.sysToneUri || null;
      if (cfg.soundSource === 'file') {
        if (cfg.customFileName) { const f = new File(Paths.document, cfg.customFileName); if (f.exists) return f.uri; }
        return cfg.customFileUri || null;
      }
      if (cfg.soundSource === 'tone') return await generateToneFile(cfg.toneHz, cfg.tonePulseMs, cfg.toneContinuous);
      return null;
    } catch { return null; }
  }
  async function startAlarm(cfg: AppSettings, _f?: FormItem) {
    stopAllAudio(); await applyAudioMode(cfg.respectSilentMode);
    if (cfg.soundSource === 'builtin') { try { playBuiltin(cfg.bgSoundKey, cfg.alarmVolume); } catch {} }
    else {
      const uri = await resolveCustomUri(cfg);
      try {
        if (uri) { const p = createAudioPlayer({ uri }); p.loop = true; p.volume = cfg.alarmVolume; p.play(); activePlayerRef.current = p; }
        else playBuiltin(cfg.bgSoundKey, cfg.alarmVolume);
      } catch { try { playBuiltin(cfg.bgSoundKey, cfg.alarmVolume); } catch {} }
    }
    startVibration(cfg);
  }
  function stopAlarm() { stopAllEffects(); if (alarmForm) dismissedRef.current[alarmForm.id] = true; setAlarmForm(null); }

  async function snoozeForm(id: string) { stopAllEffects(); setAlarmForm(null); setBusyId(id); try { await fetch(`${API_URL}/api/forms/${id}/snooze`, { method: 'POST', headers: await getAuthHeaders() }); await refreshForms(true); showToast('😴 Bugünlük ertelendi.', '#8b5cf6'); } finally { setBusyId(null); } }
  async function unsnoozeForm(id: string) { delete dismissedRef.current[id]; delete lastAlertAtRef.current[id]; setBusyId(id); try { await fetch(`${API_URL}/api/forms/${id}/unsnooze`, { method: 'POST', headers: await getAuthHeaders() }); await refreshForms(true); showToast('▶️ Tekrar aktif!', '#3b82f6'); } finally { setBusyId(null); } }
  async function toggleTestAlarm() { if (testingAlarm) { stopAllEffects(); return; } setTestingAlarm(true); await startAlarm(settings); testTimerRef.current = setTimeout(() => { stopAllEffects(); }, 4000); }

  async function openSysTonesPicker(tType = 4) {
    if (Platform.OS !== 'android') { Alert.alert('Bilgi', 'Sadece Android uygulamada desteklenir.'); return; }
    setSettingsOpen(false); setSysToneType(tType);
    setTimeout(async () => { setSysModalOpen(true); setSysLoading(true); setSysTones(await getSystemTones(tType)); setSysLoading(false); }, 220);
  }
  async function pickAudioFromDevice() {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: ['audio/*', 'application/ogg'], copyToCacheDirectory: true });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0], ext = (asset.name || 'alarm.mp3').split('.').pop() || 'mp3', targetName = 'user_alarm_audio.' + ext.replace(/[^a-zA-Z0-9]/g, '');
      let finalUri = asset.uri;
      try { const src = new File(asset.uri), dst = new File(Paths.document, targetName); if (dst.exists) await dst.delete(); await src.copy(dst); finalUri = dst.uri; } catch {}
      setSettings((prev) => ({ ...prev, soundSource: 'file', customFileName: targetName, customFileUri: finalUri }));
    } catch (e: any) { Alert.alert('Hata', e?.message || ''); }
  }

  async function handleSaveProfile(item: ProfileItem, isEdit: boolean) {
    const next = isEdit ? profiles.map((p) => (p.id === item.id ? item : p)) : [...profiles, item];
    setProfiles(next); await saveProfilesEncrypted(next);
  }
  async function handleQuickRule(prof: ProfileItem, match: string, answer: string) {
    const nr: CustomRule = { id: 'r_' + Date.now().toString(36), match, answer };
    const next = profiles.map((p) => p.id === prof.id ? { ...p, rules: [...(p.rules || []), nr] } : p);
    setProfiles(next); await saveProfilesEncrypted(next); showToast('✅ Kural profile eklendi!', '#10b981');
  }
  function launchAutoFillBatch(f: FormItem, profs: ProfileItem[], autoSubmit: boolean) { if (!isSafeHttpsUrl(f.url)) { Alert.alert("Güvenlik Engeli", "Sadece https:// linkleri açılır."); return; } if (profs.length === 0) return; setFillForm(null); setWebQueue(profs.map((prof, i) => { const plan = buildAutoFillPairs(prof, prof.rules || [], f.detected_fields); return { form: f, prof, url: buildPrefilledUrl(f.url, plan.pairs), script: buildWebViewFillScript(plan.pairs, autoSubmit), idx: i + 1, total: profs.length }; })); } function launchAutoFillWebView(f: FormItem, prof: ProfileItem, autoSubmit: boolean) { launchAutoFillBatch(f, [prof], autoSubmit); } async function recordSubmissionAndCloseWeb() { const cur = webQueue[0]; if (!cur) return; const rest = webQueue.slice(1); setWebQueue(rest); const f = cur.form, p = cur.prof; await fetch(`${API_URL}/api/logs`, { method: "POST", headers: await getAuthHeaders(), body: JSON.stringify({ form_id: f.id, form_name: f.name, event_type: "SUBMISSION", status: "SUBMITTED", message: `${p.name} profiliyle doldurulup gönderildi`, profile_name: p.name }) }).catch(() => {}); if (rest.length === 0) { await Notifications.scheduleNotificationAsync({ identifier: "SUB_" + f.id + "_" + Date.now(), content: { title: `✅ Form Dolduruldu: ${f.name}`, body: `${cur.total > 1 ? cur.total + " profil" : p.name + " profiliyle"} gönderildi ve loglara kaydedildi.`, sound: settingsRef.current.pushSoundEnabled ? (isExpoGo ? true : `${settingsRef.current.bgSoundKey}.wav`) : false, priority: Notifications.AndroidNotificationPriority.MAX }, trigger: Platform.OS === "android" ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: getNotifChannelId(settingsRef.current) } : null }).catch(() => {}); showToast(`✅ ${f.name} dolduruldu ve loglandı!`, "#10b981"); } } async function toggleAutoSubmit(id: string) { setBusyId(id); try { await fetch(`${API_URL}/api/forms/${id}/toggle-auto`, { method: "PATCH", headers: await getAuthHeaders() }); await refreshForms(true); } finally { setBusyId(null); } } function copyOrShareVal(label: string, val: string) {
    if (!val) return;
    try { const RN = require('react-native'); if (RN.Clipboard?.setString) { RN.Clipboard.setString(val); showToast(`📋 ${label} kopyalandı`, '#3b82f6'); return; } } catch {}
    Share.share({ message: val }).catch(() => {});
  }

  async function handleExportBackup() { try { setBackupStatus('⏳ Hazırlanıyor...'); setBackupStatus(await exportBackupToCloud(forms, settings, profiles)); } catch (e: any) { setBackupStatus('❌ ' + (e?.message || 'İptal')); } }
  async function handleImportBackup() {
    try {
      setBackupStatus('⏳ Okunuyor...');
      const res = await importBackupFromFile(API_URL, await getAuthHeaders(), pushTokenRef.current);
      if (!res) { setBackupStatus(''); return; }
      if (res.settings) { const m = { ...DEFAULT_SETTINGS, ...res.settings }; settingsRef.current = m; setSettings(m); await AsyncStorage.setItem('@settings_v6', JSON.stringify(m)); }
      if (res.profiles) { setProfiles(res.profiles); await saveProfilesEncrypted(res.profiles); }
      await refreshForms(true); setBackupStatus(`✅ Geri yüklendi! (${res.restoredCount} form)`);
    } catch (e: any) { setBackupStatus('❌ Hata: ' + (e?.message || '')); }
  }
  function handleWipeAllData() {
    Alert.alert('Tüm Verileri Sil', 'Sunucu ve telefondaki tüm kayıtlar silinsin mi?', [
      { text: 'İptal', style: 'cancel' },
      { text: 'Evet, Sil', style: 'destructive', onPress: async () => {
        await fetch(API_URL + '/api/account', { method: 'DELETE', headers: await getAuthHeaders() }).catch(() => {});
        await wipeAllLocalData(); setForms([]); setProfiles([]); setLogs([]); setSettings(DEFAULT_SETTINGS); settingsRef.current = DEFAULT_SETTINGS; setSettingsOpen(false);
        showToast('🗑 Tüm verilerin silindi.', '#f43f5e');
      }}
    ]);
  }

  function openNewModal() {
    formDragY.setValue(0); setEditId(null); setFName(''); setFUrl(''); setFStart('08:00'); setFEnd('22:00');
    setFStartDate(''); setFEndDate(''); setActivePicker(null); setFInterval('5'); setFRepeatOpt('daily'); setFWeekInt('2'); setFDays([1, 2, 3, 4, 5]);
    setFNotifyOpen(true); setFAlarmOpen(true); setFNotifyErr(false); setFNotifyClosed(true); setFNotifyOnce(false);
    setFHelperEnabled(true); setFHelperProfiles(profiles.map((p) => p.id)); setFAutoSubmit(false);
    setFCustomTitle(''); setFCustomBody(''); setModalOpen(true);
  }
  function openEditModal(f: FormItem) {
    formDragY.setValue(0); setEditId(f.id); setFName(f.name); setFUrl(f.url);
    setFStart(String(f.start_time || '08:00').replace('.', ':')); setFEnd(String(f.end_time || '22:00').replace('.', ':'));
    setFStartDate(f.start_date || ''); setFEndDate(f.end_date || ''); setActivePicker(null); setFInterval(String(f.interval_minutes));
    if (f.repeat_type === 'daily') setFRepeatOpt('daily');
    else if ((f.week_interval || 1) <= 1) setFRepeatOpt('every_week');
    else { setFRepeatOpt('n_weeks'); setFWeekInt(String(f.week_interval)); }
    try { setFDays(JSON.parse(f.days_of_week)); } catch { setFDays([1,2,3,4,5]); }
    setFNotifyOpen(f.notify_on_open === 1); setFAlarmOpen(f.alarm_on_open === 1); setFNotifyErr(f.notify_on_error === 1);
    setFNotifyClosed(f.notify_on_closed !== 0); setFNotifyOnce(f.notify_once_when_open === 1); setFHelperEnabled(f.helper_enabled !== 0);
    try { const ids = JSON.parse(f.helper_profile_ids || '[]'); setFHelperProfiles(Array.isArray(ids) ? ids : []); } catch { setFHelperProfiles([]); }
    setFAutoSubmit(f.auto_submit === 1); setFCustomTitle(f.custom_title || ''); setFCustomBody(f.custom_body || ''); setModalOpen(true);
  }
  async function saveForm() {
    if (!fName.trim() || !fUrl.trim()) { Alert.alert('Eksik Bilgi', 'Form adı ve linki zorunludur.'); return; }
    if (!isSafeHttpsUrl(fUrl.trim())) { Alert.alert('Güvenlik Uyarısı', 'Lütfen geçerli bir https:// linki girin.'); return; }
    const existingForm = editId ? forms.find((x) => x.id === editId) : undefined;
    const payload = {
      push_token: pushTokenRef.current, ntfy_topic: cleanNtfyTopic(settingsRef.current.ntfyTopic), ntfy_priority: settingsRef.current.ntfyPriority,
      name: fName.trim(), url: fUrl.trim(), start_time: fStart, end_time: fEnd, start_date: fStartDate.trim(), end_date: fEndDate.trim(),
      interval_minutes: Math.max(1, Number(fInterval) || 5), repeat_type: fRepeatOpt === 'daily' ? 'daily' : 'weekly',
      week_interval: fRepeatOpt === 'n_weeks' ? Math.max(2, Number(fWeekInt) || 2) : 1, days_of_week: fDays, timezone_offset_minutes: -new Date().getTimezoneOffset(),
      notify_on_open: fNotifyOpen, alarm_on_open: fAlarmOpen, notify_on_error: fNotifyErr, notify_on_closed: fNotifyClosed, notify_once_when_open: fNotifyOnce,
      notify_sound: settingsRef.current.pushSoundEnabled, notify_vibrate: settingsRef.current.vibEnabled,
      notif_sound_key: settingsRef.current.bgSoundKey, respect_silent: settingsRef.current.respectSilentMode,
      helper_enabled: fHelperEnabled, helper_profile_ids: fHelperProfiles,
      auto_submit: settingsRef.current.autoSubmitGlobal && fAutoSubmit,
      auto_payload: buildAutoPayloadForForm(profiles, fHelperProfiles, existingForm?.detected_fields), log_enabled: true,
      custom_title: fCustomTitle.trim() || settingsRef.current.defaultNotifTitle.trim(), custom_body: fCustomBody.trim() || settingsRef.current.defaultNotifBody.trim(),
    };
    setModalOpen(false); setLoading(true);
    try {
      const res = await fetch(editId ? `${API_URL}/api/forms/${editId}` : `${API_URL}/api/forms`, { method: editId ? 'PUT' : 'POST', headers: await getAuthHeaders(), body: JSON.stringify(payload) });
      if (!res.ok) throw new Error('Sunucu hatası: ' + res.status);
      await refreshForms(true); showToast(editId ? '✏️ Form güncellendi.' : '✅ Yeni form eklendi.', '#3b82f6');
    } catch (e: any) { Alert.alert('Hata', e?.message || 'Sunucuya ulaşılamadı.'); }
    finally { setLoading(false); }
  }
  async function checkNow(id: string) {
    setBusyId(id); delete dismissedRef.current[id]; delete lastAlertAtRef.current[id];
    try {
      const res = await fetch(`${API_URL}/api/forms/${id}/check-now`, { method: 'POST', headers: await getAuthHeaders() });
      const data = await res.json(); await refreshForms(true);
      if (data?.form) {
        const f: FormItem = data.form, isSnoozed = settingsRef.current.snoozeEnabled && f.snoozed_date === getLocalToday();
        if (f.last_status === 'OPEN') {
          if (isSnoozed) { try { Vibration.vibrate(45); } catch {} showToast(`🔍 ${f.name}: 🟢 AÇIK (Bugünlük erteli / gönderildi)`, '#8b5cf6'); }
          else {
            showToast(`🔍 ${f.name}: 🟢 AÇIK!`, '#10b981'); lastAlertAtRef.current[f.id] = Date.now();
            if (settingsRef.current.globalAlarm && f.alarm_on_open === 1) { setAlarmForm(f); await startAlarm(settingsRef.current, f); }
            if ((settingsRef.current.pushSoundEnabled || settingsRef.current.vibEnabled) && f.notify_on_open === 1) await sendLocalAlert(f);
          }
        } else if (f.last_status === 'CLOSED') { try { Vibration.vibrate(45); } catch {} showToast(`🔍 ${f.name}: 🟡 KAPALI`, '#f59e0b'); }
        else { try { Vibration.vibrate(45); } catch {} showToast(`🔍 ${f.name}: 🔴 HATA — ${f.last_message}`, '#f43f5e'); }
      }
    } catch { showToast('❌ Kontrol başarısız.', '#f43f5e'); } finally { setBusyId(null); }
  }
  async function togglePause(id: string) { setBusyId(id); try { await fetch(`${API_URL}/api/forms/${id}/toggle`, { method: 'PATCH', headers: await getAuthHeaders() }); await refreshForms(true); } finally { setBusyId(null); } }
  function deleteForm(id: string) { Alert.alert('Formu Sil', 'Silinsin mi?', [{ text: 'İptal', style: 'cancel' }, { text: 'Sil', style: 'destructive', onPress: async () => { await fetch(`${API_URL}/api/forms/${id}`, { method: 'DELETE', headers: await getAuthHeaders() }); await refreshForms(true); } }]); }

  async function saveAppSettings() {
    stopAllEffects();
    const cleaned = { ...settings, ntfyTopic: cleanNtfyTopic(settings.ntfyTopic) };
    settingsRef.current = cleaned; setSettings(cleaned);
    await AsyncStorage.setItem('@settings_v6', JSON.stringify(cleaned));
    await applyAudioMode(cleaned.respectSilentMode);
    if (cleaned.soundSource === 'tone') generateToneFile(cleaned.toneHz, cleaned.tonePulseMs, cleaned.toneContinuous).catch(() => {});
    fetch(`${API_URL}/api/sync-ntfy`, { method: 'POST', headers: await getAuthHeaders(), body: JSON.stringify({ ntfyTopic: cleaned.ntfyTopic, ntfyPriority: cleaned.ntfyPriority, notifySound: cleaned.pushSoundEnabled, notifyVibrate: cleaned.vibEnabled, soundKey: cleaned.bgSoundKey, respectSilent: cleaned.respectSilentMode, autoSubmitGlobal: cleaned.autoSubmitGlobal }) }).catch(() => {});
    setSettingsOpen(false);
  }

  closeSettingsRef.current = () => { stopAllEffects(); setSettingsOpen(false); };
  closeFormRef.current = () => { setModalOpen(false); };
  const today = getLocalToday();
  const openCnt = forms.filter((f) => f.is_paused === 0 && f.last_status === 'OPEN').length;
  const closedCnt = forms.filter((f) => f.is_paused === 0 && f.last_status === 'CLOSED').length;
  const errCnt = forms.filter((f) => f.is_paused === 0 && f.last_status === 'ERROR').length;
  const rank = (f: FormItem) => (f.is_paused ? 4 : f.last_status === 'OPEN' ? 0 : f.last_status === 'CLOSED' ? 1 : 2);
  const shownForms = [...forms.filter((f) => filter === 'ALL' ? true : (f.is_paused === 0 && f.last_status === filter))].sort((a, b) => rank(a) - rank(b));
  const pickerVal = activePicker === 'start' ? fStart : fEnd, [pHour, pMin] = pickerVal.split(':');
  const setTimePart = (w: 'start' | 'end', p: 'h' | 'm', v: string) => { const [ch, cm] = (w === 'start' ? fStart : fEnd).split(':'); const nx = p === 'h' ? `${v}:${cm || '00'}` : `${ch || '08'}:${v}`; w === 'start' ? setFStart(nx) : setFEnd(nx); };

  return (
    <View style={s.screen}>
      <StatusBar barStyle="light-content" />
      <View style={s.header}><View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}><View style={s.brandIcon}><Ionicons name="checkmark-done" size={22} color="#fff" /><View style={s.brandDot} /></View><View><Text style={s.title}>Form Takip</Text><View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 }}><View style={s.liveDot} /><Text style={s.subTitle}>7/24 Akıllı Takip</Text></View></View></View><View style={{ flexDirection: "row", gap: 9 }}><TouchableOpacity style={s.btnIcon} onPress={() => { settingsDragY.setValue(0); setSoundPanelOpen(false); setBgTestStatus(""); setNtfyStatus(""); setUpdateStatus(""); setBackupStatus(""); setSettingsOpen(true); checkHealth(); }}><Ionicons name="settings-outline" size={20} color="#E2E8F0" /></TouchableOpacity><TouchableOpacity style={s.btnPri} onPress={openNewModal}><Ionicons name="add" size={18} color="#fff" /><Text style={s.btnTxt}>Ekle</Text></TouchableOpacity></View></View><View style={s.statsRow}>{([["ALL", forms.length, "Tümü", "#818CF8"], ["OPEN", openCnt, "Açık", "#10B981"], ["CLOSED", closedCnt, "Kapalı", "#F59E0B"], ["ERROR", errCnt, "Hata", "#F43F5E"]] as [FilterType, number, string, string][]).map(([key, count, label, col]) => { const act = filter === key; return (<TouchableOpacity key={key} onPress={() => setFilter(key)} style={[s.statChip, act && { backgroundColor: "rgba(255,255,255,0.08)", borderColor: col + "55" }]}><Text style={[s.statNum, { color: act ? col : "#94A3B8" }]}>{count}</Text><Text style={[s.statLbl, act && { color: "#F8FAFC" }]}>{label}</Text></TouchableOpacity>); })}</View>{updateReady && (<TouchableOpacity style={[s.toastBox, { borderColor: "rgba(59,130,246,0.45)", backgroundColor: "rgba(37,99,235,0.16)", flexDirection: "row", justifyContent: "space-between", alignItems: "center" }]} onPress={() => Updates.reloadAsync().catch(() => {})}><Text style={{ color: "#DBEAFE", fontSize: 13, fontWeight: "700", flex: 1 }}>Yeni güncelleme hazır</Text><View style={[s.btnPriSm, { paddingVertical: 6, paddingHorizontal: 12 }]}><Text style={s.btnActTxt}>Güncelle</Text></View></TouchableOpacity>)}{checkToast && (<TouchableOpacity activeOpacity={0.9} onPress={() => setCheckToast(null)} style={[s.toastBox, { borderColor: checkToast.color + "66", backgroundColor: checkToast.color + "1A" }]}><Text style={{ color: "#F8FAFC", fontSize: 13, fontWeight: "700" }}>{checkToast.text}</Text></TouchableOpacity>)}{alarmForm && (<View style={s.alarmBox}><View style={{ marginBottom: 14 }}><Text style={{ color: "#fff", fontWeight: "900", fontSize: 16, letterSpacing: 0.3 }}>FORM AÇILDI</Text><Text style={{ color: "#FFE4E6", fontSize: 14, fontWeight: "600", marginTop: 3 }}>{alarmForm.name}</Text></View><View style={{ flexDirection: "row", gap: 10 }}><TouchableOpacity style={[s.alarmBtn, { backgroundColor: "#fff", flex: 1 }]} onPress={stopAlarm}><Ionicons name="notifications-off" size={16} color="#9F1239" /><Text style={{ color: "#9F1239", fontWeight: "800", fontSize: 13 }}>Sustur</Text></TouchableOpacity>{settings.snoozeEnabled && (<TouchableOpacity style={[s.alarmBtn, { backgroundColor: "#881337", flex: 1.3 }]} onPress={() => snoozeForm(alarmForm.id)}><Ionicons name="moon-outline" size={15} color="#fff" /><Text style={{ color: "#fff", fontWeight: "800", fontSize: 13 }}>Bugünlük Ertele</Text></TouchableOpacity>)}</View></View>)}<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 88 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refreshForms(true); setRefreshing(false); }} tintColor="#3B82F6" colors={["#3B82F6"]} />}>{loading ? <ActivityIndicator size="large" color="#3B82F6" style={{ marginTop: 60 }} /> : shownForms.length === 0 ? (<View style={s.emptyBox}><View style={s.emptyBadge}><Ionicons name="document-text-outline" size={32} color="#60A5FA" /></View><Text style={{ color: "#F8FAFC", fontSize: 17, fontWeight: "800" }}>{forms.length === 0 ? "Takip Listesi Boş" : "Bu Filtrede Form Yok"}</Text><Text style={{ color: "#64748B", textAlign: "center", marginTop: 6, fontSize: 13, lineHeight: 19 }}>Sağ üstteki Ekle butonundan yeni bir form ekleyebilirsin.</Text></View>) : shownForms.map((f) => { const isSnoozed = settings.snoozeEnabled && f.snoozed_date === today; const accent = f.is_paused ? "#64748B" : isSnoozed ? "#A78BFA" : f.last_status === "OPEN" ? "#10B981" : f.last_status === "CLOSED" ? "#F59E0B" : "#F43F5E"; const badgeText = f.is_paused ? "Durduruldu" : isSnoozed ? "Ertelendi" : f.last_status === "OPEN" ? "Açık" : f.last_status === "CLOSED" ? "Kapalı" : f.last_status === "ERROR" ? "Hata" : "Bekliyor"; const lastTime = formatTrDateTime(f.last_checked_at, true); const lastOpenStr = f.last_opened_at ? formatTrDateTime(f.last_opened_at) : ""; return (<View key={f.id} style={[s.card, { borderLeftColor: accent }]}><View style={s.cardTop}><View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 7 }}><Text style={s.cardTitle} numberOfLines={1}>{f.name}</Text>{f.auto_submit === 1 && <View style={{ backgroundColor: "rgba(16,185,129,0.14)", paddingHorizontal: 7, paddingVertical: 3, borderRadius: 8, borderWidth: 1, borderColor: "rgba(16,185,129,0.3)", flexDirection: "row", alignItems: "center", gap: 3 }}><Ionicons name="sparkles" size={10} color="#34D399" /><Text style={{ color: "#34D399", fontSize: 10, fontWeight: "800" }}>OTO</Text></View>}</View><View style={[s.badge, { backgroundColor: accent + "18", borderColor: accent + "45" }]}><View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: accent }} /><Text style={{ color: accent, fontSize: 11, fontWeight: "700" }}>{badgeText}</Text></View></View><Text style={s.msg}>{f.last_message}</Text><View style={s.metaBar}><View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1 }}><Ionicons name="time-outline" size={13} color="#64748B" /><Text style={[s.metaTxt, { flex: 1 }]} numberOfLines={1}>{scheduleSummary(f)}</Text></View><Text style={s.metaTxt}>Son: {lastTime}</Text></View>{!!lastOpenStr && <View style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: -6, marginBottom: 10, paddingHorizontal: 2 }}><Ionicons name="calendar-outline" size={12} color="#60A5FA" /><Text style={{ color: "#93C5FD", fontSize: 11, fontWeight: "600" }}>Son açılma: {lastOpenStr}</Text></View>}<View style={s.actRowPrimary}><TouchableOpacity style={[s.btnPriSm, { flex: 1.25 }]} onPress={() => checkNow(f.id)} disabled={busyId === f.id}><Ionicons name="refresh" size={14} color="#fff" /><Text style={s.btnActTxt}>{busyId === f.id ? "Kontrol..." : "Kontrol Et"}</Text></TouchableOpacity>{settings.helperEnabled && f.helper_enabled !== 0 && (<TouchableOpacity style={[s.btnSecSm, { flex: 1, borderColor: "rgba(59,130,246,0.35)", backgroundColor: "rgba(37,99,235,0.14)" }]} onPress={() => { if (profiles.length === 0) Alert.alert("Profil Yok", "Önce Ayarlar → Profiller kısmından profil oluştur."); else setFillForm(f); }}><Ionicons name="flash" size={14} color="#93C5FD" /><Text style={[s.btnActTxt, { color: "#93C5FD" }]}>Doldur</Text></TouchableOpacity>)}{settings.snoozeEnabled && (isSnoozed ? (<TouchableOpacity style={[s.btnSecSm, { borderColor: "rgba(167,139,250,0.4)", backgroundColor: "rgba(139,92,246,0.15)" }]} onPress={() => unsnoozeForm(f.id)}><Ionicons name="play" size={14} color="#DDD6FE" /></TouchableOpacity>) : f.last_status === "OPEN" && !f.is_paused ? (<TouchableOpacity style={[s.btnSecSm, { borderColor: "rgba(167,139,250,0.3)" }]} onPress={() => snoozeForm(f.id)}><Ionicons name="moon-outline" size={14} color="#DDD6FE" /></TouchableOpacity>) : null)}<TouchableOpacity style={s.btnSecSm} onPress={() => safeOpenUrl(f.url)}><Ionicons name="open-outline" size={15} color="#CBD5E1" /></TouchableOpacity></View><View style={s.actRowSub}><TouchableOpacity style={[s.subActionBtn, f.auto_submit === 1 && { borderColor: "rgba(16,185,129,0.35)", backgroundColor: "rgba(16,185,129,0.12)" }]} onPress={() => toggleAutoSubmit(f.id)}><Ionicons name="hardware-chip-outline" size={13} color={f.auto_submit === 1 ? "#34D399" : "#94A3B8"} /><Text style={[s.subActionTxt, f.auto_submit === 1 && { color: "#6EE7B7" }]}>{f.auto_submit === 1 ? "Oto Açık" : "Oto Kapalı"}</Text></TouchableOpacity><TouchableOpacity style={s.subActionBtn} onPress={() => togglePause(f.id)}><Ionicons name={f.is_paused ? "play-outline" : "pause-outline"} size={13} color="#94A3B8" /><Text style={s.subActionTxt}>{f.is_paused ? "Devam" : "Durdur"}</Text></TouchableOpacity><TouchableOpacity style={s.subActionBtn} onPress={() => openEditModal(f)}><Ionicons name="create-outline" size={13} color="#94A3B8" /><Text style={s.subActionTxt}>Düzenle</Text></TouchableOpacity><TouchableOpacity style={[s.subActionBtn, { borderColor: "rgba(244,63,94,0.22)" }]} onPress={() => deleteForm(f.id)}><Ionicons name="trash-outline" size={13} color="#FDA4AF" /><Text style={[s.subActionTxt, { color: "#FDA4AF" }]}>Sil</Text></TouchableOpacity></View></View>); })}</ScrollView><Modal visible={modalOpen} animationType="slide" transparent onRequestClose={() => closeFormRef.current()}><KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={s.modalBg}><TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={() => closeFormRef.current()} /><Animated.View style={[s.modalSheet, { transform: [{ translateY: formDragY }] }]}><View {...formPan.panHandlers} style={s.dragHeader}><View style={s.dragPill} /><View style={s.modalTitleRow}><View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Ionicons name={editId ? "create-outline" : "add-circle-outline"} size={20} color="#60A5FA" /><Text style={s.modalTitle}>{editId ? "Formu Düzenle" : "Yeni Form Ekle"}</Text></View><TouchableOpacity style={s.closeX} onPress={() => closeFormRef.current()}><Ionicons name="close" size={18} color="#94A3B8" /></TouchableOpacity></View></View><ScrollView ref={formScrollRef} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 36 }}><Text style={s.secTitle}>Temel Bilgiler</Text><View style={s.subBox}><Text style={s.label}>Form Adı</Text><TextInput style={s.input} value={fName} onChangeText={setFName} placeholder="Örn: KYK Burs Formu" placeholderTextColor="#475569" /><Text style={s.label}>Google veya Microsoft Form Linki</Text><TextInput style={[s.input, { marginBottom: 0 }]} value={fUrl} onChangeText={setFUrl} placeholder="https://docs.google.com/forms/..." placeholderTextColor="#475569" autoCapitalize="none" /></View><Text style={s.secTitle}>Zamanlama & Takvim</Text><View style={s.subBox}><View style={{ flexDirection: "row", gap: 10, marginBottom: 12 }}><TouchableOpacity style={[s.timeBtn, activePicker === "start" && s.pillAct]} onPress={() => setActivePicker(activePicker === "start" ? null : "start")}><Text style={s.timeLbl}>Başlangıç Saati</Text><View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 }}><Ionicons name="time-outline" size={16} color="#93C5FD" /><Text style={[s.timeVal, { marginTop: 0 }]}>{fStart}</Text></View></TouchableOpacity><TouchableOpacity style={[s.timeBtn, activePicker === "end" && s.pillAct]} onPress={() => setActivePicker(activePicker === "end" ? null : "end")}><Text style={s.timeLbl}>Bitiş Saati</Text><View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 }}><Ionicons name="time-outline" size={16} color="#93C5FD" /><Text style={[s.timeVal, { marginTop: 0 }]}>{fEnd}</Text></View></TouchableOpacity></View>{activePicker && (<View style={s.pickerBox}><View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}><Text style={{ color: "#93C5FD", fontSize: 13, fontWeight: "700" }}>{pickerVal}</Text><TouchableOpacity style={[s.btnPriSm, { paddingHorizontal: 14, paddingVertical: 6 }]} onPress={() => setActivePicker(null)}><Text style={s.btnActTxt}>Tamam</Text></TouchableOpacity></View><View style={{ flexDirection: "row", gap: 10, height: 155 }}><View style={{ flex: 1 }}><Text style={[s.label, { textAlign: "center" }]}>Saat</Text><ScrollView nestedScrollEnabled style={s.wheelCol}>{HOURS.map((h) => (<TouchableOpacity key={h} style={[s.wheelItem, pHour === h && s.wheelAct]} onPress={() => setTimePart(activePicker, "h", h)}><Text style={[s.wheelTxt, pHour === h && { color: "#fff", fontWeight: "800" }]}>{h}</Text></TouchableOpacity>))}</ScrollView></View><View style={{ flex: 1 }}><Text style={[s.label, { textAlign: "center" }]}>Dakika</Text><ScrollView nestedScrollEnabled style={s.wheelCol}>{MINUTES.map((m) => (<TouchableOpacity key={m} style={[s.wheelItem, pMin === m && s.wheelAct]} onPress={() => setTimePart(activePicker, "m", m)}><Text style={[s.wheelTxt, pMin === m && { color: "#fff", fontWeight: "800" }]}>{m}</Text></TouchableOpacity>))}</ScrollView></View></View></View>)}<Text style={s.label}>Tarih Aralığı (İsteğe Bağlı)</Text><View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}><TextInput style={[s.input, { flex: 1, marginBottom: 0 }]} value={fStartDate} onChangeText={setFStartDate} placeholder="YYYY-AA-GG" placeholderTextColor="#475569" /><TextInput style={[s.input, { flex: 1, marginBottom: 0 }]} value={fEndDate} onChangeText={setFEndDate} placeholder="YYYY-AA-GG" placeholderTextColor="#475569" /></View><View style={{ flexDirection: "row", gap: 6, marginBottom: 14 }}><TouchableOpacity style={[s.pill, { flex: 1 }]} onPress={() => setFStartDate(getLocalToday())}><Text style={s.btnTxtSm}>Bugün</Text></TouchableOpacity><TouchableOpacity style={[s.pill, { flex: 1 }]} onPress={() => setFEndDate(getLocalToday(7))}><Text style={s.btnTxtSm}>+7 Gün</Text></TouchableOpacity><TouchableOpacity style={[s.pill, { flex: 1 }]} onPress={() => { setFStartDate(""); setFEndDate(""); }}><Text style={s.btnTxtSm}>Sınırsız</Text></TouchableOpacity></View><Text style={s.label}>Kontrol Sıklığı (Dakika)</Text><View style={{ flexDirection: "row", gap: 6, marginBottom: 8 }}>{["1", "3", "5", "15", "30"].map((m) => (<TouchableOpacity key={m} style={[s.pill, { flex: 1 }, fInterval === m && s.pillAct]} onPress={() => setFInterval(m)}><Text style={s.btnTxtSm}>{m} dk</Text></TouchableOpacity>))}</View><TextInput style={s.input} value={fInterval} onChangeText={setFInterval} keyboardType="numeric" /><Text style={s.label}>Tekrarlama Düzeni</Text><View style={s.segWrap}>{([["daily", "Her Gün"], ["every_week", "Her Hafta"], ["n_weeks", "X Haftada"]] as [RepeatOption, string][]).map(([k, lbl]) => (<TouchableOpacity key={k} style={[s.segBtn, fRepeatOpt === k && s.segBtnAct]} onPress={() => setFRepeatOpt(k)}><Text style={[s.btnTxtSm, fRepeatOpt === k && { color: "#fff" }]}>{lbl}</Text></TouchableOpacity>))}</View>{fRepeatOpt !== "daily" && (<View style={{ marginTop: 4 }}>{fRepeatOpt === "n_weeks" && (<><Text style={s.label}>Kaç Haftada Bir?</Text><TextInput style={s.input} value={fWeekInt} onChangeText={setFWeekInt} keyboardType="numeric" /></>)}<Text style={s.label}>Günler</Text><View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{DAY_ORDER.map((d) => (<TouchableOpacity key={d} style={[s.pill, fDays.includes(d) && s.pillAct]} onPress={() => setFDays((p) => p.includes(d) ? (p.length > 1 ? p.filter((x) => x !== d) : p) : [...p, d])}><Text style={s.btnTxtSm}>{DAY_NAMES[d]}</Text></TouchableOpacity>))}</View></View>)}</View><Text style={s.secTitle}>Otomatik Doldurma & Profiller</Text><View style={s.subBox}><View style={[s.swRow, !fHelperEnabled && { borderBottomWidth: 0 }]}><Text style={s.swTxt}>Otomatik Doldurucu</Text><Switch value={fHelperEnabled} onValueChange={setFHelperEnabled} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View>{fHelperEnabled && (<View style={{ paddingTop: 10 }}><Text style={s.label}>Profiller (Birden çok seçilebilir)</Text>{profiles.length === 0 ? <Text style={{ color: "#64748B", fontSize: 12, marginBottom: 8 }}>Ayarlar → Profiller kısmından profil oluştur.</Text> : (<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>{profiles.map((p) => { const on = fHelperProfiles.includes(p.id); return (<TouchableOpacity key={p.id} style={[s.pill, on && s.pillAct]} onPress={() => setFHelperProfiles((pv) => pv.includes(p.id) ? pv.filter((x) => x !== p.id) : [...pv, p.id])}>{on && <Ionicons name="checkmark" size={13} color="#fff" />}<Text style={s.btnTxtSm}>{p.name}</Text></TouchableOpacity>); })}</View>)}<View style={[s.swRow, { borderBottomWidth: 0, paddingBottom: 2 }]}><View style={{ flex: 1 }}><Text style={s.swTxt}>Açılınca Otomatik Gönder</Text><Text style={{ color: "#64748B", fontSize: 11, marginTop: 2 }}>Form açılır açılmaz doldurur, tekrar etmez</Text></View><Switch value={fAutoSubmit} onValueChange={setFAutoSubmit} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#10B981" }} thumbColor="#fff" /></View></View>)}</View><Text style={s.secTitle}>Bildirim Tercihleri</Text><View style={s.subBox}><View style={s.swRow}><Text style={s.swTxt}>Form açılınca bildirim gönder</Text><Switch value={fNotifyOpen} onValueChange={setFNotifyOpen} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View><View style={s.swRow}><Text style={s.swTxt}>Form açılınca alarm çal</Text><Switch value={fAlarmOpen} onValueChange={setFAlarmOpen} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View><View style={s.swRow}><Text style={s.swTxt}>Açıkken sadece 1 kez uyar</Text><Switch value={fNotifyOnce} onValueChange={setFNotifyOnce} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View><View style={s.swRow}><Text style={s.swTxt}>Kapalı / durum değişiminde bildir</Text><Switch value={fNotifyClosed} onValueChange={setFNotifyClosed} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View><View style={[s.swRow, { borderBottomWidth: 0 }]}><Text style={s.swTxt}>Hata durumunda bildir</Text><Switch value={fNotifyErr} onValueChange={setFNotifyErr} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View></View><Text style={s.secTitle}>Özel Bildirim Metni (İsteğe Bağlı)</Text><View style={s.subBox}><TextInput style={s.input} value={fCustomTitle} onChangeText={setFCustomTitle} placeholder="Özel Başlık ({ad}, {durum})" placeholderTextColor="#475569" onFocus={() => setTimeout(() => formScrollRef.current?.scrollToEnd({ animated: true }), 180)} /><TextInput style={[s.input, { marginBottom: 0 }]} value={fCustomBody} onChangeText={setFCustomBody} placeholder="Özel Mesaj ({ad}, {durum})" placeholderTextColor="#475569" onFocus={() => setTimeout(() => formScrollRef.current?.scrollToEnd({ animated: true }), 180)} /></View><View style={{ flexDirection: "row", gap: 10, marginTop: 8 }}><TouchableOpacity style={[s.btnGlass, { flex: 1 }]} onPress={() => closeFormRef.current()}><Text style={s.btnTxt}>İptal</Text></TouchableOpacity><TouchableOpacity style={[s.btnPri, { flex: 1 }]} onPress={saveForm}><Text style={s.btnTxt}>Kaydet</Text></TouchableOpacity></View></ScrollView></Animated.View></KeyboardAvoidingView></Modal><SysTonesModal visible={sysModalOpen} toneType={sysToneType} tones={sysTones} loading={sysLoading} selectedUri={settings.soundSource === "sys_list" ? settings.sysToneUri : ""} onSwitchTab={async (tp) => { setSysToneType(tp); setSysLoading(true); setSysTones(await getSystemTones(tp)); setSysLoading(false); }} onSelect={async (item) => { stopAllAudio(); await applyAudioMode(false); try { const p = createAudioPlayer({ uri: item.uri }); p.volume = settings.alarmVolume; p.play(); activePlayerRef.current = p; } catch {} setSettings((p) => ({ ...p, soundSource: "sys_list", sysToneTitle: item.title, sysToneUri: item.uri })); }} onClose={() => { stopAllAudio(); setSysModalOpen(false); setTimeout(() => { settingsDragY.setValue(0); setSettingsOpen(true); }, 220); }} /><ProfilesModal visible={profilesOpen} profiles={profiles} onSave={handleSaveProfile} onDelete={async (id) => { const nx = profiles.filter((p) => p.id !== id); setProfiles(nx); await saveProfilesEncrypted(nx); }} onClose={() => { setProfilesOpen(false); setTimeout(() => { settingsDragY.setValue(0); setSettingsOpen(true); }, 220); }} /><FillHelperModal form={fillForm} profiles={profiles} onQuickRule={handleQuickRule} onLaunch={launchAutoFillWebView} onLaunchMany={launchAutoFillBatch} onCopy={copyOrShareVal} onClose={() => setFillForm(null)} /><WebFillModal webFill={webFill} onSubmitted={recordSubmissionAndCloseWeb} onClose={() => setWebQueue([])} /><LogsModal visible={logsOpen} logs={logs} loading={logsLoading} onDeleteOne={async (id) => { setLogs((p) => p.filter((l) => l.id !== id)); await fetch(API_URL + "/api/logs/" + id, { method: "DELETE", headers: await getAuthHeaders() }).catch(() => {}); }} onClearAll={() => Alert.alert("Tüm Geçmişi Sil", "Silinsin mi?", [{ text: "İptal", style: "cancel" }, { text: "Sil", style: "destructive", onPress: async () => { setLogs([]); await fetch(API_URL + "/api/logs", { method: "DELETE", headers: await getAuthHeaders() }).catch(() => {}); } }])} onClose={() => { setLogsOpen(false); setTimeout(() => { settingsDragY.setValue(0); setSettingsOpen(true); }, 220); }} />{(() => { const notifOn = settings.pushSoundEnabled || settings.globalAlarm || settings.vibEnabled; const isSoundMode = settings.pushSoundEnabled || settings.globalAlarm; return (<Modal visible={settingsOpen} animationType="slide" transparent onRequestClose={() => closeSettingsRef.current()}><KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={s.modalBg}><TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={() => closeSettingsRef.current()} /><Animated.View style={[s.modalSheet, { transform: [{ translateY: settingsDragY }] }]}><View {...settingsPan.panHandlers} style={s.dragHeader}><View style={s.dragPill} /><View style={s.modalTitleRow}><View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Ionicons name="settings-outline" size={20} color="#60A5FA" /><Text style={s.modalTitle}>Ayarlar</Text></View><TouchableOpacity style={s.closeX} onPress={() => closeSettingsRef.current()}><Ionicons name="close" size={18} color="#94A3B8" /></TouchableOpacity></View></View><ScrollView ref={settingsScrollRef} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 36 }}><Text style={s.secTitle}>Hesaplar & Geçmiş</Text><View style={[s.subBox, { flexDirection: "row", gap: 10, padding: 10 }]}><TouchableOpacity style={[s.btnSecSm, { flex: 1, paddingVertical: 12 }]} onPress={() => { setSettingsOpen(false); setTimeout(() => setProfilesOpen(true), 220); }}><Ionicons name="person-outline" size={16} color="#93C5FD" /><Text style={s.btnActTxt}>Profiller ({profiles.length})</Text></TouchableOpacity><TouchableOpacity style={[s.btnSecSm, { flex: 1, paddingVertical: 12 }]} onPress={() => { setSettingsOpen(false); setTimeout(async () => { setLogsOpen(true); setLogsLoading(true); try { const r = await fetch(API_URL + "/api/logs", { headers: await getAuthHeaders() }); setLogs((await r.json()).logs || []); } catch {} finally { setLogsLoading(false); } }, 220); }}><Ionicons name="receipt-outline" size={16} color="#93C5FD" /><Text style={s.btnActTxt}>Log & Girişler</Text></TouchableOpacity></View><Text style={s.secTitle}>Otomasyon</Text><View style={s.subBox}><View style={s.swRow}><Text style={s.swTxt}>Otomatik Form Doldurucu</Text><Switch value={settings.helperEnabled} onValueChange={(v) => setSettings({ ...settings, helperEnabled: v })} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View><View style={s.swRow}><View style={{ flex: 1 }}><Text style={s.swTxt}>Tam Otomatik Gönderme</Text><Text style={{ color: "#64748B", fontSize: 11, marginTop: 2 }}>Form açılınca dokunmadan doldurup gönderir</Text></View><Switch value={settings.autoSubmitGlobal} onValueChange={(v) => setSettings({ ...settings, autoSubmitGlobal: v })} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#10B981" }} thumbColor="#fff" /></View><View style={[s.swRow, { borderBottomWidth: 0 }]}><Text style={s.swTxt}>Bugünlük Erteleme</Text><Switch value={settings.snoozeEnabled} onValueChange={(v) => setSettings({ ...settings, snoozeEnabled: v })} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View></View><Text style={s.secTitle}>Bildirim & Ses</Text><View style={s.subBox}><View style={[s.swRow, !notifOn && { borderBottomWidth: 0 }]}><View style={{ flex: 1 }}><Text style={s.swTxt}>Bildirimler</Text><Text style={{ color: "#64748B", fontSize: 11, marginTop: 2 }}>{!notifOn ? "Tüm bildirim ve titreşimler kapalı" : isSoundMode ? "Sesli uyarı ve titreşim aktif" : "Sessiz mod: sadece titreşim"}</Text></View><Switch value={notifOn} onValueChange={(v) => setSettings({ ...settings, globalAlarm: v, pushSoundEnabled: v, vibEnabled: v })} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View>{notifOn && (<View style={{ paddingTop: 4 }}><View style={s.segWrap}><TouchableOpacity style={[s.segBtn, isSoundMode && s.segBtnAct]} onPress={() => setSettings({ ...settings, globalAlarm: true, pushSoundEnabled: true, vibEnabled: true })}><Ionicons name="volume-high-outline" size={16} color={isSoundMode ? "#fff" : "#94A3B8"} /><Text style={[s.btnTxtSm, isSoundMode && { color: "#fff" }]}>Sesli</Text></TouchableOpacity><TouchableOpacity style={[s.segBtn, !isSoundMode && s.segBtnAct]} onPress={() => setSettings({ ...settings, globalAlarm: false, pushSoundEnabled: false, vibEnabled: true })}><Ionicons name="notifications-off-outline" size={16} color={!isSoundMode ? "#fff" : "#94A3B8"} /><Text style={[s.btnTxtSm, !isSoundMode && { color: "#fff" }]}>Sessiz (Titreşim)</Text></TouchableOpacity></View>{isSoundMode && (<View><Text style={s.label}>Bildirim & Alarm Sesi (Açık ve Kapalı Aynı Ses)</Text><View style={{ flexDirection: "row", gap: 6, marginBottom: 8 }}>{([["alarm_siren", "Siren"], ["alarm_clock", "Çalar Saat"], ["alarm_bell", "Çan"]] as [BgSoundKey, string][]).map(([k, lbl]) => { const act = settings.bgSoundKey === k && settings.soundSource === "builtin"; return (<TouchableOpacity key={k} style={[s.pill, { flex: 1 }, act && s.pillAct]} onPress={() => setSettings({ ...settings, bgSoundKey: k, soundSource: "builtin" })}><Text style={s.btnTxtSm}>{lbl}</Text></TouchableOpacity>); })}</View><View style={{ flexDirection: "row", gap: 6, marginBottom: 10 }}><TouchableOpacity style={[s.pill, { flex: 1 }, settings.soundSource === "sys_list" && s.pillAct]} onPress={() => openSysTonesPicker(4)}><Ionicons name="musical-notes-outline" size={14} color="#CBD5E1" /><Text style={s.btnTxtSm}>Telefon Sesi</Text></TouchableOpacity><TouchableOpacity style={[s.pill, { flex: 1 }, settings.soundSource === "file" && s.pillAct]} onPress={pickAudioFromDevice}><Ionicons name="folder-open-outline" size={14} color="#CBD5E1" /><Text style={s.btnTxtSm}>Dosya Seç</Text></TouchableOpacity></View>{settings.soundSource === "sys_list" && !!settings.sysToneTitle && <Text style={{ color: "#93C5FD", fontSize: 11, marginBottom: 8 }}>Seçili Telefon Sesi: {settings.sysToneTitle}</Text>}{settings.soundSource === "file" && !!settings.customFileName && <Text style={{ color: "#93C5FD", fontSize: 11, marginBottom: 8 }}>Seçili Dosya: {settings.customFileName}</Text>}{Platform.OS === "android" && (<TouchableOpacity style={[s.btnSecSm, { marginBottom: 10 }]} onPress={() => openChannelSoundSettings(getNotifChannelId(settings))}><Ionicons name="phone-portrait-outline" size={14} color="#93C5FD" /><Text style={s.btnActTxt}>Android Sistem Kanal Sesini Ayarla</Text></TouchableOpacity>)}<Text style={s.label}>Ses Seviyesi ({Math.round(settings.alarmVolume * 100)}%)</Text><View style={{ flexDirection: "row", gap: 6, marginBottom: 10 }}>{[0.25, 0.5, 0.75, 1.0].map((v) => (<TouchableOpacity key={v} style={[s.pill, { flex: 1 }, settings.alarmVolume === v && s.pillAct]} onPress={() => setSettings({ ...settings, alarmVolume: v })}><Text style={s.btnTxtSm}>%{Math.round(v * 100)}</Text></TouchableOpacity>))}</View><View style={[s.swRow, { borderBottomWidth: 0, paddingVertical: 8 }]}><View style={{ flex: 1 }}><Text style={s.swTxt}>Telefon Sessiz Moddaysa Sustur</Text><Text style={{ color: "#64748B", fontSize: 11, marginTop: 2 }}>{settings.respectSilentMode ? "Sessizde sadece titreşim verir" : "Sessiz modda bile alarm çalar"}</Text></View><Switch value={settings.respectSilentMode} onValueChange={(v) => setSettings({ ...settings, respectSilentMode: v })} trackColor={{ false: "rgba(255,255,255,0.14)", true: "#2563EB" }} thumbColor="#fff" /></View></View>)}<TouchableOpacity style={[s.swRow, { borderBottomWidth: 0, paddingVertical: 10 }]} onPress={() => setSoundPanelOpen(!soundPanelOpen)}><Text style={s.swTxt}>Özel Bildirim Metni (İsteğe Bağlı)</Text><Ionicons name={soundPanelOpen ? "chevron-up" : "chevron-down"} size={17} color="#94A3B8" /></TouchableOpacity>{soundPanelOpen && (<View style={{ paddingTop: 4, paddingBottom: 8 }}><TextInput style={s.input} value={settings.defaultNotifTitle} onChangeText={(t) => setSettings({ ...settings, defaultNotifTitle: t })} placeholder="Özel Başlık ({ad})" placeholderTextColor="#475569" /><TextInput style={[s.input, { marginBottom: 0 }]} value={settings.defaultNotifBody} onChangeText={(t) => setSettings({ ...settings, defaultNotifBody: t })} placeholder="Özel Mesaj ({durum})" placeholderTextColor="#475569" /></View>)}<View style={{ height: 1, backgroundColor: "rgba(255,255,255,0.06)", marginVertical: 10 }} /><Text style={s.label}>Testler</Text>{!!channelWarn && <Text style={{ color: "#FBBF24", fontSize: 11, fontWeight: "700", marginBottom: 8 }}>{channelWarn}</Text>}<View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}><TouchableOpacity style={[s.btnPriSm, { flex: 1, backgroundColor: "#059669", borderColor: "rgba(110,231,183,0.3)" }]} onPress={testAndroidNotifNow}><Ionicons name="notifications-outline" size={14} color="#fff" /><Text style={s.btnActTxt}>Anında Test</Text></TouchableOpacity><TouchableOpacity style={[s.btnSecSm, { flex: 1 }]} onPress={toggleTestAlarm}><Ionicons name="volume-high-outline" size={14} color="#CBD5E1" /><Text style={s.btnActTxt}>{testingAlarm ? "Durdur" : "Ses Önizle"}</Text></TouchableOpacity></View><View style={{ flexDirection: "row", gap: 8 }}><TouchableOpacity style={[s.btnSecSm, { flex: 1 }]} onPress={testLocalBg5s}><Ionicons name="timer-outline" size={14} color="#93C5FD" /><Text style={s.btnActTxt}>5 Sn Arka Plan</Text></TouchableOpacity><TouchableOpacity style={[s.btnSecSm, { flex: 1 }]} onPress={testServerPush5s}><Ionicons name="cloud-download-outline" size={14} color="#93C5FD" /><Text style={s.btnActTxt}>5 Sn Push</Text></TouchableOpacity></View>{!!bgTestStatus && <Text style={{ color: "#6EE7B7", fontSize: 12, fontWeight: "700", marginTop: 8 }}>{bgTestStatus}</Text>}</View>)}</View><Text style={s.secTitle}>Yedekleme & Güncelleme</Text><View style={s.subBox}><View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}><TouchableOpacity style={[s.btnPriSm, { flex: 1 }]} onPress={handleExportBackup}><Ionicons name="cloud-upload-outline" size={15} color="#fff" /><Text style={s.btnActTxt}>Yedeği İndir</Text></TouchableOpacity><TouchableOpacity style={[s.btnSecSm, { flex: 1 }]} onPress={handleImportBackup}><Ionicons name="cloud-download-outline" size={15} color="#CBD5E1" /><Text style={s.btnActTxt}>Yedeği Yükle</Text></TouchableOpacity></View><TouchableOpacity style={[s.btnSecSm, { paddingVertical: 11 }]} onPress={() => checkForUpdate(false)} disabled={checkingUpdate}><Ionicons name="refresh-circle-outline" size={16} color="#93C5FD" /><Text style={s.btnActTxt}>{checkingUpdate ? "Kontrol Ediliyor..." : "Güncellemeleri Kontrol Et"}</Text></TouchableOpacity>{!!backupStatus && <Text style={{ color: "#93C5FD", fontSize: 12, marginTop: 8 }}>{backupStatus}</Text>}{!!updateStatus && <Text style={{ color: "#93C5FD", fontSize: 12, marginTop: 6 }}>{updateStatus}</Text>}</View><Text style={s.secTitle}>Sistem & Güvenlik</Text><View style={s.subBox}><View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}><View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Ionicons name="shield-checkmark-outline" size={15} color="#10B981" /><Text style={[s.label, { marginBottom: 0 }]}>Sunucu & Bağlantı Sağlığı</Text></View><TouchableOpacity onPress={checkHealth} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}><Ionicons name="refresh" size={13} color="#60A5FA" /><Text style={{ color: "#60A5FA", fontSize: 12, fontWeight: "700" }}>Yenile</Text></TouchableOpacity></View><Text style={{ color: "#F8FAFC", fontSize: 12, fontWeight: "700" }}>{healthInfo?.msg || "Kontrol ediliyor..."}</Text><Text style={{ color: "#94A3B8", fontSize: 11, marginTop: 3 }}>{healthInfo?.bg || ""}</Text><Text style={{ color: "#64748B", fontSize: 10, marginTop: 4 }}>Kamera ve mikrofon izinleri sistem seviyesinde kapalıdır.</Text><TouchableOpacity style={[s.subActionBtn, { marginTop: 12, paddingVertical: 11, borderColor: "rgba(244,63,94,0.3)", backgroundColor: "rgba(244,63,94,0.08)" }]} onPress={handleWipeAllData}><Ionicons name="trash-outline" size={14} color="#FDA4AF" /><Text style={{ color: "#FDA4AF", fontSize: 12, fontWeight: "700" }}>Tüm Verilerimi Sil</Text></TouchableOpacity></View><View style={{ flexDirection: "row", gap: 10, marginTop: 6 }}><TouchableOpacity style={[s.btnGlass, { flex: 1 }]} onPress={() => closeSettingsRef.current()}><Text style={s.btnTxt}>İptal</Text></TouchableOpacity><TouchableOpacity style={[s.btnPri, { flex: 1 }]} onPress={saveAppSettings}><Text style={s.btnTxt}>Kaydet</Text></TouchableOpacity></View></ScrollView></Animated.View></KeyboardAvoidingView></Modal>); })()}</View>);}