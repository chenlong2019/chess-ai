import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useAppearance } from '../appearance';
import { boardHeightPerWidth, fitBoardWidth, fullscreenBoardLayout } from '../layout';
import type { useWindowLayout } from '../windowLayout';

interface Props {
  layout: ReturnType<typeof useWindowLayout>;
  header: ReactNode;
  footer: ReactNode;
  children: (width:number) => ReactNode;
  panel: (availableHeight:number) => ReactNode;
  minPanelHeight?: number;
  fullBleed?: boolean;
  fullscreenControls?: {back: ReactNode; status: ReactNode};
}

/** In portrait the header and toolbar define the available height. In landscape
 * they stay in the rail so the board can use the full height of the window. */
export function BoardWorkspace({layout, header, footer, children, panel, minPanelHeight=0, fullBleed=false, fullscreenControls}: Props) {
  const {roomy, gap, railWidth} = layout;
  const palette=useAppearance();
  const [frame,setFrame] = useState({width:0,height:0});
  const fullscreen = fullscreenControls && fullscreenBoardLayout(frame.width,frame.height,layout.fontScale);
  const split = !fullscreen && layout.split;
  const margin = split ? 0 : roomy ? 24 : fullBleed ? 0 : 16;
  const reserved = split ? 0 : Math.min(minPanelHeight, frame.height * 0.46);
  const boardWidth = fullscreen?.boardWidth ?? fitBoardWidth(frame.width - 2*margin, frame.height - reserved);
  const spare = Math.max(0,frame.height - boardWidth * boardHeightPerWidth);
  const offset = !split && fullBleed && !roomy ? Math.max(0,(spare - reserved)/2) : 0;
  return <View style={{flex:1,backgroundColor:palette.bg}}>
    <View style={[styles.workspace, !fullscreen && {maxWidth:1460}, split && {flexDirection:'row',padding:gap,gap}]}>
      {!fullscreen && !split && header}
      <View style={[styles.stage, (split || fullscreen) && styles.centered, {paddingTop:fullscreen?.paddingTop ?? offset}]} onLayout={event=>{
        const {width,height} = event.nativeEvent.layout;
        setFrame(previous=>previous.width===width && previous.height===height ? previous : {width,height});
      }}>
        {boardWidth > 0 && children(boardWidth)}
        {fullscreen && fullscreenControls ? <>
          <View style={styles.back}>{fullscreenControls.back}</View>
          <View pointerEvents="none" style={[styles.indicator,fullscreen.indicator]}>{fullscreenControls.status}</View>
        </> : !split && <View style={[styles.below,roomy && {maxWidth:Math.max(boardWidth,560)}]}>{panel(spare-offset)}</View>}
      </View>
      {!fullscreen && <View style={split && {width:railWidth,minHeight:0}}>
        {split && header}
        {split && panel(frame.height)}
        {footer}
      </View>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  workspace: {flex:1,minHeight:0,width:'100%',alignSelf:'center'},
  stage: {flex:1,minWidth:0,minHeight:0,alignItems:'center'},
  centered: {justifyContent:'center'},
  back: {position:'absolute',left:8,top:8},
  indicator: {position:'absolute',alignItems:'center',justifyContent:'center',paddingHorizontal:10},
  below: {flex:1,minHeight:0,width:'100%'},
});
