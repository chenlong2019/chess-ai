import { type ReactNode, useEffect, useRef, useState } from 'react';
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useAppearance } from './appearance';
import { AppIcon } from './AppIcon';
import { getSelfplayServiceUrl, listSelfplayBatches, resultLabel, saveSelfplayServiceUrl, type SelfplayBatch, type SelfplayGame } from './selfplayLibrary';
import { saveSelfplayGame } from './selfplayRecords';
import type { Settings } from './useGame';

const reasons: Record<string, string> = {
  checkmate: '将死', stalemate: '困毙', '60 non-capture plies': '连续 60 手未吃子',
  threefold: '三次重复局面', 'no attacking material': '双方无进攻子力', 'ply limit': '达到步数上限',
  'all moves prohibited by repetition': '全部着法触犯重复禁着',
};

interface BatchActions {
  settings: Settings;
  onOpen: (batch: SelfplayBatch, game: SelfplayGame) => void;
  onSelectBatch: (id: string) => void;
}

export function SelfplayArchive({initialBatch, ...actions}: BatchActions & {initialBatch?: string}) {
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
  return <BatchGames key={batch?.id} {...actions} batch={batch} batches={batches} loading={loading} error={error} reload={reload}>
    {!!error && Platform.OS !== 'web' && <View style={styles.connection}>
      <Text style={{color:colors.text}}>电脑上的棋谱服务地址</Text>
      <View style={styles.addressRow}><TextInput accessibilityLabel="棋谱服务地址" keyboardType="url"
        autoCapitalize="none" autoCorrect={false} value={address} onChangeText={setAddress} onSubmitEditing={connect}
        placeholder="http://192.168.1.10:8788" placeholderTextColor={colors.secondaryText}
        style={[styles.input,{color:colors.text,backgroundColor:colors.surface,borderColor:colors.separator}]}/>
        <Pressable accessibilityRole="button" onPress={connect} style={styles.refresh}><Text style={{color:colors.accent}}>连接</Text></Pressable></View>
      {!!addressError && <Text accessibilityLiveRegion="polite" style={{color:colors.danger}}>{addressError}</Text>}
    </View>}
  </BatchGames>;
}

function BatchGames({settings, onOpen, onSelectBatch, batch, batches, loading, error, reload, children}: BatchActions & {
  batch?: SelfplayBatch; batches: SelfplayBatch[]; loading: boolean; error: string; reload: () => void; children: ReactNode;
}) {
  const colors = useAppearance();
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [progress, setProgress] = useState<{done: number; total: number} | null>(null);
  const [feedback, setFeedback] = useState('');
  const [retry, setRetry] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  function changeSelection(next: Set<string> | null) {
    if (pending.current) return;
    setSelected(next);
    setFeedback('');
    setRetry(false);
  }
  function openOrSelect(game: SelfplayGame) {
    if (!batch || pending.current) return;
    if (!selected) {
      onOpen(batch, game);
      return;
    }
    const next = new Set(selected);
    if (next.has(game.id)) next.delete(game.id);
    else next.add(game.id);
    changeSelection(next);
  }
  async function saveSelected() {
    if (pending.current || !batch || !selected?.size) return;
    const games = batch.games.filter(game => selected.has(game.id));
    const request = new AbortController();
    pending.current = request;
    setFeedback('');
    setProgress({done: 0, total: games.length});
    const remaining = new Set(games.map(game => game.id));
    let added = 0, existing = 0;
    let firstError = '';
    for (const [index, game] of games.entries()) {
      if (request.signal.aborted) break;
      try {
        const inserted = await saveSelfplayGame(batch.id, game, settings, request.signal);
        if (inserted) added++;
        else existing++;
        remaining.delete(game.id);
      } catch (e) {
        if (request.signal.aborted) break;
        if (!firstError) firstError = e instanceof Error ? e.message : '保存失败，请重试。';
      }
      if (pending.current === request) setProgress({done: index+1, total: games.length});
    }
    if (pending.current !== request) return;
    pending.current = null;
    setProgress(null);
    setSelected(remaining.size ? remaining : null);
    setRetry(remaining.size > 0);
    const summary = [`已保存 ${added} 局`];
    if (existing) summary.push(`已有 ${existing} 局`);
    if (remaining.size) summary.push(`待保存 ${remaining.size} 局`);
    setFeedback(summary.join('，')+'。'+firstError);
  }
  const allSelected = !!selected && batch?.games.length === selected.size;

  return <View style={styles.panel}>
    <View style={styles.controls}>
      {!!batch && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.batches}>
        {batches.map(item => {
          const selected = batch.id === item.id;
          const label = new Date(item.createdAt).toLocaleDateString('zh-CN', {month: 'numeric', day: 'numeric'}) + ' · ' + item.planned + ' 盘';
          return <Pressable key={item.id} accessibilityRole="button" disabled={!!progress} accessibilityState={{selected, disabled: !!progress}}
            onPress={() => onSelectBatch(item.id)} style={({pressed}) => [styles.batch, {backgroundColor: selected ? colors.tint : colors.surface}, pressed && styles.pressed]}>
            <Text style={{color: selected ? colors.accent : colors.text, fontWeight: selected ? '600' : '400'}}>{label}</Text>
          </Pressable>;
        })}
      </ScrollView>}
      <View style={styles.toolbar}>
        <Text accessibilityLiveRegion="polite" style={[styles.caption,{color: colors.secondaryText}]}>
          {progress ? `正在保存 ${progress.done} / ${progress.total} 局` : selected ? `已选 ${selected.size} 局`
            : batch ? `已完成 ${batch.games.length} / ${batch.planned} 盘` : loading ? '正在读取自对弈批次…' : '自对弈批次'}
        </Text>
        <View style={styles.tools}>
          {progress ? <Pressable accessibilityRole="button" accessibilityLabel="停止保存" onPress={()=>pending.current?.abort()} style={styles.refresh}>
            <Text style={{color:colors.accent}}>停止保存</Text>
          </Pressable> : selected && batch ? <>
            <Pressable accessibilityRole="button" onPress={()=>changeSelection(allSelected ? new Set() : new Set(batch.games.map(game=>game.id)))} style={styles.refresh}>
              <Text style={{color:colors.accent}}>{allSelected ? '取消全选' : '全选'}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={retry ? '重试未保存棋谱' : '保存所选棋谱'} disabled={!selected.size}
              accessibilityState={{disabled:!selected.size}} onPress={saveSelected} style={styles.refresh}>
              <Text style={{color:selected.size ? colors.accent : colors.secondaryText,fontWeight:'600'}}>{retry ? '重试' : '保存'} {selected.size} 局</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={()=>changeSelection(null)} style={styles.refresh}><Text style={{color:colors.accent}}>取消</Text></Pressable>
          </> : <>
            {!!batch?.games.length && <Pressable accessibilityRole="button" disabled={loading} accessibilityState={{disabled:loading}}
              onPress={()=>changeSelection(new Set())} style={styles.refresh}><Text style={{color:colors.accent}}>批量保存</Text></Pressable>}
            <Pressable accessibilityRole="button" disabled={loading} accessibilityState={{disabled:loading}} style={styles.refresh}
              onPress={reload}><Text style={{color:colors.accent}}>{loading && batch ? '正在刷新…' : '刷新'}</Text></Pressable>
          </>}
        </View>
      </View>
      {!!feedback && <Text accessibilityLiveRegion="polite" style={[styles.caption,{color:retry ? colors.danger : colors.secondaryText}]}>{feedback}</Text>}
      {!!error && <Text accessibilityLiveRegion="polite" style={{color:colors.danger}}>{error}</Text>}
      {!progress && children}
    </View>
    <FlatList data={batch?.games ?? []} keyExtractor={item => item.id}
      contentContainerStyle={styles.list} ListEmptyComponent={!loading && !error ? <Text style={{color:colors.secondaryText}}>{batch ? '本批次还没有已完成的对局。' : '还没有自对弈批次。'}</Text> : undefined}
      renderItem={({item}) => <Pressable accessibilityRole={selected ? 'checkbox' : 'button'} disabled={!!progress}
        aria-checked={selected ? selected.has(item.id) : undefined}
        accessibilityState={selected ? {checked:selected.has(item.id),disabled:!!progress} : undefined}
        accessibilityLabel={selected ? `选择第 ${item.number} 局` : `复盘第 ${item.number} 局，${resultLabel(item.result)}`}
        style={({pressed}) => [styles.row,{backgroundColor:colors.surface},pressed && styles.pressed]} onPress={() => openOrSelect(item)}>
        {selected && <View style={[styles.check,{borderColor:selected.has(item.id) ? colors.accent : colors.secondaryText,
          backgroundColor:selected.has(item.id) ? colors.accent : colors.surface}]}>
          {selected.has(item.id) && <View style={[styles.checkMark,{borderColor:colors.onAccent}]}/>}
        </View>}
        <View style={styles.name}><Text style={[styles.title,{color:colors.text}]}>第 {item.number} 局</Text>
          {!!item.reason && <Text numberOfLines={1} style={[styles.caption,{color:colors.secondaryText}]}>{reasons[item.reason] ?? item.reason}</Text>}</View>
        <Text style={{color:colors.text}}>{resultLabel(item.result)}</Text>{!selected && <AppIcon name="chevron" size={16} color={colors.secondaryText}/>}
      </Pressable>}/>
  </View>;
}

const styles = StyleSheet.create({
  panel: {flex:1,width:'100%',maxWidth:640,minHeight:0,alignSelf:'center'}, controls: {paddingHorizontal:16,gap:4},
  batches:{gap:8,paddingVertical:4}, batch:{borderRadius:12,paddingHorizontal:12,minHeight:44,justifyContent:'center'},
  toolbar:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',justifyContent:'space-between',columnGap:8},
  tools:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',columnGap:8},
  check:{width:22,height:22,borderRadius:11,borderWidth:1.5,alignItems:'center',justifyContent:'center'},
  checkMark:{width:6,height:11,borderRightWidth:2,borderBottomWidth:2,transform:[{translateY:-1},{rotate:'45deg'}]},
  caption:{fontSize:14},refresh:{minWidth:48,minHeight:44,alignItems:'center',justifyContent:'center'},
  connection:{gap:6,paddingVertical:8},addressRow:{flexDirection:'row',alignItems:'center',gap:8},
  input:{minHeight:44,flex:1,paddingHorizontal:10,borderWidth:StyleSheet.hairlineWidth,borderRadius:10,fontSize:16},
  list:{paddingHorizontal:16,paddingBottom:20,gap:6},row:{minHeight:60,borderRadius:12,paddingHorizontal:16,paddingVertical:9,flexDirection:'row',alignItems:'center',gap:10},
  name:{flex:1,gap:3},title:{fontWeight:'600',fontSize:16},pressed:{opacity:0.72},
});
