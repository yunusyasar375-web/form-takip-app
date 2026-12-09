import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { Linking } from 'react-native';

const CID_KEY = 'ft_cid_v1';
const SEC_KEY = 'ft_sec_v1';
const PROF_KEY = 'ft_prof_v1';

async function setSec(k: string, v: string) {
  try { await SecureStore.setItemAsync(k, v); } catch { await AsyncStorage.setItem('@fb_' + k, v); }
}
async function getSec(k: string): Promise<string | null> {
  try { const v = await SecureStore.getItemAsync(k); if (v !== null) return v; } catch {}
  return await AsyncStorage.getItem('@fb_' + k);
}
async function delSec(k: string) {
  try { await SecureStore.deleteItemAsync(k); } catch {}
  await AsyncStorage.removeItem('@fb_' + k);
}

export async function getAuthCredentials(): Promise<{ clientId: string; secret: string }> {
  let cid = (await getSec(CID_KEY)) || (await AsyncStorage.getItem('@cid'));
  if (!cid) cid = 'u_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  await setSec(CID_KEY, cid);
  await AsyncStorage.setItem('@cid', cid);

  let sec = await getSec(SEC_KEY);
  if (!sec || sec.length < 24) {
    const bytes = await Crypto.getRandomBytesAsync(32);
    sec = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
    await setSec(SEC_KEY, sec);
  }
  return { clientId: cid, secret: sec };
}

export async function getAuthHeaders(): Promise<Record<string, string>> {
  const { clientId, secret } = await getAuthCredentials();
  return {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer ' + secret,
    'X-Client-Id': clientId,
  };
}

export async function saveProfilesEncrypted(list: any[]): Promise<void> {
  const raw = JSON.stringify(list);
  const size = 1500, parts = Math.ceil(raw.length / size) || 1;
  await setSec(PROF_KEY + '_n', String(parts));
  for (let i = 0; i < parts; i++) await setSec(PROF_KEY + '_' + i, raw.slice(i * size, (i + 1) * size));
}

export async function loadProfilesEncrypted(): Promise<any[]> {
  const nStr = await getSec(PROF_KEY + '_n');
  if (nStr) {
    let raw = '';
    const n = Number(nStr) || 0;
    for (let i = 0; i < n; i++) raw += (await getSec(PROF_KEY + '_' + i)) || '';
    try { return JSON.parse(raw); } catch { return []; }
  }
  const legacy = await AsyncStorage.getItem('@profiles_v1');
  if (legacy) {
    try {
      const parsed = JSON.parse(legacy);
      await saveProfilesEncrypted(parsed);
      await AsyncStorage.removeItem('@profiles_v1');
      return parsed;
    } catch {}
  }
  return [];
}

export function isSafeHttpsUrl(rawUrl: string): boolean {
  try {
    const u = new URL((rawUrl || '').trim());
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || /^(127\.|10\.|192\.168\.|169\.254\.)/.test(h)) return false;
    return true;
  } catch { return false; }
}

export function safeOpenUrl(rawUrl: string) {
  if (isSafeHttpsUrl(rawUrl)) Linking.openURL(rawUrl.trim()).catch(() => {});
}

export async function wipeAllLocalData(): Promise<void> {
  const n = Number((await getSec(PROF_KEY + '_n')) || 0);
  for (let i = 0; i < n; i++) await delSec(PROF_KEY + '_' + i);
  await delSec(PROF_KEY + '_n');
  await delSec(SEC_KEY);
  await delSec(CID_KEY);
  await AsyncStorage.clear();
}
