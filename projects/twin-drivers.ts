// Implements twin drivers.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import type { TwinCandidateDriver } from "../src/engine/twin-generation.ts";
import { openmrsDriver } from "./openmrs-driver.ts";

/** Defines twin Drivers. */
export const twinDrivers: ReadonlyMap<string, TwinCandidateDriver> = new Map([["openmrs", openmrsDriver]]);
