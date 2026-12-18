import { useEffect, useEffectEvent, useState } from 'react';
import { arenaSlots, type ArenaConfig, type ArenaGame } from '../arena';
import { engineLabels } from '../gameEngine';
import { stateLabels } from '../useArena.web';

import type { Preview } from '../arenaRemote.web';

interface ListProps {
  games:Preview[];
  config:ArenaConfig;
  status:keyof typeof stateLabels;
  selected?:number;
  onSelect:(number:number)=>void;
  onWatch:(number:number)=>void;
}

export function ArenaList({games,config,status,selected,onSelect,onWatch}:ListProps) {
  return <ol className="ar-games" aria-label="对局列表">
    {arenaSlots(config,games).map(({number,game,red,black})=>{
      const label = !game ? status==='stopped' ? '已取消' : '待开始' : game.reason ?? stateLabels[status];
      return <li key={number} aria-current={number===selected?'true':undefined}>
        <button className="ar-game-info" disabled={!game} onClick={()=>onSelect(number)} aria-label={`查看第 ${number} 局记录`}>
          <strong>第 {number} 局　<span className="ar-red-text">{red} {engineLabels[config[red].engine]}</span> 对 {black} {engineLabels[config[black].engine]}</strong>
          <span>{label}{game && ` · ${game.ply} 手`}</span>
        </button>
        <button disabled={!game} aria-label={`观战第 ${number} 局`} onClick={()=>onWatch(number)}>{game?.reason?'回放':'观战'}</button>
      </li>;
    })}
  </ol>;
}

export function Playback({game,ply,playing,setPlaying,setCursor,onSave,saving=false,saved=false}:{game:ArenaGame;ply:number;playing:boolean;
  setPlaying:(active:boolean)=>void;setCursor:(ply?:number)=>void;onSave?:()=>void;saving?:boolean;saved?:boolean}) {
  const [delay,setDelay] = useState(1000);
  const count = game.searches.length;
  // The playback clock never schedules engine work. A live game can advance
  // while an observer is replaying an earlier part of its move list.
  const tick = useEffectEvent(()=>{
    if (ply+1>=count) { setCursor(); setPlaying(false); }
    else setCursor(ply+1);
  });
  useEffect(()=>{
    if (!playing) return;
    const timer = window.setTimeout(()=>tick(),delay);
    return ()=>window.clearTimeout(timer);
  },[playing,ply,delay]);
  return <div className="ar-card ar-playback">
    <input type="range" aria-label="回放手数" value={ply} min={0} max={count} disabled={!count}
      onChange={e=>{setPlaying(false);setCursor(e.target.valueAsNumber);}}/>
    <div className="ar-row"><div className="ar-actions">
      <button disabled={!count} onClick={()=>{
        if (!playing && ply===count) setCursor(0);
        setPlaying(!playing);
      }}>{playing?'暂停回放':'自动回放'}</button>
      <select aria-label="回放速度" value={delay} onChange={e=>setDelay(Number(e.target.value))}>
        <option value={2000}>0.5×</option><option value={1000}>1×</option><option value={500}>2×</option><option value={250}>4×</option>
      </select>
      {onSave && <button className="ar-primary" disabled={!count||saving||saved} onClick={onSave}>
        {saving?'保存中…':saved?'已保存':'保存对局'}</button>}
    </div>
    <button className="ar-primary" disabled={ply===count && !playing} onClick={()=>{setCursor();setPlaying(false);}}>{game.reason?'回到终局':'回到现场'}</button></div>
  </div>;
}
