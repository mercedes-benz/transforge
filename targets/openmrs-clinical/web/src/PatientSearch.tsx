// Renders patient search and its results.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { useState } from 'react';
import type { FormEvent } from 'react';
import { errorMessage, patientLabel, patientPageSize } from './api';
import type { ClinicalApi, Patient } from './api';

type Props = {
  api: ClinicalApi;
  selectedId?: string;
  selectionLocked: boolean;
  selectPatient: (patient: Patient) => void;
};

/** Returns patient Search. */
export function PatientSearch({ api, selectedId, selectionLocked, selectPatient }: Props) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<{ query: string; offset: number; patients: Patient[] }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function search(term: string, offset: number) {
    if (pending || !term) return;
    setPending(true);
    setError('');
    setPage(undefined);
    try {
      setPage({ query: term, offset, patients: await api.search(term, offset) });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void search(query.trim(), 0);
  }

  return (
    <section className="panel" aria-labelledby="search-heading">
      <h2 id="search-heading">Find a patient</h2>
      <form onSubmit={submit} autoComplete="off">
        <label htmlFor="patient-query">Name or patient identifier</label>
        <div className="search-row">
          <input id="patient-query" data-testid="clinical-search" type="search" required
            value={query} onChange={event => setQuery(event.target.value)} />
          <button data-testid="clinical-search-submit" disabled={pending || !query.trim()}>Search</button>
        </div>
      </form>
      {pending && <p role="status">Searching…</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {page && <>
        <p role="status">{page.patients.length ?
          `Results ${page.offset + 1}–${page.offset + page.patients.length}` : 'No matching patients on this page.'}</p>
        <ul className="results">
          {page.patients.map(patient => <li key={patient.uuid}>
            <button type="button" className="result" data-testid="clinical-search-result"
              aria-pressed={selectedId === patient.uuid} disabled={selectionLocked}
              onClick={() => selectPatient(patient)}>{patientLabel(patient)}</button>
          </li>)}
        </ul>
        {(page.offset > 0 || page.patients.length === patientPageSize) && <div className="actions">
          <button type="button" className="secondary" disabled={page.offset === 0}
            onClick={() => void search(page.query, page.offset - patientPageSize)}>Previous</button>
          <button type="button" className="secondary" disabled={page.patients.length < patientPageSize}
            onClick={() => void search(page.query, page.offset + patientPageSize)}>Next</button>
        </div>}
      </>}
    </section>
  );
}
