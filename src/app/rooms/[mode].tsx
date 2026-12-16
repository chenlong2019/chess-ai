import { useLocalSearchParams } from 'expo-router';
import { LanIntro } from '../../xiangqi/rooms/LanIntro';
import { OnlinePlay } from '../../xiangqi/rooms/OnlinePlay';

/** /rooms/online?roomId=…&code=…&invite=… 直达房间；/rooms/lan 为局域网过渡页。 */
export default function RoomRoute() {
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  return mode === 'lan' ? <LanIntro/> : <OnlinePlay/>;
}
