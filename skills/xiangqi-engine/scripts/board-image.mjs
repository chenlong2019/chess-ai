import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import CanvasKitInit from 'canvaskit-wasm';
import {CANNON_POINTS, PADDING_RATIO, RIVER_TEXT_LEFT, RIVER_TEXT_RIGHT, SOLDIER_POINTS} from '../../../src/xiangqi/constants.ts';
import {layoutVariationArrows} from '../../../src/xiangqi/render/variationGeometry.ts';

const width = 432, header = 36, scale = 2;
const cell = width / (8 + 2 * PADDING_RATIO), padding = cell * PADDING_RATIO;
const boardHeight = cell * (9 + 2 * PADDING_RATIO), radius = cell * 0.465;
const axisGutter = 13;
const pos = n => padding + n * cell;
const files = 'ABCDEFGHI';
const kinds = ['rook','horse','elephant','advisor','king','cannon','pawn'];
const ink = '#252930', muted = '#535B66', last = '#126382', green = '#08824E', badge = '#B84908';
let kit;

// CanvasKit's CPU build has no system font manager. Load a local face and
// switch captions to English when it only contains Latin glyphs.
async function localTypeface(sk) {
  const win = join(process.env.WINDIR || 'C:/Windows', 'Fonts');
  const paths = process.platform === 'win32' ? ['msyh.ttc','simkai.ttf','simsun.ttc','arial.ttf'].map(name=>join(win,name)) :
    process.platform === 'darwin' ? ['/System/Library/Fonts/PingFang.ttc','/System/Library/Fonts/STHeiti Medium.ttc',
      '/System/Library/Fonts/Supplemental/Arial.ttf'] :
    ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc','/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf','/usr/share/fonts/TTF/DejaVuSans.ttf',
      '/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf','/usr/share/fonts/truetype/freefont/FreeSans.ttf'];
  for (const path of paths) {
    let bytes;
    try {bytes = await readFile(path);} catch (error) {if (error.code === 'ENOENT') continue; throw error;}
    const face = sk.Typeface.MakeTypefaceFromData(bytes);
    if (face) return face;
  }
  throw Error('棋图需要本机中文或西文字体，可安装 Noto Sans CJK 或 DejaVu Sans');
}

function square(point) {
  return files[point.col] + (9-point.row);
}

export async function renderBoardPng({board, turn, ply, lastMove, candidates = [], flipped = false, terminal, check}) {
  const sk = await (kit ??= CanvasKitInit());
  const footer = (lastMove ? 30 : 0) + (candidates.length ? 26 + 27*candidates.length : 0);
  const surface = sk.MakeSurface(width * scale, Math.ceil((header + boardHeight + axisGutter + footer) * scale));
  if (!surface) throw Error('无法创建棋图画布');
  const canvas = surface.getCanvas(), resources = [];
  const own = obj => {resources.push(obj); return obj;};
  try {
    const paint = own(new sk.Paint());
    paint.setAntiAlias(true);
    const face = own(await localTypeface(sk)), font = own(new sk.Font(face, 15));
    const zh = font.getGlyphIDs('楚河漢界红方走棋候选评分应将').every(id=>id !== 0);
    function brush(color, stroke = 0) {
      paint.setColor(sk.parseColorString(color));
      paint.setStyle(stroke ? sk.PaintStyle.Stroke : sk.PaintStyle.Fill);
      if (stroke) paint.setStrokeWidth(stroke);
      return paint;
    }
    function text(label, x, y, size, color = ink, align = 'left') {
      font.setSize(size);
      if (align !== 'left') {
        const length = font.getGlyphWidths(font.getGlyphIDs(label)).reduce((sum,n)=>sum+n,0);
        x -= align === 'center' ? length/2 : length;
      }
      canvas.drawText(label, x, y, brush(color), font);
    }
    const point = ({col,row}) => ({x:pos(flipped ? 8-col : col), y:pos(flipped ? 9-row : row)});
    const line = (a,b,c,d,color = '#17191C',stroke = cell*0.046) => canvas.drawLine(a,b,c,d,brush(color,stroke));
    const circle = (x,y,r,color,stroke) => canvas.drawCircle(x,y,r,brush(color,stroke));
    const number = (n,x,y,r) => {
      circle(x,y,r,badge);
      text(String(n),x,y+r*0.52,r*1.42,'#FFFFFF','center');
    };

    canvas.scale(scale,scale);
    canvas.clear(sk.WHITE);
    const resultText = {'1-0':['红方胜','Red wins'],'0-1':['黑方胜','Black wins'],'1/2-1/2':['和棋','Draw']};
    const side = turn === 'red' ? ['红方','Red'] : ['黑方','Black'];
    const status = terminal ? (resultText[terminal.result] ?? ['终局','Game over'])[zh ? 0 : 1] :
      zh ? side[0]+(check ? '应将' : '走棋') : side[1]+(check ? ' in check' : ' to move');
    text(status,15,24,17);
    text(zh ? '已走 '+ply+' 手' : 'Plies played: '+ply,width-15,24,14,muted,'right');
    canvas.translate(0,header);
    const shader = own(sk.Shader.MakeLinearGradient([0,0],[width*0.35,boardHeight],
      ['#F3F3F0','#DEDFE1','#D4D5DA'].map(c=>sk.parseColorString(c)),null,sk.TileMode.Clamp));
    brush('#FFFFFF').setShader(shader);
    canvas.drawRect(sk.XYWHRect(0,0,width,boardHeight+axisGutter),paint);
    paint.setShader(null);
    const frame = padding-cell*0.26;
    canvas.drawRect(sk.XYWHRect(frame,frame,width-2*frame,boardHeight-2*frame),brush('#121417',cell*0.046));
    for (let r=0;r<10;r++) line(pos(0),pos(r),pos(8),pos(r));
    for (let c=0;c<9;c++) {
      if (c===0 || c===8) line(pos(c),pos(0),pos(c),pos(9));
      else {line(pos(c),pos(0),pos(c),pos(4));line(pos(c),pos(5),pos(c),pos(9));}
    }
    for (const r of [0,7]) {
      line(pos(3),pos(r),pos(5),pos(r+2));line(pos(5),pos(r),pos(3),pos(r+2));
    }
    for (const {col,row} of [...CANNON_POINTS,...SOLDIER_POINTS]) {
      for (const dx of [-1,1]) for (const dy of [-1,1]) {
        if (col+dx<0 || col+dx>8) continue;
        const x=pos(col)+dx*cell*0.10, y=pos(row)+dy*cell*0.10;
        line(x+dx*cell*0.20,y,x,y); line(x,y,x,y+dy*cell*0.20);
      }
    }
    text(zh ? RIVER_TEXT_LEFT : 'CHU',pos(2),pos(4.5)+8,zh ? 26 : 19,ink,'center');
    text(zh ? RIVER_TEXT_RIGHT : 'HAN',pos(6),pos(4.5)+8,zh ? 26 : 19,ink,'center');

    const sprites = new Map();
    for (const id of new Set(board.flat().filter(Boolean))) {
      const file = (id<=7?'red':'black')+'-'+kinds[(id-1)%7]+'.png';
      const bytes = await readFile(new URL('../../../assets/xiangqi/'+file,import.meta.url));
      const sprite = sk.MakeImageFromEncoded(bytes);
      if (!sprite) throw Error('无法读取棋子图片 '+file);
      sprites.set(id,own(sprite));
    }
    const size = radius*3;
    board.forEach((rank,row)=>rank.forEach((id,col)=>{
      const image = sprites.get(id);
      if (!image) return;
      const {x,y}=point({col,row});
      canvas.drawImageRectOptions(image,sk.XYWHRect(0,0,image.width(),image.height()),
        sk.XYWHRect(x-size/2,y-size/2,size,size),sk.FilterMode.Linear,sk.MipmapMode.None,null);
    }));
    if (lastMove) {
      const from=point(lastMove.from), to=point(lastMove.to);
      circle(from.x,from.y,cell*0.20,last,2.4);
      for (const dx of [-1,1]) for (const dy of [-1,1]) {
        const x=to.x+dx*cell*0.47, y=to.y+dy*cell*0.47;
        line(x-dx*cell*0.18,y,x,y,last,2.4); line(x,y,x,y-dy*cell*0.18,last,2.4);
      }
    }
    const arrows = candidates.map((m,index)=>{
      const [x,y,tx,ty] = [...m.code].map(Number);
      return {from:{col:x,row:y},to:{col:tx,row:ty},name:m.name,number:index+1,lineIndex:index};
    });
    const markers = layoutVariationArrows({width,height:boardHeight,cell,pieceRadius:radius,point},arrows);
    for (const m of [...markers.choices].sort((a,b)=>b.length-a.length)) {
      canvas.drawPath(own(sk.Path.MakeFromSVGString(m.shaft)),brush(green,cell*0.105));
      canvas.drawPath(own(sk.Path.MakeFromSVGString(m.triangle)),brush(green));
    }
    for (const {x,y} of markers.origins) circle(x,y,markers.ringRadius,green,2);
    for (const {badge:at,ideal,arrow} of markers.choices) {
      if (Math.hypot(at.x-ideal.x,at.y-ideal.y)>markers.badgeRadius) line(at.x,at.y,ideal.x,ideal.y,green,1.7);
      number(arrow.number,at.x,at.y,markers.badgeRadius);
    }
    for (let c=0;c<9;c++) text(files[flipped ? 8-c : c],pos(c),boardHeight+9,10,muted,'center');
    for (let r=0;r<10;r++) text(String(flipped ? r : 9-r),6,pos(r)+3.6,10,muted,'center');
    let top = boardHeight+axisGutter;
    if (lastMove) {
      const notation = square(lastMove.from)+'–'+square(lastMove.to);
      text(zh?'上一步':'Last move',15,top+20,13,last);
      text(zh && lastMove.name ? lastMove.name+'   '+notation : notation,88,top+20,14);
      top+=30;
    }
    if (candidates.length) {
      line(14,top+1,width-14,top+1,'#DDE1E3',0.8);
      text(zh?'候选着法':'Candidates',15,top+18,13,muted);
      text(zh?'红方评分':'Red score',350,top+18,13,muted,'right');
      text(zh?'深度':'Depth',width-15,top+18,13,muted,'right');
      top+=26;
      candidates.forEach((m,i)=>{
        const y=top+27*i;
        number(i+1,23,y+11,8.3);
        text(zh ? m.name+'   '+m.iccs : m.iccs,44,y+16,15);
        const score=m.scoreRed;
        let rating=score==null ? '—' : (score>0?'+':'')+score;
        if (m.graph) {
          if (score===0) rating=zh?'和':'Draw';
          else if (zh) rating=(score>0?'红胜':'黑胜')+' '+m.graph.distance+' 半回合';
          else rating=(score>0?'Red':'Black')+' wins in '+m.graph.distance+' ply';
        }
        text(rating,350,y+16,15,ink,'right');
        text(m.graph?(zh?'已解':'Solved'):String(m.depth),width-15,y+16,15,ink,'right');
      });
    }
    surface.flush();
    const png = own(surface.makeImageSnapshot()).encodeToBytes(sk.ImageFormat.PNG);
    if (!png) throw Error('棋图 PNG 编码失败');
    return Buffer.from(png);
  } finally {
    for (const obj of resources.reverse()) obj.delete();
    surface.dispose();
  }
}
