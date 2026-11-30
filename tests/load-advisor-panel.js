'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * Load the advisor panel's inline engine in a sandbox so tests call the
 * functions the page runs (census generation, cross-test, import, recalc,
 * illustration) without modifying that file.
 */
function loadAdvisorPanel() {
  const htmlPath = path.join(__dirname, '..', 'PlanForge_Advisor_Panel_V3_MASTER.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const start = html.indexOf('<script>\n/*');
  const end = html.lastIndexOf('</script>');
  if (start < 0 || end < start) {
    throw new Error('Could not find the advisor panel engine script');
  }
  let code = html.slice(start + '<script>'.length, end);
  code += `
    globalThis.__api = {
      setParsed(rows) { parsedCensusEmployees = rows; },
      getParsed() { return parsedCensusEmployees; },
      resetState() {
        parsedCensusEmployees = null;
        additionalOwnersList = [];
        departedEmployeeIndices = new Set();
        lastRenderedCensus = null;
        currentComputed = null;
        lastCrossTestResult = null;
        currentPlanDesign = 'maximize';
      },
      setMode(mode) { currentPlanDesign = mode || 'maximize'; },
      independentCompute,
      buildFullCensus,
      generateSyntheticCensus,
      findMaxPassingAllocation,
      runCrossTest,
      getLimits,
      toAdvisorPanelJSON,
      runComplianceChecks,
      computeWhatIfScenarios,
      getInputFromForm,
      recalc,
      doImport,
      onHceAvgPayChange,
      generateIllustrationPDF,
      getComputed() { return currentComputed; },
    };
  `;

  const fields = Object.create(null);
  let illustrationHtml = '';

  function makeEl(id) {
    const el = {
      id,
      value: '',
      style: {},
      className: '',
      textContent: '',
      checked: false,
      disabled: false,
      _html: '',
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains() { return false; },
      },
      addEventListener() {},
      setAttribute() {},
      getAttribute() { return null; },
      appendChild() {},
      removeChild() {},
      closest() { return el; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return el._html; },
      set(v) {
        el._html = v == null ? '' : String(v);
        if (el._html.includes('id="pf-illus"')) illustrationHtml = el._html;
      },
    });
    return el;
  }

  function field(id) {
    if (!fields[id]) fields[id] = makeEl(id);
    return fields[id];
  }

  const document = {
    getElementById(id) { return field(id); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() { return makeEl('created'); },
    body: {
      appendChild() {},
      removeChild() {},
    },
    addEventListener() {},
  };

  const context = {
    console,
    setTimeout,
    clearTimeout,
    alert() {},
    URL: { createObjectURL() { return ''; } },
    addEventListener() {},
    document,
    html2pdf() {
      return {
        set() { return this; },
        from() { return this; },
        save() { return Promise.resolve(); },
      };
    },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(code, context, { filename: 'PlanForge_Advisor_Panel_V3_MASTER.html' });

  const api = context.__api;
  if (!api || typeof api.independentCompute !== 'function') {
    throw new Error('Advisor panel engine did not export its functions');
  }
  api.fields = fields;
  api.field = field;
  api.panelPath = htmlPath;
  Object.defineProperty(api, 'illustrationHtml', {
    get() { return illustrationHtml; },
    set(v) { illustrationHtml = v; },
  });
  api.resetState();
  return api;
}

module.exports = { loadAdvisorPanel };
