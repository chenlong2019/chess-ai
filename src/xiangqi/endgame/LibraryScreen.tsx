import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import { pickLibraryFile } from '../recordFile';
import { isCblFile, maxCblBytes } from '../recordFileInput';
import { Sheet } from '../render/Sheet';
import { endgames, pack } from './builtin';
import { Action, Header, Label, Loading, goalText, originText, resultText, styles } from './components';
import { problemKey, type Problem } from './library';
import { saveNotes, useNotebook } from './storage';
import { filterProblems, type Filter } from './training';

const filters: Record<Filter, string> = {all:'全部', win:'求胜', draw:'守和', verified:'精确题',
  unplayed:'未练习', favorite:'收藏', review:'待复习'};

export function LibraryScreen() {
  const notebook = useNotebook();
  if (!notebook.ready) return <Loading error={notebook.error}/>;
  return <Library notebook={notebook}/>;
}

function Library({notebook}: {notebook:ReturnType<typeof useNotebook>}) {
  const colors = useAppearance();
  const library = endgames();
  const {progress,notes,recent} = notebook;
  const [filter,setFilter] = useState<Filter>('all');
  const [category,setCategory] = useState('');
  const [query,setQuery] = useState('');
  const [sheet,setSheet] = useState<'filter'|'notes'|null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const list = useMemo(()=>filterProblems(library,progress,filter,category,query),[library,progress,filter,category,query]);
  const categories = useMemo(()=>[...new Set(filterProblems(library,progress,filter,'','').map(p=>p.category))], [library,progress,filter]);
  const progressPool = filter==='verified' ? library.verified : library.problems;
  const progressName = filter==='verified' ? '精确题' : '原题';
  const practiced = progressPool.filter(item=>progress[item.id]?.attempts).length;
  function chooseFilter(id: Filter) {
    if (category && !filterProblems(library,progress,id,category,'').length) setCategory('');
    setFilter(id);
  }
  const last = recent && library.byId.get(recent);
  const resume = last && list.includes(last) ? last : list.find(item=>!progress[item.id]?.attempts) ?? list[0];
  const open = (item:Problem) => router.push({pathname:'/endgames/practice',
    params:{p:problemKey(item),filter,category,q:query}});
  async function attachNotes() {
    setMessage('');
    setBusy(true);
    try {
      const file = await pickLibraryFile();
      if (!file) return;
      if (!isCblFile(file) || file.size > maxCblBytes) throw Error('请选择不超过 32 MB 的 CBL 文件');
      const {extractNotes} = await import('./notes');
      const next = extractNotes(await file.bytes(),pack);
      await saveNotes(next);
      setMessage(`已匹配 ${Object.keys(next).length} 篇棋谱。进入练习，点「看原谱」可查看评注。`);
    } catch (e) { setMessage(e instanceof Error ? e.message : '评注导入失败，请稍后重试'); }
    finally { setBusy(false); }
  }
  return <View style={[styles.screen,{backgroundColor:colors.bg}]}>
    <Header title="残局库" onBack={()=>router.canGoBack() ? router.back() : router.replace('/')}
      right={<Action label="原谱评注" plain onPress={()=>{setMessage('');setSheet('notes');}}/>}/>
    <FlatList data={list} keyExtractor={item=>item.id} initialNumToRender={10} keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.list} ListHeaderComponent={<View style={local.top}>
        <View style={[styles.card,{backgroundColor:colors.hero}]}>
          <View style={styles.row}>
            <Label style={[styles.title,styles.flex,{color:colors.heroText}]}>{library.name}</Label>
            <Label style={[styles.detail,{color:colors.heroDetail}]}>{progressName}已练 {practiced} / {progressPool.length}</Label>
          </View>
          <View accessibilityRole="progressbar" accessibilityLabel={`${progressName}练习进度`}
            accessibilityValue={{min:0,max:progressPool.length,now:practiced}} style={local.track}>
            <View style={[local.fill,{backgroundColor:colors.heroButton,width:`${100*practiced/Math.max(1,progressPool.length)}%`}]}/>
          </View>
          <View style={styles.row}>
            <Pressable accessibilityRole="button" disabled={!resume} onPress={()=>resume && open(resume)}
              style={({pressed})=>[styles.flex, styles.action,{backgroundColor:colors.heroButton,opacity:!resume?0.45:pressed?0.75:1}]}>
              <AppIcon name="play" color={colors.heroButtonText} size={18}/>
              <Label style={[styles.buttonText,{color:colors.heroButtonText}]}>{last && last===resume?'继续练习':'开始练习'}</Label>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={()=>router.push('/endgames/test')}
              style={({pressed})=>[styles.flex,styles.action,local.test,{opacity:pressed?0.65:1}]}>
              <AppIcon name="chart" color={colors.heroText} size={18}/>
              <Label style={[styles.buttonText,{color:colors.heroText}]}>棋力测试</Label>
            </Pressable>
          </View>
        </View>
        {!!notebook.error && <Label tone="danger" accessibilityRole="alert">{notebook.error}</Label>}
        <View style={styles.row}>
          <TextInput accessibilityLabel="搜索残局" placeholder="搜索局号或子力，如马兵" maxLength={60}
            placeholderTextColor={colors.secondaryText} style={[local.input,{color:colors.text,backgroundColor:colors.surface}]}
            value={query} onChangeText={setQuery} clearButtonMode="while-editing"/>
          <Action icon="sliders" label={category || '分类'} onPress={()=>setSheet('filter')}/>
        </View>
        <View style={styles.wrap}>
          {(Object.keys(filters) as Filter[]).map(id=><Action key={id} selected={filter===id}
            label={filters[id]} onPress={()=>chooseFilter(id)}/>)}
        </View>
        <View style={styles.row}>
          <Label style={[styles.flex,styles.detail]} tone="secondaryText" accessibilityLiveRegion="polite">
            {category ? category+'类 · ' : ''}{filters[filter]} {list.length} 题{filter==='verified'?' · 每个合法首着均已验证':''}
          </Label>
          {(!!category || !!query || filter!=='all') && <Action plain label="清除筛选" onPress={()=>{setQuery('');setFilter('all');setCategory('');}}/>}
        </View>
      </View>}
      ListEmptyComponent={<View style={styles.center}><Label tone="secondaryText">{filter==='favorite'?'练习时可收藏想再看的题':
        filter==='review'?'答错的精确题会自动加入，也可以手动标记':'没有符合条件的残局'}</Label></View>}
      renderItem={({item})=>{
        const state = progress[item.id];
        const detail = [originText(item), `${item.pieces} 子`,state?.favorite?'已收藏':'',
          state?.review?'待复习':state?.last?resultText(state.last):''].filter(Boolean).join(' · ');
        return <Pressable accessibilityRole="button" accessibilityLabel={`${detail}，${item.title}，${goalText(item)}`}
          onPress={()=>open(item)} style={({pressed})=>[local.item,{backgroundColor:pressed?colors.secondarySurface:colors.surface,
            borderBottomColor:colors.separator}]}>
          <View style={styles.flex}><Label style={local.name}>{item.title}</Label>
            <Label style={styles.detail} tone="secondaryText">{detail}</Label></View>
          <Label tone="accent" style={styles.detail}>{goalText(item)}</Label>
          <AppIcon name="chevron" size={16} color={colors.secondaryText}/>
        </Pressable>;
      }}/>
    <Sheet visible={sheet!==null} onClose={()=>setSheet(null)}>
      <ScrollView contentContainerStyle={[styles.body,{paddingTop:18}]}>
        {sheet==='filter' ? <>
          <Label style={styles.heading}>按先行方子力筛选</Label>
          <View style={styles.wrap}>{['',...categories].map(name=><Action key={name} label={name || '全部子力'}
            selected={name===category} onPress={()=>{setCategory(name);setSheet(null);}}/>)}</View>
        </> : <>
          <Label style={styles.heading}>原谱评注</Label>
          <Label>{Platform.OS==='web'?'局面和谱线从服务器按需加载，收藏与练习进度保存在本机。':'内置局面、主线和变着均可离线使用。'}选择本机的《{library.name}》CBL 文件，可补充原题名和逐手评注。</Label>
          <Label tone="secondaryText">只匹配当前题库，文件留在本机，不会改动「我的棋谱」或练习进度。</Label>
          {!!message && <Label accessibilityLiveRegion="polite">{message}</Label>}
          <Action primary label={busy?'正在匹配…':notes?'重新选择 CBL':'选择 CBL 文件'} disabled={busy} onPress={attachNotes}/>
        </>}
        <Action label="关闭" plain onPress={()=>setSheet(null)}/>
      </ScrollView>
    </Sheet>
  </View>;
}

const local = StyleSheet.create({
  list:{paddingHorizontal:16,paddingBottom:32}, top:{gap:12,paddingBottom:12},
  track:{height:5,borderRadius:4,backgroundColor:'rgba(255,255,255,0.22)',overflow:'hidden'},
  fill:{height:5,borderRadius:4}, test:{backgroundColor:'rgba(255,255,255,0.15)'},
  input:{flex:1,minWidth:0,paddingHorizontal:14,fontSize:16,minHeight:46,borderRadius:12},
  item:{flexDirection:'row',alignItems:'center',gap:8,paddingVertical:13,paddingHorizontal:12,borderBottomWidth:StyleSheet.hairlineWidth},
  name:{fontSize:17,lineHeight:25,fontWeight:'600',marginBottom:3},
});
