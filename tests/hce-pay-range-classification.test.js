'use strict';

/**
 * Spec: synthetic census rows are classified with the same pay rule as pasted
 * census rows (pay >= the panel's own HCE threshold => HCE, otherwise NHCE).
 * The cross-test, the owner-allocation search, questionnaire import, and the
 * illustration all use those groups.
 *
 * These tests fail while range-built rows keep the bucket they were generated
 * from. They pass once each generated employee is typed from pay before the
 * cross-test, including when the headcount arrives from the form or from
 * questionnaire JSON.
 */

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadAdvisorPanel } = require('./load-advisor-panel');

const api = loadAdvisorPanel();

function summaryInput(overrides = {}) {
  return {
    bizName: 'Range Test Co',
    firstName: 'Ada',
    lastName: 'Owner',
    entityType: 'S-Corp',
    ownerAge: 55,
    ownerSalary: 250000,
    ownerK1: 0,
    year: '2026',
    taxRate: 0.30,
    nhceCount: 8,
    nhceAvgPay: 100000,
    nhceAvgAge: 40,
    nhcePayLow: 40000,
    nhcePayHigh: 200000,
    hceNonOwnerCount: 0,
    hceAvgPay: 0,
    hceAvgAge: 45,
    hceAllocRate: null,
    nhceOver100k: 0,
    deferralEligMonths: 12,
    psEligMonths: 3,
    excludableNhces: 0,
    stdRate: 3,
    optNhceRate: 5,
    secureYear: 1,
    realForfeitures: 0,
    estimatedForfeitures: 0,
    turnoverPct: 0,
    planDesignMode: 'maximize',
    additionalOwners: [],
    ...overrides,
  };
}

function reset() {
  api.resetState();
  api.setMode('maximize');
  api.illustrationHtml = '';
  for (const el of Object.values(api.fields)) {
    el.value = '';
    el.textContent = '';
    el.checked = false;
    el._html = '';
  }
  api.field('taxYear').value = '2026';
}

function oracle(input) {
  const rows = api.generateSyntheticCensus(
    input.nhceCount || 0,
    input.nhceAvgPay || 0,
    input.nhceAvgAge || 38,
    input.nhcePayLow || 0,
    input.nhcePayHigh || 0,
    input.hceNonOwnerCount || 0,
    input.hceAvgPay || 0,
    input.hceAvgAge || 45
  );
  api.setParsed(rows.map((row) => ({ ...row })));
  try {
    return api.independentCompute(input);
  } finally {
    api.setParsed(null);
  }
}

function participantSig(result) {
  return result.crossTestResult.allParticipants
    .map((p) => JSON.stringify({
      owner: !!p.isOwner,
      pay: p.pay,
      age: p.age,
      type: p.type,
      allocRate: p.allocRate,
      allocation: p.allocation,
    }))
    .sort();
}

function assertClassifiedByPay(result) {
  const threshold = result.limits.hceThreshold;
  const nonOwners = result.census.employees.filter((e) => !e.isOwner);
  assert.ok(nonOwners.length > 0, 'expected generated employees');
  for (const employee of nonOwners) {
    const expectedType = employee.pay >= threshold ? 'HCE' : 'NHCE';
    assert.equal(
      employee.type,
      expectedType,
      `${employee.name} pay ${employee.pay} is ${expectedType} at threshold ${threshold}`
    );
  }
  for (const employee of result.census.eligibleNhces) {
    assert.ok(employee.pay < threshold, `${employee.name} pay ${employee.pay} stayed in the NHCE group`);
    assert.equal(employee.type, 'NHCE');
  }
  for (const employee of result.census.excludedNhces) {
    assert.ok(employee.pay < threshold, `${employee.name} pay ${employee.pay} was excluded as an NHCE`);
  }
  for (const employee of result.census.nonOwnerHces) {
    assert.ok(employee.pay >= threshold, `${employee.name} pay ${employee.pay} is in the HCE group`);
    assert.equal(employee.type, 'HCE');
  }
}

function assertMatchesReclassifiedCensus(actual, expected) {
  assert.equal(actual.limits.hceThreshold, expected.limits.hceThreshold);
  assertClassifiedByPay(actual);
  assert.equal(
    actual.census.employees.length,
    expected.census.employees.length,
    'generated headcount changed'
  );
  assert.deepEqual(participantSig(actual), participantSig(expected));
  assert.equal(actual.optOwnerAlloc, expected.optOwnerAlloc);
  assert.equal(actual.crossTestResult.allPass, true);
  assert.equal(
    actual.crossTestResult.rateGroupResults.length,
    expected.crossTestResult.rateGroupResults.length
  );
  assert.equal(
    actual.crossTestResult.rateGroupResults[0].rpTest.totalHCEs,
    expected.crossTestResult.rateGroupResults[0].rpTest.totalHCEs
  );
  assert.equal(
    actual.crossTestResult.rateGroupResults[0].rpTest.totalNHCEs,
    expected.crossTestResult.rateGroupResults[0].rpTest.totalNHCEs
  );
  const actualCheck = api.runComplianceChecks(actual, actual).find((c) => c.rule.includes('401(a)(4)'));
  const expectedCheck = api.runComplianceChecks(expected, expected).find((c) => c.rule.includes('401(a)(4)'));
  assert.equal(actualCheck.status, 'PASS');
  assert.equal(actualCheck.message, expectedCheck.message);
}

function fillForm(input) {
  const set = (id, value) => {
    api.field(id).value = value == null ? '' : String(value);
  };
  set('bizName', input.bizName);
  set('firstName', input.firstName);
  set('lastName', input.lastName);
  set('entityType', input.entityType);
  set('ownerAge', input.ownerAge);
  set('ownerSalary', input.ownerSalary);
  set('ownerK1', input.ownerK1 || 0);
  set('taxYear', input.year || '2026');
  set('taxRate', Math.round((input.taxRate || 0) * 100));
  set('nhceCount', input.nhceCount);
  set('nhceAvgPay', input.nhceAvgPay);
  set('nhceAvgAge', input.nhceAvgAge);
  set('nhcePayLow', input.nhcePayLow);
  set('nhcePayHigh', input.nhcePayHigh);
  set('hceNonOwnerCount', input.hceNonOwnerCount || 0);
  set('hceAvgPay', input.hceAvgPay || 0);
  set('hceAvgAge', input.hceAvgAge || 45);
  set('hceAllocRate', input.hceAllocRate == null ? '' : input.hceAllocRate);
  set('nhceOver100k', input.nhceOver100k || 0);
  set('deferralEligMonths', input.deferralEligMonths);
  set('psEligMonths', input.psEligMonths);
  set('excludableNhces', input.excludableNhces || 0);
  set('stdRate', input.stdRate || 3);
  set('secureYear', input.secureYear || 1);
  set('secureYear2', input.secureYear || 1);
  set('secureYear3', input.secureYear || 1);
  set('nhceFlatAmt', input.nhceFlatAmt || 1000);
  set('stdRate3', input.stdRate || 3);
  set('optNhceRate3', input.optNhceRate || 5);
  set('optOwnerAlloc3', input.optOwnerAlloc || '');
  set('nhceFlatAmt3', input.nhceFlatAmt || '');
  set('turnoverManual', input.turnoverPct || 0);
  set('realForfeituresValue', input.realForfeitures || 0);
  set('estimatedForfeituresValue', input.estimatedForfeitures || 0);
  api.setMode(input.planDesignMode || 'maximize');
}

function runSummary(input) {
  api.resetState();
  api.setMode(input.planDesignMode || 'maximize');
  const expected = oracle(input);
  api.setMode(input.planDesignMode || 'maximize');
  const actual = api.independentCompute(input);
  return { actual, expected };
}

test.beforeEach(() => {
  reset();
});

test('pasted census rows at the threshold are the classification rule', () => {
  const input = summaryInput({ nhceCount: 2, nhceAvgPay: 100000, nhcePayLow: 40000, nhcePayHigh: 50000 });
  const probe = api.independentCompute(input);
  const threshold = probe.limits.hceThreshold;
  api.setParsed([
    { name: 'At Threshold', age: 40, pay: threshold, type: 'NHCE' },
    { name: 'Below Threshold', age: 41, pay: threshold - 1, type: 'HCE' },
  ]);
  try {
    const result = api.independentCompute(input);
    const at = result.census.employees.find((e) => e.name === 'At Threshold');
    const below = result.census.employees.find((e) => e.name === 'Below Threshold');
    assert.equal(at.type, 'HCE');
    assert.equal(below.type, 'NHCE');
    assert.ok(result.census.nonOwnerHces.some((e) => e.name === 'At Threshold'));
    assert.ok(result.census.eligibleNhces.some((e) => e.name === 'Below Threshold'));
    const atRow = result.crossTestResult.allParticipants.find((p) => p.name === 'At Threshold');
    const belowRow = result.crossTestResult.allParticipants.find((p) => p.name === 'Below Threshold');
    assert.equal(atRow.type, 'HCE');
    assert.equal(atRow.allocRate, 0);
    assert.equal(belowRow.type, 'NHCE');
    assert.equal(belowRow.allocRate, 5);
  } finally {
    api.setParsed(null);
  }
});

test('summary census classifies generated pay above the panel threshold as HCE', () => {
  const input = summaryInput();
  const { actual, expected } = runSummary(input);
  const threshold = actual.limits.hceThreshold;
  assert.ok(
    actual.census.employees.some((e) => e.pay >= threshold),
    'top of the entered pay range must still be generated above the threshold'
  );
  assert.ok(input.nhcePayHigh > threshold);
  assertMatchesReclassifiedCensus(actual, expected);
});

test('omitted pay high still classifies the default top quartile from average pay', () => {
  const input = summaryInput({ nhcePayLow: 0, nhcePayHigh: 0, nhceAvgPay: 100000 });
  const { actual, expected } = runSummary(input);
  assert.ok(actual.census.employees.some((e) => e.pay >= actual.limits.hceThreshold));
  assertMatchesReclassifiedCensus(actual, expected);
});

test('2025 summary census uses that year threshold', () => {
  const input = summaryInput({ year: '2025', nhcePayHigh: 200000, nhcePayLow: 40000, nhceAvgPay: 100000 });
  const { actual, expected } = runSummary(input);
  assert.equal(actual.limits.hceThreshold, api.getLimits(2025).hceThreshold);
  assert.ok(actual.census.employees.some((e) => e.pay >= actual.limits.hceThreshold));
  assertMatchesReclassifiedCensus(actual, expected);
});

test('gateway cross-test splits a pay range that crosses the threshold', () => {
  const input = summaryInput({ planDesignMode: 'gateway', nhceFlatAmt: 1000 });
  const { actual, expected } = runSummary(input);
  assert.equal(actual.planMode, 'gateway');
  assert.ok(actual.census.employees.some((e) => e.pay >= actual.limits.hceThreshold));
  assertMatchesReclassifiedCensus(actual, expected);
});

test('custom cross-test splits a pay range that crosses the threshold', () => {
  const input = summaryInput({
    planDesignMode: 'custom',
    optNhceRate: 5,
    hceAllocRate: 0,
  });
  const { actual, expected } = runSummary(input);
  assert.equal(actual.planMode, 'custom');
  assertMatchesReclassifiedCensus(actual, expected);
});

test('custom mode with no separate HCE rate still types rows from pay', () => {
  const input = summaryInput({
    planDesignMode: 'custom',
    optNhceRate: 5,
    hceAllocRate: null,
  });
  const { actual, expected } = runSummary(input);
  assertMatchesReclassifiedCensus(actual, expected);
});

test('non-owner HCE pay entered below the threshold is typed NHCE', () => {
  const input = summaryInput({
    nhcePayLow: 30000,
    nhcePayHigh: 70000,
    nhceAvgPay: 45000,
    hceNonOwnerCount: 3,
    hceAvgPay: 90000,
    hceAllocRate: 0,
  });
  const { actual, expected } = runSummary(input);
  assert.ok(actual.census.employees.some((e) => e.pay < actual.limits.hceThreshold));
  assert.equal(actual.census.employees.length, input.nhceCount + input.hceNonOwnerCount);
  assertMatchesReclassifiedCensus(actual, expected);
});

test('excludable NHCE count does not keep over-threshold pay in the NHCE group', () => {
  const input = summaryInput({ excludableNhces: 2 });
  const { actual, expected } = runSummary(input);
  assert.ok(actual.census.excludedNhces.length > 0 || actual.census.eligibleNhces.length > 0);
  assertMatchesReclassifiedCensus(actual, expected);
});

test('maximize search with declared HCEs uses the reclassified range', () => {
  const input = summaryInput({
    hceNonOwnerCount: 1,
    hceAvgPay: 180000,
    hceAllocRate: 0,
  });
  const { actual, expected } = runSummary(input);
  assert.ok(actual.hceRateInfo);
  assert.equal(actual.hceRateInfo.maxHceRate, expected.hceRateInfo.maxHceRate);
  assert.equal(actual.hceRateInfo.baselineOwnerAlloc, expected.hceRateInfo.baselineOwnerAlloc);
  assertMatchesReclassifiedCensus(actual, expected);
});

test('what-if owner allocations use the reclassified census', () => {
  const input = summaryInput();
  api.resetState();
  const actualScenarios = api.computeWhatIfScenarios(input);
  const expectedRows = api.generateSyntheticCensus(
    input.nhceCount, input.nhceAvgPay, input.nhceAvgAge,
    input.nhcePayLow, input.nhcePayHigh,
    input.hceNonOwnerCount, input.hceAvgPay, input.hceAvgAge
  );
  api.setParsed(expectedRows.map((row) => ({ ...row })));
  let expectedScenarios;
  try {
    expectedScenarios = api.computeWhatIfScenarios(input);
  } finally {
    api.setParsed(null);
  }
  assert.deepEqual(
    actualScenarios.map((s) => [s.nhceRate, s.ownerAlloc]),
    expectedScenarios.map((s) => [s.nhceRate, s.ownerAlloc])
  );
});

test('form summary mode leaves the high pay entered and classifies by pay', () => {
  const input = summaryInput({
    hceNonOwnerCount: 1,
    hceAvgPay: 100000,
  });
  fillForm(input);
  api.setMode('maximize');
  const highBefore = api.field('nhcePayHigh').value;
  api.onHceAvgPayChange();
  const threshold = api.getLimits(2026).hceThreshold;
  assert.equal(Number(api.field('hceAvgPay').value), threshold);
  assert.equal(api.field('nhcePayHigh').value, highBefore);
  assert.equal(Number(highBefore), 200000);
  const formInput = api.getInputFromForm();
  assert.equal(formInput.nhcePayHigh, 200000);
  assert.equal(api.getParsed(), null);
  const actual = api.getComputed();
  const expected = oracle(formInput);
  assert.ok(actual.census.employees.some((e) => e.pay >= actual.limits.hceThreshold));
  assertMatchesReclassifiedCensus(actual, expected);
});

test('questionnaire JSON import classifies a pay range that crosses the threshold', () => {
  const pipeline = {
    contact: { company: 'Range Test Co', firstName: 'Ada', lastName: 'Owner' },
    business: { entityType: 'S-Corp' },
    owner: { age: 55, salary: 250000, k1: 0 },
    employees: { count: 8, avgSalary: 100000, avgAge: 40, payLow: 40000, payHigh: 200000, turnoverPct: 0 },
    derived: { secureYear: 1, forfeitures: 0 },
    planDesign: { mode: 'maximize' },
  };
  const mapped = api.toAdvisorPanelJSON(pipeline);
  assert.equal(mapped.nhcePayHigh, 200000);
  assert.equal(mapped.nhceCount, 8);
  const input = summaryInput({
    bizName: mapped.bizName,
    firstName: mapped.firstName,
    lastName: mapped.lastName,
    entityType: mapped.entityType,
    ownerAge: mapped.ownerAge,
    ownerSalary: mapped.ownerSalary,
    ownerK1: mapped.ownerK1,
    nhceCount: mapped.nhceCount,
    nhceAvgPay: mapped.nhceAvgPay,
    nhceAvgAge: mapped.nhceAvgAge,
    nhcePayLow: mapped.nhcePayLow,
    nhcePayHigh: mapped.nhcePayHigh,
    secureYear: mapped.secureYear,
    planDesignMode: 'maximize',
  });
  const { actual, expected } = runSummary(input);
  assert.ok(actual.census.employees.some((e) => e.pay >= actual.limits.hceThreshold));
  assertMatchesReclassifiedCensus(actual, expected);

  reset();
  api.field('taxYear').value = '2026';
  api.field('taxRate').value = '30';
  api.field('importArea').value = JSON.stringify(pipeline);
  api.field('importCensusArea').value = '';
  api.setMode('maximize');
  api.doImport();
  assert.equal(api.getParsed(), null);
  assert.equal(Number(api.field('nhcePayHigh').value), 200000);
  const imported = api.getComputed();
  const importedInput = api.getInputFromForm();
  const importedExpected = oracle(importedInput);
  assert.equal(importedInput.nhcePayHigh, 200000);
  assert.ok(imported.census.employees.some((e) => e.pay >= imported.limits.hceThreshold));
  assertMatchesReclassifiedCensus(imported, importedExpected);
});

test('advisor JSON import below the HCE floor is reclassified before the cross-test', () => {
  const raw = summaryInput({
    nhcePayLow: 30000,
    nhcePayHigh: 70000,
    nhceAvgPay: 45000,
    hceNonOwnerCount: 3,
    hceAvgPay: 90000,
    hceAllocRate: 0,
    taxYear: '2026',
  });
  reset();
  api.field('importArea').value = JSON.stringify(raw);
  api.field('importCensusArea').value = '';
  api.setMode('maximize');
  api.doImport();
  assert.equal(api.getParsed(), null);
  assert.equal(Number(api.field('hceAvgPay').value), 90000);
  assert.ok(Number(api.field('hceAvgPay').value) < api.getLimits(2026).hceThreshold);
  const imported = api.getComputed();
  const importedExpected = oracle(api.getInputFromForm());
  assert.equal(imported.census.employees.length, raw.nhceCount + raw.hceNonOwnerCount);
  assertMatchesReclassifiedCensus(imported, importedExpected);
});

test('illustration owner allocation is the search against the reclassified census', () => {
  const input = summaryInput();
  fillForm(input);
  api.setMode('maximize');
  const formInput = api.getInputFromForm();
  const expected = oracle(formInput);
  api.recalc();
  const shown = api.getComputed();
  api.generateIllustrationPDF();
  const html = api.illustrationHtml;
  assert.ok(html.includes('id="pf-illus"'), 'illustration was not built from the computed result');
  const ownerShare = `+ $${Math.round(expected.optOwnersRetained).toLocaleString('en-US')} to Owner's retirement`;
  assert.ok(
    html.includes(ownerShare),
    `illustration owner retirement share was not ${ownerShare}`
  );
  assert.equal(shown.optOwnerAlloc, expected.optOwnerAlloc);
  assert.equal(shown.optOwnersRetained, expected.optOwnersRetained);
  assertClassifiedByPay(shown);
});
