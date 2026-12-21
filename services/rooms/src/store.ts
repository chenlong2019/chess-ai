import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Reveals, Role } from '../../../modules/jieqi-engine/rules.ts';
import { jieqiVersion, moveForViewer, upgradedCursor } from './jieqi.ts';
import { check, day, digest, type Color, type Fields, type Point, type Settings, type Variant } from './protocol.ts';
import type { readClock } from './clock.ts';

export interface Header {
  variant?: Variant;
  jieqiVersion?: number;
  gameId: string;
  roomId: string;
  initialBoard: string;
  initialHash: string;
  rulesVersion: number;
  settings: Settings;
  players: Record<Color, { id: string; nickname: string }>;
}
export type Score = '1-0' | '0-1' | '1/2-1/2' | '*';
export interface Outcome { result: Score; reason: string }
export interface Move {
  step: number;
  side: Color;
  from: Point;
  to: Point;
  prevHash: string;
  hash: string;
  requestId: string;
  elapsedMs: number;
  ai?: boolean;
  reveals?: Reveals;
}
export interface Snapshot {
  /** Only written together with an irreversible outcome. Never part of the live game view. */
  reviewDeal?: readonly Role[];
  step: number;
  hash: string;
  clock: ReturnType<typeof readClock>;
  protectionMs: number;
  pending: Outcome | null;
  // If an unresolved dispute or a terminal claim exists, only this prefix can be exported.
  safeStep: number;
}
export class StorageError extends Error {}

export class Store {
  private db: DatabaseSync;
  readonly interruptedOnOpen: number;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS games (
        id TEXT PRIMARY KEY, header TEXT NOT NULL, snapshot TEXT NOT NULL,
        outcome TEXT, expires INTEGER
      );
      CREATE INDEX IF NOT EXISTS expiry ON games(expires);
      CREATE TABLE IF NOT EXISTS moves (
        game TEXT REFERENCES games(id) ON DELETE CASCADE, step INTEGER NOT NULL,
        side TEXT NOT NULL, request TEXT NOT NULL, data TEXT NOT NULL, clock TEXT NOT NULL,
        PRIMARY KEY(game, step), UNIQUE(game, side, request)
      );
      CREATE TABLE IF NOT EXISTS readers (
        game TEXT REFERENCES games(id) ON DELETE CASCADE, token TEXT NOT NULL, PRIMARY KEY(game, token)
      );
      CREATE TABLE IF NOT EXISTS reports (
        room TEXT NOT NULL, reporter TEXT NOT NULL, messages TEXT NOT NULL, expires INTEGER NOT NULL
      );
    `);
    this.purge();
    // A monotonic clock does not survive a process restart. Never grant a fresh bank.
    this.interruptedOnOpen = Number(this.db.prepare(`UPDATE games SET outcome=?, expires=? WHERE outcome IS NULL`)
      .run(JSON.stringify({ result: '*', reason: 'server_restart' }), Date.now() + day).changes);
  }

  private write(operation: () => void) {
    try {
      this.db.exec('BEGIN IMMEDIATE');
      operation();
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw new StorageError('STORAGE_UNAVAILABLE', { cause: error });
    }
  }

  create(header: Header, snapshot: Snapshot, tokens: string[]) {
    this.write(() => {
      this.db.prepare('INSERT INTO games(id,header,snapshot) VALUES(?,?,?)')
        .run(header.gameId, JSON.stringify(header), JSON.stringify(snapshot));
      for (const token of tokens) this.addReader(header.gameId, token);
    });
  }

  private addReader(game: string, token: string) {
    this.db.prepare('INSERT INTO readers(game,token) VALUES(?,?)').run(game, digest(token));
  }

  grant(game: string, token: string) {
    this.write(() => this.addReader(game, token));
  }

  save(game: string, snapshot: Snapshot, move?: Move, outcome?: Outcome) {
    this.write(() => {
      if (move) {
        this.db.prepare('INSERT INTO moves(game,step,side,request,data,clock) VALUES(?,?,?,?,?,?)')
          .run(game, move.step, move.side, move.requestId, JSON.stringify(move), JSON.stringify(snapshot.clock));
      }
      const updated = this.db.prepare(`UPDATE games SET snapshot=?, outcome=?, expires=?
        WHERE id=? AND outcome IS NULL`).run(JSON.stringify(snapshot), outcome ? JSON.stringify(outcome) : null,
        outcome ? Date.now() + day : null, game);
      if (updated.changes !== 1) throw new Error('Game already closed or missing');
    });
  }

  read(game: string, token: string, now = Date.now(), variant: Variant = 'xiangqi', viewerId?: string) {
    const row = this.db.prepare(`SELECT header,snapshot,outcome,expires FROM games JOIN readers ON game=id
      WHERE id=? AND token=? AND (expires IS NULL OR expires>?)`).get(game, digest(token), now);
    check(row, 'RECORD_NOT_FOUND', 404);
    const header: Header = JSON.parse(String(row.header));
    check((header.variant ?? 'xiangqi') === variant, 'RECORD_NOT_FOUND', 404);
    const snapshot: Snapshot = JSON.parse(String(row.snapshot));
    const outcome: Outcome | null = row.outcome ? JSON.parse(String(row.outcome)) : null;
    const step = outcome?.result === '*' ? snapshot.safeStep : snapshot.step;
    const moves: Move[] = this.db.prepare('SELECT data FROM moves WHERE game=? AND step<=? ORDER BY step')
      .all(game, step).map(item => JSON.parse(String(item.data)));
    const hash = variant === 'jieqi' && header.jieqiVersion !== jieqiVersion
      ? upgradedCursor(moves) : moves.at(-1)?.hash ?? header.initialHash;
    return {
      ...header, ...(variant === 'jieqi' && { jieqiVersion }), mode: 'online', outcome, expiresAt: row.expires,
      usedMs: snapshot.clock.usedMs, step, hash,
      moveTimesMs: moves.map(move => move.elapsedMs ?? null),
      aiSteps: moves.filter(move => move.ai).map(move => move.step),
      record: variant === 'jieqi' ? {
        format: 'jieqi-record', version: jieqiVersion, initialTurn: 'red', turn: step % 2 ? 'black' : 'red',
        ...(outcome && snapshot.reviewDeal && { reviewDeal: snapshot.reviewDeal }),
        cursor: step, moves: moves.map(move => {
          const { side, from, to, reveals } = outcome ? move : moveForViewer(move, header.players, viewerId);
          return { side, from, to, reveals };
        }), result: outcome?.result ?? '*',
      } : {
        format: 'xiangqi-record', version: 1, initialTurn: 'red', turn: step % 2 ? 'black' : 'red',
        cursor: step, moves: moves.map(m => [m.side, ...m.from, ...m.to]), annotations: {}, result: outcome?.result ?? '*',
      },
    };
  }

  report(room: string, reporter: string, messages: Fields[]) {
    this.write(() => this.db.prepare('INSERT INTO reports VALUES(?,?,?,?)')
      .run(room, reporter, JSON.stringify(messages), Date.now() + day));
  }

  purge(now = Date.now()) {
    this.write(() => {
      this.db.prepare('DELETE FROM games WHERE expires<=?').run(now);
      this.db.prepare('DELETE FROM reports WHERE expires<=?').run(now);
    });
  }

  close() { this.db.close(); }
}
