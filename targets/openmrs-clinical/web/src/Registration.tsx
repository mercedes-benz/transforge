// Implements registration.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { useState } from 'react';
import type { FormEvent } from 'react';
import { errorMessage } from './api';
import type { ClinicalApi, Patient, References } from './api';

type Props = {
  api: ClinicalApi;
  references: References;
  locked: boolean;
  setWriting: (writing: boolean) => void;
  onRegistered: (patient: Patient) => void;
  registered: boolean;
};

function today() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, '0')).join('-');
}

/** Returns registration. */
export function Registration({ api, references, locked, setWriting, onRegistered, registered }: Props) {
  const [identifierType, setIdentifierType] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const locationRequired = references.identifierTypes.find(type => type.uuid === identifierType)?.locationRequired;
  const canRegister = references.identifierTypes.length > 0 && (!locationRequired || references.locations.length > 0);

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || !canRegister) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const field = (name: string) => String(fields.get(name) ?? '').trim();
    const givenName = field('givenName');
    const familyName = field('familyName');
    const identifier = field('identifier');
    const location = field('location');
    setError('');
    if (!givenName || !familyName || !identifier) {
      setError('Enter a given name, family name, and patient identifier.');
      return;
    }
    setSaving(true);
    setWriting(true);
    try {
      const patient = await api.register({
        person: { gender: field('gender'), birthdate: field('birthdate'),
          names: [{ givenName, familyName, preferred: true }] },
        identifiers: [{ identifier, identifierType, location: location || undefined, preferred: true }],
      });
      form.reset();
      setIdentifierType('');
      onRegistered(patient);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
      setWriting(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="registration-heading">
      <h2 id="registration-heading">Register a patient</h2>
      <form onSubmit={register} autoComplete="off">
        <fieldset className="fields" disabled={locked}>
          <label>Given name<input data-testid="clinical-given-name" name="givenName" maxLength={100} required /></label>
          <label>Family name<input data-testid="clinical-family-name" name="familyName" maxLength={100} required /></label>
          <label>Gender
            <select name="gender" data-testid="clinical-gender" defaultValue="" required>
              <option value="" disabled>Select gender</option>
              <option value="F">Female</option><option value="M">Male</option>
              <option value="O">Other</option><option value="U">Unknown</option>
            </select>
          </label>
          <label>Birthdate<input data-testid="clinical-birthdate" name="birthdate" type="date" max={today()} required /></label>
          <label>Patient identifier<input data-testid="clinical-identifier" name="identifier" maxLength={100} required /></label>
          <label>Identifier type
            <select data-testid="clinical-identifier-type" required value={identifierType}
              onChange={event => setIdentifierType(event.target.value)}>
              <option value="" disabled>Select identifier type</option>
              {references.identifierTypes.map(type => <option key={type.uuid} value={type.uuid}>{type.display}</option>)}
            </select>
          </label>
          <label>Identifier location{locationRequired ? '' : ' (optional)'}
            <select data-testid="clinical-identifier-location" name="location" defaultValue="" required={locationRequired}>
              <option value="">{locationRequired ? 'Select location' : 'No location'}</option>
              {references.locations.map(location => <option key={location.uuid} value={location.uuid}>{location.display}</option>)}
            </select>
          </label>
        </fieldset>
        <button data-testid="clinical-register" disabled={locked || !canRegister}>{saving ? 'Registering…' : 'Register patient'}</button>
      </form>
      {!canRegister && <p role="status">Registration requires configured identifier types and any required locations.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {registered && !saving && !error && <p className="success" data-testid="clinical-registered" role="status">
        Patient registered and selected for vitals.
      </p>}
    </section>
  );
}
