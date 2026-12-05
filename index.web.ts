import '@expo/metro-runtime';
import { registerRootComponent } from 'expo';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

/**
 * Web 根组件：同步注册，避免 AppRegistry 的 runApplication 早于注册完成。
 *
 * 加载顺序：CanvasKit(WASM) → 动态 import App。
 * Skia 模块求值时必须已有 global.CanvasKit，因此 App 只能用动态 import。
 * 原生端（iOS/Android）走 index.ts，同步注册 App，不需要这一层。
 *
 * 本文件为 .ts，JSX 不可用，故用 React.createElement。
 * wasm 由 `npx setup-skia-web` 生成放在 public/canvaskit.wasm，
 * Metro 将它映射到站点根路径 /canvaskit.wasm。
 */
function Root() {
  const [App, setApp] = useState<React.ComponentType | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { LoadSkiaWeb } = await import(
          '@shopify/react-native-skia/lib/module/web'
        );
        await LoadSkiaWeb({ locateFile: () => '/canvaskit.wasm' });
        const module = await import('./src/WebRoutes');
        // 用函数式 setter，避免 React 把组件本身当作 updater 调用
        if (!cancelled) setApp(() => module.default);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) {
    return React.createElement(
      View,
      { style: styles.center },
      React.createElement(
        Text,
        { style: styles.error },
        `棋盘页面加载失败：${error}`,
      ),
    );
  }

  if (!App) {
    return React.createElement(
      View,
      { style: styles.center },
      React.createElement(ActivityIndicator, {
        size: 'large',
        color: '#6B4423',
      }),
      React.createElement(Text, { style: styles.loading }, '正在加载棋盘…'),
    );
  }

  return React.createElement(App);
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F3EAD8',
  },
  loading: {
    marginTop: 12,
    color: '#8A6D4B',
    fontSize: 14,
  },
  error: {
    color: '#B81C22',
    fontSize: 14,
    paddingHorizontal: 24,
    textAlign: 'center',
  },
});

registerRootComponent(Root);
