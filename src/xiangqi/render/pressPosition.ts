import { Platform, type GestureResponderEvent } from 'react-native';

export function pressPosition(event: GestureResponderEvent, width: number, height: number) {
  if (Platform.OS === 'web') {
    const bounds = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
    const input = event.nativeEvent as unknown as MouseEvent & Partial<TouchEvent>;
    const pointer = input.changedTouches?.[0] ?? input;
    if (Number.isFinite(pointer.clientX) && Number.isFinite(pointer.clientY) && bounds.width && bounds.height) {
      return {
        x: (pointer.clientX - bounds.left) * width / bounds.width,
        y: (pointer.clientY - bounds.top) * height / bounds.height,
      };
    }
  }
  return { x: event.nativeEvent.locationX, y: event.nativeEvent.locationY };
}
