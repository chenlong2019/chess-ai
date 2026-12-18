import { router } from 'expo-router';
import { Directory, File, Paths } from 'expo-file-system';
import { shareAsync } from 'expo-sharing';
import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import { arenaNativeSavePayload, arenaSharePayload } from '../arenaShare';
import { insertRecordIfAbsent } from '../recordLibrary';

// Keep the login and HttpOnly session inside a single same-origin WebView.
const origin = process.env.EXPO_PUBLIC_ARENA_ORIGIN ?? 'https://203.195.197.183';
const trusted = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin);

function isCloudUrl(url:string) {
  try {
    const target=new URL(url), allowed=new URL(origin);
    return target.protocol==='https:' && target.host===allowed.host;
  } catch {
    return false;
  }
}

export default function ArenaScreen() {
  const colors = useAppearance();
  const [failed,setFailed] = useState(false);
  const [revision,reload] = useState(0);
  const sharing = useRef(false);
  const saving = useRef(false);
  const uri = `${origin}/arena?client=app&theme=${colors.dark ? 'dark' : 'light'}`;
  function retry() {
    setFailed(false);
    reload(n => n+1);
  }
  async function onMessage({nativeEvent}: WebViewMessageEvent) {
    if (nativeEvent.url !== uri) return;
    const record = arenaNativeSavePayload(nativeEvent.data);
    if (record) {
      if (saving.current) return;
      saving.current = true;
      try {
        const added = await insertRecordIfAbsent(record);
        Alert.alert(added ? '已保存' : '棋谱已存在', added ? '对局已保存到我的棋谱。' : '这局已经在我的棋谱中。');
      } catch {
        Alert.alert('保存失败', '请稍后重试。');
      } finally {
        saving.current = false;
      }
      return;
    }
    if (sharing.current) return;
    const payload = arenaSharePayload(nativeEvent.data);
    if (!payload) return;
    sharing.current = true;
    try {
      const directory = new Directory(Paths.cache,'arena-exports');
      directory.create({idempotent:true});
      const file = new File(directory,payload.filename);
      file.create({overwrite:true});
      await file.write(payload.base64,{encoding:'base64'});
      await shareAsync(file.uri,{mimeType:payload.mimeType,dialogTitle:'导出云端对弈'});
    } catch {
      Alert.alert('导出失败','请检查可用空间，或在电脑上登录同一账号导出。');
    } finally {
      sharing.current = false;
    }
  }
  return <View style={[styles.page,{backgroundColor:colors.bg}]}>
    <View style={[styles.nav,{borderBottomColor:colors.separator}]}>
      <Pressable accessibilityRole="button" accessibilityLabel="返回首页" style={styles.button}
        onPress={()=>router.canGoBack()?router.back():router.replace('/')}>
        <AppIcon name="back" color={colors.accent} size={19}/><Text style={{color:colors.accent}}>返回</Text>
      </Pressable>
      <Text style={[styles.title,{color:colors.text}]}>云端对弈</Text>
      <Pressable accessibilityRole="button" style={styles.button} onPress={retry}>
        <Text style={{color:colors.accent}}>刷新</Text>
      </Pressable>
    </View>
    {failed || !trusted ? <View style={styles.center}>
      <Text style={[styles.title,{color:colors.text}]}>无法连接云端</Text>
      <Text style={{color:colors.secondaryText}}>已提交的对弈会继续运行。</Text>
      <Pressable accessibilityRole="button" style={styles.button} onPress={retry}><Text style={{color:colors.accent}}>重新连接</Text></Pressable>
    </View> : <WebView key={revision} source={{uri}} style={{backgroundColor:colors.bg}}
      originWhitelist={[origin]} onShouldStartLoadWithRequest={request=>{
        if (isCloudUrl(request.url)) return true;
        void Linking.openURL(request.url).catch(()=>undefined);
        return false;
      }}
      onMessage={onMessage} onError={()=>setFailed(true)} onHttpError={({nativeEvent})=>{if(nativeEvent.url===uri)setFailed(true);}}
      onContentProcessDidTerminate={retry} onRenderProcessGone={()=>setFailed(true)}
      allowFileAccess={false} mixedContentMode="never" thirdPartyCookiesEnabled={false}
      startInLoadingState renderLoading={()=><View style={[StyleSheet.absoluteFill,styles.center,{backgroundColor:colors.bg}]}>
        <ActivityIndicator color={colors.accent}/><Text style={{color:colors.secondaryText}}>正在连接云端…</Text>
      </View>}/>}
  </View>;
}
const styles=StyleSheet.create({
  page:{flex:1},
  nav:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',borderBottomWidth:StyleSheet.hairlineWidth},
  button:{flexDirection:'row',alignItems:'center',justifyContent:'center',minWidth:76,minHeight:46},
  title:{fontSize:17,fontWeight:'600'},
  center:{flex:1,alignItems:'center',justifyContent:'center',gap:12},
});
