import { createContext, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useAudioPlayer } from 'expo-audio';

export type MoveSound = 'move' | 'capture' | 'check' | 'mustRespond';
export const SoundEffectsContext = createContext(true);

export function useGameAudio(music: boolean, effects: boolean, sound: { kind: MoveSound } | undefined, mate: boolean) {
  const background = useAudioPlayer(music ? require('../../assets/xiangqi/audio/yangguan-sandie.mp3') : null);
  const move = useAudioPlayer(effects ? require('../../assets/xiangqi/audio/move.wav') : null);
  const capture = useAudioPlayer(effects ? require('../../assets/xiangqi/audio/capture.wav') : null);
  const check = useAudioPlayer(effects ? require('../../assets/xiangqi/audio/check.wav') : null);
  const checkmate = useAudioPlayer(effects ? require('../../assets/xiangqi/audio/checkmate.wav') : null);
  const mustRespond = useAudioPlayer(effects ? require('../../assets/xiangqi/audio/must-respond.wav') : null);
  const previous = useRef(sound);
  const [active, setActive] = useState(AppState.currentState !== 'background');

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => setActive(state === 'active'));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!music || !active) return;
    Object.assign(background, { loop: true, volume: 0.45 });
    background.play();
    // A saved preference can load before the browser allows autoplay.
    const retry = () => { if (!background.playing) background.play(); };
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener('click', retry);
      document.addEventListener('keydown', retry);
    }
    return () => {
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        document.removeEventListener('click', retry);
        document.removeEventListener('keydown', retry);
      }
    };
  }, [active, background, music]);

  useEffect(() => {
    if (!active && music) background.pause();
  }, [active, background, music]);

  useEffect(() => {
    const changed = previous.current !== sound;
    previous.current = sound;
    if (!changed || !effects || !active || !sound) return;
    const players = { move, capture, check, checkmate, mustRespond };
    const player = mate ? checkmate : players[sound.kind];
    // A quick reply should still land on the board while the previous announcement finishes.
    if (mate || sound.kind !== 'move') {
      for (const other of [capture, check, checkmate, mustRespond]) {
        if (other !== player && other.playing) other.pause();
      }
    }
    let cancelled = false;
    void player.seekTo(0).then(() => {
      if (!cancelled) player.play();
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [active, capture, checkmate, check, effects, mate, move, mustRespond, sound]);
}
