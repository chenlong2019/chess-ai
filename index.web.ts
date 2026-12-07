import '@expo/metro-runtime';
import { registerRootComponent } from 'expo';
import { createElement, useEffect } from 'react';
import WebRoutes from './src/WebRoutes';
import { loadBoard } from './src/xiangqi/render/BoardSurface.web';

function Root() {
  useEffect(() => {
    if (!['/', '/configure'].includes(window.location.pathname)) return;
    // Warm the board after the first paint, while the player chooses a game.
    const frame = requestAnimationFrame(() => { void loadBoard().catch(() => {}); });
    return () => cancelAnimationFrame(frame);
  }, []);

  return createElement(WebRoutes);
}

registerRootComponent(Root);
