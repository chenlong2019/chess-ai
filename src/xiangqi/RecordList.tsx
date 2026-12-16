import { type ComponentProps, type ReactElement, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, View, type FlatList, type ListRenderItemInfo, type LayoutChangeEvent } from 'react-native';
import { useAppearance } from './appearance';

type RecordListProps<T> = Pick<ComponentProps<typeof Animated.FlatList<T>>, 'data' | 'extraData' | 'ListEmptyComponent'> & {
  contentContainerStyle: {paddingHorizontal: number; paddingTop?: number; paddingBottom: number; gap: number};
  ListHeaderComponent?: ReactElement;
  renderItem: (info: ListRenderItemInfo<T> & {onLayout?: (event: LayoutChangeEvent) => void}) => ReactElement;
};

const sampleSize = 10;
const inset = 6;
const minThumb = 44;
const recordKey = (item: {id: string}) => item.id;
const clamp = (fraction: number) => Math.min(1, Math.max(0, fraction));

// Without getItemLayout, FlatList stops its scroll range at the last measured row.
// Estimate unseen rows from the first batch, then keep the real sizes as rows leave the window.
function rowLayout(start: number, gap: number, sample: number[]) {
  const estimate = sample.reduce((sum, height) => sum + height, 0) / sample.length;
  const lengths = sample.slice();
  const offsets = [start];
  return {
    measure(index: number, height: number) {
      if (height === (lengths[index] ?? estimate)) return;
      lengths[index] = height;
      offsets.length = Math.min(offsets.length, index + 1);
    },
    getItemLayout(_: unknown, index: number) {
      for (let i = offsets.length - 1; i < index; i++) {
        offsets.push(offsets[i] + (lengths[i] ?? estimate) + gap);
      }
      return {index, length: lengths[index] ?? estimate, offset: offsets[index]};
    },
  };
}

export function RecordList<T extends {id: string}>({renderItem, ListHeaderComponent, ...props}: RecordListProps<T>) {
  const colors = useAppearance();
  const list = useRef<FlatList<T>>(null);
  const [viewport, setViewport] = useState(0);
  const [header, setHeader] = useState(0);
  const [sample, setSample] = useState<number[]>([]);
  const {gap, paddingTop = 0} = props.contentContainerStyle;
  const longList = Number(props.data?.length) > sampleSize;
  const rows = useMemo(() => {
    if (!longList || sample.filter(Boolean).length < sampleSize) return undefined;
    return rowLayout(paddingTop + (header ? header + gap : 0), gap, sample);
  }, [longList, sample, paddingTop, header, gap]);
  function measureRow(index: number, height: number) {
    if (index >= sampleSize) return rows?.measure(index, height);
    setSample(previous => {
      if (previous[index] === height) return previous;
      const next = previous.slice();
      next[index] = height;
      return next;
    });
  }
  const [content, setContent] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragOrigin = useRef(0);
  const offset = useRef(0);
  const seekEnd = useRef(false);
  const [scrollY] = useState(() => new Animated.Value(0));
  const onScroll = useMemo(() => Animated.event([
    {nativeEvent: {contentOffset: {y: scrollY}}},
  ], {useNativeDriver: Platform.OS !== 'web'}), [scrollY]);
  useEffect(() => {
    const id = scrollY.addListener(({value}) => {
      if (value < offset.current - 1) seekEnd.current = false;
      offset.current = value;
    });
    return () => scrollY.removeListener(id);
  }, [scrollY]);

  const range = content - viewport;
  const track = viewport - 2 * inset;
  const thumb = Math.max(minThumb, track * viewport / Math.max(1, content));
  const travel = track - thumb;
  const visible = range > 1 && travel > 0;
  function seek(top: number) {
    const fraction = clamp(top / travel);
    seekEnd.current = fraction === 1;
    list.current?.scrollToOffset({offset: fraction * range, animated: false});
  }

  function resizeContent(_: number, height: number) {
    setContent(height);
    // Reaching the end can reveal taller titles than the first batch contained.
    if (height <= viewport) seekEnd.current = false;
    if (seekEnd.current) list.current?.scrollToOffset({offset: height - viewport, animated: false});
  }

  return <View style={styles.frame} onLayout={event => setViewport(event.nativeEvent.layout.height)}>
    <Animated.FlatList<T> {...props} ref={list} keyExtractor={recordKey} showsVerticalScrollIndicator={false}
      initialNumToRender={sampleSize} getItemLayout={rows?.getItemLayout}
      ListHeaderComponent={ListHeaderComponent && <View onLayout={e => setHeader(e.nativeEvent.layout.height)}>{ListHeaderComponent}</View>}
      renderItem={info => renderItem({...info, onLayout: longList ? event => measureRow(info.index, event.nativeEvent.layout.height) : undefined})}
      onContentSizeChange={resizeContent} onScroll={onScroll} scrollEventThrottle={16}
      onScrollBeginDrag={() => { seekEnd.current = false; }}/>
    {/* tabIndex keeps mobile browsers from redirecting edge taps to nearby record buttons. */}
    {visible && <View testID="record-scrollbar" style={styles.gutter} accessible={false} tabIndex={-1}
      onStartShouldSetResponder={() => true}
      onResponderGrant={({nativeEvent: {locationY, pageY}}) => {
        const top = clamp(offset.current / range) * travel;
        // Preserve the grab point on the thumb. A tap elsewhere jumps to that position.
        const inside = locationY >= top && locationY <= top + thumb;
        const start = inside ? top : locationY - thumb / 2;
        dragOrigin.current = pageY - start;
        setDragging(true);
        if (!inside) seek(start);
      }}
      onResponderMove={event => seek(event.nativeEvent.pageY - dragOrigin.current)}
      onResponderRelease={() => setDragging(false)} onResponderTerminate={() => setDragging(false)}>
      <View style={[styles.track, {backgroundColor: colors.separator}]}>
        <Animated.View style={{height: thumb, borderRadius: 3, backgroundColor: colors.accent, opacity: dragging ? 1 : 0.7,
          transform: [{translateY: scrollY.interpolate({inputRange: [0, range], outputRange: [0, travel], extrapolate: 'clamp'})}]}}/>
      </View>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  frame: {flex: 1, width: '100%', maxWidth: 800, minHeight: 0},
  gutter: {position: 'absolute', right: 0, top: inset, bottom: inset, width: 16, alignItems: 'center',
    ...Platform.OS === 'web' && {touchAction: 'none', userSelect: 'none', cursor: 'pointer' as const}},
  track: {width: 4, flex: 1, borderRadius: 3, pointerEvents: 'none'},
});
