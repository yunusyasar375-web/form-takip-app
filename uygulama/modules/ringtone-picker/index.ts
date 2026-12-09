import { requireOptionalNativeModule } from 'expo-modules-core';

const Mod = requireOptionalNativeModule<any>('RingtonePicker');

export async function getSystemTones(type = 7): Promise<{ title: string; uri: string }[]> {
  if (!Mod?.getSystemTones) return [];
  try { return await Mod.getSystemTones(type); } catch { return []; }
}

export async function openChannelSoundSettings(channelId: string): Promise<boolean> {
  if (!Mod?.openChannelSoundSettings) return false;
  try { await Mod.openChannelSoundSettings(channelId); return true; } catch { return false; }
}
