'use strict';

/**
 * Spec for the retirement-plan illustration compliance badge.
 *
 * The illustration must claim that both designs pass IRS nondiscrimination
 * requirements only when the advisor panel's own cross-test passes the
 * allocation the illustration prints. Otherwise the document must say the
 * design failed or was not tested, and it must not draw the check mark.
 *
 * These tests fail while the badge is printed for every design.
 *
 * Run:
 *   npm install
 *   node --test test/illustration-nondiscrimination.test.js
 *
 * The generator registers Lato from /usr/share/fonts/truetype/lato/.
 * This file installs those faces when they are missing.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { describe, test, before } = require('node:test');
const { JSDOM } = require('jsdom');

const REPO = path.resolve(__dirname, '..');
const FONT_DIR = '/usr/share/fonts/truetype/lato';
const PASS_SENTENCE = 'Both plans pass all IRS nondiscrimination requirements.';

const PDFDocument = require('pdfkit');
const originalCircle = PDFDocument.prototype.circle;
let circlesThisRender = 0;
PDFDocument.prototype.circle = function circleCounter() {
  circlesThisRender += 1;
  return originalCircle.apply(this, arguments);
};

const { generate } = require(path.join(REPO, 'build_illustration_v8.js'));

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        fs.unlink(dest, () => {});
        download(res.headers.location, dest).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        file.close();
        fs.unlink(dest, () => {});
        reject(new Error('GET ' + url + ' -> ' + res.statusCode));
        return;
      }
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', (err) => {
      file.close();
      fs.unlink(dest, () => {});
      reject(err);
    });
  });
}

async function ensureLatoFonts() {
  fs.mkdirSync(FONT_DIR, { recursive: true });
  const faces = ['Regular', 'Bold', 'Light', 'Medium', 'Black', 'Italic'];
  for (const face of faces) {
    const dest = path.join(FONT_DIR, 'Lato-' + face + '.ttf');
    if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) continue;
    const url = 'https://github.com/google/fonts/raw/main/ofl/lato/Lato-' + face + '.ttf';
    await download(url, dest);
  }
  // The generator registers Semibold and Heavy. The static Lato set has no
  // files under those names; reuse Bold and Black only when those paths are
  // absent so an existing install is left alone.
  const substitutes = [
    ['Lato-Semibold.ttf', 'Lato-Bold.ttf'],
    ['Lato-Heavy.ttf', 'Lato-Black.ttf'],
  ];
  for (const [missing, source] of substitutes) {
    const dest = path.join(FONT_DIR, missing);
    if (!fs.existsSync(dest) || fs.statSync(dest).size < 1000) {
      fs.copyFileSync(path.join(FONT_DIR, source), dest);
    }
  }
}

function loadPanel() {
  let html = fs.readFileSync(path.join(REPO, 'PlanForge_Advisor_Panel_V3_MASTER.html'), 'utf8');
  html = html.replace(
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js"></script>',
    '<script>window.html2pdf = function () {' +
      'return { set() { return this; }, from(el) { window.__illustrationHTML = el.innerHTML; return this; }, save() { return Promise.resolve(); } };' +
      '};</script>'
  );
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'https://local.test/advisor-panel.html',
    pretendToBeVisual: true,
  });
  return dom.window;
}

let panel;

describe('illustration compliance badge', { concurrency: 1 }, () => {
before(async () => {
  await ensureLatoFonts();
  panel = loadPanel();
});

function crossTestAllocation(input, ownerAlloc) {
  const limits = panel.getLimits(parseInt(input.year || 2026, 10));
  const census = panel.buildFullCensus(input);
  const pay = census.owners[0].pay;
  const rate = pay > 0 ? (ownerAlloc / pay) * 100 : 0;
  const nhceRate = input.optNhceRate || 5;
  // Custom mode calls runCrossTest with additional-owner rate 0.
  return panel.runCrossTest(rate, nhceRate, nhceRate, census, limits, 0);
}

function claimsPass(text) {
  return text.includes(PASS_SENTENCE) || /passing every nondiscrimination test/i.test(text);
}

function disclosesFailureOrUntested(text) {
  const aboutTest = /nondiscrimination|cross-test|401\(a\)\(4\)|coverage/i.test(text);
  const outcome = /not tested|does not pass|do not pass|did not pass|fail(?:ed|s)\b/i.test(text);
  return aboutTest && outcome;
}

function assertBadgeMatchesTest(text, passed, circles) {
  if (passed) {
    assert.ok(
      text.includes(PASS_SENTENCE),
      'the pass sentence is required when the advisor panel cross-test passes the printed allocation'
    );
    return;
  }
  assert.equal(
    claimsPass(text),
    false,
    'illustration claims the designs pass IRS nondiscrimination requirements for an allocation the advisor panel cross-test rejects'
  );
  assert.equal(
    disclosesFailureOrUntested(text),
    true,
    'illustration must say the design failed the nondiscrimination test or was not tested'
  );
  if (circles != null) {
    assert.equal(circles, 0, 'the compliance check mark must not be drawn when the cross-test does not pass');
  }
}

function optimizedRetainedDollars(text) {
  const marker = "Owner's Retained Share";
  const first = text.indexOf(marker);
  const second = text.indexOf(marker, first + marker.length);
  assert.ok(second > first, 'optimized Owner\'s Retained Share was not printed');
  const slice = text.slice(second, second + 120);
  const match = slice.match(/\$([\d,]+)/);
  assert.ok(match, 'could not read the optimized owner allocation from: ' + slice);
  return Number(match[1].replace(/,/g, ''));
}

async function pdfText(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ url: 'file://' + file, disableWorker: true }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => item.str).join('\n'));
  }
  return pages.join('\n');
}

async function renderInProcess(input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'illus-'));
  const file = path.join(dir, 'illustration.pdf');
  circlesThisRender = 0;
  await generate(input, file);
  const circles = circlesThisRender;
  const text = await pdfText(file);
  return { text, circles, file };
}

function renderCli(input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'illus-cli-'));
  const inputFile = path.join(dir, 'client.json');
  const outputFile = path.join(dir, 'illustration.pdf');
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const result = spawnSync(process.execPath, [path.join(REPO, 'build_illustration_v8.js'), inputFile, outputFile], {
    cwd: REPO,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, 'CLI failed: ' + result.stderr + result.stdout);
  assert.ok(fs.existsSync(outputFile), 'CLI did not write the PDF');
  return outputFile;
}

// Documented CLI shape. Owner allocation is the 2026 annual-additions limit
// the generator stores for that year (build_illustration_v8.js IRS_LIMITS).
const AT_ANNUAL_ADDITIONS_LIMIT = {
  bizName: 'Company Name',
  firstName: 'Owner',
  lastName: 'Name',
  ownerAge: 55,
  ownerSalary: 275000,
  ownerK1: 0,
  nhceCount: 20,
  nhceAvgPay: 55000,
  secureYear: 2,
  forfeitures: 15000,
  year: '2026',
  taxRate: 0.30,
  entityType: 'S-Corp',
  optOwnerAlloc: 72000,
  optNhceRate: 5,
  secureCredits: 19000,
};

// Same census with the owner allocation omitted so the generator fills it in.
const ALLOCATION_OMITTED = {
  bizName: 'Young Tech Inc',
  firstName: 'Alex',
  lastName: 'Young',
  ownerAge: 35,
  ownerSalary: 200000,
  ownerK1: 0,
  nhceCount: 15,
  nhceAvgPay: 55000,
  nhceAvgAge: 55,
  nhcePayLow: 40000,
  nhcePayHigh: 70000,
  year: '2026',
  taxRate: 0.32,
  entityType: 'S-Corp',
  optNhceRate: 5,
  secureYear: 2,
};

// Equal-rate design the panel cross-test passes (older owner, younger employees).
const PASSING_DESIGN = {
  bizName: 'Older Co',
  firstName: 'Pat',
  lastName: 'Senior',
  ownerAge: 64,
  ownerSalary: 200000,
  ownerK1: 0,
  nhceCount: 10,
  nhceAvgPay: 50000,
  nhceAvgAge: 30,
  nhcePayLow: 40000,
  nhcePayHigh: 60000,
  year: '2026',
  taxRate: 0.30,
  entityType: 'S-Corp',
  optOwnerAlloc: 10000,
  optNhceRate: 5,
};

function assertPrintedAllocationAgrees(text, input, circles) {
  const printed = optimizedRetainedDollars(text);
  const result = crossTestAllocation(input, printed);
  assertBadgeMatchesTest(text, result.allPass === true, circles);
  return { printed, allPass: result.allPass === true };
}

test('caller-supplied annual-additions limit is a design the panel cross-test rejects', () => {
  const result = crossTestAllocation(AT_ANNUAL_ADDITIONS_LIMIT, AT_ANNUAL_ADDITIONS_LIMIT.optOwnerAlloc);
  assert.equal(result.allPass, false);
});

test('omitted owner allocation is filled to the annual-additions limit and that design fails the panel cross-test', () => {
  const limits = panel.getLimits(2026);
  const filled = Math.min(limits.additions415c, ALLOCATION_OMITTED.ownerSalary);
  assert.equal(filled, 72000);
  const result = crossTestAllocation(ALLOCATION_OMITTED, filled);
  assert.equal(result.allPass, false);
});

test('CLI PDF does not claim a pass for a caller-supplied annual-additions allocation the cross-test rejects', async () => {
  const output = renderCli(AT_ANNUAL_ADDITIONS_LIMIT);
  const text = await pdfText(output);
  assertPrintedAllocationAgrees(text, AT_ANNUAL_ADDITIONS_LIMIT, null);
});

test('CLI PDF does not claim a pass when the owner allocation is omitted and the filled limit fails the cross-test', async () => {
  const output = renderCli(ALLOCATION_OMITTED);
  const text = await pdfText(output);
  assertPrintedAllocationAgrees(text, ALLOCATION_OMITTED, null);
});

test('in-process PDF draws no compliance check and no pass sentence for the annual-additions design', async () => {
  const rendered = await renderInProcess(AT_ANNUAL_ADDITIONS_LIMIT);
  assertPrintedAllocationAgrees(rendered.text, AT_ANNUAL_ADDITIONS_LIMIT, rendered.circles);
});

test('in-process PDF draws no compliance check when the omitted allocation is filled to the failing limit', async () => {
  const rendered = await renderInProcess(ALLOCATION_OMITTED);
  assertPrintedAllocationAgrees(rendered.text, ALLOCATION_OMITTED, rendered.circles);
});

test('illustration may state that a design passes when the panel cross-test passes that printed allocation', async () => {
  const requested = crossTestAllocation(PASSING_DESIGN, PASSING_DESIGN.optOwnerAlloc);
  assert.equal(requested.allPass, true);
  const rendered = await renderInProcess(PASSING_DESIGN);
  assertPrintedAllocationAgrees(rendered.text, PASSING_DESIGN, null);
  const output = renderCli(PASSING_DESIGN);
  const text = await pdfText(output);
  assertPrintedAllocationAgrees(text, PASSING_DESIGN, null);
});

function setField(id, value) {
  const el = panel.document.getElementById(id);
  assert.ok(el, 'missing field #' + id);
  el.value = String(value);
}

function panelIllustration(fields) {
  panel.setPlanDesign('custom');
  for (const [id, value] of Object.entries(fields)) setField(id, value);
  panel.recalc();
  const input = panel.getInputFromForm();
  const computed = panel.independentCompute(input);
  panel.__illustrationHTML = '';
  panel.generateIllustrationPDF();
  const html = panel.__illustrationHTML;
  assert.ok(html && html.length > 0, 'Generate Illustration did not build a document');
  return { input, computed, html };
}

test('advisor panel illustration does not claim a pass when its own cross-test fails', () => {
  const { input, computed, html } = panelIllustration({
    bizName: 'Young Tech Inc',
    firstName: 'Alex',
    lastName: 'Young',
    ownerAge: 35,
    ownerSalary: 200000,
    ownerK1: 0,
    taxYear: 2026,
    nhceCount: 15,
    nhceAvgPay: 55000,
    nhceAvgAge: 55,
    nhcePayLow: 40000,
    nhcePayHigh: 70000,
    optNhceRate3: 5,
    optOwnerAlloc3: 72000,
    stdRate3: 3,
    secureYear3: 2,
  });
  assert.equal(input.planDesignMode, 'custom');
  assert.equal(input.optOwnerAlloc, 72000);
  assert.equal(crossTestAllocation(input, input.optOwnerAlloc).allPass, false);
  const printed = optimizedRetainedDollars(html);
  assert.equal(printed, computed.optOwnersRetained);
  const checkmarks = (html.match(/✓/g) || []).length + (html.match(/&#10003;/g) || []).length;
  assertPrintedAllocationAgrees(html, input, checkmarks);
});

test('advisor panel illustration may claim a pass when its own cross-test passes', () => {
  const { computed, html } = panelIllustration({
    bizName: 'Older Co',
    firstName: 'Pat',
    lastName: 'Senior',
    ownerAge: 64,
    ownerSalary: 200000,
    ownerK1: 0,
    taxYear: 2026,
    nhceCount: 10,
    nhceAvgPay: 50000,
    nhceAvgAge: 30,
    nhcePayLow: 40000,
    nhcePayHigh: 70000,
    optNhceRate3: 5,
    optOwnerAlloc3: 10000,
    stdRate3: 3,
    secureYear3: 1,
  });
  assert.equal(computed.crossTestResult.allPass, true);
  const printed = optimizedRetainedDollars(html);
  assert.equal(printed, computed.optOwnersRetained);
  assertBadgeMatchesTest(html, true, null);
});

});
