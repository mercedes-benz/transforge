// Implements speaker.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Defines speaker Queue Limit. */
export const speakerQueueLimit = 32;

/** Enqueue Speaker. */
export function enqueueSpeaker(queue, id) {
  if (queue.length < speakerQueueLimit) queue.push(id);
}

/** Create Speaker. */
export function createSpeaker(createContext, events) {
  const effects = new Map(events.map(({ id, notes }) => [id, notes]));
  let context;
  let unlocked = false;
  let nextTime = 0;
  let muted = false;
  return {
    effectCount: effects.size,
    get ready() { return !muted && unlocked && context?.state === "running"; },
    get muted() { return muted; },
    async unlock() {
      try {
        context ??= createContext();
        if (context.state !== "running") await context.resume();
        unlocked = context.state === "running";
      } catch {
        return false;
      }
      return unlocked;
    },
    toggle() { muted = !muted; },
    flush(queue) {
      const cues = queue.splice(0).reverse().filter(id => effects.has(id));
      if (!this.ready) return { cues, scheduled: 0 };
      nextTime = Math.max(context.currentTime, nextTime);
      let scheduled = 0;
      for (const id of cues) {
        for (const { pitchHz, durationTicks } of effects.get(id)) {
          const end = nextTime + durationTicks / 1000;
          if (pitchHz !== null) {
            const oscillator = context.createOscillator();
            const volume = context.createGain();
            oscillator.type = "square";
            oscillator.frequency.value = pitchHz;
            volume.gain.value = 0.035;
            oscillator.connect(volume);
            volume.connect(context.destination);
            oscillator.onended = () => { oscillator.disconnect(); volume.disconnect(); };
            oscillator.start(nextTime);
            oscillator.stop(end);
            scheduled++;
          }
          nextTime = end;
        }
      }
      return { cues, scheduled };
    },
  };
}
