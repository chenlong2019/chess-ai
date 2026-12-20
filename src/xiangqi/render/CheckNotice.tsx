import { useEffect, useState } from 'react';
import { Animated, Image, Platform, StyleSheet, View } from 'react-native';

const images = {
  '将军': require('../../../assets/xiangqi/check-notice.png'),
  '绝杀': require('../../../assets/xiangqi/mate-notice.png'),
  '困毙': require('../../../assets/xiangqi/stalemate-notice.png'),
  '和棋': require('../../../assets/xiangqi/draw-notice.png'),
};

export function CheckNotice({ label, onComplete }: { label: keyof typeof images; onComplete?: () => void }) {
  const [progress] = useState(() => new Animated.Value(0));
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: 1, duration: label === '将军' ? 1050 : 1500, useNativeDriver: Platform.OS !== 'web',
    });
    animation.start(({ finished }) => {
      if (!finished) return;
      setVisible(false);
      onComplete?.();
    });
    return () => animation.stop();
  }, [label, progress, onComplete]);
  if (!visible) return null;
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
    <Animated.View style={{ width: '42%', aspectRatio: 600/410,
      opacity: progress.interpolate({inputRange:[0,0.08,0.76,1],outputRange:[0,1,1,0]}),
      transform: [{scale:progress.interpolate({inputRange:[0,0.16,1],outputRange:[1.14,1,1]})}] }}>
      <Image accessible accessibilityLabel={label} fadeDuration={0} resizeMode="contain"
        source={images[label]} style={styles.image} />
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  center: { alignItems:'center', justifyContent:'center' },
  image: { width:'100%', height:'100%' },
});
