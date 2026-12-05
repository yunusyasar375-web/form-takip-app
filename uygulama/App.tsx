import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Animated, AppState, KeyboardAvoidingView, Linking, Modal,
  PanResponder, Platform, RefreshControl, ScrollView, StatusBar, StyleSheet, Switch,
  Text, TextInput, TouchableOpacity, Vibration, View
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import * as DocumentPicker from 'expo-document-picker';
import Constants from 'expo-constants';
import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import { File, Paths } from 'expo-file-system';
import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';

const API_URL = 'https://form-takip.yunusyasar375.workers.dev';
const BG_TASK = 'FORM_TAKIP_BG_CHECK';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true,
  }),
});

type SoundSourceType = 'system' | 'file' | 'tone' | 'url';
type RepeatOption = 'daily' | 'every_week' | 'n_weeks';
type FilterType = 'ALL' | 'OPEN' | 'CLOSED' | 'ERROR';

interface AppSettings {
  globalAlarm: boolean; localNotifEnabled: boolean; respectSilentMode: boolean;
  soundSource: SoundSourceType; customFileName: string; customFileUri: string; customUrl: string;
  toneHz: number; tonePulseMs: number; toneContinuous: boolean; alarmVolume: number;
  vibEnabled: boolean; vibDurationMs: number; vibGapMs: number;
  ntfyTopic: string; ntfyPriority: number; defaultNotifTitle: string; defaultNotifBody: string;
}

interface FormItem {
  id: string; name: string; url: string; start_time: string; end_time: string;
  interval_minutes: number; repeat_type: 'daily' | 'weekly'; week_interval: number;
  days_of_week: string; anchor_date?: string; is_paused: number; snoozed_date: string | null;
  notify_on_open: number; alarm_on_open: number; notify_on_error: number;
  notify_on_closed?: number; notify_once_when_open?: number;
  custom_title?: string; custom_body?: string;
  last_status: 'UNKNOWN' | 'OPEN' | 'CLOSED' | 'ERROR'; last_message: string; last_checked_at: string | null;
}

const DEFAULT_SETTINGS: AppSettings = {
  globalAlarm: true, localNotifEnabled: true, respectSilentMode: true,
  soundSource: 'tone', customFileName: '', customFileUri: '', customUrl: '',
  toneHz: 880, tonePulseMs: 250, toneContinuous: false, alarmVolume: 1.0,
  vibEnabled: true, vibDurationMs: 400, vibGapMs: 400,
  ntfyTopic: '', ntfyPriority: 5, defaultNotifTitle: '', defaultNotifBody: '',
};

const DAY_NAMES = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function getLocalToday(): string {
  const off = -new Date().getTimezoneOffset();
  return new Date(Date.now() + off * 60000).toISOString().slice(0, 10);
}

function getMondayMs(y: number, m: number, d: number): number {
  const dt = new Date(Date.UTC(y, m, d));
  const dow = dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
  return dt.getTime();
}

function isFormInScheduleNow(f: FormItem): boolean {
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  const sp = String(f.start_time || '08:00').replace('.', ':').split(':').map(Number);
  const ep = String(f.end_time || '22:00').replace('.', ':').split(':').map(Number);
  const sMin = (sp[0] || 0) * 60 + (sp[1] || 0), eMin = (ep[0] || 0) * 60 + (ep[1] || 0);
  if (!(sMin <= eMin ? (mins >= sMin && mins <= eMin) : (mins >= sMin || mins <= eMin))) return false;
  if (f.repeat_type === 'weekly') {
    let days: number[] = [0, 1, 2, 3, 4, 5, 6];
    try { days = JSON.parse(f.days_of_week); } catch {}
    if (!days.includes(now.getDay())) return false;
    if ((f.week_interval || 1) > 1 && f.anchor_date) {
      const [ay, am, ad] = f.anchor_date.split('-').map(Number);
      const diffWeeks = Math.round((getMondayMs(now.getFullYear(), now.getMonth(), now.getDate()) - getMondayMs(ay, (am || 1) - 1, ad || 1)) / (7 * 86400000));
      if (diffWeeks < 0 || diffWeeks % f.week_interval !== 0) return false;
    }
  }
  return true;
}

function cleanNtfyTopic(raw: string): string {
  return (raw || '').trim().replace(/^https?:\/\/ntfy\.sh\//i, '').replace(/^\/+|\/+$/g, '');
}

function formatNotifText(tpl: string | undefined, globalTpl: string | undefined, fallback: string, name: string, statusMsg: string): string {
  const raw = (tpl || '').trim() || (globalTpl || '').trim();
  if (!raw) return fallback;
  return raw.replace(/\{ad\}/gi, name).replace(/\{durum\}/gi, statusMsg);
}

function buildCustomToneBytes(freqHz: number, pulseMs: number, continuous: boolean): Uint8Array {
  const sr = 22050, n = sr * 2, bytes = new Uint8Array(44 + n * 2), view = new DataView(bytes.buffer);
  const wStr = (off: number, str: string) => { for (let i = 0; i < str.length; i++) bytes[off + i] = str.charCodeAt(i); };
  wStr(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); wStr(8, 'WAVE');
  wStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sr, true); view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  wStr(36, 'data'); view.setUint32(40, n * 2, true);
  const period = Math.max(1, Math.round((sr * Math.max(80, pulseMs)) / 1000) * 2);
  const hz = Math.max(150, Math.min(3000, freqHz || 880));
  for (let i = 0; i < n; i++) {
    const on = continuous || (i % period) < period / 2;
    const sample = on ? Math.sin((2 * Math.PI * hz * i) / sr) * 26000 : 0;
    view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(sample))), true);
  }
  return bytes;
}

async function generateToneFile(hz: number, pulseMs: number, continuous: boolean): Promise<string> {
  const file = new File(Paths.document, 'user_custom_tone.wav');
  if (!file.exists) file.create();
  await file.write(buildCustomToneBytes(hz, pulseMs, continuous));
  return file.uri;
}

TaskManager.defineTask(BG_TASK, async () => {
  try {
    const cid = await AsyncStorage.getItem('@cid');
    if (!cid) return BackgroundTask.BackgroundTaskResult.Success;
    const res = await fetch(API_URL + '/api/forms?clientId=' + encodeURIComponent(cid));
    if (!res.ok) return BackgroundTask.BackgroundTaskResult.Failed;
    const data = await res.json();
    const list: FormItem[] = data.forms || [];
    const sRaw = await AsyncStorage.getItem('@settings_v5');
    const cfg: AppSettings = sRaw ? { ...DEFAULT_SETTINGS, ...JSON.parse(sRaw) } : DEFAULT_SETTINGS;
    if (!cfg.localNotifEnabled) return BackgroundTask.BackgroundTaskResult.Success;
    const today = getLocalToday();
    for (const f of list) {
      if (f.is_paused === 1 || f.snoozed_date === today || f.last_status !== 'OPEN') continue;
      if (f.notify_on_open !== 1 || !isFormInScheduleNow(f)) continue;
      await Notifications.scheduleNotificationAsync({
        identifier: 'BG_' + f.id + '_' + Date.now(),
        content: {
          title: formatNotifText(f.custom_title, cfg.defaultNotifTitle, '🚨 FORM AÇILDI: ' + f.name, f.name, f.last_message),
          body: formatNotifText(f.custom_body, cfg.defaultNotifBody, f.last_message, f.name, f.last_message),
          sound: true, priority: Notifications.AndroidNotificationPriority.MAX,
        },
        trigger: Platform.OS === 'android' ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: 'form-alarm-max' } : null,
      });
    }
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch { return BackgroundTask.BackgroundTaskResult.Failed; }
});

export default function App() {
  const clientIdRef = useRef<string>('default');
  const pushTokenRef = useRef<string | null>(null);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const dismissedRef = useRef<Record<string, boolean>>({});
  const lastAlertAtRef = useRef<Record<string, number>>({});
  const vibTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sysNotifTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const testTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settingsScrollRef = useRef<ScrollView>(null);
  const formScrollRef = useRef<ScrollView>(null);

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
        if (g.dy > 65 || g.vy > 0.5) {
          Animated.timing(anim, { toValue: 650, duration: 170, useNativeDriver: true }).start(() => {
            anim.setValue(0); closeFn.current();
          });
        } else Animated.spring(anim, { toValue: 0, useNativeDriver: true }).start();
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

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [testingAlarm, setTestingAlarm] = useState(false);
  const [notifTestStatus, setNotifTestStatus] = useState('');
  const [ntfyStatus, setNtfyStatus] = useState('');
  const [alarmForm, setAlarmForm] = useState<FormItem | null>(null);

  const fallbackPlayer = useAudioPlayer(require('./assets/alarm_siren.wav'));
  const customPlayer = useAudioPlayer(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [fName, setFName] = useState('');
  const [fUrl, setFUrl] = useState('');
  const [fStart, setFStart] = useState('08:00');
  const [fEnd, setFEnd] = useState('22:00');
  const [activePicker, setActivePicker] = useState<'start' | 'end' | null>(null);
  const [fInterval, setFInterval] = useState('5');
  const [fRepeatOpt, setFRepeatOpt] = useState<RepeatOption>('daily');
  const [fWeekInt, setFWeekInt] = useState('2');
  const [fDays, setFDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [fNotifyOpen, setFNotifyOpen] = useState(true);
  const [fAlarmOpen, setFAlarmOpen] = useState(true);
  const [fNotifyErr, setFNotifyErr] = useState(false);
  const [fNotifyClosed, setFNotifyClosed] = useState(true);
  const [fNotifyOnce, setFNotifyOnce] = useState(false);
  const [fCustomTitle, setFCustomTitle] = useState('');
  const [fCustomBody, setFCustomBody] = useState('');

  useEffect(() => {
    initApp();
    const timer = setInterval(() => { refreshForms(); }, 20000);
    const appSub = AppState.addEventListener('change', (state) => { if (state === 'active') refreshForms(); });
    return () => { clearInterval(timer); if (toastTimerRef.current) clearTimeout(toastTimerRef.current); appSub.remove(); stopAllEffects(); };
  }, []);

  function showToast(text: string, color: string) {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setCheckToast({ text, color });
    toastTimerRef.current = setTimeout(() => setCheckToast(null), 4500);
  }

  async function applyAudioMode(respectSilent: boolean) {
    try { await setAudioModeAsync({ playsInSilentMode: !respectSilent, shouldPlayInBackground: true, interruptionMode: 'doNotMix' }); } catch {}
  }

  async function initApp() {
    let cid = await AsyncStorage.getItem('@cid');
    if (!cid) { cid = 'u_' + Math.random().toString(36).slice(2) + Date.now().toString(36); await AsyncStorage.setItem('@cid', cid); }
    clientIdRef.current = cid;
    const sRaw = await AsyncStorage.getItem('@settings_v5');
    let loaded = DEFAULT_SETTINGS;
    if (sRaw) loaded = { ...DEFAULT_SETTINGS, ...JSON.parse(sRaw) };
    settingsRef.current = loaded; setSettings(loaded);
    await applyAudioMode(loaded.respectSilentMode);
    await setupLocalNotifications();
    try { const reg = await TaskManager.isTaskRegisteredAsync(BG_TASK); if (!reg) await BackgroundTask.registerTaskAsync(BG_TASK, { minimumInterval: 15 }); } catch {}
    try {
      if (String(Constants.executionEnvironment) !== 'storeClient' && Device.isDevice) {
        const pid = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
        if (pid) {
          const tk = await Notifications.getExpoPushTokenAsync({ projectId: pid });
          if (tk?.data) {
            pushTokenRef.current = tk.data;
            fetch(API_URL + '/api/push-token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: cid, pushToken: tk.data }) }).catch(() => {});
          }
        }
      }
    } catch {}
    await refreshForms(cid);
    setLoading(false);
  }

  async function setupLocalNotifications() {
    try {
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('form-status', { name: 'Form Durum Bildirimi', importance: Notifications.AndroidImportance.DEFAULT });
        await Notifications.setNotificationChannelAsync('form-alarm-max', {
          name: 'Form Açıldı Alarmı', importance: Notifications.AndroidImportance.MAX,
          sound: 'default', vibrationPattern: [0, 400, 200, 400], bypassDnd: true,
          lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        });
      }
      if (Device.isDevice) {
        const { status } = await Notifications.getPermissionsAsync();
        if (status !== 'granted') await Notifications.requestPermissionsAsync();
      }
    } catch {}
  }

  async function refreshForms(cidOverride?: string, skipAlerts = false) {
    try {
      let cid = cidOverride || clientIdRef.current;
      if (cid === 'default') { const saved = await AsyncStorage.getItem('@cid'); if (saved) { cid = saved; clientIdRef.current = saved; } }
      const res = await fetch(`${API_URL}/api/forms?clientId=${encodeURIComponent(cid)}`);
      if (!res.ok) return;
      const data = await res.json();
      const list: FormItem[] = data.forms || [];
      setForms(list);

      const today = getLocalToday(), nowMs = Date.now();
      list.forEach((f) => {
        if (f.last_status !== 'OPEN' || f.snoozed_date === today || !isFormInScheduleNow(f)) {
          delete dismissedRef.current[f.id];
          if (f.last_status !== 'OPEN' || f.snoozed_date === today) delete lastAlertAtRef.current[f.id];
        }
      });
      if (skipAlerts) return;

      const cfg = settingsRef.current;
      for (const f of list) {
        if (f.is_paused === 1 || f.snoozed_date === today || f.last_status !== 'OPEN') continue;
        if (!isFormInScheduleNow(f)) continue;
        const lastAlert = lastAlertAtRef.current[f.id] || 0;
        const intervalMs = Math.max(1, f.interval_minutes || 5) * 60000;
        if (f.notify_once_when_open === 1) {
          if (lastAlert > 0 || dismissedRef.current[f.id]) continue;
        } else {
          if (lastAlert > 0 && nowMs - lastAlert < intervalMs - 5000) continue;
          if (lastAlert > 0 && nowMs - lastAlert >= intervalMs - 5000) delete dismissedRef.current[f.id];
          if (dismissedRef.current[f.id]) continue;
        }
        lastAlertAtRef.current[f.id] = nowMs;
        if (cfg.globalAlarm && f.alarm_on_open === 1) { setAlarmForm(f); await startAlarm(cfg, f); }
        if (cfg.localNotifEnabled && f.notify_on_open === 1) await sendLocalAlert(f);
        break;
      }
    } catch {}
  }

  async function onPullRefresh() {
    setRefreshing(true);
    await refreshForms(undefined, true);
    setRefreshing(false);
  }

  async function sendLocalAlert(f: FormItem) {
    try {
      const cfg = settingsRef.current;
      const title = formatNotifText(f.custom_title, cfg.defaultNotifTitle, `🚨 FORM AÇILDI: ${f.name}`, f.name, f.last_message);
      const body = formatNotifText(f.custom_body, cfg.defaultNotifBody, f.last_message, f.name, f.last_message);
      await Notifications.scheduleNotificationAsync({
        identifier: 'OPEN_' + f.id + '_' + Date.now(),
        content: { title, body, sound: true, priority: Notifications.AndroidNotificationPriority.MAX },
        trigger: Platform.OS === 'android' ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: 'form-alarm-max' } : null,
      });
    } catch {}
  }

  async function testLocalNotification() {
    try {
      if (Device.isDevice) {
        const { status } = await Notifications.getPermissionsAsync();
        if (status !== 'granted') {
          const req = await Notifications.requestPermissionsAsync();
          if (req.status !== 'granted') { setNotifTestStatus('❌ Bildirim izni kapalı!'); return; }
        }
      }
      const title = formatNotifText(settings.defaultNotifTitle, '', '🚨 Örnek Form AÇILDI!', 'Örnek Form', 'Açık: Yanıt kabul ediyor');
      const body = formatNotifText(settings.defaultNotifBody, '', 'Bu bir bildirim testidir. Metin böyle görünecek.', 'Örnek Form', 'Açık: Yanıt kabul ediyor');
      await Notifications.scheduleNotificationAsync({
        identifier: 'TEST_' + Date.now(),
        content: { title, body, sound: true, priority: Notifications.AndroidNotificationPriority.MAX },
        trigger: Platform.OS === 'android' ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: 'form-alarm-max' } : null,
      });
      try { Vibration.vibrate(120); } catch {}
      setNotifTestStatus('✅ Test bildirimi gönderildi! Ekranın üstünde görünmeli.');
    } catch (e: any) { setNotifTestStatus('❌ Hata: ' + (e?.message || '')); }
  }

  function stopAllAudio() {
    [fallbackPlayer, customPlayer].forEach((p) => { try { p.pause(); p.seekTo(0); } catch {} });
    if (sysNotifTimerRef.current) { clearInterval(sysNotifTimerRef.current); sysNotifTimerRef.current = null; }
  }
  function stopVibration() { if (vibTimerRef.current) { clearInterval(vibTimerRef.current); vibTimerRef.current = null; } try { Vibration.cancel(); } catch {} }
  function stopAllEffects() { if (testTimerRef.current) { clearTimeout(testTimerRef.current); testTimerRef.current = null; } setTestingAlarm(false); stopAllAudio(); stopVibration(); }

  function startVibration(cfg: AppSettings) {
    stopVibration(); if (!cfg.vibEnabled) return;
    const dur = Math.max(50, Math.min(3000, Number(cfg.vibDurationMs) || 400)), gap = Math.max(100, Math.min(5000, Number(cfg.vibGapMs) || 400));
    const pulse = () => { try { Vibration.vibrate(Platform.OS === 'android' ? dur : 400); } catch {} };
    pulse(); vibTimerRef.current = setInterval(pulse, dur + gap);
  }

  async function resolveSoundUri(cfg: AppSettings): Promise<string | null> {
    try {
      if (cfg.soundSource === 'file') {
        if (cfg.customFileName) { const f = new File(Paths.document, cfg.customFileName); if (f.exists) return f.uri; }
        return cfg.customFileUri || null;
      }
      if (cfg.soundSource === 'url') return cfg.customUrl.trim() || null;
      if (cfg.soundSource === 'tone') return await generateToneFile(cfg.toneHz, cfg.tonePulseMs, cfg.toneContinuous);
      return null;
    } catch { return null; }
  }

  async function startAlarm(cfg: AppSettings, f?: FormItem) {
    stopAllAudio(); await applyAudioMode(cfg.respectSilentMode);
    if (cfg.soundSource === 'system') {
      const pingSystem = () => {
        Notifications.scheduleNotificationAsync({
          content: {
            title: f ? formatNotifText(f.custom_title, cfg.defaultNotifTitle, `🔔 ${f.name} AÇILDI`, f.name, f.last_message) : '🔔 Sistem Ses Testi',
            body: f ? formatNotifText(f.custom_body, cfg.defaultNotifBody, 'Alarm aktif', f.name, f.last_message) : 'Alarm aktif',
            sound: true,
          },
          trigger: Platform.OS === 'android' ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: 'form-alarm-max' } : null,
        }).catch(() => {});
      };
      pingSystem(); sysNotifTimerRef.current = setInterval(pingSystem, 3500);
    } else {
      const uri = await resolveSoundUri(cfg);
      try {
        if (uri) { customPlayer.replace({ uri }); customPlayer.loop = true; customPlayer.volume = cfg.alarmVolume; customPlayer.play(); }
        else { fallbackPlayer.loop = true; fallbackPlayer.volume = cfg.alarmVolume; fallbackPlayer.play(); }
      } catch { try { fallbackPlayer.loop = true; fallbackPlayer.volume = cfg.alarmVolume; fallbackPlayer.play(); } catch {} }
    }
    startVibration(cfg);
  }

  function stopAlarm() { stopAllEffects(); if (alarmForm) dismissedRef.current[alarmForm.id] = true; setAlarmForm(null); }

  async function snoozeForm(id: string) {
    stopAllEffects(); setAlarmForm(null); setBusyId(id);
    try { await fetch(`${API_URL}/api/forms/${id}/snooze`, { method: 'POST' }); await refreshForms(undefined, true); showToast('😴 Form bugünlük ertelendi.', '#8b5cf6'); }
    finally { setBusyId(null); }
  }

  async function unsnoozeForm(id: string) {
    delete dismissedRef.current[id]; delete lastAlertAtRef.current[id]; setBusyId(id);
    try { await fetch(`${API_URL}/api/forms/${id}/unsnooze`, { method: 'POST' }); await refreshForms(undefined, true); showToast('▶️ Erteleme kaldırıldı, form tekrar aktif!', '#3b82f6'); }
    finally { setBusyId(null); }
  }

  async function toggleTestAlarm() {
    if (testingAlarm) { stopAllEffects(); return; }
    setTestingAlarm(true); await startAlarm(settings);
    testTimerRef.current = setTimeout(() => { stopAllEffects(); }, 3500);
  }

  async function pickAudioFromDevice() {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: ['audio/*', 'application/ogg'], copyToCacheDirectory: true });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      const ext = (asset.name || 'alarm.mp3').split('.').pop() || 'mp3';
      const targetName = 'user_alarm_audio.' + ext.replace(/[^a-zA-Z0-9]/g, '');
      let finalUri = asset.uri;
      try { const src = new File(asset.uri), dst = new File(Paths.document, targetName); if (dst.exists) await dst.delete(); await src.copy(dst); finalUri = dst.uri; } catch {}
      setSettings((prev) => ({ ...prev, soundSource: 'file', customFileName: targetName, customFileUri: finalUri }));
      Alert.alert('Ses Seçildi', `"${asset.name}" alarm sesi olarak seçildi.`);
    } catch (e: any) { Alert.alert('Hata', 'Ses seçilemedi: ' + (e?.message || '')); }
  }

  function openNewModal() {
    formDragY.setValue(0); setEditId(null); setFName(''); setFUrl(''); setFStart('08:00'); setFEnd('22:00'); setActivePicker(null);
    setFInterval('5'); setFRepeatOpt('daily'); setFWeekInt('2'); setFDays([1, 2, 3, 4, 5]);
    setFNotifyOpen(true); setFAlarmOpen(true); setFNotifyErr(false); setFNotifyClosed(true); setFNotifyOnce(false);
    setFCustomTitle(''); setFCustomBody(''); setModalOpen(true);
  }

  function openEditModal(f: FormItem) {
    formDragY.setValue(0); setEditId(f.id); setFName(f.name); setFUrl(f.url);
    setFStart(String(f.start_time || '08:00').replace('.', ':')); setFEnd(String(f.end_time || '22:00').replace('.', ':'));
    setActivePicker(null); setFInterval(String(f.interval_minutes));
    if (f.repeat_type === 'daily') setFRepeatOpt('daily');
    else if ((f.week_interval || 1) <= 1) setFRepeatOpt('every_week');
    else { setFRepeatOpt('n_weeks'); setFWeekInt(String(f.week_interval)); }
    try { setFDays(JSON.parse(f.days_of_week)); } catch { setFDays([1,2,3,4,5]); }
    setFNotifyOpen(f.notify_on_open === 1); setFAlarmOpen(f.alarm_on_open === 1);
    setFNotifyErr(f.notify_on_error === 1); setFNotifyClosed(f.notify_on_closed !== 0);
    setFNotifyOnce(f.notify_once_when_open === 1);
    setFCustomTitle(f.custom_title || ''); setFCustomBody(f.custom_body || ''); setModalOpen(true);
  }

  async function saveForm() {
    if (!fName.trim() || !fUrl.trim()) { Alert.alert('Eksik Bilgi', 'Form adı ve linki zorunludur.'); return; }
    const payload = {
      client_id: clientIdRef.current, push_token: pushTokenRef.current,
      ntfy_topic: cleanNtfyTopic(settingsRef.current.ntfyTopic), ntfy_priority: settingsRef.current.ntfyPriority,
      name: fName.trim(), url: fUrl.trim(), start_time: fStart, end_time: fEnd,
      interval_minutes: Math.max(1, Number(fInterval) || 5),
      repeat_type: fRepeatOpt === 'daily' ? 'daily' : 'weekly',
      week_interval: fRepeatOpt === 'n_weeks' ? Math.max(2, Number(fWeekInt) || 2) : 1,
      days_of_week: fDays, timezone_offset_minutes: -new Date().getTimezoneOffset(),
      notify_on_open: fNotifyOpen, alarm_on_open: fAlarmOpen, notify_on_error: fNotifyErr,
      notify_on_closed: fNotifyClosed, notify_once_when_open: fNotifyOnce,
      custom_title: fCustomTitle.trim() || settingsRef.current.defaultNotifTitle.trim(),
      custom_body: fCustomBody.trim() || settingsRef.current.defaultNotifBody.trim(),
    };
    setModalOpen(false); setLoading(true);
    try {
      const url = editId ? `${API_URL}/api/forms/${editId}` : `${API_URL}/api/forms`;
      const res = await fetch(url, { method: editId ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!res.ok) throw new Error('Sunucu hatası: ' + res.status);
      await refreshForms(undefined, true);
      showToast(editId ? '✏️ Form güncellendi.' : '✅ Yeni form eklendi ve ilk kontrol yapıldı.', '#3b82f6');
    } catch (e: any) { Alert.alert('Hata', e?.message || 'Sunucuya ulaşılamadı.'); }
    finally { setLoading(false); }
  }

  async function checkNow(id: string) {
    setBusyId(id); delete dismissedRef.current[id]; delete lastAlertAtRef.current[id];
    try {
      const res = await fetch(`${API_URL}/api/forms/${id}/check-now`, { method: 'POST' });
      const data = await res.json();
      await refreshForms(undefined, true);
      if (data?.form) {
        const f: FormItem = data.form, isSnoozed = f.snoozed_date === getLocalToday();
        if (f.last_status === 'OPEN') {
          if (isSnoozed) { try { Vibration.vibrate(45); } catch {} showToast(`🔍 ${f.name}: 🟢 AÇIK (Bugünlük erteli — susturuldu)`, '#8b5cf6'); }
          else {
            showToast(`🔍 ${f.name}: 🟢 AÇIK! Yanıt kabul ediyor.`, '#10b981');
            lastAlertAtRef.current[f.id] = Date.now();
            if (settingsRef.current.globalAlarm && f.alarm_on_open === 1) { setAlarmForm(f); await startAlarm(settingsRef.current, f); }
            if (settingsRef.current.localNotifEnabled && f.notify_on_open === 1) await sendLocalAlert(f);
          }
        } else if (f.last_status === 'CLOSED') { try { Vibration.vibrate(45); } catch {} showToast(`🔍 ${f.name}: 🟡 KAPALI (Yanıt kabul etmiyor)`, '#f59e0b'); }
        else { try { Vibration.vibrate(45); } catch {} showToast(`🔍 ${f.name}: 🔴 HATA — ${f.last_message}`, '#f43f5e'); }
      }
    } catch { showToast('❌ Kontrol başarısız.', '#f43f5e'); }
    finally { setBusyId(null); }
  }

  async function togglePause(id: string) {
    setBusyId(id);
    try { await fetch(`${API_URL}/api/forms/${id}/toggle`, { method: 'PATCH' }); await refreshForms(undefined, true); }
    finally { setBusyId(null); }
  }

  function deleteForm(id: string) {
    Alert.alert('Formu Sil', 'Bu formu takipten silmek istiyor musun?', [
      { text: 'İptal', style: 'cancel' },
      { text: 'Sil', style: 'destructive', onPress: async () => { await fetch(`${API_URL}/api/forms/${id}`, { method: 'DELETE' }); await refreshForms(undefined, true); } }
    ]);
  }

  async function saveAppSettings() {
    stopAllEffects();
    const cleaned = { ...settings, ntfyTopic: cleanNtfyTopic(settings.ntfyTopic) };
    settingsRef.current = cleaned; setSettings(cleaned);
    await AsyncStorage.setItem('@settings_v5', JSON.stringify(cleaned));
    await applyAudioMode(cleaned.respectSilentMode);
    if (cleaned.soundSource === 'tone') generateToneFile(cleaned.toneHz, cleaned.tonePulseMs, cleaned.toneContinuous).catch(() => {});
    fetch(`${API_URL}/api/sync-ntfy`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: clientIdRef.current, ntfyTopic: cleaned.ntfyTopic, ntfyPriority: cleaned.ntfyPriority }),
    }).catch(() => {});
    setSettingsOpen(false);
  }

  async function testNtfyPush() {
    const clean = cleanNtfyTopic(settings.ntfyTopic);
    if (!clean) { setNtfyStatus('❌ Önce ntfy kanal adını yazın.'); return; }
    setNtfyStatus('⏳ Gönderiliyor...');
    try {
      const title = formatNotifText(settings.defaultNotifTitle, '', 'Form Takip Testi', 'Örnek Form', 'Açık');
      const body = formatNotifText(settings.defaultNotifBody, '', 'Bağlantı başarılı!', 'Örnek Form', 'Açık');
      const rDirect = await fetch('https://ntfy.sh/', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: clean, title, message: body, priority: settings.ntfyPriority, tags: ['rotating_light'] }),
      });
      if (rDirect.ok) setNtfyStatus(`✅ ntfy kanalına gönderildi (${clean})`);
      else setNtfyStatus('❌ ntfy hata kodu: ' + rDirect.status);
    } catch (e: any) { setNtfyStatus('❌ Hata: ' + (e?.message || '')); }
  }

  function toggleDay(d: number) { setFDays((prev) => prev.includes(d) ? (prev.length > 1 ? prev.filter((x) => x !== d) : prev) : [...prev, d]); }

  function setTimePart(which: 'start' | 'end', part: 'h' | 'm', val: string) {
    const cur = which === 'start' ? fStart : fEnd;
    const [ch, cm] = cur.split(':');
    const next = part === 'h' ? `${val}:${cm || '00'}` : `${ch || '08'}:${val}`;
    if (which === 'start') setFStart(next); else setFEnd(next);
  }

  function scheduleSummary(f: FormItem) {
    const base = `${f.start_time}–${f.end_time}  •  ${f.interval_minutes} dk`;
    if (f.repeat_type === 'daily') return `${base}  •  Her gün`;
    let days: number[] = []; try { days = JSON.parse(f.days_of_week); } catch {}
    const dStr = days.map((d) => DAY_NAMES[d]).join(', ');
    return `${base}  •  ${f.week_interval > 1 ? f.week_interval + ' haftada bir' : 'Her hafta'} (${dStr})`;
  }

  closeSettingsRef.current = () => { stopAllEffects(); setSettingsOpen(false); };
  closeFormRef.current = () => { setModalOpen(false); };

  const today = getLocalToday();
  const openCnt = forms.filter((f) => f.is_paused === 0 && f.last_status === 'OPEN').length;
  const closedCnt = forms.filter((f) => f.is_paused === 0 && f.last_status === 'CLOSED').length;
  const errCnt = forms.filter((f) => f.is_paused === 0 && f.last_status === 'ERROR').length;
  const shownForms = forms.filter((f) => filter === 'ALL' ? true : (f.is_paused === 0 && f.last_status === filter));
  const pickerVal = activePicker === 'start' ? fStart : fEnd;
  const [pHour, pMin] = pickerVal.split(':');

  return (
    <View style={s.screen}>
      <StatusBar barStyle="light-content" backgroundColor="#060913" />

      {/* PREMIUM HEADER */}
      <View style={s.header}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
          <View style={s.brandIcon}><Text style={{ fontSize: 18 }}>📋</Text><View style={s.brandDot} /></View>
          <View>
            <Text style={s.title}>Form Takip</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 }}>
              <View style={s.liveDot} />
              <Text style={s.subTitle}>7/24 Akıllı İzleyici</Text>
            </View>
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TouchableOpacity style={s.btnIcon} onPress={() => { settingsDragY.setValue(0); setNtfyStatus(''); setNotifTestStatus(''); setSettingsOpen(true); }}>
            <Text style={{ fontSize: 16 }}>⚙️</Text>
          </TouchableOpacity>
          <TouchableOpacity style={s.btnPri} onPress={openNewModal}>
            <Text style={s.btnTxt}>+ Ekle</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* İNTERAKTİF ÖZET & FİLTRE ÇUBUĞU */}
      <View style={s.statsRow}>
        {([
          ['ALL', forms.length, 'Tümü', '#818cf8'],
          ['OPEN', openCnt, 'Açık', '#10b981'],
          ['CLOSED', closedCnt, 'Kapalı', '#f59e0b'],
          ['ERROR', errCnt, 'Hata', '#f43f5e'],
        ] as [FilterType, number, string, string][]).map(([key, count, label, col]) => {
          const active = filter === key;
          return (
            <TouchableOpacity
              key={key}
              onPress={() => setFilter(key)}
              style={[s.statChip, { borderColor: active ? col : '#1c2742', backgroundColor: active ? col + '20' : '#0e1424' }]}
            >
              <Text style={[s.statNum, { color: col }]}>{count}</Text>
              <Text style={[s.statLbl, active && { color: '#f8fafc' }]}>{label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {checkToast && (
        <TouchableOpacity activeOpacity={0.9} onPress={() => setCheckToast(null)} style={[s.toastBox, { borderColor: checkToast.color, backgroundColor: checkToast.color + '24' }]}>
          <Text style={{ color: '#f8fafc', fontSize: 13, fontWeight: '700' }}>{checkToast.text}</Text>
        </TouchableOpacity>
      )}

      {alarmForm && (
        <View style={s.alarmBox}>
          <View style={{ marginBottom: 12 }}>
            <Text style={{ color: '#fff', fontWeight: '900', fontSize: 16, letterSpacing: 0.3 }}>🚨 FORM AÇILDI!</Text>
            <Text style={{ color: '#ffe4e6', fontSize: 14, fontWeight: '600', marginTop: 3 }}>{alarmForm.name}</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <TouchableOpacity style={[s.alarmBtn, { backgroundColor: '#fff', flex: 1 }]} onPress={stopAlarm}><Text style={{ color: '#9f1239', fontWeight: '800', fontSize: 13 }}>🔕 Sustur</Text></TouchableOpacity>
            <TouchableOpacity style={[s.alarmBtn, { backgroundColor: '#881337', flex: 1.3 }]} onPress={() => snoozeForm(alarmForm.id)}><Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>😴 Bugünlük Ertele</Text></TouchableOpacity>
          </View>
        </View>
      )}

      <ScrollView
        contentContainerStyle={{ padding: 15, paddingBottom: 80 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor="#3b82f6" colors={['#3b82f6']} />}
      >
        {loading ? <ActivityIndicator size="large" color="#3b82f6" style={{ marginTop: 50 }} /> :
          shownForms.length === 0 ? (
            <View style={s.emptyBox}>
              <View style={s.emptyBadge}><Text style={{ fontSize: 28 }}>📋</Text></View>
              <Text style={{ color: '#f8fafc', fontSize: 17, fontWeight: '800' }}>{forms.length === 0 ? 'Takip Listesi Boş' : 'Bu Filtrede Form Yok'}</Text>
              <Text style={{ color: '#64748b', textAlign: 'center', marginTop: 6, fontSize: 13, lineHeight: 19 }}>
                {forms.length === 0 ? 'Sağ üstteki "+ Ekle" butonuna basarak Google veya Microsoft formunu ekle.' : 'Tüm formları görmek için "Tümü" kutusuna dokun.'}
              </Text>
            </View>
          ) : shownForms.map((f) => {
            const isSnoozed = f.snoozed_date === today;
            const accent = f.is_paused ? '#64748b' : isSnoozed ? '#8b5cf6' : f.last_status === 'OPEN' ? '#10b981' : f.last_status === 'CLOSED' ? '#f59e0b' : '#f43f5e';
            const badgeText = f.is_paused ? '⏸ DURDURULDU' : isSnoozed ? '😴 BUGÜN ERTELİ' : f.last_status === 'OPEN' ? '● AÇIK' : f.last_status === 'CLOSED' ? '● KAPALI' : f.last_status === 'ERROR' ? '● HATA' : '● BEKLİYOR';
            const lastTime = f.last_checked_at ? new Date(f.last_checked_at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '-';
            return (
              <View key={f.id} style={[s.card, { borderLeftColor: accent }]}>
                <View style={s.cardTop}>
                  <Text style={s.cardTitle} numberOfLines={1}>{f.name}</Text>
                  <View style={[s.badge, { backgroundColor: accent + '1f', borderColor: accent + '55' }]}>
                    <Text style={{ color: accent, fontSize: 11, fontWeight: '800' }}>{badgeText}</Text>
                  </View>
                </View>

                <Text style={s.msg}>{f.last_message}</Text>

                <View style={s.metaBar}>
                  <Text style={s.metaTxt}>🕒 {scheduleSummary(f)}</Text>
                  <Text style={s.metaTxt}>Son: {lastTime}</Text>
                </View>

                <View style={s.actRowPrimary}>
                  <TouchableOpacity style={[s.btnPriSm, { flex: 1.2 }]} onPress={() => checkNow(f.id)} disabled={busyId === f.id}>
                    <Text style={s.btnActTxt}>{busyId === f.id ? '⏳ Kontrol...' : '🔍 Şimdi Kontrol Et'}</Text>
                  </TouchableOpacity>
                  {isSnoozed ? (
                    <TouchableOpacity style={[s.btnSecSm, { flex: 1, borderColor: '#8b5cf666', backgroundColor: '#8b5cf622' }]} onPress={() => unsnoozeForm(f.id)}>
                      <Text style={[s.btnActTxt, { color: '#ddd6fe' }]}>▶️ Çalıştır</Text>
                    </TouchableOpacity>
                  ) : f.last_status === 'OPEN' && !f.is_paused ? (
                    <TouchableOpacity style={[s.btnSecSm, { flex: 1, borderColor: '#8b5cf644' }]} onPress={() => snoozeForm(f.id)}>
                      <Text style={s.btnActTxt}>😴 Ertele</Text>
                    </TouchableOpacity>
                  ) : null}
                  <TouchableOpacity style={s.btnSecSm} onPress={() => Linking.openURL(f.url).catch(() => {})}>
                    <Text style={s.btnActTxt}>🔗 Aç</Text>
                  </TouchableOpacity>
                </View>

                <View style={s.actRowSub}>
                  <TouchableOpacity style={s.subActionBtn} onPress={() => togglePause(f.id)}><Text style={s.subActionTxt}>{f.is_paused ? '▶️ Devam Et' : '⏸ Durdur'}</Text></TouchableOpacity>
                  <TouchableOpacity style={s.subActionBtn} onPress={() => openEditModal(f)}><Text style={s.subActionTxt}>✏️ Düzenle</Text></TouchableOpacity>
                  <TouchableOpacity style={[s.subActionBtn, { borderColor: '#f43f5e33' }]} onPress={() => deleteForm(f.id)}><Text style={[s.subActionTxt, { color: '#fda4af' }]}>🗑 Sil</Text></TouchableOpacity>
                </View>
              </View>
            );
          })}
      </ScrollView>

      {/* FORM EKLE / DÜZENLE MODAL */}
      <Modal visible={modalOpen} animationType="slide" transparent onRequestClose={() => closeFormRef.current()}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={s.modalBg}>
          <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={() => closeFormRef.current()} />
          <Animated.View style={[s.modalSheet, { transform: [{ translateY: formDragY }] }]}>
            <View {...formPan.panHandlers} style={s.dragHeader}>
              <View style={s.dragPill} />
              <View style={s.modalTitleRow}>
                <Text style={s.modalTitle}>{editId ? '✏️ Formu Düzenle' : '➕ Yeni Form Ekle'}</Text>
                <TouchableOpacity style={s.closeX} onPress={() => closeFormRef.current()}><Text style={{ color: '#94a3b8', fontWeight: '800', fontSize: 15 }}>✕</Text></TouchableOpacity>
              </View>
            </View>
            <ScrollView ref={formScrollRef} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 36 }}>
              <Text style={s.label}>Form Adı (Hatırlatıcı İsim)</Text>
              <TextInput style={s.input} value={fName} onChangeText={setFName} placeholder="Örn: KYK Burs Formu" placeholderTextColor="#475569" />
              <Text style={s.label}>Google veya Microsoft Form Linki</Text>
              <TextInput style={s.input} value={fUrl} onChangeText={setFUrl} placeholder="https://docs.google.com/forms/... veya forms.cloud.microsoft/..." placeholderTextColor="#475569" autoCapitalize="none" />

              <View style={{ flexDirection: 'row', gap: 10, marginBottom: 12 }}>
                <TouchableOpacity style={[s.timeBtn, activePicker === 'start' && s.pillAct]} onPress={() => setActivePicker(activePicker === 'start' ? null : 'start')}>
                  <Text style={s.timeLbl}>Başlangıç</Text><Text style={s.timeVal}>🕒 {fStart}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[s.timeBtn, activePicker === 'end' && s.pillAct]} onPress={() => setActivePicker(activePicker === 'end' ? null : 'end')}>
                  <Text style={s.timeLbl}>Bitiş</Text><Text style={s.timeVal}>🕒 {fEnd}</Text>
                </TouchableOpacity>
              </View>

              {activePicker && (
                <View style={s.pickerBox}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <Text style={{ color: '#93c5fd', fontSize: 13, fontWeight: '700' }}>{activePicker === 'start' ? 'Başlangıç Saati' : 'Bitiş Saati'} ({pickerVal})</Text>
                    <TouchableOpacity style={[s.btnPriSm, { paddingHorizontal: 14, paddingVertical: 6 }]} onPress={() => setActivePicker(null)}><Text style={s.btnActTxt}>Tamam</Text></TouchableOpacity>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 10, height: 165 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={[s.label, { textAlign: 'center' }]}>Saat</Text>
                      <ScrollView nestedScrollEnabled style={s.wheelCol}>
                        {HOURS.map((h) => (<TouchableOpacity key={h} style={[s.wheelItem, pHour === h && s.wheelAct]} onPress={() => setTimePart(activePicker, 'h', h)}><Text style={[s.wheelTxt, pHour === h && { color: '#fff', fontWeight: '800' }]}>{h}</Text></TouchableOpacity>))}
                      </ScrollView>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[s.label, { textAlign: 'center' }]}>Dakika</Text>
                      <ScrollView nestedScrollEnabled style={s.wheelCol}>
                        {MINUTES.map((m) => (<TouchableOpacity key={m} style={[s.wheelItem, pMin === m && s.wheelAct]} onPress={() => setTimePart(activePicker, 'm', m)}><Text style={[s.wheelTxt, pMin === m && { color: '#fff', fontWeight: '800' }]}>{m}</Text></TouchableOpacity>))}
                      </ScrollView>
                    </View>
                  </View>
                </View>
              )}

              <Text style={s.label}>Kontrol Sıklığı (Dakika)</Text>
              <View style={{ flexDirection: 'row', gap: 6, marginBottom: 8 }}>
                {['1', '3', '5', '15', '30'].map((m) => (
                  <TouchableOpacity key={m} style={[s.pill, { flex: 1, alignItems: 'center' }, fInterval === m && s.pillAct]} onPress={() => setFInterval(m)}>
                    <Text style={s.btnTxtSm}>{m} dk</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TextInput style={s.input} value={fInterval} onChangeText={setFInterval} keyboardType="numeric" placeholder="Özel dakika" placeholderTextColor="#475569" />

              <Text style={s.label}>Tekrarlama Düzeni</Text>
              <View style={{ flexDirection: 'row', gap: 6, marginBottom: 12 }}>
                {([['daily', 'Her Gün'], ['every_week', 'Her Hafta'], ['n_weeks', 'X Haftada Bir']] as [RepeatOption, string][]).map(([k, lbl]) => (
                  <TouchableOpacity key={k} style={[s.pill, { flex: 1, alignItems: 'center' }, fRepeatOpt === k && s.pillAct]} onPress={() => setFRepeatOpt(k)}><Text style={s.btnTxtSm}>{lbl}</Text></TouchableOpacity>
                ))}
              </View>

              {fRepeatOpt !== 'daily' && (
                <View style={s.subBox}>
                  {fRepeatOpt === 'n_weeks' && (<><Text style={s.label}>Kaç Haftada Bir? (3 haftada bir için 3)</Text><TextInput style={s.input} value={fWeekInt} onChangeText={setFWeekInt} keyboardType="numeric" /></>)}
                  <Text style={s.label}>Hangi Günler Kontrol Edilsin?</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {DAY_ORDER.map((d) => (<TouchableOpacity key={d} style={[s.pill, fDays.includes(d) && s.pillAct]} onPress={() => toggleDay(d)}><Text style={s.btnTxtSm}>{DAY_NAMES[d]}</Text></TouchableOpacity>))}
                  </View>
                </View>
              )}

              <View style={s.subBox}>
                <Text style={s.label}>🔔 Bu Forma Özel Bildirim Metni (İsteğe Bağlı)</Text>
                <Text style={{ color: '#64748b', fontSize: 11, marginBottom: 8 }}>Metinde {'{ad}'} ve {'{durum}'} kullanabilirsin.</Text>
                <TextInput style={s.input} value={fCustomTitle} onChangeText={setFCustomTitle} placeholder="Özel Başlık (Örn: 🚨 {ad} AÇILDI!)" placeholderTextColor="#475569" onFocus={() => setTimeout(() => formScrollRef.current?.scrollToEnd({ animated: true }), 180)} />
                <TextInput style={[s.input, { marginBottom: 0 }]} value={fCustomBody} onChangeText={setFCustomBody} placeholder="Özel Mesaj (Örn: Hemen başvur! {durum})" placeholderTextColor="#475569" onFocus={() => setTimeout(() => formScrollRef.current?.scrollToEnd({ animated: true }), 180)} />
              </View>

              <View style={s.swRow}><Text style={s.swTxt}>Form açılınca bildirim gönder</Text><Switch value={fNotifyOpen} onValueChange={setFNotifyOpen} trackColor={{ true: '#2563eb' }} /></View>
              <View style={s.swRow}><Text style={s.swTxt}>Form açılınca alarm çal</Text><Switch value={fAlarmOpen} onValueChange={setFAlarmOpen} trackColor={{ true: '#2563eb' }} /></View>
              <View style={s.swRow}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={s.swTxt}>Açıkken sadece 1 kez uyar</Text>
                  <Text style={{ color: '#64748b', fontSize: 11, marginTop: 2 }}>
                    {fNotifyOnce ? '🟢 İşaretli: Açılınca 1 kez uyarır, tekrar etmez.' : `⚪ İşaretsiz: Saat aralığında açık kaldıkça her ${Math.max(1, Number(fInterval) || 5)} dk'da bir uyarır.`}
                  </Text>
                </View>
                <Switch value={fNotifyOnce} onValueChange={setFNotifyOnce} trackColor={{ true: '#2563eb' }} />
              </View>
              <View style={s.swRow}><Text style={s.swTxt}>Kapalı / durum değişiminde de bildir</Text><Switch value={fNotifyClosed} onValueChange={setFNotifyClosed} trackColor={{ true: '#2563eb' }} /></View>
              <View style={[s.swRow, { borderBottomWidth: 0 }]}><Text style={s.swTxt}>Hata durumunda bildir</Text><Switch value={fNotifyErr} onValueChange={setFNotifyErr} trackColor={{ true: '#2563eb' }} /></View>

              <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
                <TouchableOpacity style={[s.btnGlass, { flex: 1, alignItems: 'center' }]} onPress={() => closeFormRef.current()}><Text style={s.btnTxt}>İptal</Text></TouchableOpacity>
                <TouchableOpacity style={[s.btnPri, { flex: 1, alignItems: 'center' }]} onPress={saveForm}><Text style={s.btnTxt}>Kaydet</Text></TouchableOpacity>
              </View>
            </ScrollView>
          </Animated.View>
        </KeyboardAvoidingView>
      </Modal>

      {/* AYARLAR MODAL */}
      <Modal visible={settingsOpen} animationType="slide" transparent onRequestClose={() => closeSettingsRef.current()}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={s.modalBg}>
          <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={() => closeSettingsRef.current()} />
          <Animated.View style={[s.modalSheet, { transform: [{ translateY: settingsDragY }] }]}>
            <View {...settingsPan.panHandlers} style={s.dragHeader}>
              <View style={s.dragPill} />
              <View style={s.modalTitleRow}>
                <Text style={s.modalTitle}>⚙️ Ses, Titreşim & Bildirim</Text>
                <TouchableOpacity style={s.closeX} onPress={() => closeSettingsRef.current()}><Text style={{ color: '#94a3b8', fontWeight: '800', fontSize: 15 }}>✕</Text></TouchableOpacity>
              </View>
            </View>
            <ScrollView ref={settingsScrollRef} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 36 }}>
              <View style={s.swRow}><Text style={s.swTxt}>Sesli Alarm Özelliği</Text><Switch value={settings.globalAlarm} onValueChange={(v) => setSettings({ ...settings, globalAlarm: v })} trackColor={{ true: '#2563eb' }} /></View>
              <View style={s.swRow}>
                <View style={{ flex: 1, paddingRight: 10 }}><Text style={s.swTxt}>Sessiz Modda Sadece Titreşim</Text><Text style={{ color: '#64748b', fontSize: 11 }}>Telefon sessizdeyse sesi keser, titreşim çalışır</Text></View>
                <Switch value={settings.respectSilentMode} onValueChange={(v) => setSettings({ ...settings, respectSilentMode: v })} trackColor={{ true: '#2563eb' }} />
              </View>
              <View style={s.swRow}><Text style={s.swTxt}>Bildirim Uyarısı</Text><Switch value={settings.localNotifEnabled} onValueChange={(v) => setSettings({ ...settings, localNotifEnabled: v })} trackColor={{ true: '#2563eb' }} /></View>

              <Text style={[s.label, { marginTop: 14 }]}>Alarm Sesi Kaynağını Seç</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                {([['system', '🔔 Sistem Sesi'], ['file', '📂 Telefondan'], ['tone', '🎛️ Kendi Tonun'], ['url', '🔗 Link']] as [SoundSourceType, string][]).map(([k, lbl]) => (
                  <TouchableOpacity key={k} style={[s.pill, { minWidth: '47%', flex: 1, alignItems: 'center' }, settings.soundSource === k && s.pillAct]} onPress={() => setSettings({ ...settings, soundSource: k })}><Text style={s.btnTxtSm}>{lbl}</Text></TouchableOpacity>
                ))}
              </View>

              {settings.soundSource === 'system' && (<View style={s.subBox}><Text style={{ color: '#cbd5e1', fontSize: 12 }}>🔔 Telefonunun kendi varsayılan bildirim/zil sesini çalar.</Text></View>)}
              {settings.soundSource === 'file' && (
                <View style={s.subBox}>
                  <TouchableOpacity style={[s.btnPri, { alignItems: 'center', marginBottom: 8 }]} onPress={pickAudioFromDevice}><Text style={s.btnTxt}>📂 Telefonumdan Ses / Zil Sesi Seç</Text></TouchableOpacity>
                  <Text style={{ color: '#cbd5e1', fontSize: 12 }}>{settings.customFileUri ? `✅ Seçili: ${settings.customFileName}` : 'Henüz dosya seçilmedi.'}</Text>
                </View>
              )}
              {settings.soundSource === 'tone' && (
                <View style={s.subBox}>
                  <Text style={s.label}>Ton İnceliği (150 - 3000 Hz)</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                    <TouchableOpacity style={s.stepBtn} onPress={() => setSettings({ ...settings, toneHz: Math.max(150, settings.toneHz - 100) })}><Text style={s.btnTxt}>-100</Text></TouchableOpacity>
                    <TextInput style={[s.input, { flex: 1, marginBottom: 0, textAlign: 'center' }]} keyboardType="numeric" value={String(settings.toneHz)} onChangeText={(t) => setSettings({ ...settings, toneHz: Number(t) || 150 })} />
                    <TouchableOpacity style={s.stepBtn} onPress={() => setSettings({ ...settings, toneHz: Math.min(3000, settings.toneHz + 100) })}><Text style={s.btnTxt}>+100</Text></TouchableOpacity>
                  </View>
                  <Text style={s.label}>Bip Hızı (80 - 1500 ms)</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                    <TouchableOpacity style={s.stepBtn} onPress={() => setSettings({ ...settings, tonePulseMs: Math.max(80, settings.tonePulseMs - 50) })}><Text style={s.btnTxt}>-50</Text></TouchableOpacity>
                    <TextInput style={[s.input, { flex: 1, marginBottom: 0, textAlign: 'center' }]} keyboardType="numeric" value={String(settings.tonePulseMs)} onChangeText={(t) => setSettings({ ...settings, tonePulseMs: Number(t) || 100 })} />
                    <TouchableOpacity style={s.stepBtn} onPress={() => setSettings({ ...settings, tonePulseMs: Math.min(1500, settings.tonePulseMs + 50) })}><Text style={s.btnTxt}>+50</Text></TouchableOpacity>
                  </View>
                  <View style={[s.swRow, { borderBottomWidth: 0, paddingVertical: 2 }]}><Text style={s.swTxt}>Kesintisiz Düz Ton</Text><Switch value={settings.toneContinuous} onValueChange={(v) => setSettings({ ...settings, toneContinuous: v })} trackColor={{ true: '#2563eb' }} /></View>
                </View>
              )}
              {settings.soundSource === 'url' && (<View style={s.subBox}><Text style={s.label}>Doğrudan Ses Linki (.mp3 / .wav)</Text><TextInput style={[s.input, { marginBottom: 0 }]} value={settings.customUrl} onChangeText={(t) => setSettings({ ...settings, customUrl: t })} placeholder="https://.../alarm.mp3" placeholderTextColor="#475569" autoCapitalize="none" /></View>)}

              <Text style={s.label}>Ses Seviyesi ({Math.round(settings.alarmVolume * 100)}%)</Text>
              <View style={{ flexDirection: 'row', gap: 6, marginBottom: 14 }}>
                {[0.25, 0.5, 0.75, 1.0].map((v) => (<TouchableOpacity key={v} style={[s.pill, { flex: 1, alignItems: 'center' }, settings.alarmVolume === v && s.pillAct]} onPress={() => setSettings({ ...settings, alarmVolume: v })}><Text style={s.btnTxtSm}>%{Math.round(v * 100)}</Text></TouchableOpacity>))}
              </View>

              <View style={[s.swRow, { borderBottomWidth: 0 }]}><Text style={s.swTxt}>Titreşim Özelliği</Text><Switch value={settings.vibEnabled} onValueChange={(v) => setSettings({ ...settings, vibEnabled: v })} trackColor={{ true: '#2563eb' }} /></View>
              {settings.vibEnabled && (
                <View style={s.subBox}>
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <View style={{ flex: 1 }}><Text style={s.label}>Süre (ms)</Text><TextInput style={[s.input, { marginBottom: 0 }]} keyboardType="numeric" value={String(settings.vibDurationMs)} onChangeText={(t) => setSettings({ ...settings, vibDurationMs: Number(t) || 100 })} onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)} /></View>
                    <View style={{ flex: 1 }}><Text style={s.label}>Aralık (ms)</Text><TextInput style={[s.input, { marginBottom: 0 }]} keyboardType="numeric" value={String(settings.vibGapMs)} onChangeText={(t) => setSettings({ ...settings, vibGapMs: Number(t) || 100 })} onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)} /></View>
                  </View>
                </View>
              )}

              <TouchableOpacity style={[s.btnGlass, { alignItems: 'center', marginBottom: 16 }]} onPress={toggleTestAlarm}><Text style={s.btnTxt}>{testingAlarm ? '⏹ Ses/Titreşim Testini Durdur' : '🔊 Seçtiğin Sesi ve Titreşimi Test Et'}</Text></TouchableOpacity>

              <View style={s.subBox}>
                <Text style={s.label}>🔔 Genel Bildirim Metni (İsteğe Bağlı)</Text>
                <TextInput style={s.input} value={settings.defaultNotifTitle} onChangeText={(t) => setSettings({ ...settings, defaultNotifTitle: t })} placeholder="Örn: 🚨 {ad} Açıldı!" placeholderTextColor="#475569" onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)} />
                <TextInput style={[s.input, { marginBottom: 10 }]} value={settings.defaultNotifBody} onChangeText={(t) => setSettings({ ...settings, defaultNotifBody: t })} placeholder="Örn: Hemen kontrol et ({durum})" placeholderTextColor="#475569" onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)} />
                <TouchableOpacity style={[s.btnPri, { alignItems: 'center', marginBottom: 6 }]} onPress={testLocalNotification}><Text style={s.btnTxt}>🔔 Bildirim Mesajını Test Et</Text></TouchableOpacity>
                {!!notifTestStatus && <Text style={{ color: '#6ee7b7', fontSize: 12, marginBottom: 12 }}>{notifTestStatus}</Text>}

                <Text style={[s.label, { marginTop: 8 }]}>📲 Opsiyonel Harici Kanal (ntfy)</Text>
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                  <TextInput style={[s.input, { flex: 1, marginBottom: 0 }]} value={settings.ntfyTopic} onChangeText={(t) => setSettings({ ...settings, ntfyTopic: t })} placeholder="Sadece kanal adı" placeholderTextColor="#475569" autoCapitalize="none" onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)} />
                  <TouchableOpacity style={[s.btnGlass, { justifyContent: 'center' }]} onPress={testNtfyPush}><Text style={s.btnTxtSm}>Test</Text></TouchableOpacity>
                </View>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  {([[5, '5 Acil 🚨'], [4, '4 Yüksek'], [3, '3 Normal'], [2, '2 Sessiz']] as [number, string][]).map(([p, lbl]) => (
                    <TouchableOpacity key={p} style={[s.pill, { flex: 1, alignItems: 'center', paddingHorizontal: 4 }, settings.ntfyPriority === p && s.pillAct]} onPress={() => setSettings({ ...settings, ntfyPriority: p })}><Text style={[s.btnTxtSm, { fontSize: 11 }]}>{lbl}</Text></TouchableOpacity>
                  ))}
                </View>
                {!!ntfyStatus && <Text style={{ color: '#93c5fd', fontSize: 12, marginTop: 8 }}>{ntfyStatus}</Text>}
              </View>

              <View style={{ flexDirection: 'row', gap: 10 }}>
                <TouchableOpacity style={[s.btnGlass, { flex: 1, alignItems: 'center' }]} onPress={() => closeSettingsRef.current()}><Text style={s.btnTxt}>İptal</Text></TouchableOpacity>
                <TouchableOpacity style={[s.btnPri, { flex: 1, alignItems: 'center' }]} onPress={saveAppSettings}><Text style={s.btnTxt}>Kaydet</Text></TouchableOpacity>
              </View>
            </ScrollView>
          </Animated.View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#060913', paddingTop: Platform.OS === 'android' ? 38 : 54 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 14 },
  brandIcon: { width: 42, height: 42, borderRadius: 13, backgroundColor: '#1d4ed8', justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: '#60a5fa55' },
  brandDot: { position: 'absolute', top: -2, right: -2, width: 11, height: 11, borderRadius: 6, backgroundColor: '#10b981', borderWidth: 2, borderColor: '#060913' },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#10b981' },
  title: { color: '#f8fafc', fontSize: 21, fontWeight: '800', letterSpacing: -0.4 },
  subTitle: { color: '#94a3b8', fontSize: 11, fontWeight: '600' },
  btnPri: { backgroundColor: '#2563eb', paddingHorizontal: 15, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: '#60a5fa44' },
  btnIcon: { backgroundColor: '#0e1424', width: 42, height: 42, borderRadius: 12, borderWidth: 1, borderColor: '#1c2742', justifyContent: 'center', alignItems: 'center' },
  btnGlass: { backgroundColor: '#0e1424', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: '#1c2742' },
  btnTxt: { color: '#fff', fontWeight: '700', fontSize: 13 },
  statsRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 15, marginBottom: 8 },
  statChip: { flex: 1, borderRadius: 14, borderWidth: 1, paddingVertical: 9, alignItems: 'center' },
  statNum: { fontSize: 18, fontWeight: '800' },
  statLbl: { color: '#64748b', fontSize: 11, fontWeight: '700', marginTop: 1 },
  toastBox: { marginHorizontal: 15, marginTop: 4, padding: 12, borderRadius: 14, borderWidth: 1 },
  alarmBox: { backgroundColor: '#be123c', margin: 15, marginBottom: 4, padding: 16, borderRadius: 18, borderWidth: 1, borderColor: '#fda4af66' },
  alarmBtn: { paddingVertical: 11, borderRadius: 11, alignItems: 'center' },
  emptyBox: { backgroundColor: '#0e1424', borderRadius: 22, padding: 32, alignItems: 'center', marginTop: 30, borderWidth: 1, borderColor: '#1c2742' },
  emptyBadge: { width: 64, height: 64, borderRadius: 20, backgroundColor: '#172036', justifyContent: 'center', alignItems: 'center', marginBottom: 14, borderWidth: 1, borderColor: '#273554' },
  card: { backgroundColor: '#0e1424', borderRadius: 18, padding: 16, marginBottom: 13, borderWidth: 1, borderColor: '#1c2742', borderLeftWidth: 4 },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  cardTitle: { color: '#f8fafc', fontSize: 16, fontWeight: '800', flex: 1 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 99, borderWidth: 1 },
  msg: { color: '#cbd5e1', fontSize: 13, marginTop: 9, marginBottom: 10, lineHeight: 19 },
  metaBar: { flexDirection: 'row', justifyContent: 'space-between', backgroundColor: '#080c17', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, marginBottom: 12, borderWidth: 1, borderColor: '#162038' },
  metaTxt: { color: '#94a3b8', fontSize: 11, fontWeight: '600' },
  actRowPrimary: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  actRowSub: { flexDirection: 'row', gap: 8 },
  btnPriSm: { backgroundColor: '#2563eb', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 11, alignItems: 'center', borderWidth: 1, borderColor: '#60a5fa44' },
  btnSecSm: { backgroundColor: '#131c31', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 11, alignItems: 'center', borderWidth: 1, borderColor: '#253352' },
  btnActTxt: { color: '#f8fafc', fontSize: 12, fontWeight: '700' },
  subActionBtn: { flex: 1, backgroundColor: '#080c17', paddingVertical: 7, borderRadius: 9, alignItems: 'center', borderWidth: 1, borderColor: '#1c2742' },
  subActionTxt: { color: '#94a3b8', fontSize: 11, fontWeight: '700' },
  modalBg: { flex: 1, backgroundColor: 'rgba(2,5,12,0.82)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: '#0e1424', borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 20, paddingBottom: 16, maxHeight: '90%', borderTopWidth: 1, borderColor: '#253352' },
  dragHeader: { paddingTop: 10, paddingBottom: 10 },
  dragPill: { alignSelf: 'center', width: 46, height: 5, borderRadius: 3, backgroundColor: '#475569', marginBottom: 12 },
  modalTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  modalTitle: { color: '#f8fafc', fontSize: 18, fontWeight: '800' },
  closeX: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#172036', justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: '#263452' },
  label: { color: '#94a3b8', fontSize: 12, fontWeight: '700', marginBottom: 6 },
  input: { backgroundColor: '#060913', color: '#fff', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#1e293b', marginBottom: 12 },
  pill: { backgroundColor: '#060913', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: '#1e293b' },
  pillAct: { backgroundColor: '#2563eb', borderColor: '#60a5fa' },
  btnTxtSm: { color: '#e2e8f0', fontSize: 12, fontWeight: '700' },
  swRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 11, borderBottomWidth: 1, borderColor: '#19223a' },
  swTxt: { color: '#f1f5f9', fontSize: 14, fontWeight: '600' },
  subBox: { backgroundColor: '#060913', padding: 13, borderRadius: 14, marginBottom: 12, borderWidth: 1, borderColor: '#19223a' },
  stepBtn: { backgroundColor: '#172036', paddingHorizontal: 12, paddingVertical: 11, borderRadius: 10, borderWidth: 1, borderColor: '#263452' },
  timeBtn: { flex: 1, backgroundColor: '#060913', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#1e293b' },
  timeLbl: { color: '#64748b', fontSize: 11, fontWeight: '700' },
  timeVal: { color: '#fff', fontSize: 16, fontWeight: '800', marginTop: 3 },
  pickerBox: { backgroundColor: '#060913', borderRadius: 14, padding: 12, marginBottom: 12, borderWidth: 1, borderColor: '#3b82f6' },
  wheelCol: { backgroundColor: '#0e1424', borderRadius: 10, borderWidth: 1, borderColor: '#1e293b' },
  wheelItem: { paddingVertical: 9, alignItems: 'center', borderRadius: 8 },
  wheelAct: { backgroundColor: '#2563eb' },
  wheelTxt: { color: '#cbd5e1', fontSize: 15, fontWeight: '600' },
});
