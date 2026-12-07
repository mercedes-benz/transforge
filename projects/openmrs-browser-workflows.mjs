// Implements openmrs browser workflows.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const legacy = "http://127.0.0.1:18300";
const issuer = "http://127.0.0.1:18301";
const target = "http://127.0.0.1:18302";
const phase = (id, ...steps) => ({ id, steps });
const open = url => ({ open: url });
const click = selector => ({ selector });
const fill = (selector, value) => ({ selector, fill: value });
const select = (selector, label) => ({ selector, select: label });
const visible = selector => ({ selector, visible: true });
const capture = id => ({ capture: id });
const result = (selector, text, clickResult = false) => ({ selector, text, visible: !clickResult });
const credentials = credentialOrigin => ["USERNAME", "PASSWORD"].map(name => ({
  selector: `#${name.toLowerCase()}`, fromSecret: `TF4_WORKFLOW_${name}`, credentialOrigin,
}));

/** Returns clinician Workflow. */
export function clinicianWorkflow(side, family, identifier, testIds) {
  const common = { origins: [legacy, issuer, target], screenshot: true, inspectFailure: true };
  if (side === "legacy") {
    const nav = `${legacy}/openmrs/coreapps/findpatient/findPatient.page`;
    return { ...common, phases: [
      phase("login", open(`${legacy}/openmrs/referenceapplication/login.page`), ...credentials(legacy),
        click("#sessionLocation li[value='7']"), click("#loginButton"), { at: "/openmrs/referenceapplication/home.page" }, capture("home")),
      phase("registration", open(`${legacy}/openmrs/registrationapp/registerPatient.page?appId=referenceapplication.registrationapp.registerPatient`),
        visible("[name='givenName']"), capture("registration"),
        fill("[name='givenName']", "Synthetic"), fill("[name='familyName']", family),
        click("#genderLabel"), select("[name='gender']", "Female"), click("#birthdateLabel"),
        fill("#birthdateDay-field", "12"), select("#birthdateMonth-field", "April"), fill("#birthdateYear-field", "1985"),
        click("#next-button"), fill("#address1", "1 Synthetic Way"), click("#next-button"), fill("[name='phoneNumber']", "2025550100"),
        click("#next-button"), click("#next-button"),
        click("input[value='Confirm']"), visible(".patient-header")),
      phase("search", open(`${nav}?app=coreapps.findPatient`), fill("#patient-search", family),
        result("#patient-search-results-table tbody tr", family), capture("search"),
        result("#patient-search-results-table tbody tr", family, true),
        { at: "/openmrs/coreapps/clinicianfacing/patient.page" }, visible(".patient-header")),
      phase("start-visit", click("[id='org.openmrs.module.coreapps.createVisit']"),
        result("#quick-visit-creation-dialog button.confirm", "Confirm", true), visible(".patient-header")),
      phase("vitals", open(`${nav}?app=referenceapplication.vitals`), fill("#patient-search", family),
        result("#patient-search-results-table tbody tr", family, true), click("#coreapps-vitals-confirm"),
        visible("#htmlform #next-button"), capture("vitals"),
        click("#htmlform #next-button"), fill("#weight input", "70.5"),
        click("#save-form"), click("#confirmation button.confirm"),
        { at: "/openmrs/coreapps/findpatient/findPatient.page" }),
    ] };
  }
  const control = (id, fallback) => {
    if (!testIds) return fallback;
    const value = testIds[id];
    if (typeof value !== "string" || !/^[a-z][a-z0-9-]{0,79}$/.test(value))
      throw new Error(`Invalid browser contract key: ${id}.`);
    return `[data-testid="${value}"]`;
  };
  const signIn = control("signIn", "section button:not([disabled])");
  const givenName = control("givenName", "input[name='givenName']");
  return { ...common, phases: [
    phase("login", open(target), visible(signIn), click(signIn), ...credentials(issuer),
      click("#kc-login"), visible(givenName), capture("home")),
    phase("registration", capture("registration"), fill(givenName, "Synthetic"), fill(control("familyName", "input[name='familyName']"), family),
      select(control("gender", "select[name='gender']"), "Female"), fill(control("birthdate", "input[name='birthdate']"), "1985-04-12"),
      fill(control("identifier", "input[name='identifier']"), identifier), select(control("identifierType", "select[name='identifierType']"), "OpenMRS ID"),
      select(control("identifierLocation", "select[name='identifierLocation']"), "Unknown Location"),
      click(control("register", "#registration-title + form button[type='submit']")),
      result(control("registered", "[role='status']"), "Patient registered and selected for vitals.")),
    phase("search", fill(control("search", "form.inline input"), identifier), click(control("searchSubmit", "form.inline button[type='submit']")),
      result(control("searchResult", "section[aria-labelledby='search-title'] li button"), family), capture("search")),
    phase("vitals", visible(control("weight", "#vitals-title ~ form input[type='number']")), capture("vitals"),
      select(control("encounterLocation", "select[name='location']"), "Unknown Location"),
      select(control("encounterType", "select[name='encounterType']"), "Vitals"), fill(control("weight", "#vitals-title ~ form input[type='number']"), "70.5"),
      click(control("saveVitals", "#vitals-title ~ form button[type='submit']")),
      result(control("vitalsSaved", "[role='status']"), "Encounter saved with 1 observations.")),
  ] };
}
