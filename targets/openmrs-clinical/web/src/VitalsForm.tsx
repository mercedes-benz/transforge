// Renders the form for recording patient vitals.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { useState } from 'react';
import type { FormEvent } from 'react';
import { errorMessage, patientLabel } from './api';
import type { ClinicalApi, Patient, References } from './api';

type Props = {
  api: ClinicalApi;
  patient: Patient;
  references: References;
  locked: boolean;
  setWriting: (writing: boolean) => void;
};

/** Returns vitals Form. */
export function VitalsForm({ api, patient, references, locked, setWriting }: Props) {
  const weights = references.concepts.filter(concept => /^(?:body\s+)?weight(?:$|\s*\()/i.test(concept.name.trim()));
  const [conceptId, setConceptId] = useState(weights.length === 1 ? weights[0].uuid : '');
  const [weight, setWeight] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [count, setCount] = useState<number>();
  const concept = weights.find(option => option.uuid === conceptId);
  const canSave = Boolean(weights.length && references.locations.length && references.encounterTypes.length);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || !concept || !canSave) return;
    const fields = new FormData(event.currentTarget);
    const value = Number(weight);
    setError('');
    setCount(undefined);
    if (!/^\d{0,10}(?:\.\d{1,6})?$/.test(weight) || !Number.isFinite(value) || value <= 0) {
      setError('Enter a positive weight with up to 10 digits before and 6 digits after the decimal.');
      return;
    }
    setSaving(true);
    setWriting(true);
    try {
      const saved = await api.saveVitals({ patient: patient.uuid, encounterType: String(fields.get('encounterType')),
        location: String(fields.get('location')), obs: [{ concept: concept.uuid, value }] });
      setWeight('');
      setCount(saved.obs.length);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
      setWriting(false);
    }
  }

  return (<>
    <p className="selected"><strong>Selected patient:</strong> {patientLabel(patient)}</p>
    <form onSubmit={save} autoComplete="off">
      <fieldset className="fields" disabled={locked || !canSave}>
        <label>Encounter location
          <select data-testid="clinical-encounter-location" name="location" defaultValue="" required>
            <option value="" disabled>Select location</option>
            {references.locations.map(location => <option key={location.uuid} value={location.uuid}>{location.display}</option>)}
          </select>
        </label>
        <label>Encounter type
          <select data-testid="clinical-encounter-type" name="encounterType" defaultValue="" required>
            <option value="" disabled>Select encounter type</option>
            {references.encounterTypes.map(type => <option key={type.uuid} value={type.uuid}>{type.display}</option>)}
          </select>
        </label>
        {weights.length > 1 && <label>Weight concept
          <select required value={conceptId} onChange={event => { setConceptId(event.target.value); setWeight(''); }}>
            <option value="" disabled>Select weight concept</option>
            {weights.map(option => <option key={option.uuid} value={option.uuid}>{option.display} ({option.unit})</option>)}
          </select>
        </label>}
        <label>Weight{concept ? ` (${concept.unit})` : ''}
          <input data-testid="clinical-weight" type="number" inputMode="decimal" min="0.000001" step="0.000001"
            required value={weight} onChange={event => setWeight(event.target.value)} />
        </label>
      </fieldset>
      <button data-testid="clinical-save-vitals" disabled={locked || !canSave || !concept}>{saving ? 'Saving…' : 'Save vitals'}</button>
    </form>
    {!canSave && <p role="status">Vitals require a configured location, encounter type, and weight concept.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    {count !== undefined && <p className="success" data-testid="clinical-vitals-saved" role="status">
      {`Encounter saved with ${count} observations.`}
    </p>}
  </>);
}
