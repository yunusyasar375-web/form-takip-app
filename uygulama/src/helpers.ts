import { File, Paths } from 'expo-file-system';
import { buildAutoFillPairs, CustomRule } from './autofill';

export type SoundSourceType = 'builtin' | 'sys_list' | 'file' | 'tone';
export type BgSoundKey = 'alarm_siren' | 'alarm_clock' | 'alarm_bell';
export type RepeatOption = 'daily' | 'every_week' | 'n_weeks';
export type FilterType = 'ALL' | 'OPEN' | 'CLOSED' | 'ERROR';

export interface ProfileItem { id: string; name: string; fullName: string; idNo: string; email: string; phone: string; extra: string; rules?: CustomRule[]; }
export interface LogItem { id: string; form_id: string; form_name: string; event_type: 'STATUS' | 'SUBMISSION'; status: string; message: string; profile_name: string; created_at: string; }

export interface AppSettings {
  globalAlarm: boolean; pushSoundEnabled: boolean; respectSilentMode: boolean; vibEnabled: boolean;
  snoozeEnabled: boolean; helperEnabled: boolean; autoSubmitGlobal: boolean; bgSoundKey: BgSoundKey;
  soundSource: SoundSourceType; sysToneTitle: string; sysToneUri: string;
  customFileName: string; customFileUri: string; toneHz: number; tonePulseMs: number; toneContinuous: boolean;
  alarmVolume: number; vibDurationMs: number; vibGapMs: number;
  ntfyTopic: string; ntfyPriority: number; defaultNotifTitle: string; defaultNotifBody: string;
}

export interface FormItem {
  id: string; name: string; url: string; start_time: string; end_time: string;
  start_date?: string; end_date?: string; interval_minutes: number;
  repeat_type: 'daily' | 'weekly'; week_interval: number; days_of_week: string;
  anchor_date?: string; is_paused: number; snoozed_date: string | null;
  notify_on_open: number; alarm_on_open: number; notify_on_error: number;
  notify_on_closed?: number; notify_once_when_open?: number;
  helper_enabled?: number; helper_profile_ids?: string; auto_submit?: number; detected_fields?: string;
  custom_title?: string; custom_body?: string;
  last_status: 'UNKNOWN' | 'OPEN' | 'CLOSED' | 'ERROR'; last_message: string; last_checked_at: string | null; open_cycle_id?: string; last_auto_cycle_id?: string; last_opened_at?: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  globalAlarm: true, pushSoundEnabled: true, respectSilentMode: true, vibEnabled: true,
  snoozeEnabled: true, helperEnabled: true, autoSubmitGlobal: false, bgSoundKey: 'alarm_siren',
  soundSource: 'builtin', sysToneTitle: '', sysToneUri: '',
  customFileName: '', customFileUri: '', toneHz: 880, tonePulseMs: 250, toneContinuous: false,
  alarmVolume: 1.0, vibDurationMs: 400, vibGapMs: 400,
  ntfyTopic: '', ntfyPriority: 5, defaultNotifTitle: '', defaultNotifBody: '',
};

export const DAY_NAMES = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
export const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
export const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

export function getLocalToday(addDays = 0): string {
  const off = -new Date().getTimezoneOffset();
  return new Date(Date.now() + off * 60000 + addDays * 86400000).toISOString().slice(0, 10);
}
export function getMondayMs(y: number, m: number, d: number): number {
  const dt = new Date(Date.UTC(y, m, d)), dow = dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
  return dt.getTime();
}
export function isFormInScheduleNow(f: FormItem): boolean {
  const today = getLocalToday();
  if (f.start_date && today < f.start_date) return false;
  if (f.end_date && today > f.end_date) return false;
  const now = new Date(), mins = now.getHours() * 60 + now.getMinutes();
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
export function getNotifChannelId(cfg: AppSettings): string {
  if (!cfg.pushSoundEnabled && !cfg.vibEnabled) return 'ch4-silent';
  if (!cfg.pushSoundEnabled && cfg.vibEnabled) return 'ch4-vib';
  return (cfg.respectSilentMode ? 'ch4-n-' : 'ch4-a-') + cfg.bgSoundKey + (cfg.vibEnabled ? '-v' : '-nv');
}
export function formatTrDateTime(raw?: string | null, onlyTime = false): string {
  if (!raw) return "-";
  const s = String(raw).trim();
  const norm = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) && !s.endsWith("Z") ? s.replace(" ", "T") + "Z" : s;
  const dt = new Date(norm);
  if (isNaN(dt.getTime())) return s;
  const opts: Intl.DateTimeFormatOptions = onlyTime ? { timeZone: "Europe/Istanbul", hour: "2-digit", minute: "2-digit", hour12: false } : { timeZone: "Europe/Istanbul", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false };
  return new Intl.DateTimeFormat("tr-TR", opts).format(dt).replace(/\b24:/, "00:");
}
export function cleanNtfyTopic(raw: string): string { return (raw || '').trim().replace(/^https?:\/\/ntfy\.sh\//i, '').replace(/^\/+|\/+$/g, ''); }
export function formatNotifText(tpl: string | undefined, globalTpl: string | undefined, fallback: string, name: string, statusMsg: string): string {
  const raw = (tpl || '').trim() || (globalTpl || '').trim();
  return raw ? raw.replace(/\{ad\}/gi, name).replace(/\{durum\}/gi, statusMsg) : fallback;
}
export function scheduleSummary(f: FormItem): string {
  const dt = (f.start_date || f.end_date) ? ` (${f.start_date || '..'}→${f.end_date || '..'})` : '';
  const base = `${f.start_time}–${f.end_time}${dt} • ${f.interval_minutes} dk`;
  if (f.repeat_type === 'daily') return `${base} • Her gün`;
  let days: number[] = []; try { days = JSON.parse(f.days_of_week); } catch {}
  return `${base} • ${f.week_interval > 1 ? f.week_interval + ' haftada bir' : 'Her hafta'} (${days.map((d) => DAY_NAMES[d]).join(', ')})`;
}
export async function generateToneFile(hz: number, pulseMs: number, continuous: boolean): Promise<string> {
  const sr = 22050, n = sr * 2, bytes = new Uint8Array(44 + n * 2), view = new DataView(bytes.buffer);
  const wStr = (off: number, str: string) => { for (let i = 0; i < str.length; i++) bytes[off + i] = str.charCodeAt(i); };
  wStr(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); wStr(8, 'WAVE'); wStr(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sr, true); view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); wStr(36, 'data'); view.setUint32(40, n * 2, true);
  const period = Math.max(1, Math.round((sr * Math.max(80, pulseMs)) / 1000) * 2), freq = Math.max(150, Math.min(3000, hz || 880));
  for (let i = 0; i < n; i++) {
    const on = continuous || (i % period) < period / 2;
    view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(on ? Math.sin((2 * Math.PI * freq * i) / sr) * 26000 : 0))), true);
  }
  const file = new File(Paths.document, 'user_custom_tone.wav');
  if (!file.exists) file.create();
  await file.write(bytes);
  return file.uri;
}
export function buildAutoPayloadForForm(profiles: ProfileItem[], profIds: string[], detectedJson?: string): string {
  const sel = profIds.length > 0 ? profiles.filter((p) => profIds.includes(p.id)) : profiles.slice(0, 1);
  if (sel.length === 0) return "";
  const items = sel.map((prof) => {
    const plan = buildAutoFillPairs(prof, prof.rules || [], undefined);
    const allFields = buildAutoFillPairs(prof, prof.rules || [], detectedJson);
    const merged = [...allFields.pairs, ...plan.pairs];
    return { profileId: prof.id, profileName: prof.name, pairs: merged.map((p) => ({ q: p.question.toLowerCase(), a: p.answer, entryId: p.entryId || "", rx: p.rxSource || "" })) };
  });
  return JSON.stringify({ profileName: items[0].profileName, pairs: items[0].pairs, profiles: items });
}
