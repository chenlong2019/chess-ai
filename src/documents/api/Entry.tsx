import { router } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { AppIcon } from '../../xiangqi/AppIcon';
import { useAppearance } from '../../xiangqi/appearance';
import { useWindowLayout } from '../../xiangqi/windowLayout';
import { common } from '../Controls';

const starts: Record<string, string> = {
  'api-admin': 'getAdminSession', 'api-rooms': 'getRoomSession', 'api-arena': 'getArenaCapabilities',
  'api-scheduler': 'listQueues', 'arena-example': 'createBatch',
};

export function ApiEntry({ article, operation }: { article?: string; operation?: string }) {
  const c = useAppearance();
  const { width } = useWindowLayout();
  const id = operation ?? (article ? starts[article] : undefined);
  return <Pressable accessibilityRole="link" accessibilityLabel="接口文档与在线调试"
    onPress={() => router.push(id ? { pathname: '/docs/api', params: { operation: id } } : '/docs/api')}
    style={({ pressed }) => [common.action, { borderRadius: 8, paddingHorizontal: 8, opacity: pressed ? 0.65 : 1 }]}>
    <AppIcon name="code" size={18} color={c.accent}/>
    <Text style={[common.subtitle, { color: c.accent }]}>{width < 360 ? 'API' : article ? '接口调试' : '接口文档'}</Text>
  </Pressable>;
}
