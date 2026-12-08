import { useEffect, useState } from 'react';
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useAppearance } from './appearance';
import { AppIcon } from './AppIcon';
import { getSelfplayServiceUrl, listSelfplayBatches, saveSelfplayServiceUrl, type SelfplayBatch, type SelfplayGame } from './selfplayLibrary';

const results: Record<string, string> = { '1-0': '红胜', '0-1': '黑胜', '1/2-1/2': '和棋', '*': '未定' };
const reasons: Record<string, string> = {
  checkmate: '将死', stalemate: '困毙', '60 non-capture plies': '连续 60 手未吃子',
  threefold: '三次重复局面', 'no attacking material': '双方无进攻子力', 'ply limit': '达到步数上限',
  'all moves prohibited by repetition': '全部着法触犯重复禁着',
};

export function resultLabel(result: string) { return results[result] ?? result; }

export function SelfplayArchive({ initialBatch, onOpen, onSelectBatch }: {
  initialBatch?: string; onOpen: (batch: SelfplayBatch, game: SelfplayGame) => void; onSelectBatch: (id: string) => void;
}) {
  const colors = useAppearance();
  const [batches, setBatches] = useState<SelfplayBatch[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState('');
  function reload() {
    setLoading(true);
    setError('');
    setRefresh(v => v+1);
  }
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let active = true;
    getSelfplayServiceUrl().then(url => { if(active) setAddress(url); }).catch(() => {});
    return () => { active = false; };
  }, []);
  async function connect() {
    try {
      await saveSelfplayServiceUrl(address.trim());
      setAddressError('');
      reload();
    } catch(e) { setAddressError(e instanceof Error ? e.message : '请检查服务地址'); }
  }
  useEffect(() => {
    const request = new AbortController();
    listSelfplayBatches(request.signal).then(value => {
      if (!request.signal.aborted) setBatches(value);
    }).catch(() => {
      if (!request.signal.aborted) setError('无法读取自对弈棋谱，请检查与棋谱服务的连接。');
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [refresh]);
  const batch = batches.find(item => item.id === initialBatch) ?? batches[0];

  return <View style={styles.panel}>
    <View style={styles.controls}>
      {!!batch && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.batches}>
        {batches.map(item => {
          const selected = batch.id === item.id;
          const label = new Date(item.createdAt).toLocaleDateString('zh-CN', {month: 'numeric', day: 'numeric'}) + ' · ' + item.planned + ' 盘';
          return <Pressable key={item.id} accessibilityRole="button" accessibilityState={{selected}}
            onPress={() => onSelectBatch(item.id)} style={({pressed}) => [styles.batch, {backgroundColor: selected ? colors.tint : colors.surface}, pressed && styles.pressed]}>
            <Text style={{color: selected ? colors.accent : colors.text, fontWeight: selected ? '600' : '400'}}>{label}</Text>
          </Pressable>;
        })}
      </ScrollView>}
      <View style={styles.toolbar}>
        <Text accessibilityLiveRegion="polite" style={[styles.caption,{color: colors.secondaryText}]}>{batch ? `已完成 ${batch.games.length} / ${batch.planned} 盘` : loading ? '正在读取自对弈批次…' : '自对弈批次'}</Text>
        <Pressable accessibilityRole="button" disabled={loading} accessibilityState={{disabled: loading}} style={styles.refresh}
          onPress={reload}><Text style={{color: colors.accent}}>{loading && batch ? '正在刷新…' : '刷新'}</Text></Pressable>
      </View>
      {!!error && <Text accessibilityLiveRegion="polite" style={{color:colors.danger}}>{error}</Text>}
      {!!error && Platform.OS !== 'web' && <View style={styles.connection}>
        <Text style={{color:colors.text}}>电脑上的棋谱服务地址</Text>
        <View style={styles.addressRow}><TextInput accessibilityLabel="棋谱服务地址" keyboardType="url"
          autoCapitalize="none" autoCorrect={false} value={address} onChangeText={setAddress} onSubmitEditing={connect}
          placeholder="http://192.168.1.10:8788" placeholderTextColor={colors.secondaryText}
          style={[styles.input,{color:colors.text,backgroundColor:colors.surface,borderColor:colors.separator}]}/>
          <Pressable accessibilityRole="button" onPress={connect} style={styles.refresh}><Text style={{color:colors.accent}}>连接</Text></Pressable></View>
        {!!addressError && <Text accessibilityLiveRegion="polite" style={{color:colors.danger}}>{addressError}</Text>}
      </View>}
    </View>
    <FlatList key={batch?.id} data={batch?.games ?? []} keyExtractor={item => item.id}
      contentContainerStyle={styles.list} ListEmptyComponent={!loading && !error ? <Text style={{color:colors.secondaryText}}>{batch ? '本批次还没有已完成的对局。' : '还没有自对弈批次。'}</Text> : undefined}
      renderItem={({item}) => <Pressable accessibilityRole="button" accessibilityLabel={`复盘第 ${item.number} 局，${resultLabel(item.result)}`}
        style={({pressed}) => [styles.row,{backgroundColor:colors.surface},pressed && styles.pressed]} onPress={() => onOpen(batch, item)}>
        <View style={styles.name}><Text style={[styles.title,{color:colors.text}]}>第 {item.number} 局</Text>
          {!!item.reason && <Text numberOfLines={1} style={[styles.caption,{color:colors.secondaryText}]}>{reasons[item.reason] ?? item.reason}</Text>}</View>
        <Text style={{color:colors.text}}>{resultLabel(item.result)}</Text><AppIcon name="chevron" size={16} color={colors.secondaryText}/>
      </Pressable>}/>
  </View>;
}

const styles = StyleSheet.create({
  panel: {flex:1,width:'100%',maxWidth:640,minHeight:0,alignSelf:'center'}, controls: {paddingHorizontal:16,gap:4},
  batches:{gap:8,paddingVertical:4}, batch:{borderRadius:12,paddingHorizontal:12,minHeight:44,justifyContent:'center'},
  toolbar:{flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
  caption:{fontSize:14},refresh:{minWidth:48,minHeight:44,alignItems:'center',justifyContent:'center'},
  connection:{gap:6,paddingVertical:8},addressRow:{flexDirection:'row',alignItems:'center',gap:8},
  input:{minHeight:44,flex:1,paddingHorizontal:10,borderWidth:StyleSheet.hairlineWidth,borderRadius:10,fontSize:16},
  list:{paddingHorizontal:16,paddingBottom:20,gap:6},row:{minHeight:60,borderRadius:12,paddingHorizontal:16,paddingVertical:9,flexDirection:'row',alignItems:'center',gap:10},
  name:{flex:1,gap:3},title:{fontWeight:'600',fontSize:16},pressed:{opacity:0.72},
});
