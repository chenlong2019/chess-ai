import {readFileSync} from 'node:fs'

const profile=JSON.parse(readFileSync(process.argv[2], 'utf8'))
const nodes=new Map(profile.nodes.map(node=>[node.id,node]))
const parent=new Map()
for(const node of profile.nodes) for(const child of node.children??[]) parent.set(child,node.id)
const self=new Map(), inclusive=new Map()
let searchUs=0
for(const [i,leaf] of profile.samples.entries()){
    const stack=new Set()
    for(let id=leaf; id!==undefined; id=parent.get(id)) stack.add(nodes.get(id).callFrame.functionName)
    if(!stack.has('chineseChessAI')) continue
    const us=profile.timeDeltas[i], name=nodes.get(leaf).callFrame.functionName
    searchUs+=us
    self.set(name,(self.get(name)??0)+us)
    for(const frame of stack) inclusive.set(frame,(inclusive.get(frame)??0)+us)
}
if(!searchUs) throw new Error('Profile contains no samples inside chineseChessAI')
const percent=us=>Number((100*us/searchUs).toFixed(1))
console.log(JSON.stringify({searchMs:Math.round(searchUs/1000),functions:[...self]
    .sort((a,b)=>b[1]-a[1]).slice(0,15)
    .map(([name,us])=>({name,selfPct:percent(us),inclusivePct:percent(inclusive.get(name))}))},null,2))