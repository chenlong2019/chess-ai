import { Platform } from 'react-native';
import { GameLayout } from '../../App';
import { AppAccessProvider } from '../admin/AppAccess';

export default function RootLayout() {
  if (Platform.OS === 'web') return <GameLayout />;
  return (
    <AppAccessProvider>
      <GameLayout />
    </AppAccessProvider>
  );
}
