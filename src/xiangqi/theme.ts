/** 视觉常量集中管理：后续换肤只改这里 */
import { Platform } from 'react-native';

/**
 * 参考实拍棋盘的照片实测色（scripts/analyze-colors.mjs 采样）：
 * 纸面冷灰白 rgb(216~232 偏蓝)、暗部 rgb(30,33,39) 冷黑、红字 rgb(187,80,89) 柔和朱红。
 * 红黑双方不用不同颜色的棋面/外环区分，只靠字色区分。
 * 保留 key 名，绘制层结构无需改动。
 */
export const COLORS = {
  page: '#C5C4BF', // 冷白灰桌面（照片背景偏亮，全局均值受阴影拉低，勿照搬）
  board: '#D6D7D9', // 棋盘外沿纸色
  boardInner: '#DEDFE1', // 棋盘纸面主体（冷灰白）
  outerBorder: '#121417', // 冷黑外框
  gridLine: '#17191C', // 冷黑网格（照片为粗黑实线）
  riverText: '#17191C',
  pieceFace: '#ECECE8', // 冷调象牙白棋面
  pieceEdge: '#23262B', // 棋子侧壁 / 深灰外环
  pieceShadow: 'rgba(26, 24, 20, 0.48)',
  red: '#B5232C', // 红方字色（照片同款偏暗朱红）
  black: '#12151A', // 黑方字色（冷黑）
  redLetter: '#CE3539',
  blackLetter: '#303338',
  selection: '#2E7D32',
  lastMove: '#126382',
  legalDot: 'rgba(46, 125, 50, 0.32)',
  title: '#17191C',
  muted: '#7E8388',
} as const;

/** 书法感字体栈：Web 用系统楷体，iOS 用华文楷体，其余回退衬线体 */
export const FONTS = {
  calligraphy:
    Platform.select({
      web: '"KaiTi", "STKaiti", "Kaiti SC", "STSong", serif',
      ios: 'STKaiti',
      default: 'serif',
    }) ?? 'serif',
} as const;

/** 相对格距的比例：不同屏幕尺寸自适应 */
export const RATIO = {
  pieceRadius: 0.465,
  lineWidth: 0.046,
  markGap: 0.10,
  markLength: 0.20,
  riverTextSize: 0.62,
  pieceTextSize: 1.26,
} as const;
