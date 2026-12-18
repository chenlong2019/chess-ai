import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { arenaService } from './analysisClient.web';
import { readArena,saveArena,type ArenaStatus } from './arenaStorage.web';
import { defaultArena,arenaRoles, nextRole, roleNames, startArena, stepArena, type ArenaBatch, type ArenaConfig } from './arena';
import { engineLabels } from './gameEngine';

const services = ['cpp','pikafish'] as const;
type Service = typeof services[number];
type Health = Partial<Record<Service,Awaited<ReturnType<typeof arenaService>>>>;
export const stateLabels = {idle:'待开始',queued:'排队中',running:'对弈中',paused:'已暂停',stopped:'已停止',failed:'测试中断',done:'已完成'};
export function useArena() {
  const [status,setStatus] = useState<ArenaStatus>('idle');
  const [config,setConfig] = useState(defaultArena);
  const [ready,setReady] = useState(false);
  const [saveError,setSaveError] = useState(false);
  const previous = useRef<ArenaBatch | undefined>(undefined);
  const [health,setHealth] = useState<Health>({});
  const [batch,setBatch] = useState<ArenaBatch>();
  const [error,setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const probe = useRef<AbortController | null>(null);
  useEffect(()=>{
    let mounted = true;
    readArena().then(saved=>{
      if (!mounted || !saved) return;
      previous.current = saved.batch;
      setConfig(saved.batch.config);
      setBatch(saved.batch);
      setStatus(saved.status);
      setError(saved.error);
    }).catch(()=>{if (mounted) setSaveError(true);}).finally(()=>{if (mounted) setReady(true);});
    return ()=>{mounted=false;};
  },[]);
  useEffect(()=>{
    if (!batch || !ready || saveError) return;
    void saveArena(batch,status,error,previous.current).catch(()=>setSaveError(true));
    previous.current = batch;
  },[batch,status,error,ready,saveError]);

  const refresh = useCallback(async (config?:ArenaConfig) => {
    probe.current?.abort();
    const controller = probe.current = new AbortController();
    const selected = services.filter(engine => !config || arenaRoles.some(role=>config[role].engine===engine));
    const result: Health = Object.fromEntries(await Promise.all(selected.map(async engine=>
      [engine,await arenaService(engine,controller.signal)])));
    if (!controller.signal.aborted) setHealth(old=>({...old,...result}));
    return result;
  },[]);
  useFocusEffect(useCallback(()=>{
    void refresh();
    return ()=>{
      probe.current?.abort();
      active.current?.abort();
      setStatus(old=>old==='running' ? 'paused' : old);
    };
  },[refresh]));
  const locked = status==='running' || status==='paused' || status==='failed';
  useEffect(()=>{
    if (!locked) return;
    const leave = (event:BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', leave);
    return ()=>window.removeEventListener('beforeunload',leave);
  },[locked]);

  function interrupt(next:'paused'|'stopped') {
    active.current?.abort();
    probe.current?.abort();
    setStatus(next);
  }

  async function run(config?:ArenaConfig) {
    active.current?.abort();
    const controller = active.current = new AbortController();
    const {signal} = controller;
    let current = config ? startArena(config) : batch;
    if (!current) return;
    setBatch(current);
    setError('');
    setStatus('running');
    let stage = '连接引擎';
    try {
      const checked = await refresh(current.config);
      if (signal.aborted) return;
      for (const role of arenaRoles) {
        const {engine,threads} = current.config[role];
        if (engine==='js') continue;
        const service = checked[engine];
        if (service?.error) throw Error(service.error);
        if (service?.limit && threads>service.limit) throw Error(`${roleNames[role]}的 ${engineLabels[engine]} 最多可用 ${service.limit} 线程，请停止并调整设置`);
      }
      while (!signal.aborted) {
        const game = current.games[current.games.length-1];
        if (game.reason) { setStatus('done'); return; }
        const role = nextRole(game);
        stage = `第 ${game.number} 局 · ${roleNames[role]} · ${role==='judge' ? `第 ${game.searches.length} 手后` : `第 ${game.searches.length+1} 手`}`;
        current = await stepArena(current,signal);
        if (!signal.aborted) setBatch(current);
      }
    } catch (cause) {
      if (signal.aborted) return;
      setStatus('failed');
      setError(`${stage} · ${cause instanceof Error ? cause.message : '搜索失败'}`);
    }
  }
  return {config,setConfig,ready,saveError,status,health,batch,locked,error,refresh,interrupt,run};
}
