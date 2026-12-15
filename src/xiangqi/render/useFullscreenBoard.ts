import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { BackHandler, Platform } from 'react-native';

export function useFullscreenBoard() {
  const [fullscreen,setActive]=useState(false);
  const ownsBrowserScreen=useRef(false);
  const exit=useCallback(()=>setActive(false),[]);

  function enter() {
    setActive(true);
    // An embedded page or Safari may only allow the in-app layout.
    if (Platform.OS==='web' && document.fullscreenEnabled && !document.fullscreenElement) {
      ownsBrowserScreen.current=true;
      document.documentElement.requestFullscreen().catch(()=>{ownsBrowserScreen.current=false;});
    }
  }
  useFocusEffect(useCallback(()=>exit,[exit]));
  useEffect(()=>{
    if (!fullscreen) return;
    if (Platform.OS==='android') {
      const back=BackHandler.addEventListener('hardwareBackPress',()=>{exit();return true;});
      return ()=>back.remove();
    }
    if (Platform.OS==='web') {
      const escape=(event:KeyboardEvent)=>{if(event.key==='Escape') exit();};
      const changed=()=>{if (!document.fullscreenElement) exit();};
      document.addEventListener('keydown',escape);
      document.addEventListener('fullscreenchange',changed);
      return ()=>{
        document.removeEventListener('keydown',escape);
        document.removeEventListener('fullscreenchange',changed);
        if (ownsBrowserScreen.current && document.fullscreenElement===document.documentElement) {
          void document.exitFullscreen().catch(()=>{});
        }
        ownsBrowserScreen.current=false;
      };
    }
  },[fullscreen,exit]);
  return {fullscreen,enter,exit};
}
