import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';
import { pack, prepareLibrary } from './builtin';
import type { Notes } from './library';
import { compareTests, recordAttempt, type Answer, type ProgressMap, type TestRun } from './training';

interface Notebook {
  progress: ProgressMap;
  recent?: string;
  lastTest?: TestRun;
  comparison?: ReturnType<typeof compareTests>;
}
interface Snapshot extends Notebook {
  notes?: Record<number, Notes>;
  ready: boolean;
  error?: string;
}
const key = 'xiangqi.endgames.v1.' + pack.sha256;
const notesKey = key + '.notes';
const listeners = new Set<() => void>();
let snapshot: Snapshot = {ready:false, progress:{}};
let loading: Promise<void> | undefined;
let writes = Promise.resolve();
function update(patch: Partial<Snapshot>) {
  snapshot = {...snapshot, ...patch};
  for (const notify of listeners) notify();
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
function current() { return snapshot; }

const validCount = (v:number) => Number.isSafeInteger(v) && v >= 0;
const validPlayer = (v:string) => ['human','js','cpp'].includes(v);
const validId = (id:string) => typeof id === 'string' && /^[rb][0-9a-e]{9}(\/[0-9a-e]{9}){9}$/.test(id);
function validAnswer(a: Answer) {
  return !!a && validId(a.id) && validCount(a.elapsedMs) &&
    (a.code === null ? a.verdict === 'skipped' && a.reference === 'skipped' :
      typeof a.code === 'string' && /^[0-8]\d[0-8]\d$/.test(a.code) &&
      ['unknown','kept','dropped'].includes(a.verdict) && ['main','variation','other'].includes(a.reference)) &&
    (a.depth === undefined || validCount(a.depth)) && (a.nodes === undefined || validCount(a.nodes));
}

/** A bad report should not prevent access to the rest of a local notebook. */
export function readNotebook(raw: string): Notebook {
  const book: Notebook = JSON.parse(raw);
  if (!book?.progress || typeof book.progress !== 'object' || Array.isArray(book.progress)) throw Error();
  const progress = Object.fromEntries(Object.entries(book.progress).filter(([id,p]) =>
    validId(id) && p && validCount(p.attempts) && (!p.last || (validAnswer(p.last) && p.last.id === id))));
  const {lastTest:run,comparison:c,recent} = book;
  const lastTest = run && validPlayer(run.player) && ['verified','book','win','draw'].includes(run.suite) &&
    validCount(run.seed) && (run.budget === undefined || validCount(run.budget)) &&
    Array.isArray(run.answers) && run.answers.length && run.answers.every(validAnswer) ? run : undefined;
  const comparison = lastTest && c && validPlayer(c.player) && (c.budget === undefined || validCount(c.budget)) &&
    [c.played,c.known,c.priorKept,c.kept,c.priorMatched,c.matched].every(validCount) && c.played <= lastTest.answers.length &&
    c.known <= c.played && Math.max(c.priorKept,c.kept) <= c.known && Math.max(c.priorMatched,c.matched) <= c.played ? c : undefined;
  return {progress, recent:recent && validId(recent) ? recent : undefined, lastTest, comparison};
}

export function loadNotebook() {
  return loading ??= (async () => {
    update({error:undefined});
    try {
      await prepareLibrary();
    } catch {
      loading = undefined;
      update({error:'在线残局库加载失败，请检查网络后重试'});
      return;
    }
    try {
      const raw = await AsyncStorage.getItem(key);
      const book = raw ? readNotebook(raw) : {progress:{}};
      update({...book, ready:true, error:undefined});
    } catch {
      // Keep the original notebook intact if a transient read fails.
      update({error:'读取练习进度失败，请重试'});
      loading = undefined;
      return;
    }
    try {
      const raw = await AsyncStorage.getItem(notesKey);
      if (raw) update({notes:JSON.parse(raw)});
    } catch { update({error:'评注读取失败，可重新导入原谱'}); }
  })();
}

export function useNotebook() {
  const data = useSyncExternalStore(subscribe, current, current);
  useEffect(() => { void loadNotebook(); }, []);
  return data;
}

// Serialize updates so a slow write from the previous screen cannot undo a
// favorite or a completed test. Notes are separate and never rewritten on play.
function save(patch: Partial<Notebook>) {
  if (!snapshot.ready) return;
  update({...patch, error:undefined});
  const {progress, recent, lastTest, comparison} = snapshot;
  const text = JSON.stringify({progress, recent, lastTest, comparison});
  writes = writes.then(() => AsyncStorage.setItem(key, text)).catch(() => {
    update({error:'进度未能保存到本机，请检查存储空间'});
  });
  return writes;
}

export function toggleFlag(id: string, flag: 'favorite' | 'review') {
  const item = snapshot.progress[id] ?? {attempts:0};
  return save({progress:{...snapshot.progress, [id]:{...item, [flag]:!item[flag]}}});
}

export function savePractice(answer: Answer) {
  const {progress} = snapshot;
  return save({recent:answer.id, progress:{...progress, [answer.id]:recordAttempt(progress[answer.id], answer)}});
}

export function saveTest(lastTest: TestRun) {
  const progress = {...snapshot.progress};
  // Engine runs are measurements, not player attempts.
  if (lastTest.player === 'human') {
    for (const answer of lastTest.answers) if (answer.code) progress[answer.id] = recordAttempt(progress[answer.id], answer);
  }
  return save({progress, lastTest, comparison:compareTests(snapshot.lastTest,lastTest)});
}

export async function saveNotes(notes: Record<number, Notes>) {
  await loadNotebook();
  await AsyncStorage.setItem(notesKey, JSON.stringify(notes));
  update({notes, error:undefined});
}
