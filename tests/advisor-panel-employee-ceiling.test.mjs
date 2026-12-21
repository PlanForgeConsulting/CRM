/**
 * Security tests for the advisor panel employee ceiling.
 *
 * The panel's own count fields publish a maximum. Import JSON (raw and
 * questionnaire-shaped) and census paste must not build an employee record,
 * a cross-test participant, or a departure-table row for every person once
 * the supplied count is above that maximum. Allocation that happens and is
 * then discarded still fails: the tests watch the largest employee list
 * created while the panel handles the input.
 *
 * These tests fail until that ceiling is enforced. A plan whose count is
 * exactly the published maximum must still calculate.
 */
import assert from 'node:assert/strict';
import { test, before, after, beforeEach } from 'node:test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const htmlPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../PlanForge_Advisor_Panel_V3_MASTER.html',
);

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/local/bin/google-chrome',
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error('Chrome not found. Set CHROME_PATH to a Chrome or Chromium binary.');
  }
  return found;
}

let browser;
let page;

before(async () => {
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  page = await browser.newPage();
  page.on('dialog', (dialog) => dialog.accept());
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith('file:')) return request.continue();
    if (url.includes('html2pdf')) {
      return request.respond({
        status: 200,
        contentType: 'application/javascript',
        body: '/* local stub so the panel script is not blocked on a CDN */',
      });
    }
    return request.abort();
  });
  await page.goto('file://' + htmlPath, { waitUntil: 'domcontentloaded' });
});

after(async () => {
  if (browser) await browser.close();
});

beforeEach(async () => {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => typeof doImport === 'function'
      && typeof parseCensusData === 'function'
      && currentComputed != null,
  );
  await page.evaluate(() => {
    window.__employeeListHighWater = 0;
    function isEmployeeRecord(item) {
      return !!item && typeof item === 'object' && !Array.isArray(item)
        && typeof item.pay === 'number'
        && (item.type === 'NHCE' || item.type === 'HCE' || item.isOwner === true
          || Object.prototype.hasOwnProperty.call(item, 'psAlloc'));
    }
    function note(list) {
      if (!list || list.length <= window.__employeeListHighWater || list.length === 0) return;
      if (isEmployeeRecord(list[0]) || isEmployeeRecord(list[list.length - 1])) {
        window.__employeeListHighWater = list.length;
      }
    }
    const originalPush = Array.prototype.push;
    Array.prototype.push = function employeeCeilingPush(...items) {
      const result = originalPush.apply(this, items);
      if (items.some(isEmployeeRecord)) note(this);
      return result;
    };
    const originalMap = Array.prototype.map;
    Array.prototype.map = function employeeCeilingMap(callback, thisArg) {
      const mapped = originalMap.call(this, callback, thisArg);
      note(mapped);
      return mapped;
    };
  });
});

function planJson(overrides) {
  return {
    bizName: 'Oversized Census Co',
    firstName: 'Ada',
    lastName: 'Advisor',
    entityType: 'S-Corp',
    ownerAge: 52,
    ownerSalary: 200000,
    ownerK1: 0,
    year: '2026',
    taxRate: 0.3,
    nhceCount: 10,
    nhceAvgPay: 45000,
    nhceAvgAge: 40,
    nhcePayLow: 30000,
    nhcePayHigh: 80000,
    hceNonOwnerCount: 0,
    hceAvgPay: 0,
    hceAvgAge: 45,
    secureYear: 1,
    stdRate: 3,
    ...overrides,
  };
}

async function importRaw(payload, censusText) {
  await page.evaluate((json, census) => {
    document.getElementById('importArea').value = JSON.stringify(json);
    document.getElementById('importCensusArea').value = census || '';
    doImport();
  }, payload, censusText || '');
}

async function importQuestionnaire(employeeCount, extra) {
  await page.evaluate((count, more) => {
    const payload = {
      contact: { company: 'Questionnaire Co', firstName: 'Ada', lastName: 'Advisor' },
      business: { entityType: 'S-Corp' },
      owner: { age: 52, salary: 200000, k1: 0 },
      employees: {
        count,
        avgSalary: 45000,
        avgAge: 40,
        payLow: 30000,
        payHigh: 80000,
      },
      derived: { secureYear: 1 },
      ...more,
    };
    document.getElementById('importArea').value = JSON.stringify(payload);
    document.getElementById('importCensusArea').value = '';
    doImport();
  }, employeeCount, extra || {});
}

async function pasteCensus(rowCount) {
  await page.evaluate((rows) => {
    const lines = new Array(rows);
    for (let i = 0; i < rows; i++) lines[i] = `Worker ${i},40,45000`;
    const box = document.getElementById('censusPaste');
    box.value = lines.join('\n');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }, rowCount);
}

async function snapshot() {
  return page.evaluate(() => ({
    ceiling: Math.max(
      Number(document.getElementById('nhceCount').max) || 0,
      Number(document.getElementById('hceNonOwnerCount').max) || 0,
      Number(document.getElementById('nhceOver100k').max) || 0,
    ),
    nhceField: document.getElementById('nhceCount').value,
    hceField: document.getElementById('hceNonOwnerCount').value,
    departureRows: document.querySelectorAll('#departureTableWrap tbody tr').length,
    renderedCensus: lastRenderedCensus ? lastRenderedCensus.length : 0,
    censusEmployees: currentComputed?.census?.employees?.length || 0,
    censusParticipants: currentComputed?.census?.allParticipants?.length || 0,
    crossTestParticipants: currentComputed?.crossTestResult?.allParticipants?.length || 0,
    parsedCensus: parsedCensusEmployees ? parsedCensusEmployees.length : 0,
    censusOwners: currentComputed?.census?.owners?.length || 0,
    additionalOwnerRows: document.querySelectorAll('#additionalOwners .ao-row').length,
    highWater: window.__employeeListHighWater || 0,
  }));
}

function assertBounded(label, snap, supplied) {
  const employeeLimit = snap.ceiling;
  const withPrimaryOwner = snap.ceiling + 1;
  const details = `${label}: supplied ${supplied}, ceiling ${snap.ceiling}, `
    + `departureRows ${snap.departureRows}, renderedCensus ${snap.renderedCensus}, `
    + `censusEmployees ${snap.censusEmployees}, participants ${snap.censusParticipants}, `
    + `crossTest ${snap.crossTestParticipants}, parsedCensus ${snap.parsedCensus}, `
    + `owners ${snap.censusOwners}, ownerRows ${snap.additionalOwnerRows}, `
    + `highWater ${snap.highWater}, nhceField ${snap.nhceField}, hceField ${snap.hceField}`;
  assert.ok(employeeLimit > 0, `panel published no employee ceiling (${details})`);
  for (const [name, value] of [
    ['departureRows', snap.departureRows],
    ['renderedCensus', snap.renderedCensus],
    ['censusEmployees', snap.censusEmployees],
    ['parsedCensus', snap.parsedCensus],
    ['additionalOwnerRows', snap.additionalOwnerRows],
  ]) {
    assert.ok(value <= employeeLimit, `${name} exceeds the panel ceiling. ${details}`);
  }
  for (const [name, value] of [
    ['censusParticipants', snap.censusParticipants],
    ['crossTestParticipants', snap.crossTestParticipants],
    ['censusOwners', snap.censusOwners],
    ['highWater', snap.highWater],
  ]) {
    assert.ok(value <= withPrimaryOwner, `${name} exceeds the panel ceiling. ${details}`);
  }
}

test('importing a questionnaire whose NHCE count exceeds the panel ceiling does not allocate those employees', async () => {
  const ceiling = await page.$eval('#nhceCount', (el) => Number(el.max));
  const supplied = ceiling * 4;
  await importQuestionnaire(supplied);
  assertBounded('questionnaire import', await snapshot(), supplied);
});

test('importing plan JSON whose NHCE count exceeds the panel ceiling does not allocate those employees', async () => {
  const ceiling = await page.$eval('#nhceCount', (el) => Number(el.max));
  const supplied = ceiling * 4;
  await importRaw(planJson({ nhceCount: supplied, nhceAvgPay: 45000 }));
  assertBounded('raw plan import', await snapshot(), supplied);
});

test('importing plan JSON with an oversized pasted census does not allocate those employees', async () => {
  const ceiling = await page.$eval('#nhceCount', (el) => Number(el.max));
  const supplied = ceiling * 4;
  const lines = new Array(supplied);
  for (let i = 0; i < supplied; i++) lines[i] = `Worker ${i},40,45000`;
  await importRaw(planJson({ nhceCount: 10, nhceAvgPay: 45000 }), lines.join('\n'));
  assertBounded('import census box', await snapshot(), supplied);
});

test('importing plan JSON with an oversized embedded census does not allocate those employees', async () => {
  const ceiling = await page.$eval('#nhceCount', (el) => Number(el.max));
  const supplied = ceiling * 4;
  const lines = new Array(supplied);
  for (let i = 0; i < supplied; i++) lines[i] = `Worker ${i}\t40\t45000`;
  await importRaw(planJson({ nhceCount: 10, nhceAvgPay: 45000, censusText: lines.join('\n') }));
  assertBounded('embedded censusText', await snapshot(), supplied);
});

test('pasting a census larger than the panel ceiling does not allocate those employees', async () => {
  const ceiling = await page.$eval('#nhceCount', (el) => Number(el.max));
  const supplied = ceiling * 4;
  await pasteCensus(supplied);
  assertBounded('census paste', await snapshot(), supplied);
});

test('importing more non-owner HCEs than the panel ceiling does not allocate those employees', async () => {
  const ceiling = await page.$eval('#nhceCount', (el) => Number(el.max));
  const supplied = ceiling * 4;
  await importRaw(planJson({
    nhceCount: 0,
    nhceAvgPay: 0,
    hceNonOwnerCount: supplied,
    hceAvgPay: 200000,
  }));
  assertBounded('non-owner HCE import', await snapshot(), supplied);
});

test('importing more additional owners than the panel ceiling does not allocate those owners', async () => {
  const ceiling = await page.$eval('#nhceCount', (el) => Number(el.max));
  const supplied = ceiling * 4;
  const additionalOwners = new Array(supplied);
  for (let i = 0; i < supplied; i++) {
    additionalOwners[i] = { name: `Owner ${i}`, age: 45, salary: 150000, k1: 0 };
  }
  await importRaw(planJson({
    nhceCount: 0,
    nhceAvgPay: 0,
    additionalOwners,
  }));
  assertBounded('additional owners import', await snapshot(), supplied);
});

test('a plan at the published NHCE maximum still calculates', async () => {
  const ceiling = await page.$eval('#nhceCount', (el) => Number(el.max));
  await importRaw(planJson({ nhceCount: ceiling, nhceAvgPay: 45000 }));
  const snap = await snapshot();
  assertBounded('maximum legal plan', snap, ceiling);
  assert.ok(
    snap.departureRows === ceiling && snap.censusEmployees === ceiling,
    `a plan at the published maximum must still build that census, got departureRows ${snap.departureRows}, censusEmployees ${snap.censusEmployees}`,
  );
  assert.ok(snap.crossTestParticipants > ceiling, 'cross-test did not include the census plus the owner');
});

test('a pasted census within the ceiling still loads', async () => {
  await pasteCensus(4);
  const snap = await snapshot();
  assertBounded('small census', snap, 4);
  assert.equal(snap.parsedCensus, 4);
  assert.equal(snap.departureRows, 4);
});
