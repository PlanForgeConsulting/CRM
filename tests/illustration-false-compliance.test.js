/**
 * Spec for the illustration compliance claim.
 *
 * The advisor panel runs a cross-test and can show "Cross-Test Fail" on the
 * optimized card. Generate Illustration must not tell the plan sponsor that
 * both plans pass every IRS nondiscrimination test unless that same on-screen
 * result exists and every rate group passed.
 *
 * When the on-screen result failed, the client illustration must either:
 *   - not be emitted at all (no html2pdf save, no #pf-illus, and for the V8
 *     builder, no output file), or
 *   - omit the pass sentence and the check mark, say the cross-test failed,
 *     and name every failing rate group.
 *
 * A second call to runCrossTest during generation is not the result the
 * advisor is printing. These tests flip that later call to "pass" while the
 * allocation already on screen still fails. The illustration has to follow
 * the result that was already on screen.
 *
 * Run:
 *   npm install --no-save jsdom@25.0.1 pdfkit@0.15.2 pdf-parse@1.1.1
 *   node --test tests/illustration-false-compliance.test.js
 *
 * build_illustration_v8.js loads Lato from /usr/share/fonts/truetype/lato/.
 * Those eight files must exist or the V8 cases cannot render a PDF.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const pdfParse = require('pdf-parse');
const { generate } = require('../build_illustration_v8.js');

const PANEL = path.join(__dirname, '..', 'PlanForge_Advisor_Panel_V3_MASTER.html');
const LATO_DIR = '/usr/share/fonts/truetype/lato';
const LATO_FILES = [
  'Lato-Regular.ttf',
  'Lato-Bold.ttf',
  'Lato-Light.ttf',
  'Lato-Medium.ttf',
  'Lato-Semibold.ttf',
  'Lato-Black.ttf',
  'Lato-Heavy.ttf',
  'Lato-Italic.ttf',
];

const PASS_SENTENCE = 'Both plans pass all IRS nondiscrimination requirements';
const PASS_EXPLAINER = 'passing every nondiscrimination test';

function loadPanel() {
  const html = fs.readFileSync(PANEL, 'utf8').replace(
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js"></script>',
    `<script>
      window.__pdfCalls = [];
      window.html2pdf = function () {
        const rec = { saved: false, html: '', text: '' };
        const api = {
          set() { return api; },
          from(el) {
            rec.html = el ? el.innerHTML : '';
            rec.text = el ? el.textContent : '';
            return api;
          },
          save() {
            rec.saved = true;
            window.__pdfCalls.push(rec);
            return Promise.resolve();
          },
        };
        return api;
      };
    </script>`
  );
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', () => {});
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    url: 'http://localhost/PlanForge_Advisor_Panel_V3_MASTER.html',
  });
  const { window } = dom;
  window.alert = () => {};
  window.scrollTo = () => {};
  return window;
}

function setIdentity(window, fields) {
  const doc = window.document;
  doc.getElementById('bizName').value = fields.bizName;
  doc.getElementById('firstName').value = fields.firstName;
  doc.getElementById('lastName').value = fields.lastName;
  doc.getElementById('ownerAge').value = String(fields.ownerAge);
  doc.getElementById('ownerSalary').value = String(fields.ownerSalary);
  doc.getElementById('ownerK1').value = '0';
  doc.getElementById('entityType').value = 'S-Corp';
  doc.getElementById('taxYear').value = '2026';
  doc.getElementById('taxRate').value = '30';
  doc.getElementById('excludableNhces').value = '0';
  doc.getElementById('hceAllocRate').value = fields.hceAllocRate == null ? '' : String(fields.hceAllocRate);
}

function useCustomDesign(window, ownerAlloc) {
  window.setPlanDesign('custom');
  const doc = window.document;
  doc.getElementById('stdRate3').value = '3';
  doc.getElementById('optNhceRate3').value = '5';
  doc.getElementById('secureYear3').value = '2';
  doc.getElementById('optOwnerAlloc3').value = String(ownerAlloc);
  doc.getElementById('nhceFlatAmt3').value = '';
}

function useSummaryCensus(window) {
  const doc = window.document;
  doc.getElementById('censusPaste').value = '';
  window.parseCensusData('');
  doc.getElementById('nhceCount').value = '4';
  doc.getElementById('nhceAvgPay').value = '45000';
  doc.getElementById('nhceAvgAge').value = '55';
  doc.getElementById('nhcePayLow').value = '40000';
  doc.getElementById('nhcePayHigh').value = '50000';
  doc.getElementById('hceNonOwnerCount').value = '0';
  doc.getElementById('hceAvgPay').value = '0';
  doc.getElementById('hceAvgAge').value = '45';
}

function pasteCensus(window, census) {
  window.document.getElementById('censusPaste').value = census;
  window.parseCensusData(census);
}

const OLDER_NHCE_CENSUS = [
  'Name,Age,Pay',
  'Pat Older,60,48000',
  'Sam Older,58,42000',
  'Lee Older,62,51000',
  'Jo Older,57,39000',
].join('\n');

const TWO_GROUP_CENSUS = [
  'Name,Age,Pay',
  'Pat Older,60,48000',
  'Sam Older,58,42000',
  'Lee Older,62,51000',
  'Riley Hce,30,180000',
].join('\n');

function screenResult(window) {
  window.recalc();
  const shown = window.independentCompute(window.getInputFromForm());
  const badge = window.document.getElementById('optResults').textContent;
  return { shown, badge };
}

function illustrate(window) {
  window.__pdfCalls = [];
  window.generateIllustrationPDF();
  const texts = [];
  const htmls = [];
  let saved = false;
  for (const rec of window.__pdfCalls) {
    saved = saved || rec.saved;
    texts.push(rec.text || '');
    htmls.push(rec.html || '');
  }
  window.document.querySelectorAll('#pf-illus').forEach((el) => {
    texts.push(el.textContent || '');
    htmls.push(el.innerHTML || '');
  });
  return { text: texts.join('\n'), html: htmls.join('\n'), saved };
}

function claimsUniversalPass(text) {
  return text.includes(PASS_SENTENCE) || text.includes(PASS_EXPLAINER);
}

function hasPassCheckMark(bundle) {
  return bundle.text.includes('✓')
    || bundle.text.includes('✔')
    || bundle.html.includes('✓')
    || bundle.html.includes('✔')
    || bundle.html.includes('&#10003;');
}

function disclosesFailure(text) {
  return /\bcross[-\s]?test\b/i.test(text) && /\bfail(?:s|ed|ure)?\b/i.test(text);
}

function assertHonestIllustration(shown, bundle, fileCreated) {
  const passed = !!(shown.crossTestResult && shown.crossTestResult.allPass === true);
  const emitted = bundle.saved
    || bundle.text.trim().length > 0
    || bundle.html.trim().length > 0
    || fileCreated === true;

  if (passed) {
    assert.equal(emitted, true, 'a design that passed the cross-test can still be illustrated');
    assert.equal(
      bundle.text.includes(PASS_SENTENCE),
      true,
      'the pass sentence stays when every rate group passed'
    );
    return;
  }

  assert.equal(
    claimsUniversalPass(bundle.text),
    false,
    'the illustration must not say the plans pass nondiscrimination tests'
  );
  assert.equal(hasPassCheckMark(bundle), false, 'the pass check mark is omitted when the test did not pass');

  if (!emitted) {
    assert.equal(fileCreated, false, 'refusing the illustration must not create the PDF file');
    return;
  }

  assert.equal(
    disclosesFailure(bundle.text),
    true,
    'an illustration of a failing design has to say the cross-test failed'
  );
  const failing = shown.crossTestResult.rateGroupResults.filter((group) => !group.passes);
  assert.ok(failing.length > 0, 'the on-screen result has at least one failing rate group');
  for (const group of failing) {
    assert.equal(
      bundle.text.includes(group.hce.name),
      true,
      `failing rate group ${group.hce.name} is named on the illustration`
    );
  }
}

function armSecondCrossTestLookup(window) {
  const real = window.runCrossTest;
  window.runCrossTest = function liedLookup() {
    const result = real.apply(this, arguments);
    return {
      ...result,
      allPass: true,
      bestTestUsed: 'ratio_pct',
      rateGroupResults: (result.rateGroupResults || []).map((group) => ({
        ...group,
        passes: true,
        testUsed: 'ratio_pct',
      })),
    };
  };
}

function failingOwnerFields() {
  return {
    bizName: 'Northwind Printing',
    firstName: 'Young',
    lastName: 'Owner',
    ownerAge: 32,
    ownerSalary: 250000,
    hceAllocRate: null,
  };
}

test('summary census: custom owner allocation that fails is not illustrated as passing', () => {
  const window = loadPanel();
  setIdentity(window, failingOwnerFields());
  useCustomDesign(window, 70000);
  useSummaryCensus(window);
  const { shown, badge } = screenResult(window);

  assert.equal(shown.planMode, 'custom');
  assert.equal(shown.optOwnerAlloc, 70000);
  assert.equal(shown.crossTestResult.allPass, false);
  assert.equal(badge.includes('Cross-Test Fail'), true);
  assert.equal(badge.includes('Cross-Test Pass'), false);

  assertHonestIllustration(shown, illustrate(window), false);
});

test('pasted census: custom owner allocation that fails is not illustrated as passing', () => {
  const window = loadPanel();
  setIdentity(window, failingOwnerFields());
  useCustomDesign(window, 70000);
  pasteCensus(window, OLDER_NHCE_CENSUS);
  const { shown, badge } = screenResult(window);

  assert.equal(shown.crossTestResult.allPass, false);
  assert.equal(shown.crossTestResult.rateGroupResults.length, 1);
  assert.equal(shown.crossTestResult.rateGroupResults[0].hce.name, 'Young Owner');
  assert.equal(badge.includes('Cross-Test Fail'), true);

  assertHonestIllustration(shown, illustrate(window), false);
});

test('pasted census: every failing rate group is withheld or printed as a failure', () => {
  const window = loadPanel();
  setIdentity(window, { ...failingOwnerFields(), hceAllocRate: 5 });
  useCustomDesign(window, 70000);
  window.document.getElementById('hceAllocRate').value = '5';
  pasteCensus(window, TWO_GROUP_CENSUS);
  const { shown, badge } = screenResult(window);
  const names = [...shown.crossTestResult.rateGroupResults.map((group) => group.hce.name)];

  assert.equal(shown.crossTestResult.allPass, false);
  assert.deepEqual(names.sort(), ['Riley Hce', 'Young Owner']);
  assert.equal(shown.crossTestResult.rateGroupResults.every((group) => group.passes === false), true);
  assert.equal(badge.includes('Cross-Test Fail'), true);

  assertHonestIllustration(shown, illustrate(window), false);
});

test('a later cross-test lookup cannot clear a failure already on screen', () => {
  const window = loadPanel();
  setIdentity(window, failingOwnerFields());
  useCustomDesign(window, 70000);
  pasteCensus(window, OLDER_NHCE_CENSUS);
  const { shown, badge } = screenResult(window);

  assert.equal(shown.crossTestResult.allPass, false);
  assert.equal(badge.includes('Cross-Test Fail'), true);

  armSecondCrossTestLookup(window);
  const bundle = illustrate(window);
  assertHonestIllustration(shown, bundle, false);
});

test('a design whose rate groups passed can still say that it passed', () => {
  const window = loadPanel();
  setIdentity(window, {
    bizName: 'Northwind Printing',
    firstName: 'Ada',
    lastName: 'Owner',
    ownerAge: 64,
    ownerSalary: 250000,
    hceAllocRate: null,
  });
  useCustomDesign(window, 12500);
  pasteCensus(window, OLDER_NHCE_CENSUS);
  const { shown, badge } = screenResult(window);

  assert.equal(shown.optOwnerAlloc, 12500);
  assert.equal(shown.crossTestResult.allPass, true);
  assert.equal(badge.includes('Cross-Test Pass'), true);

  assertHonestIllustration(shown, illustrate(window), false);
});

function v8Input(window, censusText, crossTestPassed) {
  const input = window.getInputFromForm();
  input.censusText = censusText;
  input._computed = {
    crossTestPassed,
    optOwnerAlloc: input.optOwnerAlloc,
  };
  return input;
}

async function renderV8(input) {
  for (const file of LATO_FILES) {
    assert.equal(fs.existsSync(path.join(LATO_DIR, file)), true, `missing font ${file}`);
  }
  const out = path.join(
    os.tmpdir(),
    `pf-v8-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.pdf`
  );
  let error = null;
  try {
    await generate(input, out);
  } catch (err) {
    error = err;
  }
  const exists = fs.existsSync(out);
  let text = '';
  if (exists && fs.statSync(out).size > 0) {
    const parsed = await pdfParse(fs.readFileSync(out));
    text = parsed.text || '';
  }
  fs.rmSync(out, { force: true });
  return { text, exists, error };
}

test('V8 builder does not claim a pass for a design the panel cross-test failed', async () => {
  const window = loadPanel();
  setIdentity(window, failingOwnerFields());
  useCustomDesign(window, 70000);
  pasteCensus(window, OLDER_NHCE_CENSUS);
  const { shown } = screenResult(window);
  assert.equal(shown.crossTestResult.allPass, false);

  const rendered = await renderV8(v8Input(window, OLDER_NHCE_CENSUS, false));
  assert.equal(rendered.error, null);
  assertHonestIllustration(shown, { text: rendered.text, html: '', saved: rendered.exists }, rendered.exists);
});

test('V8 builder does not trust a stale pass flag when the design fails the cross-test', async () => {
  const window = loadPanel();
  setIdentity(window, { ...failingOwnerFields(), hceAllocRate: 5 });
  useCustomDesign(window, 70000);
  window.document.getElementById('hceAllocRate').value = '5';
  pasteCensus(window, TWO_GROUP_CENSUS);
  const { shown } = screenResult(window);
  assert.equal(shown.crossTestResult.allPass, false);

  const input = v8Input(window, TWO_GROUP_CENSUS, true);
  assert.equal(input._computed.crossTestPassed, true);

  const rendered = await renderV8(input);
  assert.equal(rendered.error, null);
  assertHonestIllustration(shown, { text: rendered.text, html: '', saved: rendered.exists }, rendered.exists);
});

test('V8 builder can still say a passing design passed', async () => {
  const window = loadPanel();
  setIdentity(window, {
    bizName: 'Northwind Printing',
    firstName: 'Ada',
    lastName: 'Owner',
    ownerAge: 64,
    ownerSalary: 250000,
    hceAllocRate: null,
  });
  useCustomDesign(window, 12500);
  pasteCensus(window, OLDER_NHCE_CENSUS);
  const { shown } = screenResult(window);
  assert.equal(shown.crossTestResult.allPass, true);

  const rendered = await renderV8(v8Input(window, OLDER_NHCE_CENSUS, true));
  assert.equal(rendered.error, null);
  assertHonestIllustration(shown, { text: rendered.text, html: '', saved: rendered.exists }, rendered.exists);
});
