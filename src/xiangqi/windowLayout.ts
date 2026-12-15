import { Platform, useWindowDimensions, type ModalProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { boardLayout } from './layout';

// The native modal needs to allow the same orientations as the iPad app.
export const modalOrientations: ModalProps['supportedOrientations'] = Platform.OS==='ios' && Platform.isPad
  ? ['portrait','portrait-upside-down','landscape-left','landscape-right'] : undefined;

export function useWindowLayout() {
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const width = screen.width - insets.left - insets.right;
  const height = screen.height - insets.top - insets.bottom;
  const columns = width >= 900 && screen.fontScale <= 1.25;
  return { ...boardLayout(width,height), width, height, fontScale:screen.fontScale, columns };
}
