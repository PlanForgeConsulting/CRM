/**
 * Spec tests for highly compensated employee classification in the advisor panel.
 *
 * They drive PlanForge_Advisor_Panel_V3_MASTER.html: the page opens on tax year
 * 2026, a census is pasted or imported, and maximize mode prices the plan from
 * the resulting groups. IRS Notice 2025-67 keeps the section 414(q)(1)(B)
 * threshold at $160,000. The statute counts an employee as highly compensated
 * only when compensation is in excess of that amount.
 *
 * These tests fail while the panel still uses $165,000 or treats compensation
 * equal to the threshold as highly compensated. They pass once both the pasted
 * census and the census builder use 160000 and a strict greater-than comparison,
 * and the on-screen result and illustration are priced from that split.
 *
 * Run:
 *   npm install --prefix test
 *   node --test test/hce-2026-threshold.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const PANEL = path.join(__dirname, '..', 'PlanForge_Advisor_Panel_V3_MASTER.html');
const HCE_2026 = 160000;

function census(rows) {
  return ['Name\tAge\tPay', ...rows].join('\n');
}

async function loadPanel() {
  let html = fs.readFileSync(PANEL, 'utf8');
  html = html.replace(
    /<script\s+src="https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/html2pdf\.js\/[^"]*"><\/script>/,
    ''
  );
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'http://localhost/PlanForge_Advisor_Panel_V3_MASTER.html',
    pretendToBeVisual: true,
  });
  const window = dom.window;
  window.alert = () => {};
  await new Promise((resolve, reject) => {
    const finish = () => resolve();
    if (window.document.readyState === 'complete') return finish();
    window.addEventListener('load', finish, { once: true });
    setTimeout(() => reject(new Error('advisor panel did not finish loading')), 10000);
  });
  return window;
}

function paste(window, text) {
  window.document.getElementById('censusPaste').value = text;
  window.parseCensusData(text);
}

function metric(window, labelPart) {
  const rows = [...window.document.querySelectorAll('#optResults .metric-row')];
  const row = rows.find((r) => r.querySelector('.label').textContent.includes(labelPart));
  assert.ok(row, `optimized results should include a row matching ${labelPart}`);
  return {
    label: row.querySelector('.label').textContent.replace(/\s+/g, ' ').trim(),
    value: row.querySelector('.value').textContent.replace(/\s+/g, ' ').trim(),
  };
}

function crossTestRow(window, name) {
  const rows = [...window.document.querySelectorAll('#xtDetailBody tr')];
  const row = rows.find((r) => (r.cells[0] ? r.cells[0].textContent.trim() === name : false));
  assert.ok(row, `cross-test table should list ${name}`);
  return [...row.cells].map((cell) => cell.textContent.replace(/\s+/g, ' ').trim());
}

function departureType(window, name) {
  const rows = [...window.document.querySelectorAll('#departureTableWrap tbody tr')];
  const row = rows.find((r) => r.textContent.includes(name));
  assert.ok(row, `departure table should list ${name}`);
  return row.querySelector('.emp-type-badge').textContent.trim();
}

test('opening the advisor panel selects 2026 and shows the $160,000 HCE threshold', async () => {
  const window = await loadPanel();
  const document = window.document;
  assert.equal(document.getElementById('taxYear').value, '2026');
  assert.equal(window.getLimits(2026).hceThreshold, HCE_2026);
  assert.equal(window.getLimits(2025).hceThreshold, HCE_2026);
  assert.equal(document.getElementById('limHCE').textContent, '$160,000');
  assert.equal(document.getElementById('yearDisplay').textContent, '2026');
});

test('a pasted 2026 census classifies pay above $160,000 as HCE and prices maximize mode from that split', async () => {
  const window = await loadPanel();
  paste(window, census([
    'Jordan Lee\t42\t$162,000',
    'Casey Ng\t36\t$48,000',
  ]));

  const document = window.document;
  const detected = document.getElementById('censusDetected').textContent.replace(/\s+/g, ' ');
  assert.match(detected, /1 NHCEs/);
  assert.match(detected, /1 HCEs/);
  assert.equal(document.getElementById('nhceCount').value, '1');
  assert.equal(document.getElementById('hceNonOwnerCount').value, '1');
  assert.equal(document.getElementById('hceAvgPay').value, '162000');
  assert.equal(document.getElementById('limHCE').textContent, '$160,000');
  assert.equal(document.getElementById('hcePayFloorNote').textContent, 'Min: $160,000');

  // Parser label and the census builder used by the cross-test must agree.
  assert.equal(departureType(window, 'Jordan Lee'), 'HCE');
  assert.equal(departureType(window, 'Casey Ng'), 'NHCE');
  const jordan = crossTestRow(window, 'Jordan Lee');
  assert.equal(jordan[1], 'HCE');
  assert.equal(jordan[3], '$162,000');
  assert.equal(jordan[4], '0.00%');
  assert.equal(jordan[5], '$0');
  const casey = crossTestRow(window, 'Casey Ng');
  assert.equal(casey[1], 'NHCE');
  assert.equal(casey[4], '5.00%');
  assert.equal(casey[5], '$2,400');

  const employees = metric(window, 'Employee PS Cost');
  assert.match(employees.label, /\+ 1 HCEs/);
  assert.equal(employees.value, '$2,400');
  assert.match(document.getElementById('xtStatus').textContent, /PASS/);
});

test('maximize mode at a younger owner changes the owner allocation and the illustration when the $162,000 employee is an HCE', async () => {
  const window = await loadPanel();
  const document = window.document;
  document.getElementById('bizName').value = 'Boundary Co';
  document.getElementById('firstName').value = 'Alex';
  document.getElementById('lastName').value = 'Owner';
  document.getElementById('ownerAge').value = '55';
  paste(window, census([
    'Jordan Lee\t42\t162000',
    'Casey Ng\t36\t48000',
  ]));

  const jordan = crossTestRow(window, 'Jordan Lee');
  assert.equal(jordan[1], 'HCE');
  assert.equal(jordan[4], '0.00%');
  assert.equal(jordan[5], '$0');
  assert.match(document.getElementById('xtDetailBody').textContent, /Ratio: 200\.0%/);

  const owner = metric(window, 'Owner Allocation');
  assert.equal(owner.value, '$64,360 (23.5%)');
  assert.match(owner.label, /Cross-Test Pass/);
  assert.equal(metric(window, 'Employee PS Cost').value, '$2,400');

  let illustration = '';
  window.html2pdf = () => ({
    set() { return this; },
    from(element) {
      illustration = element.textContent.replace(/\s+/g, ' ');
      return this;
    },
    save() { return Promise.resolve(); },
  });
  window.generateIllustrationPDF();
  assert.match(illustration, /Boundary Co/);
  assert.match(illustration, /2026 Plan Year/);
  assert.match(illustration, /\$64,360/);
  assert.match(illustration, /\$66,760/);
  assert.doesNotMatch(illustration, /\$39,199/);
  assert.doesNotMatch(illustration, /\$8,100/);
});

test('importing plan JSON with a census uses the same 2026 classification', async () => {
  const window = await loadPanel();
  const document = window.document;
  document.getElementById('importArea').value = JSON.stringify({
    bizName: 'Boundary Co',
    firstName: 'Alex',
    lastName: 'Owner',
    entityType: 'S-Corp',
    ownerAge: 55,
    ownerSalary: 274345,
    ownerK1: 0,
    taxRate: 0.3,
    mode: 'maximize',
    censusText: census([
      'Jordan Lee\t42\t$162,000',
      'Casey Ng\t36\t$48,000',
    ]),
  });
  window.doImport();

  assert.equal(document.getElementById('taxYear').value, '2026');
  assert.equal(document.getElementById('limHCE').textContent, '$160,000');
  assert.equal(crossTestRow(window, 'Jordan Lee')[1], 'HCE');
  assert.equal(crossTestRow(window, 'Jordan Lee')[4], '0.00%');
  assert.equal(metric(window, 'Owner Allocation').value, '$64,360 (23.5%)');
  assert.equal(metric(window, 'Employee PS Cost').value, '$2,400');

  // Questionnaire-shaped JSON reaches the panel through toAdvisorPanelJSON.
  document.getElementById('importArea').value = JSON.stringify({
    contact: { company: 'Pipeline Co', firstName: 'Alex', lastName: 'Owner' },
    business: { entityType: 'S-Corp' },
    owner: { age: 55, salary: 274345, k1: 0 },
    employees: { count: 2, avgSalary: 100000, avgAge: 40 },
    censusText: census(['Jordan Lee\t42\t164999', 'Casey Ng\t36\t48000']),
  });
  window.showImport();
  window.doImport();
  assert.equal(document.getElementById('taxYear').value, '2026');
  assert.equal(crossTestRow(window, 'Jordan Lee')[1], 'HCE');
  assert.equal(crossTestRow(window, 'Jordan Lee')[3], '$164,999');
  assert.equal(crossTestRow(window, 'Jordan Lee')[5], '$0');
  assert.equal(departureType(window, 'Jordan Lee'), 'HCE');
});

test('compensation equal to the threshold is NHCE, and one dollar more is HCE, in both plan years', async () => {
  const window = await loadPanel();
  const document = window.document;

  const expectClass = (pay, expected) => {
    paste(window, census([`Pat\t40\t${pay}`, 'Casey Ng\t36\t48000']));
    assert.equal(crossTestRow(window, 'Pat')[1], expected, `${document.getElementById('taxYear').value} pay ${pay}`);
    assert.equal(departureType(window, 'Pat'), expected);
    const detected = document.getElementById('censusDetected').textContent;
    if (expected === 'HCE') {
      assert.match(detected, /1 HCEs/);
      assert.equal(crossTestRow(window, 'Pat')[4], '0.00%');
    } else {
      assert.match(detected, /0 HCEs/);
      assert.equal(crossTestRow(window, 'Pat')[4], '5.00%');
    }
  };

  document.getElementById('taxYear').value = '2026';
  expectClass(159999, 'NHCE');
  expectClass(160000, 'NHCE');
  expectClass(160000.01, 'HCE');
  expectClass(164999, 'HCE');
  expectClass(165000, 'HCE');

  document.getElementById('taxYear').value = '2025';
  expectClass(159999, 'NHCE');
  expectClass(160000, 'NHCE');
  expectClass(160000.01, 'HCE');
  assert.equal(document.getElementById('limHCE').textContent, '$160,000');
});

test('the HCE pay floor uses the threshold the test actually applied', async () => {
  const window = await loadPanel();
  const document = window.document;
  paste(window, '');
  assert.equal(document.getElementById('taxYear').value, '2026');
  document.getElementById('hceNonOwnerCount').value = '1';

  document.getElementById('hceAvgPay').value = '162000';
  window.onHceAvgPayChange();
  assert.equal(document.getElementById('hceAvgPay').value, '162000');

  document.getElementById('hceAvgPay').value = '159000';
  window.onHceAvgPayChange();
  assert.equal(document.getElementById('hceAvgPay').value, '160000');
});

test('gateway and custom designs reclassify the pasted census with the same rule', async () => {
  const window = await loadPanel();
  paste(window, census([
    'Jordan Lee\t42\t$162,000',
    'Casey Ng\t36\t$48,000',
  ]));

  window.setPlanDesign('gateway');
  assert.equal(crossTestRow(window, 'Jordan Lee')[1], 'HCE');
  assert.equal(departureType(window, 'Jordan Lee'), 'HCE');
  assert.equal(departureType(window, 'Casey Ng'), 'NHCE');

  window.setPlanDesign('custom');
  assert.equal(crossTestRow(window, 'Jordan Lee')[1], 'HCE');
  assert.equal(crossTestRow(window, 'Casey Ng')[1], 'NHCE');

  window.setPlanDesign('maximize');
  assert.equal(crossTestRow(window, 'Jordan Lee')[4], '0.00%');
  assert.equal(crossTestRow(window, 'Jordan Lee')[5], '$0');
});
