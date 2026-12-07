// Implements api.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Session } from './oidc';

/** Describes option. */
export type Option = { uuid: string; name: string; display: string };
/** Describes identifier Type. */
export type IdentifierType = Option & { locationRequired: boolean };
/** Describes concept. */
export type Concept = Option & { unit: string };
/** Describes patient. */
export type Patient = {
  uuid: string;
  display: string;
  person: { birthdate: string };
  identifiers: { identifier: string; preferred: boolean }[];
};
/** Describes registration. */
export type Registration = {
  person: { gender: string; birthdate: string; names: { givenName: string; familyName: string; preferred: boolean }[] };
  identifiers: { identifier: string; identifierType: string; location?: string; preferred: boolean }[];
};
/** Describes vitals. */
export type Vitals = {
  patient: string;
  encounterType: string;
  location: string;
  obs: { concept: string; value: number }[];
};

type Results<T> = { results: T[] };
type Encounter = { uuid: string; obs: { uuid: string }[] };
/** Defines patient Page Size. */
export const patientPageSize = 50;

/** Returns clinical Api. */
export function clinicalApi(session: Session, onExpired: () => void) {
  async function request<T>(path: string, data?: object, signal?: AbortSignal): Promise<T> {
    if (Date.now() >= session.expiresAt) {
      onExpired();
      throw new Error('Your session expired. Please sign in again.');
    }
    let response: Response;
    try {
      response = await fetch(`/ws/rest/v1/${path}`, {
        method: data ? 'POST' : 'GET', mode: 'same-origin', credentials: 'omit',
        cache: 'no-store', redirect: 'error', signal,
        headers: {
          Accept: 'application/json', Authorization: `Bearer ${session.accessToken}`,
          ...(data ? { 'Content-Type': 'application/json' } : {}),
        },
        body: data ? JSON.stringify(data) : undefined,
      });
    } catch {
      if (data) throw new Error('Could not confirm the save. Check the patient record before retrying.');
      throw new Error('Could not reach the clinical API. Please try again.');
    }
    if (response.ok) return await response.json() as T;
    if (response.status === 401) {
      onExpired();
      throw new Error('Your session expired. Please sign in again.');
    }
    if (response.status === 403) throw new Error('You do not have permission for this operation.');
    if (response.status === 409) throw new Error('A record with these details already exists.');
    if (response.status >= 500 && data) {
      throw new Error('Could not confirm the save. Check the patient record before retrying.');
    }
    const problem = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(problem?.error?.message || `The clinical API rejected the request (${response.status}).`);
  }

  async function list<T>(path: string, signal: AbortSignal): Promise<T[]> {
    const all: T[] = [];
    const limit = 100;
    for (let startIndex = 0; ; startIndex += limit) {
      const page = await request<Results<T>>(`${path}?startIndex=${startIndex}&limit=${limit}`, undefined, signal);
      all.push(...page.results);
      if (page.results.length < limit) return all;
    }
  }

  return {
    async search(query: string, startIndex: number) {
      const params = new URLSearchParams({ q: query, v: 'full', startIndex: String(startIndex),
        limit: String(patientPageSize) });
      return (await request<Results<Patient>>(`patient?${params}`)).results;
    },
    register: (data: Registration) => request<Patient>('patient', data),
    saveVitals: (data: Vitals) => request<Encounter>('encounter', data),
    async references(signal: AbortSignal) {
      const [locations, identifierTypes, encounterTypes, concepts] = await Promise.all([
        list<Option>('location', signal), list<IdentifierType>('patientidentifiertype', signal),
        list<Option>('encountertype', signal), list<Concept>('concept', signal),
      ]);
      return { locations, identifierTypes, encounterTypes, concepts };
    },
  };
}

/** Describes clinical Api. */
export type ClinicalApi = ReturnType<typeof clinicalApi>;
/** Describes references. */
export type References = Awaited<ReturnType<ClinicalApi['references']>>;

/** Returns error Message. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected error occurred.';
}

/** Returns patient Label. */
export function patientLabel(patient: Patient): string {
  const identifier = patient.identifiers.find(item => item.preferred) ?? patient.identifiers[0];
  return [patient.display, identifier?.identifier, patient.person.birthdate].filter(Boolean).join(' · ');
}
