// Implements workspace.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { useEffect, useState } from 'react';
import { errorMessage } from './api';
import type { ClinicalApi, Patient, References } from './api';
import { PatientSearch } from './PatientSearch';
import { Registration } from './Registration';
import { VitalsForm } from './VitalsForm';

/** Returns workspace. */
export function Workspace({ api, canWrite }: { api: ClinicalApi; canWrite: boolean }) {
  const [selected, setSelected] = useState<Patient>();
  const [registeredId, setRegisteredId] = useState<string>();
  const [references, setReferences] = useState<References>();
  const [referenceError, setReferenceError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [writing, setWriting] = useState(false);

  useEffect(() => {
    if (!canWrite) return;
    const controller = new AbortController();
    void api.references(controller.signal).then(result => {
      if (!controller.signal.aborted) setReferences(result);
    }).catch(failure => {
      if (!controller.signal.aborted) setReferenceError(errorMessage(failure));
      controller.abort();
    });
    return () => controller.abort();
  }, [api, attempt, canWrite]);

  function selectPatient(patient: Patient) {
    if (writing) return;
    if (patient.uuid !== registeredId) setRegisteredId(undefined);
    setSelected(patient);
  }

  return (
    <div className="workspace">
      <div className="stack">
        <PatientSearch api={api} selectedId={selected?.uuid} selectionLocked={writing} selectPatient={selectPatient} />
        {canWrite && !references && <section className="panel" aria-label="Clinical reference data">
          {referenceError ? <>
            <p role="alert" className="error">Could not load clinical reference data. {referenceError}</p>
            <button type="button" onClick={() => { setReferenceError(''); setAttempt(value => value + 1); }}>Retry</button>
          </> : <p role="status">Loading clinical reference data…</p>}
        </section>}
        {canWrite && references && <Registration api={api} references={references} locked={writing}
          setWriting={setWriting} registered={Boolean(registeredId && selected?.uuid === registeredId)}
          onRegistered={patient => { setSelected(patient); setRegisteredId(patient.uuid); }} />}
      </div>
      {canWrite && <section className="panel" aria-labelledby="vitals-heading">
        <h2 id="vitals-heading">Record vitals</h2>
        {selected && references ? <VitalsForm key={selected.uuid} api={api} patient={selected}
          references={references} locked={writing} setWriting={setWriting} /> :
          <p>{selected ? 'Vitals are unavailable until reference data loads.' : 'Select a search result or register a patient to record vitals.'}</p>}
      </section>}
    </div>
  );
}
