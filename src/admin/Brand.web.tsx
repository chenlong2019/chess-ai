import type { ComponentProps } from 'react';
import { AppIcon } from '../xiangqi/AppIcon';

const glyphs = {
  exit: 'M14 6l6 6-6 6m6-6H8m2-9H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5',
  refresh: 'M20 10a8 8 0 0 0-13-4L4 9m0-5v5h5m-5 5a8 8 0 0 0 13 4l3-3m0 5v-5h-5',
  key: 'M14 14a6 6 0 1 0-4-4L3 17v4h4v-3h3v-1zM16 8h.01',
  close: 'm6 6 12 12M6 18 18 6',
  stop: 'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
};
export function Icon({
  name,
  size = 18,
}: {
  name: keyof typeof glyphs | ComponentProps<typeof AppIcon>['name'];
  size?: number;
}) {
  if (name in glyphs)
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={glyphs[name as keyof typeof glyphs]} />
      </svg>
    );
  return <AppIcon name={name as ComponentProps<typeof AppIcon>['name']} size={size} color="currentColor" />;
}
export function Brand() {
  return (
    <div className="ac-brand">
      <span aria-hidden="true">帥</span>
      <div>
        <strong>中国象棋</strong>
        <small>管理后台</small>
      </div>
    </div>
  );
}
export function BoardArt() {
  return (
    <svg className="ac-art" viewBox="0 0 440 430" aria-hidden="true" fill="none">
      <defs>
        <linearGradient id="pieceIvory" x1="0" y1="0" x2="0.5" y2="1">
          <stop stopColor="#fffaec" />
          <stop offset="1" stopColor="#e1cca7" />
        </linearGradient>
        <linearGradient id="pieceRed" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#e6715d" />
          <stop offset="1" stopColor="#b53938" />
        </linearGradient>
        <linearGradient id="pieceInk" x1="0" y1="0" x2="0.6" y2="1">
          <stop stopColor="#505979" />
          <stop offset="1" stopColor="#262b46" />
        </linearGradient>
        <pattern id="ac-grid" width="94" height="94" patternUnits="userSpaceOnUse">
          <path d="M94 0H0V94" stroke="#aaaed6" strokeWidth="2" />
        </pattern>
      </defs>
      <g transform="translate(218 210) rotate(-24) translate(-188 -188)">
        <g opacity=".4">
          <path fill="url(#ac-grid)" d="M-200-100H650V600H-200z" />
          <path d="M0 0l188 188M188 0 0 188" stroke="#bbc0df" />
          {[0, 94, 188, 282, 376].map((x) => (
            <g key={x} transform={`translate(${x} 282)`}>
              {[0, 90, 180, 270].map((a) => (
                <path key={a} transform={`rotate(${a})`} d="M5 16V5H16" stroke="#dbceba" strokeWidth="1.5" />
              ))}
            </g>
          ))}
        </g>
        <path
          d="M188 188V94H376"
          stroke="#ffb899"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray="2 9"
        />
        <circle cx="376" cy="94" r="8" stroke="#ffb899" strokeWidth="2" />
        <circle cx="376" cy="94" r="3" fill="#ffb899" />
        {(
          [
            [94, 94, '将', 'Ink', '#f8e6c6', '#14162b'],
            [282, 282, '仕', 'Ivory', '#943434', '#ad8c66'],
            [188, 188, '馬', 'Red', '#fff3d6', '#852e2b'],
          ] as const
        ).map(([x, y, label, fill, color, rim]) => (
          <g key={label} transform={`translate(${x} ${y})`}>
            <ellipse cx="-6" cy="13" rx="46" ry="44" fill="#080d23" opacity=".35" />
            <circle cx="-3" cy="6" r="42" fill={rim} />
            <circle r="42" fill={`url(#piece${fill})`} stroke={color} strokeOpacity=".55" />
            <circle r="37" stroke={color} strokeWidth="1.6" />
            <circle r="33.5" stroke={color} strokeWidth=".7" />
            <text
              y="15"
              textAnchor="middle"
              fontSize="44"
              fontWeight="bold"
              fontFamily="KaiTi, STKaiti, SimSun, serif"
              fill={color}
            >
              {label}
            </text>
          </g>
        ))}
      </g>
    </svg>
  );
}
