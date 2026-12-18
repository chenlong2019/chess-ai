import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState, type CSSProperties } from 'react';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import { request, type Caps } from '../arenaRemote.web';
import './arena.css';

function safeDestination(value?: string) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

type ToastMessage = {type:'success'|'error';title:string;message:string};

function authTheme(colors:ReturnType<typeof useAppearance>):CSSProperties {
  return {
    '--panel': colors.surface, '--text': colors.text, '--muted': colors.secondaryText,
    '--edge': colors.separator, '--accent': colors.accent, '--on-accent': colors.onAccent,
    '--tint': colors.tint, '--danger': colors.danger, '--bg': colors.bg,
    '--danger-bg': colors.dark ? '#3A1D22' : '#FFF1F0', '--danger-edge': colors.dark ? '#7A2E38' : '#FFC9C4',
    '--success': colors.dark ? '#65D49A' : '#228456', '--success-bg': colors.dark ? '#153629' : '#EFFAF3',
    '--success-edge': colors.dark ? '#2F7758' : '#B9E6C9',
    '--subtle': colors.dark ? '#26262e' : '#f7f8fc', colorScheme: colors.dark ? 'dark' : 'light',
  } as CSSProperties;
}

export function AuthScreen({mode='login'}:{mode?:'login'|'register'}) {
  const {next,notice} = useLocalSearchParams<{next?:string;notice?:string}>();
  const destination = safeDestination(next);
  const colors = useAppearance();
  const [authenticated,setAuthenticated] = useState<boolean|null>(null);
  const [username,setUsername] = useState('');
  const [password,setPassword] = useState('');
  const [confirm,setConfirm] = useState('');
  const [busy,setBusy] = useState(false);
  const [toast,setToast] = useState<ToastMessage|null>(()=>notice==='logged-out'
    ? {type:'success',title:'已退出登录',message:'请使用账号重新登录'}
    : null);
  useEffect(()=>{
    let alive = true;
    request<Caps>('/capabilities').then(({data})=>{if(alive)setAuthenticated(!!data?.authenticated);})
      .catch(()=>{if(alive)setAuthenticated(false);});
    return ()=>{alive=false;};
  },[]);
  useEffect(()=>{
    if(!toast) return;
    const timer=window.setTimeout(()=>setToast(current=>current===toast?null:current),toast.type==='error'?4000:3000);
    return ()=>window.clearTimeout(timer);
  },[toast]);
  async function submit() {
    if (busy) return;
    const failTitle=mode==='register'?'注册失败':'登录失败';
    if (mode==='register' && password!==confirm) {
      setToast({type:'error',title:failTitle,message:'两次输入的密码不一致'});
      return;
    }
    setBusy(true);
    setToast(null);
    try {
      await request(mode==='register' ? '/session/register' : '/session',
        {method:'POST', body:{username,password}});
      setToast({type:'success',title:mode==='register'?'注册成功':'登录成功',
        message:mode==='register'?'正在登录并进入…':'正在进入…'});
      window.setTimeout(()=>router.replace(destination as never), 800);
    } catch(err) {
      setBusy(false);
      setToast({type:'error',title:failTitle,message:err instanceof Error ? err.message : '登录状态更新失败'});
    }
  }
  return <main className="ar-page ar-auth-page" style={authTheme(colors)}>
    <div className="ar-wrap ar-auth-wrap">
      <section className="ar-card ar-cloud-login">
        <div className="ar-cloud-icon"><AppIcon name="person" size={26} color="currentColor"/></div>
        <h1>{mode==='register' ? '注册账号' : '登录账号'}</h1>
        <p>登录后可以创建云端任务、跨设备观战、查看报告和导出棋谱。当前会话暂不设置失效时间。</p>
        {authenticated === true ? <div className="ar-actions">
          <button className="ar-primary" onClick={()=>router.replace(destination as never)}>继续</button>
          <button onClick={()=>router.replace('/arena' as never)}>打开云端测试</button>
        </div> : <form onSubmit={e=>{e.preventDefault(); void submit();}}>
          <label className="ar-field">账号
            <input name="username" required autoCapitalize="none" spellCheck={false} autoComplete="username"
              placeholder=" " maxLength={mode==='register'?32:100} value={username} onChange={e=>setUsername(e.target.value)}/>
          </label>
          <label className="ar-field">密码
            <input name="password" type="password" required autoComplete={mode==='register'?'new-password':'current-password'}
              placeholder=" " maxLength={256} minLength={mode==='register'?12:undefined} value={password} onChange={e=>setPassword(e.target.value)}/>
          </label>
          {mode==='register' && <label className="ar-field">确认密码
            <input type="password" required autoComplete="new-password" maxLength={256}
              placeholder=" " value={confirm} onChange={e=>setConfirm(e.target.value)}/>
          </label>}
          <button className="ar-primary" disabled={busy}>{busy ? (mode==='register'?'注册中…':'登录中…') : (mode==='register'?'注册并登录':'登录')}</button>
          {mode==='login' ? <button type="button"
            onClick={()=>router.push(`/register?next=${encodeURIComponent(destination)}` as never)}>还没有账号？去注册</button>
            : <button type="button" onClick={()=>router.push(`/login?next=${encodeURIComponent(destination)}` as never)}>已有账号？去登录</button>}
        </form>}
      </section>
    </div>
    {toast && <div className={`ar-toast ar-toast-${toast.type}`} role={toast.type==='error'?'alert':'status'}
      aria-live={toast.type==='error'?'assertive':'polite'}>
      <span className="ar-toast-icon"><AppIcon name={toast.type==='error'?'alert':'check'} size={19} color="currentColor"/></span>
      <span className="ar-toast-copy"><strong>{toast.title}</strong><span>{toast.message}</span></span>
      <button type="button" className="ar-toast-close" aria-label="关闭提示" onClick={()=>setToast(null)}>×</button>
    </div>}
  </main>;
}
