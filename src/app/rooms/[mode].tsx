import { useLocalSearchParams } from 'expo-router';
import { OnlinePlay } from '../../xiangqi/rooms/OnlinePlay';

/** 两个入口独立创建会话，切换时不复用上个服务的身份。 */
export default function RoomRoute() {
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  return <OnlinePlay key={mode} lan={mode === 'lan'}/>;
}
