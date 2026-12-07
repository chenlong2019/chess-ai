export interface RecordSummary {
  id: string;
  saved: number;
  title: string;
  plies: number;
  result?: '胜利' | '失败' | '和棋' | '已结束' | '进行中';
  player?: string;
  level?: number;
  started?: number;
}
export interface SavedRecord extends RecordSummary {
  body: string;
}
