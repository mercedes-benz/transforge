// Declares types for speaker playback.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Note = { pitchHz: number | null; durationTicks: number };
type Effect = { id: string; notes: Note[] };
interface Node {
  connect(destination: Node): unknown;
  disconnect(): void;
}
interface Context {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: Node;
  resume(): Promise<void>;
  createGain(): Node & { gain: { value: number } };
  createOscillator(): Node & {
    type: string; frequency: { value: number }; onended: (() => void) | null;
    start(time: number): void; stop(time: number): void;
  };
}
/** Defines speaker Queue Limit. */
export const speakerQueueLimit: 32;
/** Enqueue Speaker. */
export function enqueueSpeaker(queue: string[], id: string): void;
/** Create Speaker. */
export function createSpeaker(createContext: () => Context, events: Effect[]): {
  readonly effectCount: number;
  readonly ready: boolean;
  readonly muted: boolean;
  unlock(): Promise<boolean>;
  toggle(): void;
  flush(queue: string[]): { cues: string[]; scheduled: number };
};
