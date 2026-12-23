import { requireOptionalNativeModule } from 'expo';
import { runSearch, type SearchInput } from './aiSearch';
import { cppIds, type CppProfile } from './engineOptions';

interface NativeEngine {
  begin(): number;
  cancel(request: number): void;
  search(request: number, input: string): Promise<string>;
  searchV2?(request: number, input: string, profile: string, timeMs: number): Promise<string>;
}

const engine = requireOptionalNativeModule<NativeEngine>('JieqiEngine');

export async function cppProfiles(_signal: AbortSignal): Promise<CppProfile[]> {
  if (!engine) return [];
  return engine.searchV2 ? cppIds : ['cpp'];
}

async function cppSearch(profile: CppProfile, input: string, timeMs: number, signal: AbortSignal) {
  if (!engine || signal.aborted || (profile !== 'cpp' && !engine.searchV2)) return null;
  const request = engine.begin();
  const cancel = () => engine.cancel(request);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = profile === 'cpp' ? await engine.search(request, input)
      : await engine.searchV2!(request, input, profile, timeMs);
    return signal.aborted ? null : JSON.parse(result);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export function localAI(input: SearchInput, timeMs: number, signal: AbortSignal) {
  return runSearch(input, timeMs, signal, cppSearch);
}
