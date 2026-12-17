import { createContext, useContext } from 'react';
import { Platform, useColorScheme } from 'react-native';

export const lightAppearance = {
  dark: false, darkBoard: false, bg: '#F2F2F7', surface: '#FFFFFF', secondarySurface: '#E9E9EF',
  text: '#17171C', secondaryText: '#61616D', separator: '#D5D5DE',
  accent: '#4546B5', onAccent: '#FFFFFF', tint: '#EAEAFF', danger: '#BA2734', switchOn: '#278546',
  backdrop: 'rgba(15,16,24,0.38)',
  hero: '#414092', heroText: '#FFFFFF', heroDetail: '#EEEEFF', heroButton: '#FFFFFF', heroButtonText: '#34356F',
};
export type AppAppearance = typeof lightAppearance;
const defaultDark: AppAppearance = {
  ...lightAppearance,
  dark: true, darkBoard: true, bg: '#0D0D11', surface: '#1C1C22', secondarySurface: '#2C2C34',
  text: '#F6F6FA', secondaryText: '#B0B0BC', separator: '#3A3A45',
  accent: '#BBBBFF', onAccent: '#202047', tint: '#303049', danger: '#FF9398', switchOn: '#32874B',
  backdrop: 'rgba(0,0,0,0.66)', hero: '#302F70',
};

// iPadOS can report a desktop Mac user agent in Safari.
const iosDevice = Platform.OS === 'ios' || (Platform.OS === 'web' && typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)));
const iosDark: AppAppearance = {
  dark: true, darkBoard: true, bg: '#000000', surface: '#1c1c1e', secondarySurface: '#2c2c2e',
  text: '#f2f2f7', secondaryText: '#8e8e93', separator: '#38383a',
  accent: '#30b0ff', onAccent: '#07131c', tint: '#152c3a', danger: '#ff6b5e', switchOn: '#30b0ff',
  backdrop: 'rgba(0,0,0,0.72)',
  hero: '#1c1c1e', heroText: '#f2f2f7', heroDetail: '#8e8e93', heroButton: '#30b0ff', heroButtonText: '#07131c',
};
export const darkAppearance = iosDevice ? iosDark : defaultDark;
export type ColorMode = 'system' | 'light' | 'dark';
const ColorModeContext = createContext<ColorMode>('system');

export function useAppearance() {
  const mode = useContext(ColorModeContext);
  const systemDark = useColorScheme() === 'dark';
  return mode === 'dark' || (mode === 'system' && systemDark) ? darkAppearance : lightAppearance;
}

export { ColorModeContext };
