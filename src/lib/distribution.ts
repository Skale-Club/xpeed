export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=club.skale.xpeed';

export function isPlayDistribution(): boolean {
  return import.meta.env.VITE_ANDROID_DISTRIBUTION === 'play';
}
