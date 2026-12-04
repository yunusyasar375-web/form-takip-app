import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, AppState, KeyboardAvoidingView, Linking, Modal, Platform,
  ScrollView, StatusBar, StyleSheet, Switch, Text,
  TextInput, TouchableOpacity, Vibration, View
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';

const API_URL = 'https://form-takip.yunusyasar375.workers.dev';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

type SoundSourceType = 'system' | 'file' | 'tone' | 'url';
type RepeatOption = 'daily' | 'every_week' | 'n_weeks';

interface AppSettings {
  globalAlarm: boolean;
  localNotifEnabled: boolean;
  respectSilentMode: boolean;
  soundSource: SoundSourceType;
  customFileName: string;
  customFileUri: string;
  customUrl: string;
  toneHz: number;
  tonePulseMs: number;
  toneContinuous: boolean;
  alarmVolume: number;
  vibEnabled: boolean;
  vibDurationMs: number;
  vibGapMs: number;
  ntfyTopic: string;
  ntfyPriority: number;
  defaultNotifTitle: string;
  defaultNotifBody: string;
}

interface FormItem {
  id: string;
  name: string;
  url: string;
  start_time: string;
  end_time: string;
  interval_minutes: number;
  repeat_type: 'daily' | 'weekly';
  week_interval: number;
  days_of_week: string;
  is_paused: number;
  snoozed_date: string | null;
  notify_on_open: number;
  alarm_on_open: number;
  notify_on_error: number;
  notify_on_closed?: number;
  custom_title?: string;
  custom_body?: string;
  last_status: 'UNKNOWN' | 'OPEN' | 'CLOSED' | 'ERROR';
  last_message: string;
  last_checked_at: string | null;
}

const DEFAULT_SETTINGS: AppSettings = {
  globalAlarm: true,
  localNotifEnabled: true,
  respectSilentMode: true,
  soundSource: 'tone',
  customFileName: '',
  customFileUri: '',
  customUrl: '',
  toneHz: 880,
  tonePulseMs: 250,
  toneContinuous: false,
  alarmVolume: 1.0,
  vibEnabled: true,
  vibDurationMs: 400,
  vibGapMs: 400,
  ntfyTopic: '',
  ntfyPriority: 5,
  defaultNotifTitle: '',
  defaultNotifBody: '',
};

const DAY_NAMES = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

function getLocalToday(): string {
  const off = -new Date().getTimezoneOffset();
  return new Date(Date.now() + off * 60000).toISOString().slice(0, 10);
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
  const sr = 22050, n = sr * 2;
  const bytes = new Uint8Array(44 + n * 2);
  const view = new DataView(bytes.buffer);
  const wStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) bytes[off + i] = str.charCodeAt(i);
  };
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

export default function App() {
  const clientIdRef = useRef<string>('default');
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const dismissedRef = useRef<Record<string, boolean>>({});
  const vibTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sysNotifTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const testTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settingsScrollRef = useRef<ScrollView>(null);
  const formScrollRef = useRef<ScrollView>(null);

  const [forms, setForms] = useState<FormItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [testingAlarm, setTestingAlarm] = useState(false);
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
  const [fInterval, setFInterval] = useState('5');
  const [fRepeatOpt, setFRepeatOpt] = useState<RepeatOption>('daily');
  const [fWeekInt, setFWeekInt] = useState('2');
  const [fDays, setFDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [fNotifyOpen, setFNotifyOpen] = useState(true);
  const [fAlarmOpen, setFAlarmOpen] = useState(true);
  const [fNotifyErr, setFNotifyErr] = useState(false);
  const [fNotifyClosed, setFNotifyClosed] = useState(true);
  const [fCustomTitle, setFCustomTitle] = useState('');
  const [fCustomBody, setFCustomBody] = useState('');

  useEffect(() => {
    initApp();
    const timer = setInterval(() => { refreshForms(); }, 20000);
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshForms();
    });
    return () => {
      clearInterval(timer);
      appSub.remove();
      stopAllEffects();
    };
  }, []);

  async function applyAudioMode(respectSilent: boolean) {
    try {
      await setAudioModeAsync({
        playsInSilentMode: !respectSilent,
        shouldPlayInBackground: true,
        interruptionMode: 'doNotMix',
      });
    } catch {}
  }

  async function initApp() {
    let cid = await AsyncStorage.getItem('@cid');
    if (!cid) {
      cid = 'u_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      await AsyncStorage.setItem('@cid', cid);
    }
    clientIdRef.current = cid;

    const sRaw = await AsyncStorage.getItem('@settings_v5');
    let loaded = DEFAULT_SETTINGS;
    if (sRaw) loaded = { ...DEFAULT_SETTINGS, ...JSON.parse(sRaw) };
    settingsRef.current = loaded;
    setSettings(loaded);

    await applyAudioMode(loaded.respectSilentMode);
    await setupLocalNotifications();
    await refreshForms(cid);
    setLoading(false);
  }

  async function setupLocalNotifications() {
    try {
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('form-alarm-max', {
          name: 'Form Açıldı Alarmı',
          importance: Notifications.AndroidImportance.MAX,
          sound: 'default',
          vibrationPattern: [0, 400, 200, 400],
          bypassDnd: true,
          lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        });
      }
      if (Device.isDevice) {
        const { status } = await Notifications.getPermissionsAsync();
        if (status !== 'granted') await Notifications.requestPermissionsAsync();
      }
    } catch {}
  }

  async function refreshForms(cidOverride?: string) {
    try {
      let cid = cidOverride || clientIdRef.current;
      if (cid === 'default') {
        const saved = await AsyncStorage.getItem('@cid');
        if (saved) { cid = saved; clientIdRef.current = saved; }
      }
      const res = await fetch(`${API_URL}/api/forms?clientId=${encodeURIComponent(cid)}`);
      if (!res.ok) return;
      const data = await res.json();
      const list: FormItem[] = data.forms || [];
      setForms(list);

      const today = getLocalToday();
      list.forEach((f) => {
        if ((f.last_status !== 'OPEN' || f.snoozed_date === today) && dismissedRef.current[f.id]) {
          delete dismissedRef.current[f.id];
        }
      });

      const cfg = settingsRef.current;
      const openOne = list.find(
        (f) =>
          f.is_paused === 0 &&
          f.snoozed_date !== today &&
          f.last_status === 'OPEN' &&
          f.alarm_on_open === 1 &&
          !dismissedRef.current[f.id]
      );
      if (openOne) {
        if (cfg.globalAlarm) {
          setAlarmForm(openOne);
          await startAlarm(cfg, openOne);
        }
        if (cfg.localNotifEnabled && openOne.notify_on_open === 1) {
          await sendLocalAlert(openOne);
        }
      }
    } catch {}
  }

  async function sendLocalAlert(f: FormItem) {
    try {
      const cfg = settingsRef.current;
      const title = formatNotifText(f.custom_title, cfg.defaultNotifTitle, `🚨 FORM AÇILDI: ${f.name}`, f.name, f.last_message);
      const body = formatNotifText(f.custom_body, cfg.defaultNotifBody, f.last_message, f.name, f.last_message);
      await Notifications.scheduleNotificationAsync({
        identifier: 'OPEN_' + f.id + '_' + Date.now(),
        content: {
          title,
          body,
          sound: true,
          priority: Notifications.AndroidNotificationPriority.MAX,
        },
        trigger: Platform.OS === 'android'
          ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: 'form-alarm-max' }
          : null,
      });
    } catch {}
  }

  function stopAllAudio() {
    [fallbackPlayer, customPlayer].forEach((p) => {
      try { p.pause(); p.seekTo(0); } catch {}
    });
    if (sysNotifTimerRef.current) { clearInterval(sysNotifTimerRef.current); sysNotifTimerRef.current = null; }
  }

  function stopVibration() {
    if (vibTimerRef.current) { clearInterval(vibTimerRef.current); vibTimerRef.current = null; }
    try { Vibration.cancel(); } catch {}
  }

  function stopAllEffects() {
    if (testTimerRef.current) { clearTimeout(testTimerRef.current); testTimerRef.current = null; }
    setTestingAlarm(false);
    stopAllAudio();
    stopVibration();
  }

  function startVibration(cfg: AppSettings) {
    stopVibration();
    if (!cfg.vibEnabled) return;
    const dur = Math.max(50, Math.min(3000, Number(cfg.vibDurationMs) || 400));
    const gap = Math.max(100, Math.min(5000, Number(cfg.vibGapMs) || 400));
    const pulse = () => {
      try { Vibration.vibrate(Platform.OS === 'android' ? dur : 400); } catch {}
    };
    pulse();
    vibTimerRef.current = setInterval(pulse, dur + gap);
  }

  async function resolveSoundUri(cfg: AppSettings): Promise<string | null> {
    try {
      if (cfg.soundSource === 'file') {
        if (cfg.customFileName) {
          const f = new File(Paths.document, cfg.customFileName);
          if (f.exists) return f.uri;
        }
        return cfg.customFileUri || null;
      }
      if (cfg.soundSource === 'url') return cfg.customUrl.trim() || null;
      if (cfg.soundSource === 'tone') return await generateToneFile(cfg.toneHz, cfg.tonePulseMs, cfg.toneContinuous);
      return null;
    } catch {
      return null;
    }
  }

  async function startAlarm(cfg: AppSettings, f?: FormItem) {
    stopAllAudio();
    await applyAudioMode(cfg.respectSilentMode);

    if (cfg.soundSource === 'system') {
      const pingSystem = () => {
        Notifications.scheduleNotificationAsync({
          content: {
            title: f ? formatNotifText(f.custom_title, cfg.defaultNotifTitle, `🔔 ${f.name} AÇILDI`, f.name, f.last_message) : '🔔 Sistem Ses Testi',
            body: f ? formatNotifText(f.custom_body, cfg.defaultNotifBody, 'Alarm aktif', f.name, f.last_message) : 'Alarm aktif',
            sound: true,
          },
          trigger: Platform.OS === 'android'
            ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: 'form-alarm-max' }
            : null,
        }).catch(() => {});
      };
      pingSystem();
      sysNotifTimerRef.current = setInterval(pingSystem, 3500);
    } else {
      const uri = await resolveSoundUri(cfg);
      try {
        if (uri) {
          customPlayer.replace({ uri });
          customPlayer.loop = true;
          customPlayer.volume = cfg.alarmVolume;
          customPlayer.play();
        } else {
          fallbackPlayer.loop = true;
          fallbackPlayer.volume = cfg.alarmVolume;
          fallbackPlayer.play();
        }
      } catch {
        try { fallbackPlayer.loop = true; fallbackPlayer.volume = cfg.alarmVolume; fallbackPlayer.play(); } catch {}
      }
    }
    startVibration(cfg);
  }

  function stopAlarm() {
    stopAllEffects();
    if (alarmForm) dismissedRef.current[alarmForm.id] = true;
    setAlarmForm(null);
  }

  async function snoozeForm(id: string) {
    stopAllEffects();
    setAlarmForm(null);
    setBusyId(id);
    try {
      await fetch(`${API_URL}/api/forms/${id}/snooze`, { method: 'POST' });
      await refreshForms();
    } finally {
      setBusyId(null);
    }
  }

  async function unsnoozeForm(id: string) {
    delete dismissedRef.current[id];
    setBusyId(id);
    try {
      await fetch(`${API_URL}/api/forms/${id}/unsnooze`, { method: 'POST' });
      await refreshForms();
    } finally {
      setBusyId(null);
    }
  }

  async function toggleTestAlarm() {
    if (testingAlarm) { stopAllEffects(); return; }
    setTestingAlarm(true);
    await startAlarm(settings);
    testTimerRef.current = setTimeout(() => {
      stopAllEffects();
    }, 3500);
  }

  async function pickAudioFromDevice() {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['audio/*', 'application/ogg'],
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      const ext = (asset.name || 'alarm.mp3').split('.').pop() || 'mp3';
      const targetName = 'user_alarm_audio.' + ext.replace(/[^a-zA-Z0-9]/g, '');
      let finalUri = asset.uri;
      try {
        const src = new File(asset.uri);
        const dst = new File(Paths.document, targetName);
        if (dst.exists) await dst.delete();
        await src.copy(dst);
        finalUri = dst.uri;
      } catch {}
      setSettings((prev) => ({ ...prev, soundSource: 'file', customFileName: targetName, customFileUri: finalUri }));
      Alert.alert('Ses Seçildi', `"${asset.name}" alarm sesi olarak seçildi.`);
    } catch (e: any) {
      Alert.alert('Hata', 'Ses dosyası seçilemedi: ' + (e?.message || ''));
    }
  }

  function openNewModal() {
    setEditId(null);
    setFName(''); setFUrl(''); setFStart('08:00'); setFEnd('22:00');
    setFInterval('5'); setFRepeatOpt('daily'); setFWeekInt('2');
    setFDays([1, 2, 3, 4, 5]);
    setFNotifyOpen(true); setFAlarmOpen(true); setFNotifyErr(false); setFNotifyClosed(true);
    setFCustomTitle(''); setFCustomBody('');
    setModalOpen(true);
  }

  function openEditModal(f: FormItem) {
    setEditId(f.id);
    setFName(f.name); setFUrl(f.url); setFStart(f.start_time); setFEnd(f.end_time);
    setFInterval(String(f.interval_minutes));
    if (f.repeat_type === 'daily') setFRepeatOpt('daily');
    else if ((f.week_interval || 1) <= 1) setFRepeatOpt('every_week');
    else { setFRepeatOpt('n_weeks'); setFWeekInt(String(f.week_interval)); }
    try { setFDays(JSON.parse(f.days_of_week)); } catch { setFDays([1,2,3,4,5]); }
    setFNotifyOpen(f.notify_on_open === 1);
    setFAlarmOpen(f.alarm_on_open === 1);
    setFNotifyErr(f.notify_on_error === 1);
    setFNotifyClosed(f.notify_on_closed !== 0);
    setFCustomTitle(f.custom_title || '');
    setFCustomBody(f.custom_body || '');
    setModalOpen(true);
  }

  async function saveForm() {
    if (!fName.trim() || !fUrl.trim()) {
      Alert.alert('Eksik Bilgi', 'Form adı ve linki zorunludur.');
      return;
    }
    const repeatType = fRepeatOpt === 'daily' ? 'daily' : 'weekly';
    const weekInterval = fRepeatOpt === 'n_weeks' ? Math.max(2, Number(fWeekInt) || 2) : 1;
    const payload = {
      client_id: clientIdRef.current,
      ntfy_topic: cleanNtfyTopic(settingsRef.current.ntfyTopic),
      ntfy_priority: settingsRef.current.ntfyPriority,
      name: fName.trim(), url: fUrl.trim(),
      start_time: fStart, end_time: fEnd,
      interval_minutes: Math.max(1, Number(fInterval) || 5),
      repeat_type: repeatType, week_interval: weekInterval,
      days_of_week: fDays, timezone_offset_minutes: -new Date().getTimezoneOffset(),
      notify_on_open: fNotifyOpen, alarm_on_open: fAlarmOpen,
      notify_on_error: fNotifyErr, notify_on_closed: fNotifyClosed,
      custom_title: fCustomTitle.trim() || settingsRef.current.defaultNotifTitle.trim(),
      custom_body: fCustomBody.trim() || settingsRef.current.defaultNotifBody.trim(),
    };
    setModalOpen(false);
    setLoading(true);
    try {
      const url = editId ? `${API_URL}/api/forms/${editId}` : `${API_URL}/api/forms`;
      const res = await fetch(url, {
        method: editId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('Sunucu hatası: ' + res.status);
      await refreshForms();
    } catch (e: any) {
      Alert.alert('Hata', e?.message || 'Sunucuya ulaşılamadı.');
    } finally {
      setLoading(false);
    }
  }

  async function checkNow(id: string) {
    setBusyId(id);
    delete dismissedRef.current[id];
    try {
      const res = await fetch(`${API_URL}/api/forms/${id}/check-now`, { method: 'POST' });
      const data = await res.json();
      await refreshForms();
      if (data?.form) {
        const f: FormItem = data.form;
        const today = getLocalToday();
        if (f.last_status === 'OPEN' && f.snoozed_date !== today) {
          if (settingsRef.current.globalAlarm && f.alarm_on_open === 1) {
            setAlarmForm(f);
            await startAlarm(settingsRef.current, f);
          }
          if (settingsRef.current.localNotifEnabled && f.notify_on_open === 1) {
            await sendLocalAlert(f);
          }
        }
      }
    } catch {
      Alert.alert('Hata', 'Kontrol yapılamadı.');
    } finally {
      setBusyId(null);
    }
  }

  async function togglePause(id: string) {
    setBusyId(id);
    try {
      await fetch(`${API_URL}/api/forms/${id}/toggle`, { method: 'PATCH' });
      await refreshForms();
    } finally {
      setBusyId(null);
    }
  }

  function deleteForm(id: string) {
    Alert.alert('Formu Sil', 'Bu formu takipten silmek istiyor musun?', [
      { text: 'İptal', style: 'cancel' },
      { text: 'Sil', style: 'destructive', onPress: async () => {
        await fetch(`${API_URL}/api/forms/${id}`, { method: 'DELETE' });
        await refreshForms();
      }}
    ]);
  }

  async function saveAppSettings() {
    stopAllEffects();
    const cleaned = { ...settings, ntfyTopic: cleanNtfyTopic(settings.ntfyTopic) };
    settingsRef.current = cleaned;
    setSettings(cleaned);
    await AsyncStorage.setItem('@settings_v5', JSON.stringify(cleaned));
    await applyAudioMode(cleaned.respectSilentMode);
    if (cleaned.soundSource === 'tone') {
      generateToneFile(cleaned.toneHz, cleaned.tonePulseMs, cleaned.toneContinuous).catch(() => {});
    }
    fetch(`${API_URL}/api/sync-ntfy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: clientIdRef.current, ntfyTopic: cleaned.ntfyTopic, ntfyPriority: cleaned.ntfyPriority }),
    }).catch(() => {});
    setSettingsOpen(false);
  }

  async function testNtfyPush() {
    const clean = cleanNtfyTopic(settings.ntfyTopic);
    if (!clean) { setNtfyStatus('❌ Önce kanal adını yazın.'); return; }
    setNtfyStatus('⏳ Test mesajı gönderiliyor...');
    try {
      const title = formatNotifText(settings.defaultNotifTitle, '', 'Form Takip Testi', 'Örnek Form', 'Açık');
      const body = formatNotifText(settings.defaultNotifBody, '', 'Bağlantı başarılı! Öncelik: ' + settings.ntfyPriority, 'Örnek Form', 'Açık');
      const rDirect = await fetch('https://ntfy.sh/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: clean, title, message: body, priority: settings.ntfyPriority, tags: ['rotating_light'] }),
      });
      const rApi = await fetch(API_URL).then((r) => r.json()).catch(() => ({}));
      const srvOk = String(rApi?.service || '').includes('v5');
      if (rDirect.ok) {
        setNtfyStatus(`✅ ntfy kanalına gönderildi (${clean}) • Sunucu: ${srvOk ? 'Güncel ✅' : 'ESKİ ⚠️'}`);
      } else {
        setNtfyStatus('❌ ntfy hata kodu: ' + rDirect.status);
      }
    } catch (e: any) {
      setNtfyStatus('❌ Bağlantı hatası: ' + (e?.message || ''));
    }
  }

  function toggleDay(d: number) {
    setFDays((prev) => prev.includes(d) ? (prev.length > 1 ? prev.filter((x) => x !== d) : prev) : [...prev, d]);
  }

  function scheduleSummary(f: FormItem) {
    const base = `${f.start_time}–${f.end_time} • ${f.interval_minutes} dk`;
    if (f.repeat_type === 'daily') return `${base} • Her gün`;
    let days: number[] = [];
    try { days = JSON.parse(f.days_of_week); } catch {}
    const dStr = days.map((d) => DAY_NAMES[d]).join(', ');
    const wStr = f.week_interval > 1 ? `${f.week_interval} haftada bir` : 'Her hafta';
    return `${base} • ${wStr} (${dStr})`;
  }

  const today = getLocalToday();
  const openCnt = forms.filter((f) => f.is_paused === 0 && f.last_status === 'OPEN').length;
  const closedCnt = forms.filter((f) => f.is_paused === 0 && f.last_status === 'CLOSED').length;
  const errCnt = forms.filter((f) => f.is_paused === 0 && f.last_status === 'ERROR').length;

  return (
    <View style={s.screen}>
      <StatusBar barStyle="light-content" />
      <View style={s.header}>
        <View>
          <Text style={s.title}>Form Takip</Text>
          <Text style={s.subTitle}>7/24 Otomatik Google Form İzleyici</Text>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TouchableOpacity style={s.btnGlass} onPress={() => { setNtfyStatus(''); setSettingsOpen(true); }}>
            <Text style={s.btnTxt}>⚙️</Text>
          </TouchableOpacity>
          <TouchableOpacity style={s.btnPri} onPress={openNewModal}>
            <Text style={s.btnTxt}>+ Yeni Form</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={s.statsRow}>
        <View style={[s.statChip, { borderColor: '#10b98144', backgroundColor: '#10b98115' }]}>
          <Text style={[s.statNum, { color: '#34d399' }]}>{openCnt}</Text>
          <Text style={s.statLbl}>Açık</Text>
        </View>
        <View style={[s.statChip, { borderColor: '#f59e0b44', backgroundColor: '#f59e0b15' }]}>
          <Text style={[s.statNum, { color: '#fbbf24' }]}>{closedCnt}</Text>
          <Text style={s.statLbl}>Kapalı</Text>
        </View>
        <View style={[s.statChip, { borderColor: '#ef444444', backgroundColor: '#ef444415' }]}>
          <Text style={[s.statNum, { color: '#f87171' }]}>{errCnt}</Text>
          <Text style={s.statLbl}>Hata</Text>
        </View>
        <View style={[s.statChip, { borderColor: '#6366f144', backgroundColor: '#6366f115' }]}>
          <Text style={[s.statNum, { color: '#a5b4fc' }]}>{forms.length}</Text>
          <Text style={s.statLbl}>Toplam</Text>
        </View>
      </View>

      {alarmForm && (
        <View style={s.alarmBox}>
          <View style={{ marginBottom: 10 }}>
            <Text style={{ color: '#fff', fontWeight: '800', fontSize: 16 }}>🚨 FORM AÇILDI!</Text>
            <Text style={{ color: '#fee2e2', fontSize: 13, marginTop: 2 }}>{alarmForm.name}</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TouchableOpacity style={[s.alarmBtn, { backgroundColor: '#fff', flex: 1 }]} onPress={stopAlarm}>
              <Text style={{ color: '#991b1b', fontWeight: '800', fontSize: 13 }}>🔕 Sustur</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[s.alarmBtn, { backgroundColor: '#7f1d1d', flex: 1.3 }]} onPress={() => snoozeForm(alarmForm.id)}>
              <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>😴 Bugünlük Ertele</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 70 }}>
        {loading ? <ActivityIndicator size="large" color="#3b82f6" style={{ marginTop: 40 }} /> :
          forms.length === 0 ? (
            <View style={s.emptyBox}>
              <Text style={{ fontSize: 34, marginBottom: 8 }}>📋</Text>
              <Text style={{ color: '#e2e8f0', fontSize: 16, fontWeight: '700' }}>Henüz Form Eklenmedi</Text>
              <Text style={{ color: '#94a3b8', textAlign: 'center', marginTop: 6, fontSize: 13 }}>
                Sağ üstteki "+ Yeni Form" butonuna basarak takip etmek istediğin Google Formu ekle.
              </Text>
            </View>
          ) : forms.map((f) => {
            const isSnoozed = f.snoozed_date === today;
            const accent = f.is_paused ? '#64748b' : isSnoozed ? '#818cf8' : f.last_status === 'OPEN' ? '#10b981' : f.last_status === 'CLOSED' ? '#f59e0b' : '#ef4444';
            const badgeBg = accent + '22';
            const badgeText = f.is_paused ? '⏸ DURDURULDU' : isSnoozed ? '😴 BUGÜN ERTELENDİ' : f.last_status === 'OPEN' ? '🟢 AÇIK' : f.last_status === 'CLOSED' ? '🟡 KAPALI' : f.last_status === 'ERROR' ? '🔴 HATA' : '⚪ BEKLİYOR';
            const lastTime = f.last_checked_at ? new Date(f.last_checked_at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '-';

            return (
              <View key={f.id} style={[s.card, { borderLeftColor: accent, borderLeftWidth: 4 }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <Text style={s.cardTitle}>{f.name}</Text>
                  <View style={[s.badge, { backgroundColor: badgeBg, borderColor: accent + '66', borderWidth: 1 }]}>
                    <Text style={{ color: accent, fontSize: 11, fontWeight: '800' }}>{badgeText}</Text>
                  </View>
                </View>

                <Text style={s.msg}>{f.last_message}</Text>
                <Text style={s.meta}>🕒 {scheduleSummary(f)}  •  Son: {lastTime}</Text>

                <View style={s.actions}>
                  <TouchableOpacity style={s.btnPriSm} onPress={() => checkNow(f.id)} disabled={busyId === f.id}>
                    <Text style={s.btnTxtSm}>{busyId === f.id ? '⏳...' : '🔍 Kontrol Et'}</Text>
                  </TouchableOpacity>

                  {isSnoozed ? (
                    <TouchableOpacity style={[s.btnSecSm, { borderColor: '#818cf8', backgroundColor: '#818cf822' }]} onPress={() => unsnoozeForm(f.id)}>
                      <Text style={[s.btnTxtSm, { color: '#c7d2fe' }]}>▶️ Tekrar Çalıştır</Text>
                    </TouchableOpacity>
                  ) : f.last_status === 'OPEN' && !f.is_paused ? (
                    <TouchableOpacity style={[s.btnSecSm, { borderColor: '#818cf855' }]} onPress={() => snoozeForm(f.id)}>
                      <Text style={s.btnTxtSm}>😴 Bugün Ertele</Text>
                    </TouchableOpacity>
                  ) : null}

                  <TouchableOpacity style={s.btnSecSm} onPress={() => togglePause(f.id)}>
                    <Text style={s.btnTxtSm}>{f.is_paused ? '▶️ Devam' : '⏸ Durdur'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={s.btnSecSm} onPress={() => openEditModal(f)}>
                    <Text style={s.btnTxtSm}>✏️ Düzenle</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={s.btnSecSm} onPress={() => Linking.openURL(f.url).catch(() => {})}>
                    <Text style={s.btnTxtSm}>🔗 Aç</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={s.btnDelSm} onPress={() => deleteForm(f.id)}>
                    <Text style={s.btnTxtSm}>🗑</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })}
      </ScrollView>

      {/* FORM EKLE / DÜZENLE MODAL */}
      <Modal visible={modalOpen} animationType="slide" transparent>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={s.modalBg}>
          <ScrollView ref={formScrollRef} style={s.modal} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 40 }}>
            <Text style={s.modalTitle}>{editId ? '✏️ Formu Düzenle' : '➕ Yeni Form Ekle'}</Text>
            <Text style={s.label}>Form Adı (Hatırlatıcı İsim)</Text>
            <TextInput style={s.input} value={fName} onChangeText={setFName} placeholder="Örn: KYK Burs Formu" placeholderTextColor="#64748b" />
            <Text style={s.label}>Google Form Linki</Text>
            <TextInput style={s.input} value={fUrl} onChangeText={setFUrl} placeholder="https://docs.google.com/forms/..." placeholderTextColor="#64748b" autoCapitalize="none" />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={s.label}>Başlangıç (SS:DD)</Text>
                <TextInput style={s.input} value={fStart} onChangeText={setFStart} placeholder="08:00" placeholderTextColor="#64748b" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.label}>Bitiş (SS:DD)</Text>
                <TextInput style={s.input} value={fEnd} onChangeText={setFEnd} placeholder="22:00" placeholderTextColor="#64748b" />
              </View>
            </View>
            <Text style={s.label}>Kontrol Sıklığı (Dakika)</Text>
            <TextInput style={s.input} value={fInterval} onChangeText={setFInterval} keyboardType="numeric" />

            <Text style={s.label}>Tekrarlama Düzeni</Text>
            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 12 }}>
              {([['daily', 'Her Gün'], ['every_week', 'Her Hafta'], ['n_weeks', 'X Haftada Bir']] as [RepeatOption, string][]).map(([k, lbl]) => (
                <TouchableOpacity key={k} style={[s.pill, { flex: 1, alignItems: 'center' }, fRepeatOpt === k && s.pillAct]} onPress={() => setFRepeatOpt(k)}>
                  <Text style={s.btnTxtSm}>{lbl}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {fRepeatOpt !== 'daily' && (
              <View style={s.subBox}>
                {fRepeatOpt === 'n_weeks' && (
                  <>
                    <Text style={s.label}>Kaç Haftada Bir? (Örn: 3 haftada bir için 3)</Text>
                    <TextInput style={s.input} value={fWeekInt} onChangeText={setFWeekInt} keyboardType="numeric" />
                  </>
                )}
                <Text style={s.label}>Hangi Günler Kontrol Edilsin?</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {DAY_ORDER.map((d) => (
                    <TouchableOpacity key={d} style={[s.pill, fDays.includes(d) && s.pillAct]} onPress={() => toggleDay(d)}>
                      <Text style={s.btnTxtSm}>{DAY_NAMES[d]}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}

            <View style={s.subBox}>
              <Text style={s.label}>🔔 Bu Forma Özel Bildirim Metni (İsteğe Bağlı)</Text>
              <Text style={{ color: '#64748b', fontSize: 11, marginBottom: 8 }}>
                Metinde {'{ad}'} (form adı) ve {'{durum}'} kullanabilirsin. Boş bırakırsan Ayarlar'daki genel metin gider.
              </Text>
              <TextInput
                style={s.input}
                value={fCustomTitle}
                onChangeText={setFCustomTitle}
                placeholder="Özel Başlık (Örn: 🚨 {ad} AÇILDI!)"
                placeholderTextColor="#64748b"
                onFocus={() => setTimeout(() => formScrollRef.current?.scrollToEnd({ animated: true }), 180)}
              />
              <TextInput
                style={[s.input, { marginBottom: 0 }]}
                value={fCustomBody}
                onChangeText={setFCustomBody}
                placeholder="Özel Mesaj (Örn: Hemen başvur! {durum})"
                placeholderTextColor="#64748b"
                onFocus={() => setTimeout(() => formScrollRef.current?.scrollToEnd({ animated: true }), 180)}
              />
            </View>

            <View style={s.swRow}><Text style={s.swTxt}>Form açılınca bildirim gönder</Text><Switch value={fNotifyOpen} onValueChange={setFNotifyOpen} /></View>
            <View style={s.swRow}><Text style={s.swTxt}>Form açılınca alarm çal</Text><Switch value={fAlarmOpen} onValueChange={setFAlarmOpen} /></View>
            <View style={s.swRow}><Text style={s.swTxt}>Kapalı / durum değişiminde de bildir</Text><Switch value={fNotifyClosed} onValueChange={setFNotifyClosed} /></View>
            <View style={s.swRow}><Text style={s.swTxt}>Hata durumunda bildir</Text><Switch value={fNotifyErr} onValueChange={setFNotifyErr} /></View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
              <TouchableOpacity style={[s.btnGlass, { flex: 1, alignItems: 'center' }]} onPress={() => setModalOpen(false)}>
                <Text style={s.btnTxt}>İptal</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.btnPri, { flex: 1, alignItems: 'center' }]} onPress={saveForm}>
                <Text style={s.btnTxt}>Kaydet</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>

      {/* AYARLAR MODAL */}
      <Modal visible={settingsOpen} animationType="slide" transparent>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={s.modalBg}>
          <ScrollView ref={settingsScrollRef} style={s.modal} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 40 }}>
            <Text style={s.modalTitle}>⚙️ Ses, Titreşim & Bildirim</Text>

            <View style={s.swRow}>
              <Text style={s.swTxt}>Sesli Alarm Özelliği</Text>
              <Switch value={settings.globalAlarm} onValueChange={(v) => setSettings({ ...settings, globalAlarm: v })} />
            </View>
            <View style={s.swRow}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={s.swTxt}>Sessiz Modda Sadece Titreşim</Text>
                <Text style={{ color: '#94a3b8', fontSize: 11 }}>Telefon sessizdeyse sesi keser, titreşim çalışır</Text>
              </View>
              <Switch value={settings.respectSilentMode} onValueChange={(v) => setSettings({ ...settings, respectSilentMode: v })} />
            </View>
            <View style={s.swRow}>
              <Text style={s.swTxt}>Bildirim Uyarısı</Text>
              <Switch value={settings.localNotifEnabled} onValueChange={(v) => setSettings({ ...settings, localNotifEnabled: v })} />
            </View>

            <Text style={[s.label, { marginTop: 14 }]}>Alarm Sesi Kaynağını Seç</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {([['system', '🔔 Sistem Sesi'], ['file', '📂 Telefondan'], ['tone', '🎛️ Kendi Tonun'], ['url', '🔗 Link']] as [SoundSourceType, string][]).map(([k, lbl]) => (
                <TouchableOpacity key={k} style={[s.pill, { minWidth: '47%', flex: 1, alignItems: 'center' }, settings.soundSource === k && s.pillAct]} onPress={() => setSettings({ ...settings, soundSource: k })}>
                  <Text style={s.btnTxtSm}>{lbl}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {settings.soundSource === 'system' && (
              <View style={s.subBox}>
                <Text style={{ color: '#cbd5e1', fontSize: 12, lineHeight: 18 }}>
                  🔔 Telefonunun kendi varsayılan bildirim/zil sesini çalar. Android'de telefon ayarlarından Expo Go bildirim kanalına telefonundaki istediğin sistem zil sesini atayabilirsin.
                </Text>
              </View>
            )}

            {settings.soundSource === 'file' && (
              <View style={s.subBox}>
                <TouchableOpacity style={[s.btnPri, { alignItems: 'center', marginBottom: 8 }]} onPress={pickAudioFromDevice}>
                  <Text style={s.btnTxt}>📂 Telefonumdan Ses / Zil Sesi Seç</Text>
                </TouchableOpacity>
                <Text style={{ color: '#cbd5e1', fontSize: 12 }}>
                  {settings.customFileUri ? `✅ Seçili dosya: ${settings.customFileName}` : 'Henüz dosya seçilmedi.'}
                </Text>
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
                <View style={[s.swRow, { borderBottomWidth: 0, paddingVertical: 2 }]}>
                  <Text style={s.swTxt}>Kesintisiz Düz Ton</Text>
                  <Switch value={settings.toneContinuous} onValueChange={(v) => setSettings({ ...settings, toneContinuous: v })} />
                </View>
              </View>
            )}

            {settings.soundSource === 'url' && (
              <View style={s.subBox}>
                <Text style={s.label}>Doğrudan Ses Linki (.mp3 / .wav)</Text>
                <TextInput style={[s.input, { marginBottom: 0 }]} value={settings.customUrl} onChangeText={(t) => setSettings({ ...settings, customUrl: t })} placeholder="https://.../alarm.mp3" placeholderTextColor="#64748b" autoCapitalize="none" />
              </View>
            )}

            <Text style={s.label}>Ses Seviyesi ({Math.round(settings.alarmVolume * 100)}%)</Text>
            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 14 }}>
              {[0.25, 0.5, 0.75, 1.0].map((v) => (
                <TouchableOpacity key={v} style={[s.pill, { flex: 1, alignItems: 'center' }, settings.alarmVolume === v && s.pillAct]} onPress={() => setSettings({ ...settings, alarmVolume: v })}>
                  <Text style={s.btnTxtSm}>%{Math.round(v * 100)}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={[s.swRow, { borderBottomWidth: 0 }]}>
              <Text style={s.swTxt}>Titreşim Özelliği</Text>
              <Switch value={settings.vibEnabled} onValueChange={(v) => setSettings({ ...settings, vibEnabled: v })} />
            </View>
            {settings.vibEnabled && (
              <View style={s.subBox}>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.label}>Titreşim Süresi (ms)</Text>
                    <TextInput
                      style={[s.input, { marginBottom: 0 }]}
                      keyboardType="numeric"
                      value={String(settings.vibDurationMs)}
                      onChangeText={(t) => setSettings({ ...settings, vibDurationMs: Number(t) || 100 })}
                      onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={s.label}>Bekleme Aralığı (ms)</Text>
                    <TextInput
                      style={[s.input, { marginBottom: 0 }]}
                      keyboardType="numeric"
                      value={String(settings.vibGapMs)}
                      onChangeText={(t) => setSettings({ ...settings, vibGapMs: Number(t) || 100 })}
                      onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)}
                    />
                  </View>
                </View>
              </View>
            )}

            <TouchableOpacity style={[s.btnGlass, { alignItems: 'center', marginBottom: 16 }]} onPress={toggleTestAlarm}>
              <Text style={s.btnTxt}>{testingAlarm ? '⏹ Testi Durdur' : '🔊 Seçtiğin Sesi ve Titreşimi Test Et'}</Text>
            </TouchableOpacity>

            <View style={s.subBox}>
              <Text style={s.label}>🔔 Genel Bildirim Metni (İsteğe Bağlı)</Text>
              <Text style={{ color: '#64748b', fontSize: 11, marginBottom: 8 }}>
                Yeni eklediğin formlarda ve ntfy testinde bu başlık/mesaj kullanılır ({'{ad}'} = form adı, {'{durum}'} = durum):
              </Text>
              <TextInput
                style={s.input}
                value={settings.defaultNotifTitle}
                onChangeText={(t) => setSettings({ ...settings, defaultNotifTitle: t })}
                placeholder="Örn: 🚨 {ad} Açıldı!"
                placeholderTextColor="#64748b"
                onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)}
              />
              <TextInput
                style={[s.input, { marginBottom: 12 }]}
                value={settings.defaultNotifBody}
                onChangeText={(t) => setSettings({ ...settings, defaultNotifBody: t })}
                placeholder="Örn: Hemen kontrol et ({durum})"
                placeholderTextColor="#64748b"
                onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)}
              />

              <Text style={s.label}>📲 Arka Plan / Kilit Ekranı Bildirim Kanalı (ntfy)</Text>
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                <TextInput
                  style={[s.input, { flex: 1, marginBottom: 0 }]}
                  value={settings.ntfyTopic}
                  onChangeText={(t) => setSettings({ ...settings, ntfyTopic: t })}
                  placeholder="Sadece kanal adı (ör: form-yunus)"
                  placeholderTextColor="#64748b"
                  autoCapitalize="none"
                  onFocus={() => setTimeout(() => settingsScrollRef.current?.scrollToEnd({ animated: true }), 180)}
                />
                <TouchableOpacity style={[s.btnGlass, { justifyContent: 'center' }]} onPress={testNtfyPush}>
                  <Text style={s.btnTxtSm}>Test</Text>
                </TouchableOpacity>
              </View>
              <Text style={s.label}>ntfy Bildirim Önceliği</Text>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {([[5, '5 Acil 🚨'], [4, '4 Yüksek'], [3, '3 Normal'], [2, '2 Sessiz']] as [number, string][]).map(([p, lbl]) => (
                  <TouchableOpacity key={p} style={[s.pill, { flex: 1, alignItems: 'center', paddingHorizontal: 4 }, settings.ntfyPriority === p && s.pillAct]} onPress={() => setSettings({ ...settings, ntfyPriority: p })}>
                    <Text style={[s.btnTxtSm, { fontSize: 11 }]}>{lbl}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {!!ntfyStatus && <Text style={{ color: '#93c5fd', fontSize: 12, marginTop: 8 }}>{ntfyStatus}</Text>}
            </View>

            <View style={{ flexDirection: 'row', gap: 10 }}>
              <TouchableOpacity style={[s.btnGlass, { flex: 1, alignItems: 'center' }]} onPress={() => { stopAllEffects(); setSettingsOpen(false); }}>
                <Text style={s.btnTxt}>İptal</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.btnPri, { flex: 1, alignItems: 'center' }]} onPress={saveAppSettings}>
                <Text style={s.btnTxt}>Kaydet</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#090d16', paddingTop: Platform.OS === 'android' ? 38 : 52 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 14 },
  title: { color: '#f8fafc', fontSize: 22, fontWeight: '800', letterSpacing: -0.4 },
  subTitle: { color: '#64748b', fontSize: 11, marginTop: 1 },
  btnPri: { backgroundColor: '#2563eb', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12 },
  btnGlass: { backgroundColor: '#131a2a', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: '#26334d' },
  btnTxt: { color: '#fff', fontWeight: '700', fontSize: 13 },
  statsRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 14, marginBottom: 8 },
  statChip: { flex: 1, borderRadius: 12, borderWidth: 1, paddingVertical: 8, alignItems: 'center' },
  statNum: { fontSize: 17, fontWeight: '800' },
  statLbl: { color: '#94a3b8', fontSize: 10, fontWeight: '600', marginTop: 1 },
  alarmBox: { backgroundColor: '#dc2626', margin: 14, marginBottom: 4, padding: 15, borderRadius: 16, borderWidth: 1, borderColor: '#fca5a555' },
  alarmBtn: { paddingVertical: 10, borderRadius: 10, alignItems: 'center' },
  emptyBox: { backgroundColor: '#131a2a', borderRadius: 20, padding: 28, alignItems: 'center', marginTop: 30, borderWidth: 1, borderColor: '#1f2a44' },
  card: { backgroundColor: '#131a2a', borderRadius: 16, padding: 15, marginBottom: 12, borderWidth: 1, borderColor: '#1f2a44' },
  cardTitle: { color: '#f8fafc', fontSize: 16, fontWeight: '700', flex: 1 },
  badge: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 99 },
  msg: { color: '#cbd5e1', fontSize: 13, marginVertical: 8, lineHeight: 18 },
  meta: { color: '#64748b', fontSize: 11, marginBottom: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  btnPriSm: { backgroundColor: '#2563eb', paddingHorizontal: 11, paddingVertical: 7, borderRadius: 9 },
  btnSecSm: { backgroundColor: '#0f1623', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 9, borderWidth: 1, borderColor: '#26334d' },
  btnDelSm: { backgroundColor: '#450a0a', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 9, borderWidth: 1, borderColor: '#7f1d1d' },
  btnTxtSm: { color: '#e2e8f0', fontSize: 12, fontWeight: '600' },
  modalBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.78)', justifyContent: 'flex-end' },
  modal: { backgroundColor: '#131a2a', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, maxHeight: '90%', borderTopWidth: 1, borderColor: '#26334d' },
  modalTitle: { color: '#f8fafc', fontSize: 19, fontWeight: '800', marginBottom: 16 },
  label: { color: '#94a3b8', fontSize: 12, fontWeight: '600', marginBottom: 6 },
  input: { backgroundColor: '#090d16', color: '#fff', borderRadius: 12, padding: 11, borderWidth: 1, borderColor: '#26334d', marginBottom: 12 },
  pill: { backgroundColor: '#090d16', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: '#26334d' },
  pillAct: { backgroundColor: '#2563eb', borderColor: '#60a5fa' },
  swRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderColor: '#1f2a44' },
  swTxt: { color: '#f1f5f9', fontSize: 14 },
  subBox: { backgroundColor: '#090d16', padding: 12, borderRadius: 14, marginBottom: 12, borderWidth: 1, borderColor: '#1f2a44' },
  stepBtn: { backgroundColor: '#1e293b', paddingHorizontal: 12, paddingVertical: 11, borderRadius: 10, borderWidth: 1, borderColor: '#334155' },
});
