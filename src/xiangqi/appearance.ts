import { useColorScheme } from 'react-native';

export const lightAppearance = {
  dark: false, bg: '#F2F2F7', surface: '#FFFFFF', secondarySurface: '#E9E9EF',
  text: '#17171C', secondaryText: '#61616D', separator: '#D5D5DE',
  accent: '#4546B5', onAccent: '#FFFFFF', tint: '#EAEAFF', danger: '#BA2734',
  backdrop: 'rgba(15,16,24,0.38)',
};
export type AppAppearance = typeof lightAppearance;
export const darkAppearance: AppAppearance = {
  dark: true, bg: '#0D0D11', surface: '#1C1C22', secondarySurface: '#2C2C34',
  text: '#F6F6FA', secondaryText: '#B0B0BC', separator: '#3A3A45',
  accent: '#BBBBFF', onAccent: '#202047', tint: '#303049', danger: '#FF9398',
  backdrop: 'rgba(0,0,0,0.66)',
};
export function useAppearance() {
  return useColorScheme() === 'dark' ? darkAppearance : lightAppearance;
}
