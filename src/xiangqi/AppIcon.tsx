import Svg, { Path } from 'react-native-svg';
import { Platform } from 'react-native';

const paths = {
  commentary: 'M6 18H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-8l-6 4v-4zM7 8h10M7 13h6',
  bookmark: 'M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z',
  saved: 'M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1zM9 10l2 2 4-4',
  copy: 'M10 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  close: 'M6 6l12 12M18 6 6 18',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  top: 'M5 4h14M12 21V8m-6 6 6-6 6 6',
  home: 'M3 10.5 12 3l9 7.5V21h-6v-7H9v7H3z',
  book: 'M12 6c-2-2-6-2.5-9-1.5V20c3-1 7-.5 9 1 2-1.5 6-2 9-1V4.5C18 3.5 14 4 12 6zm0 0v15',
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  folderPlus: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 11v6m-3-3h6',
  trash: 'M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v5m4-5v5',
  fileImport: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M2 15h10m-3-3 3 3-3 3',
  person: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 21v-2a8 7 0 0 1 16 0v2z',
  edit: 'M4 20h4l10.5-10.5-4-4L4 16v4zM13.5 6.5l4 4',
  lock: 'M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zm3 0V7a3 3 0 0 1 6 0v3',
  users: 'M14 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM3 20v-1c0-3.6 3.2-6 7.5-6s7.5 2.4 7.5 6v1M17 4.7a3.5 3.5 0 0 1 0 6.6M18 14c2.4.8 3.5 2.6 3.5 5',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.5 5 5',
  sliders: 'M3 6h7m5 0h6M3 12h11m5 0h2M3 18h3m5 0h10M10 3.5v5M14 9.5v5M7 15.5v5',
  cpu: 'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm2 4h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  history: 'M3 5v5h5M3 10a9 9 0 1 1 1 7m8-10v5l3 2',
  play: 'M7 4.5 20 12 7 19.5z',
  pause: 'M8 5v14M16 5v14',
  chevron: 'm9 5 7 7-7 7',
  back: 'm15 5-7 7 7 7',
  menu: 'M4 6h16M4 12h16M4 18h16',
  undo: 'm8 4-5 5 5 5M4 9h10a6 6 0 0 1 0 12',
  hint: 'M9 18h6m-5 3h4M8 15c0-2-3-3-3-7a7 7 0 1 1 14 0c0 4-3 5-3 7l-.5 1h-7z',
  volume: 'M3 10h4l5-5v14l-5-5H3zm12-2a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
  music: 'M9 17V5l10-2v12m-10 2a3 2.5 0 1 1-6 0 3 2.5 0 0 1 6 0zm10-2a3 2.5 0 1 1-6 0 3 2.5 0 0 1 6 0z',
  target: 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0zm-5 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  chart: 'M3 4v16h18M6 15l5-6 4 3 6-7',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  flip: 'm3 7 4-4 4 4M7 3v16m14-2-4 4-4-4m4 4V5',
  alert: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v6m0 3h.01',
  check: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12l3 3 5-6',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5m0-8h.01',
  smile: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 9.5h.01M15.5 9.5h.01M8 14c1 1.5 2.4 2 4 2s3-.5 4-2',
  trophy: 'M8 4h8v5a4 4 0 0 1-8 0zM8 6H5v1a3 3 0 0 0 3 3m8-4h3v1a3 3 0 0 1-3 3M12 13v4m-3 3h6m-6 0v-3h6v3',
  flag: 'M5 21V4m0 0h11l-2.5 3.5L16 11H5',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18',
  wifi: 'M4.5 9.5a11 11 0 0 1 15 0M7.5 12.5a6.5 6.5 0 0 1 9 0M10.3 15.5a2.5 2.5 0 0 1 3.4 0M12 19h.01',
  layers: 'm12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5',
};

export function AppIcon({name, size = 22, color}: {name: keyof typeof paths; size?: number; color: string}) {
  return <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={Platform.OS === 'web' ? undefined : false} aria-hidden>
    <Path d={paths[name]} stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"/>
  </Svg>;
}
