import { StyleSheet, View } from 'react-native';
import { useAppearance } from './appearance';

export function RecordCheck({checked}: {checked: boolean}) {
  const colors = useAppearance();
  return <View style={[styles.check, {borderColor: checked ? colors.accent : colors.secondaryText,
    backgroundColor: checked ? colors.accent : colors.surface}]}>
    {checked && <View style={[styles.mark, {borderColor: colors.onAccent}]}/>}
  </View>;
}

const styles = StyleSheet.create({
  check: {width:22,height:22,borderRadius:11,borderWidth:1.5,alignItems:'center',justifyContent:'center'},
  mark: {width:6,height:11,borderRightWidth:2,borderBottomWidth:2,transform:[{translateY:-1},{rotate:'45deg'}]},
});
