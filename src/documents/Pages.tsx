import LibraryScreen from './LibraryScreen';
import ReaderScreen from './ReaderScreen';

export default function Pages({ reader }: { reader: boolean }) {
  return reader ? <ReaderScreen/> : <LibraryScreen/>;
}
