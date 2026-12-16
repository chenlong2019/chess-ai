import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { modalOrientations } from './windowLayout';
import { useAppearance } from './appearance';
import { readBoardPhoto } from './boardPhotoImage';
import { recognizeBoardPhoto } from './photoRecognition';
import { pressPosition } from './render/pressPosition';
import { decodeSetup } from './setup';
import type { GridPoint, Piece } from './types';

type Photo = Awaited<ReturnType<typeof readBoardPhoto>>;
type Corner = {x:number; y:number};
type Recognition = ReturnType<typeof recognizeBoardPhoto>;
const cornerNames = ['左上','右上','右下','左下'];

function PhotoButton({label,onPress,primary=false,disabled=false}:{
  label:string;onPress:()=>void;primary?:boolean;disabled?:boolean;
}) {
  const theme=useAppearance();
  return <Pressable accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled} onPress={onPress}
    style={({pressed})=>[styles.button,{backgroundColor:primary?theme.accent:theme.secondarySurface,opacity:disabled?0.45:pressed?0.7:1}]}>
    <Text style={[styles.buttonLabel,{color:primary?theme.onAccent:theme.accent}]}>{label}</Text>
  </Pressable>;
}

export function BoardPhotoImport({onClose, onApply}: {
  onClose:()=>void;
  onApply:(pieces:Piece[], uncertain:GridPoint[])=>void;
}) {
  const theme = useAppearance();
  const screen = useWindowDimensions();
  const [photo, setPhoto] = useState<Photo|null>(null);
  const [result, setResult] = useState<Recognition|null>(null);
  const [marking, setMarking] = useState(false);
  const [corners, setCorners] = useState<Corner[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(()=>()=>{revision.current++;},[]);
  function close() { revision.current++; onClose(); }
  async function recognize(input:Photo, points?:Corner[]) {
    const id=++revision.current;
    setBusy(true); setError(''); setResult(null);
    try {
      // Present progress before processing the downsampled frame on the JS thread.
      await new Promise(resolve=>setTimeout(resolve, 35));
      if (id!==revision.current) return;
      const found=recognizeBoardPhoto(input,points);
      if (id!==revision.current) return;
      setResult(found); setMarking(false);
    } catch(e) {
      if(id!==revision.current) return;
      setError(e instanceof Error ? e.message : '未识别出棋盘，请标定四角');
      setMarking(true); setCorners([]);
    } finally { if(id===revision.current) setBusy(false); }
  }
  async function choose(camera:boolean) {
    const id=++revision.current;
    setError(''); setBusy(true);
    try {
      if(camera && Platform.OS!=='web') {
        const permission=await ImagePicker.requestCameraPermissionsAsync();
        if(!permission.granted) throw Error('未获得相机权限。可从相册选取棋盘照片，或在系统设置中允许访问相机。');
        if(id!==revision.current) return;
      }
      const options:ImagePicker.ImagePickerOptions={mediaTypes:['images'],quality:1};
      const picked=camera
        ? await ImagePicker.launchCameraAsync({...options,cameraType:ImagePicker.CameraType.back})
        : await ImagePicker.launchImageLibraryAsync(options);
      if(picked.canceled || id!==revision.current) return;
      const input=await readBoardPhoto(picked.assets[0].uri);
      if(id!==revision.current) return;
      setPhoto(input); setCorners([]); setMarking(false);
      await recognize(input);
    } catch(e) {
      if(id===revision.current) setError(e instanceof Error ? e.message : '照片读取失败，请重新选择');
    } finally { if(id===revision.current) setBusy(false); }
  }
  const scale=photo?Math.min((Math.min(480,screen.width-48))/photo.width,Math.max(150,screen.height*.43)/photo.height):1;
  const message=busy?'正在读取或识别照片…':marking
    ? '请点棋盘最外圈的'+cornerNames[corners.length]+'交叉点'
    :result?'已识别 '+result.board.flat().filter(Boolean).length+' 枚棋子'+(result.uncertain.length?'，有 '+result.uncertain.length+' 格需要核对。':'。')
    :'拍下完整棋盘，让四角和棋子上的字清晰可见。';
  return <Modal supportedOrientations={modalOrientations} visible transparent animationType="fade" onRequestClose={close}>
    <View style={[styles.overlay,{backgroundColor:theme.backdrop}]}>
      <View accessibilityViewIsModal style={[styles.card,{backgroundColor:theme.surface,maxHeight:screen.height*.90}]}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={[styles.title,{color:theme.text}]}>拍照识谱</Text>
          {photo && <Pressable accessibilityRole={marking?'button':'image'} accessibilityLabel={marking?message:'棋盘照片'}
            disabled={!marking || busy} style={{width:photo.width*scale,height:photo.height*scale,alignSelf:'center'}}
            onPress={event=>{
              const width = photo.width * scale, height = photo.height * scale;
              const { x, y } = pressPosition(event, width, height);
              const point={x:Math.min(1,Math.max(0,x/width)),y:Math.min(1,Math.max(0,y/height))};
              const next=[...corners,point];
              setCorners(next);
              if(next.length===4) void recognize(photo,next);
            }}>
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <Image resizeMode="stretch" source={{uri:photo.uri}} style={StyleSheet.absoluteFill}/>
              {marking && corners.map((p,i)=><View key={i} style={[styles.dot,{left:photo.width*scale*p.x-8,top:photo.height*scale*p.y-8}]} />)}
            </View>
          </Pressable>}
          <View style={styles.status}>{busy && <ActivityIndicator color={theme.accent}/>}
            <Text accessibilityLiveRegion="polite" style={[styles.body,{color:theme.text}]}>{message}</Text>
          </View>
          {!!error && <Text accessibilityRole="alert" style={[styles.body,{color:theme.danger}]}>{error}</Text>}
          {result && !marking && <PhotoButton label="使用识别结果" primary disabled={busy} onPress={()=>{
            const encoded=result.board.map(row=>row.map(n=>n.toString(16)).join('')).join('/');
            onApply(decodeSetup(encoded),result.uncertain);
          }}/>}
          {photo && !busy && <PhotoButton label={marking?'重新标定':'手动标定四角'} onPress={()=>{setCorners([]);setMarking(true);setError('');}}/>}
          <View style={styles.actions}>
            <PhotoButton label="拍摄棋盘" primary={!photo} disabled={busy} onPress={()=>void choose(true)}/>
            <PhotoButton label="从相册选择" disabled={busy} onPress={()=>void choose(false)}/>
          </View>
          <PhotoButton label="取消" onPress={close}/>
        </ScrollView>
      </View>
    </View>
  </Modal>;
}
const styles=StyleSheet.create({
  overlay:{flex:1,alignItems:'center',justifyContent:'center',padding:12},
  card:{width:'100%',maxWidth:520,borderRadius:18,overflow:'hidden'},
  content:{padding:16,gap:12},title:{fontSize:20,fontWeight:'700'},
  status:{flexDirection:'row',alignItems:'center',gap:8},body:{fontSize:15,lineHeight:21,flexShrink:1},
  actions:{flexDirection:'row',gap:8},button:{minHeight:44,paddingHorizontal:14,alignItems:'center',justifyContent:'center',borderRadius:10},
  buttonLabel:{fontSize:15,fontWeight:'600'},dot:{position:'absolute',width:16,height:16,borderRadius:8,borderWidth:2,borderColor:'white',backgroundColor:'#215ec8'},
});
