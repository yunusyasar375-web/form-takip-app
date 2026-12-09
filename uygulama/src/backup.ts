import { Platform, Share } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';

export async function exportBackupToCloud(forms: any[], settings: any, profiles: any[]): Promise<string> {
  const today = new Date().toISOString().slice(0, 10);
  const fileName = `FormTakip_Yedek_${today}.json`;
  const payload = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), settings, profiles, forms }, null, 2);

  if (Platform.OS === 'android') {
    const dir = await Directory.pickDirectoryAsync();
    const created = dir.createFile(fileName, 'application/json');
    await created.write(payload);
    return `✅ Yedek seçtiğin klasöre (${fileName}) kaydedildi!`;
  } else {
    const f = new File(Paths.cache, fileName);
    if (f.exists) await f.delete();
    f.create();
    await f.write(payload);
    await Share.share({ url: f.uri, title: fileName });
    return `✅ Yedek paylaşım penceresi açıldı ("Dosyalara / iCloud Drive'a Kaydet" seçebilirsin).`;
  }
}

export async function importBackupFromFile(apiUrl: string, headers: Record<string, string>, pushToken: string | null): Promise<{ settings?: any; profiles?: any[]; restoredCount: number } | null> {
  const res = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'text/plain', '*/*'], copyToCacheDirectory: true });
  if (res.canceled || !res.assets?.length) return null;
  const text = await new File(res.assets[0].uri).text();
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object') throw new Error('Geçersiz yedek dosyası.');

  let restoredCount = 0;
  if (Array.isArray(data.forms) && data.forms.length > 0) {
    const r = await fetch(apiUrl + '/api/restore', {
      method: 'POST',
      headers,
      body: JSON.stringify({ forms: data.forms, push_token: pushToken }),
    });
    const rJson = await r.json().catch(() => ({}));
    restoredCount = Number(rJson.restored || 0);
  }
  return {
    settings: data.settings,
    profiles: Array.isArray(data.profiles) ? data.profiles : undefined,
    restoredCount,
  };
}
