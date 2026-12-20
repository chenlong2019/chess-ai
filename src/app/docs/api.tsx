import { lazy, Suspense } from 'react';
import { ActivityIndicator } from 'react-native';
import { useAppearance } from '../../xiangqi/appearance';

const Explorer = lazy(() => import('../../documents/api/Explorer'));

export default function ApiRoute() {
  const c = useAppearance();
  return <Suspense fallback={<ActivityIndicator style={{ flex: 1, backgroundColor: c.surface }} color={c.accent}/>}>
    <Explorer/>
  </Suspense>;
}
