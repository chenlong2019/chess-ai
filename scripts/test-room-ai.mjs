import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const calls = [];
globalThis.__roomAICalls = calls;
const data = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const moduleData = {
  web: data(`
    export const usesPikafish=true, usesCpp=true;
    const record=async(kind,input)=>{globalThis.__roomAICalls.push({kind,timeMs:input.timeMs,book:input.book,
      cloudBook:input.cloudBook,gameplaySearch:input.gameplaySearch});
      return {best:null,timing:{path:kind==='js'?'js':'cpp',budget:input.timeMs}}};
    export const requestPikafish=input=>record('pikafish',input);
    export const requestCpp=input=>record('cpp',input);
    export const requestAnalysis=(_kind,input)=>record('js',input);`),
  ios: data(`
    export const usesPikafish=true, usesCpp=true;
    const record=async(kind,input)=>{globalThis.__roomAICalls.push({kind,timeMs:input.timeMs,book:input.book,
      cloudBook:input.cloudBook,gameplaySearch:input.gameplaySearch});
      return {best:null,timing:{path:kind==='js'?'js':'cpp',budget:input.timeMs}}};
    export const requestPikafish=input=>record('pikafish',input);
    export const requestCpp=input=>record('cpp',input);
    export const requestAnalysis=(_kind,input)=>record('js',input);`),
};

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const variant = new URL(context.parentURL).searchParams.get('case') ?? '';
    if (specifier === 'react-native') return {
      url: data(`export const Platform={OS:${JSON.stringify(variant === 'web' ? 'web' : 'ios')}};`),
      shortCircuit: true,
    };
    if (specifier === '@react-native-async-storage/async-storage') return {
      url: data('const data={};export default {getItem:async k=>data[k]??null,setItem:async(k,v)=>{data[k]=v}};'),
      shortCircuit: true,
    };
    if (specifier === '../analysisClient') return { url: moduleData[variant], shortCircuit: true };
    if (specifier === '../analysisJobs') return { url: data('export {};'), shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const entry = pathToFileURL(resolve(root, 'src/xiangqi/rooms/roomAI.ts')).href;
const web = await import(entry + '?case=web');
const ios = await import(entry + '?case=ios');
hooks.deregister();

const input = { board: [], red: true, timeMs: 1000 };
const signal = new AbortController().signal;

assert.equal(web.roomAIOnline, true);
assert.deepEqual(web.roomAIChoices.map(choice => choice.value), ['pikafish']);
assert.deepEqual(web.defaultRoomAIPreference(), { engine: 'pikafish', timeMs: 1000 });
assert.equal(web.constrainRoomAITime(1000, 30_000), 1000);
assert.equal(web.constrainRoomAITime(1000, 900), 550);
assert.equal(web.constrainRoomAITime(5000, 30_000), 1000);
calls.length = 0;
await web.requestRoomAIMove('cpp', { ...input, timeMs: 5000 }, signal);
assert.deepEqual(calls, [{ kind: 'pikafish', timeMs: 1000, book: false, cloudBook: undefined, gameplaySearch: undefined }]);

assert.equal(ios.roomAIOnline, false);
assert.deepEqual(ios.roomAIChoices.map(choice => choice.value), ['pikafish', 'cpp', 'js']);
assert.equal(ios.defaultRoomAIPreference().engine, 'pikafish');
calls.length = 0;
await ios.requestRoomAIMove('pikafish', input, signal);
await ios.requestRoomAIMove('cpp', { ...input, timeMs: 500 }, signal);
await ios.requestRoomAIMove('js', { ...input, timeMs: 800 }, signal);
assert.deepEqual(calls.map(call => call.kind), ['pikafish', 'cpp', 'js']);
assert.deepEqual(calls.map(call => call.timeMs), [1000, 500, 800]);
assert.equal(calls[2].gameplaySearch, true);
assert.deepEqual(ios.normalizeRoomAIPreference({ engine: 'cpp', timeMs: 500 }), { engine: 'cpp', timeMs: 500 });
assert.deepEqual(ios.normalizeRoomAIPreference({ engine: 'bogus', timeMs: 1 }), { engine: 'pikafish', timeMs: 200 });
assert.deepEqual(ios.normalizeRoomAIPreference({ engine: 'cpp', timeMs: 9999 }), { engine: 'cpp', timeMs: 1000 });
console.log('room AI policy ok');
