// XQT2 source reader shared by the dense and study packers. Never copy a slot
// from a truncated file, an unrelated class, or a partially updated generation.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';

export const blockSize=16384;
export function hash(data,h=2166136261) {
  for (let i=0;i<data.length;i++) h=Math.imul(h^data[i],16777619);
  return h>>>0;
}

function readPages(path,{name,id,slots},checksum,parent,onBlock) {
  const bytes=readFileSync(path), header=parent===undefined?16:20;
  if (bytes.toString('ascii',0,4)!==(header===16?'XQT2':'XQR1') || bytes.readUInt32LE(4)!==id || bytes.readUInt32LE(8)!==slots ||
      bytes.length!==header+slots+4*Math.ceil(slots/blockSize) ||
      (header===20 && bytes.readUInt32LE(16)!==parent)) throw Error('残局表头无效 '+name);
  const source=bytes.readUInt32LE(12);
  if (checksum!==undefined && source!==checksum) throw Error('残局表与生成报告不匹配 '+name);
  let full=2166136261;
  for (let start=header,index=0;start<bytes.length;start+=4+blockSize,index++) {
    const chunk=bytes.subarray(start+4,start+4+blockSize), expected=bytes.readUInt32LE(start);
    if (hash(chunk,2166136261^id^(index<<16)^source^(parent??0))!==expected) throw Error('残局表分块校验失败 '+name);
    full=hash(chunk,full);
    onBlock?.(chunk,expected);
  }
  if (full!==source) throw Error('残局表整表校验失败 '+name);
  return {checksum:source,at(offset) {
    if (!Number.isInteger(offset) || offset<0 || offset>=slots) throw Error('残局表坐标越界 '+name);
    return bytes[header+4+offset+4*Math.floor(offset/blockSize)];
  }};
}

export function loadTable(dir,row,onBlock,onRank) {
  const main=readPages(resolve(dir,row.name+'.xqt'),row,row.checksum,undefined,onBlock);
  const path=resolve(dir,row.name+'.xqr');
  const present=existsSync(path);
  if (row.ranked!==undefined && !!row.ranked!==present) throw Error('规则证明文件与报告不符 '+row.name);
  const ranks=present?readPages(path,row,row.rankChecksum,main.checksum,onRank):undefined;
  return {...main,ranks};
}

// Used both for the mobile study supplement and for isolated cross-engine
// tests that load a sampled line through the actual mobile reader.
export function sparseTable({id,slots},{at,checksum,ranks},indices) {
  const offsets=[...indices].sort((a,b)=>a-b);
  const blocks=[],stride=ranks?6:5,perBlock=ranks?2560:3072;
  for (let i=0;i<offsets.length;i+=perBlock) {
    const keys=offsets.slice(i,i+perBlock),last=keys.at(-1);
    const bytes=Buffer.alloc(keys.length*stride);
    for (const [j,key] of keys.entries()) {
      bytes.writeUInt32LE(key,stride*j);
      bytes[stride*j+4]=at(key);
      if (ranks) bytes[stride*j+5]=ranks.at(key);
    }
    const check=hash(bytes,2166136261^id^(blocks.length<<16)^checksum^last^(ranks?.checksum??0));
    blocks.push([last,keys.length,check,deflateRawSync(bytes,{level:9}).toString('base64')]);
  }
  return {slots,checksum,blocks,...(ranks?{rankChecksum:ranks.checksum}:{})};
}
