import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppearance } from '../appearance';
import { modalOrientations, useWindowLayout } from '../windowLayout';

interface Props {
  visible: boolean;
  onClose: () => void;
  alert?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}

export function Sheet({visible,onClose,alert,style,children}:Props) {
  const colors=useAppearance();
  const {width}=useWindowLayout();
  const insets=useSafeAreaInsets();
  const centered=alert || width>=700;
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} supportedOrientations={modalOrientations}>
    <KeyboardAvoidingView behavior={Platform.OS==='ios'?'padding':undefined}
      style={[styles.overlay,{backgroundColor:colors.backdrop},centered && styles.centered]}>
      <Pressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={onClose}/>
      <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={[styles.card,{backgroundColor:colors.surface},
        centered ? styles.rounded : {paddingBottom:Math.max(0,insets.bottom-12)},alert && styles.alert,style]}>
        {children}
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

const styles=StyleSheet.create({
  overlay:{flex:1,justifyContent:'flex-end',alignItems:'center'},
  centered:{justifyContent:'center',paddingHorizontal:24},
  card:{width:'100%',maxWidth:520,maxHeight:'90%',borderTopLeftRadius:22,borderTopRightRadius:22,overflow:'hidden'},
  rounded:{maxWidth:560,borderBottomLeftRadius:22,borderBottomRightRadius:22},
  alert:{maxWidth:320,borderRadius:18},
});
