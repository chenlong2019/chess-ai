import { useEffect, useState, type ComponentProps } from 'react';
import { ActivityIndicator, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { useAppearance } from '../appearance';
import { createBoardMetrics } from '../layout';
import type { Board as GameBoard } from './Board';

let loaded: typeof GameBoard | undefined;
let pending: Promise<typeof GameBoard> | undefined;

export function loadBoard() {
  return pending ??= (async () => {
    const { LoadSkiaWeb } = await import('@shopify/react-native-skia/lib/module/web');
    await LoadSkiaWeb({ locateFile: () => '/canvaskit.wasm' });
    // Skia reads global.CanvasKit when its rendering module is evaluated.
    const module = await import('./Board');
    loaded = module.Board;
    return loaded;
  })();
}

export function Board(props: ComponentProps<typeof GameBoard>) {
  const colors = useAppearance();
  const { width } = useWindowDimensions();
  const [Renderer, setRenderer] = useState(() => loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (Renderer) return;
    let active = true;
    loadBoard().then(component => {
      if (active) setRenderer(() => component);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [Renderer]);

  if (Renderer) return <Renderer {...props}/>;
  const metrics = createBoardMetrics(Math.min(width, props.maxWidth ?? Math.min(560, width - 32)));
  return <View style={{ width: metrics.width, height: metrics.height, backgroundColor: colors.surface,
    justifyContent: 'center', alignItems: 'center', gap: 12 }}>
    {failed ? <>
      <Text style={{ color: colors.text }}>棋盘加载失败</Text>
      <Pressable accessibilityRole="button" onPress={() => window.location.reload()}
        style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 16 }}>
        <Text style={{color: colors.accent}}>重新加载</Text>
      </Pressable>
    </> : <ActivityIndicator accessibilityLabel="正在加载棋盘" color={colors.accent}/>}
  </View>;
}
