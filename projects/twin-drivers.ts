// Implements twin drivers.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readdir } from "node:fs/promises";
import type { TwinCandidateDriver } from "../src/engine/twin-generation.ts";

/** Defines twin Drivers. */
export const twinDrivers: ReadonlyMap<string, TwinCandidateDriver> = new Map(await Promise.all(
  (await readdir(new URL(".", import.meta.url), { withFileTypes: true })).flatMap(file => {
    const id = /^([a-z0-9-]+)-driver\.ts$/.exec(file.name)?.[1];
    if (!file.isFile() || !id) return [];
    return [(async (): Promise<[string, TwinCandidateDriver]> => {
      const { default: driver } = await import(new URL(file.name, import.meta.url).href) as { default: TwinCandidateDriver };
      return [id, driver];
    })()];
  }),
));
