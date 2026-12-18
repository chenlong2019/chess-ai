import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';

const origin = process.env.EXPO_PUBLIC_ARENA_ORIGIN ?? 'https://203.195.197.183';

export function AuthScreen({mode='login'}:{mode?:'login'|'register'}) {
  const colors = useAppearance();
  const uri = `${origin}/${mode}`;
  return <View style={[styles.page,{backgroundColor:colors.bg}]}>
    <View style={[styles.nav,{borderBottomColor:colors.separator}]}>
      <Pressable accessibilityRole="button" accessibilityLabel="返回首页" style={styles.button}
        onPress={()=>router.canGoBack()?router.back():router.replace('/')}>
        <AppIcon name="back" color={colors.accent} size={19}/><Text style={{color:colors.accent}}>返回</Text>
      </Pressable>
      <Text style={[styles.title,{color:colors.text}]}>{mode==='register'?'注册账号':'登录账号'}</Text>
      <View style={styles.button}/>
    </View>
    <WebView source={{uri}} style={{backgroundColor:colors.bg}} originWhitelist={[origin]}
      onShouldStartLoadWithRequest={request=>request.url===uri}
      allowFileAccess={false} mixedContentMode="never" thirdPartyCookiesEnabled={false}
      startInLoadingState/>
  </View>;
}

const styles=StyleSheet.create({
  page:{flex:1},
  nav:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',borderBottomWidth:StyleSheet.hairlineWidth},
  button:{minWidth:76,minHeight:46,flexDirection:'row',alignItems:'center',justifyContent:'center'},
  title:{fontSize:17,fontWeight:'600'},
});
