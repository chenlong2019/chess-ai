import { lazy, Suspense } from 'react';
import { ActivityIndicator } from 'react-native';
import { useAppearance } from '../xiangqi/appearance';

// A single async boundary keeps the documents out of the initial game bundle on web.
const Pages = lazy(() => import('./Pages'));

function Route({ reader }: { reader: boolean }) {
  const colors = useAppearance();
  return <Suspense fallback={<ActivityIndicator style={{ flex: 1, backgroundColor: colors.surface }} color={colors.accent}/>}>
    <Pages reader={reader}/>
  </Suspense>;
}

export function LibraryRoute() { return <Route reader={false}/>; }
export function ReaderRoute() { return <Route reader/>; }
