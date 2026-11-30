#!/usr/bin/env node
/**
 * PlanForge Retirement Plan Illustration — V8 (Parameterized)
 * ============================================================
 * Accepts ANY client data via the unified pipeline schema.
 * Preserves ALL V7 layout, typography, and visual design.
 *
 * Changes from V7:
 *  - Hardcoded AlphaGraphics/Sherry Perry data replaced with input parameter
 *  - Accepts pipeline JSON from advisor panel (toAdvisorPanelJSON output)
 *  - Computes all plan figures dynamically from input
 *  - Handles single-owner and multi-owner scenarios
 *  - Output filename derived from company name + year
 *  - Can be called as CLI:  node build_illustration_v8.js input.json
 *  - Can be required:       require('./build_illustration_v8').generate(data)
 *
 * Nick Moore — PlanForge Consulting
 */

const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');

// ── Fonts ──────────────────────────────────────────────────────────
const FONTS = {
  regular:  '/usr/share/fonts/truetype/lato/Lato-Regular.ttf',
  bold:     '/usr/share/fonts/truetype/lato/Lato-Bold.ttf',
  light:    '/usr/share/fonts/truetype/lato/Lato-Light.ttf',
  medium:   '/usr/share/fonts/truetype/lato/Lato-Medium.ttf',
  semibold: '/usr/share/fonts/truetype/lato/Lato-Semibold.ttf',
  black:    '/usr/share/fonts/truetype/lato/Lato-Black.ttf',
  heavy:    '/usr/share/fonts/truetype/lato/Lato-Heavy.ttf',
  italic:   '/usr/share/fonts/truetype/lato/Lato-Italic.ttf',
};

// ── Brand Colors ──────────────────────────────────────────────────
const C = {
  navy:       '#1B3A5C',
  gold:       '#C4952A',
  red:        '#B22234',
  darkGray:   '#333333',
  medGray:    '#666666',
  lightGray:  '#F5F5F5',
  borderGray: '#E0E0E0',
  green:      '#2E7D32',
  greenBg:    '#E8F5E9',
  goldBg:     '#FFF8E1',
  goldBorder: '#FFD54F',
  white:      '#FFFFFF',
  lightNavy:  '#AABBCC',
};

// ── IRS Limits by Year ────────────────────────────────────────────
const IRS_LIMITS = {
  2025: { additions415c: 70000, compCap401a17: 350000, hceThreshold: 160000 },
  // 2026 HCE per IRS Notice 2025-67 = 160000 (UNCHANGED from 2025; NOT 165000).
  // Canonical in the portal: planforge-participant-portal/src/lib/irs-limits-2026.mjs.
  2026: { additions415c: 72000, compCap401a17: 360000, hceThreshold: 160000 },
  // Add future years as IRS announces
};

function getLimits(year) {
  return IRS_LIMITS[year] || IRS_LIMITS[2026]; // default to latest known
}


// ═══════════════════════════════════════════════════════════════════
//  COMPUTATION ENGINE — generates all plan figures from input data
// ═══════════════════════════════════════════════════════════════════

function computePlanData(input) {
  const year = parseInt(input.year || new Date().getFullYear());
  const limits = getLimits(year);
  const taxRate = input.taxRate || 0.30;

  // ── Owner info ──
  const ownerName   = (input.firstName || '') + ' ' + (input.lastName || '');
  const ownerFirst  = input.firstName || ownerName.split(' ')[0] || 'Owner';
  const ownerAge    = input.ownerAge || 50;
  const ownerComp   = Math.min(input.ownerSalary + (input.ownerK1 || 0), limits.compCap401a17);

  // ── Additional owners (HCEs that aren't NHCEs) ──
  const additionalOwners = (input.additionalOwners || []).map(ao => ({
    name:  ao.name || 'Owner',
    comp:  Math.min((ao.salary || 0) + (ao.k1 || 0), limits.compCap401a17),
    age:   ao.age || 40,
  }));

  // ── Employee census ──
  const nhceCount  = input.nhceCount || 10;
  const nhceAvgPay = input.nhceAvgPay || 50000;
  const nhceTotalComp = nhceCount * nhceAvgPay;
  const eligible = nhceCount + 1 + additionalOwners.length; // NHCEs + primary owner + additional

  // Owner total comp includes additional owners
  const ownersTotalComp = ownerComp + additionalOwners.reduce((s, ao) => s + ao.comp, 0);
  const totalComp = nhceTotalComp + ownersTotalComp;

  // ── Forfeitures ──
  const forfeitures = input.forfeitures || 0;

  // ── SECURE Year ──
  const secureYear = Math.max(1, Math.min(input.secureYear || 1, 5));
  const CREDIT_PHASE = [1.0, 1.0, 0.75, 0.50, 0.25];
  // SECURE credits: $250 per NHCE, max $5K, times phase
  const secureBase = Math.min(nhceCount * 250, 5000) * (nhceCount <= 50 ? 1 : 0); // simplified
  // More realistic: up to $5K base + additional for small employers
  // Using the same logic as v7: flat value passed from advisor panel, or estimate
  const secureCredits = input.secureCredits || Math.round(nhceCount * 1000 * CREDIT_PHASE[secureYear - 1]);

  // ══════════════════════════════════════════════════════════════════
  //  STANDARD PLAN — 3% flat (same rate as safe harbor)
  // ══════════════════════════════════════════════════════════════════
  const stdRate = input.stdRate || 3.0;
  const stdTotalPS = Math.round(totalComp * stdRate / 100);
  const stdOwnerAlloc = Math.round(ownerComp * stdRate / 100);

  // Each additional owner gets same flat rate
  const stdAdditionalAllocs = additionalOwners.map(ao => Math.round(ao.comp * stdRate / 100));
  const stdOwnersRetained = stdOwnerAlloc + stdAdditionalAllocs.reduce((s, a) => s + a, 0);
  const stdEmpPS = stdTotalPS - stdOwnersRetained;

  // IRC §280C: Must reduce deduction by credit amount
  const stdTaxSavings = Math.round((stdTotalPS - secureCredits) * taxRate);
  const stdNetCost = stdTotalPS - stdOwnersRetained - stdTaxSavings - secureCredits - forfeitures;
  const stdTotalTaxSavings = stdTaxSavings + secureCredits;

  // ══════════════════════════════════════════════════════════════════
  //  OPTIMIZED PLAN — cross-tested
  // ══════════════════════════════════════════════════════════════════
  const optNhceRate = input.optNhceRate || 5.0;

  // Owner allocation — from advisor panel or calculated
  let optOwnerAlloc;
  if (input.optOwnerAlloc) {
    optOwnerAlloc = input.optOwnerAlloc;
  } else {
    // Default: IRS max or cross-tested rate
    optOwnerAlloc = Math.min(limits.additions415c, ownerComp);
  }
  const optOwnerRate = ownerComp > 0 ? (optOwnerAlloc / ownerComp * 100) : 0;

  // Additional owners at NHCE rate (unless specified)
  const optAdditionalAllocs = additionalOwners.map((ao, i) => {
    if (input.optAdditionalAllocs && input.optAdditionalAllocs[i] !== undefined) {
      return input.optAdditionalAllocs[i];
    }
    return Math.round(ao.comp * optNhceRate / 100);
  });

  const optOwnersRetained = optOwnerAlloc + optAdditionalAllocs.reduce((s, a) => s + a, 0);
  const optEmpPS = Math.round(nhceTotalComp * optNhceRate / 100);
  const optTotalPS = optOwnersRetained + optEmpPS;

  // IRC §280C
  const optTaxSavings = Math.round((optTotalPS - secureCredits) * taxRate);
  const optNetCost = optTotalPS - optOwnersRetained - optTaxSavings - secureCredits - forfeitures;
  const optTotalTaxSavings = optTaxSavings + secureCredits;

  // ══════════════════════════════════════════════════════════════════
  //  TYPICAL STRATEGY — baselines (no SECURE, no forfeitures, 100% vested)
  // ══════════════════════════════════════════════════════════════════
  // 3% safe harbor (baseline for Standard)
  const typTotalPS = Math.round(totalComp * 0.03);
  const typOwnersRetained = Math.round(ownersTotalComp * 0.03);
  const typTaxSavings = Math.round(typTotalPS * taxRate);
  const typNetCost = typTotalPS - typOwnersRetained - typTaxSavings;

  // 5% safe harbor (baseline for Optimized — same employee rate)
  const typ5TotalPS = Math.round(totalComp * 0.05);
  const typ5OwnersRetained = Math.round(ownersTotalComp * 0.05);
  const typ5TaxSavings = Math.round(typ5TotalPS * taxRate);
  const typ5NetCost = typ5TotalPS - typ5OwnersRetained - typ5TaxSavings;

  // Savings vs baselines
  const stdSavings = typNetCost - stdNetCost;
  const optSavings = typ5NetCost - optNetCost;
  const stdSavPct = typNetCost > 0 ? Math.round(stdSavings / typNetCost * 100) : 0;
  const optSavPct = typ5NetCost > 0 ? Math.round(optSavings / typ5NetCost * 100) : 0;

  // Upgrade comparison
  const upgradeCostDiff = optNetCost - stdNetCost;
  const upgradeAllocDiff = optOwnersRetained - stdOwnersRetained;

  // ── Rate Sensitivity (1% to 5%) ──
  const FEE_PCT = input.feePct || 0.20;

  function calcAtRate(nhceRate) {
    const nhcePS = Math.round(nhceTotalComp * nhceRate / 100);
    let ownerRate, ownerAllocation;
    if (nhceRate >= 5.0) {
      ownerAllocation = optOwnerAlloc;
      ownerRate = optOwnerRate;
    } else {
      ownerRate = nhceRate * 3; // 3x gateway
      ownerAllocation = Math.min(Math.round(ownerComp * ownerRate / 100), limits.additions415c);
    }
    const addlAllocs = additionalOwners.map(ao => Math.round(ao.comp * nhceRate / 100));
    const ownersRet = ownerAllocation + addlAllocs.reduce((s, a) => s + a, 0);
    const total = ownersRet + nhcePS;
    const taxSav = Math.round((total - secureCredits) * taxRate);
    const net = total - ownersRet - taxSav - secureCredits - forfeitures;
    return { nhceRate, ownerAllocation, ownersRet, nhcePS, total, taxSav, net, ownerRate };
  }

  function calcTypicalAtRate(rate) {
    const total = Math.round(totalComp * rate / 100);
    const ownersRet = Math.round(ownersTotalComp * rate / 100);
    const taxSav = Math.round(total * taxRate);
    const net = total - ownersRet - taxSav;
    return { total, ownersRet, taxSav, net };
  }

  const optFee = Math.round(optSavings * FEE_PCT);

  return {
    // Input passthrough
    company: input.bizName || input.company || 'Client',
    year: String(year),
    owner: ownerName.trim() || 'Owner',
    ownerFirst,
    ownerAge,
    ownerComp,
    eligible,
    nhceCount,
    taxRate,
    forfeitures,
    additionalOwners,

    // Comp totals
    totalComp,
    ownersTotalComp,
    nhceTotalComp,

    // Standard
    stdRate, stdTotalPS, stdOwnerAlloc, stdOwnersRetained, stdEmpPS,
    stdTaxSavings, stdSecureCredits: secureCredits, stdTotalTaxSavings,
    stdNetCost,

    // Optimized
    optNhceRate, optOwnerAlloc, optOwnerRate, optAdditionalAllocs, optOwnersRetained, optEmpPS,
    optTotalPS, optTaxSavings, optSecureCredits: secureCredits, optTotalTaxSavings,
    optNetCost,

    // Typical baselines
    typTotalPS, typOwnersRetained, typTaxSavings, typNetCost,
    typ5TotalPS, typ5OwnersRetained, typ5TaxSavings, typ5NetCost,

    // Comparisons
    stdSavings, optSavings, stdSavPct, optSavPct,
    upgradeCostDiff, upgradeAllocDiff,

    // Functions
    calcAtRate, calcTypicalAtRate,
    FEE_PCT, optFee,

    // Limits
    limits,
  };
}


// ═══════════════════════════════════════════════════════════════════
//  CROSS-TEST — same EBAR / rate-group method as the advisor panel,
//  applied to the allocations this builder prints
// ═══════════════════════════════════════════════════════════════════

const XT_INTEREST_RATE = 0.085;
const XT_NRA = 65;
const UP1984_MONTHLY_ANNUITY_FACTORS = {
  65: 7.9486, 66: 7.7637, 67: 7.5772, 68: 7.3889, 69: 7.1978,
  70: 7.0029, 71: 6.8044, 72: 6.6027, 73: 6.3981, 74: 6.1919,
  75: 5.9847, 76: 5.7773, 77: 5.5706, 78: 5.3659, 79: 5.1616,
  80: 4.9587, 81: 4.7580, 82: 4.5606, 83: 4.3664, 84: 4.1748,
  85: 3.9849, 86: 3.7971, 87: 3.6118, 88: 3.4294, 89: 3.2502,
  90: 3.0747, 91: 2.9034, 92: 2.7369, 93: 2.5760, 94: 2.4194,
  95: 2.2673, 96: 2.1202, 97: 1.9785, 98: 1.8429, 99: 1.7121,
  100: 1.5862,
};
const PERMITTED_DISPARITY_ADJ = 0.65;

function computeAdjEAR(allocDollars, comp, age) {
  if (comp <= 0 || allocDollars <= 0) return 0;
  const yearsToNRA = Math.max(0, XT_NRA - age);
  const valAtRet = allocDollars * Math.pow(1 + XT_INTEREST_RATE, yearsToNRA);
  const factorAge = Math.min(100, Math.max(65, Math.round(age)));
  const annuityFactor = UP1984_MONTHLY_ANNUITY_FACTORS[factorAge];
  const ear = (valAtRet / annuityFactor / comp) * 100;
  return Math.min(2 * ear, ear + PERMITTED_DISPARITY_ADJ);
}

// Mirrors parseCensusData() in the advisor panel.
function parseCensusText(raw, hceThreshold, fallbackAge, planYear) {
  if (!raw || typeof raw !== 'string' || raw.trim().length < 3) return null;
  const lines = raw.trim().split(/\r?\n/).filter(l => l.trim());
  if (lines.length === 0) return null;

  let delimiter = '\t';
  if (lines[0].includes('\t')) delimiter = '\t';
  else if (lines[0].includes(',')) delimiter = ',';
  else if (lines[0].includes('|')) delimiter = '|';

  const rows = lines.map(l => l.split(delimiter).map(c => c.trim()));
  const firstRowIsHeader = rows[0].some(c => /^(name|age|pay|salary|comp|employee|type)/i.test(c));
  const dataRows = firstRowIsHeader ? rows.slice(1) : rows;
  if (dataRows.length === 0) return null;
  const numCols = dataRows[0].length;

  function dobToAge(str) {
    if (!str || typeof str !== 'string') return null;
    const s = str.trim();
    let y, m, d;
    const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (iso) { y = +iso[1]; m = +iso[2]; d = +iso[3]; }
    if (!y) {
      const us = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
      if (us) { m = +us[1]; d = +us[2]; y = +us[3]; }
    }
    if (!y) {
      const short = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})$/);
      if (short) { m = +short[1]; d = +short[2]; y = +short[3]; y += y > 50 ? 1900 : 2000; }
    }
    if (!y || y < 1920 || y > planYear || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const age = planYear - y;
    return (age >= 15 && age <= 100) ? age : null;
  }

  const employees = [];
  for (const row of dataRows) {
    if (row.length === 0 || row.every(c => !c)) continue;
    let name = '', age = fallbackAge, pay = 0;
    if (numCols === 1) {
      pay = parseFloat(row[0].replace(/[$,]/g, '')) || 0;
    } else if (numCols === 2) {
      const dobAge = dobToAge(row[0]);
      const firstNum = parseFloat(row[0].replace(/[$,]/g, ''));
      if (dobAge) { age = dobAge; pay = parseFloat(row[1].replace(/[$,]/g, '')) || 0; }
      else if (!isNaN(firstNum) && firstNum < 100) { age = firstNum; pay = parseFloat(row[1].replace(/[$,]/g, '')) || 0; }
      else if (!isNaN(firstNum) && firstNum >= 100) { pay = firstNum; }
      else { name = row[0]; pay = parseFloat(row[1].replace(/[$,]/g, '')) || 0; }
    } else {
      name = row[0] || '';
      let foundAge = null;
      const payValues = [];
      for (let i = 1; i < row.length; i++) {
        const cell = row[i].trim();
        const dobAge = dobToAge(cell);
        if (dobAge && !foundAge) { foundAge = dobAge; continue; }
        const n = parseFloat(cell.replace(/[$,]/g, ''));
        if (!isNaN(n)) payValues.push(n);
      }
      if (foundAge) age = foundAge;
      else {
        const ageVal = payValues.find(n => n > 15 && n < 100);
        if (ageVal) { age = ageVal; payValues.splice(payValues.indexOf(ageVal), 1); }
      }
      pay = payValues.length > 0 ? Math.max(...payValues.filter(n => n >= 100)) || 0 : 0;
    }
    if (pay > 0) employees.push({ name, age, pay, type: pay >= hceThreshold ? 'HCE' : 'NHCE' });
  }
  return employees.length > 0 ? employees : null;
}

// Mirrors generateSyntheticCensus() in the advisor panel.
function generateSyntheticCensus(nhceCount, avgPay, avgAge, payLow, payHigh, hceNonOwnerCount, hceAvgPay, hceAvgAge) {
  let seed = (nhceCount * 7919 + Math.round(avgPay) * 31 + Math.round(avgAge) * 127 +
    (hceNonOwnerCount || 0) * 251 + Math.round(hceAvgPay || 0) * 13 + Math.round(hceAvgAge || 0) * 53) >>> 0;
  function seededRandom() {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed >>> 0) / 4294967296;
  }
  const employees = [];
  if (nhceCount > 0 && avgPay > 0) {
    const low = payLow || Math.round(avgPay * 0.6);
    const high = payHigh || Math.round(avgPay * 1.8);
    const mid75 = Math.round(low + (high - low) * 0.75);
    const payBuckets = [low, avgPay, mid75, high];
    const ageSpread = Math.max(5, Math.round((high - low) / avgPay * 8));
    const ageBuckets = [
      Math.max(21, avgAge - ageSpread),
      avgAge,
      Math.round(avgAge + ageSpread * 0.3),
      Math.min(64, avgAge + ageSpread),
    ];
    const quartileSize = Math.floor(nhceCount / 4);
    const remainder = nhceCount - (quartileSize * 4);
    for (let q = 0; q < 4; q++) {
      const count = quartileSize + (q < remainder ? 1 : 0);
      for (let j = 0; j < count; j++) {
        const payJitter = (seededRandom() - 0.5) * (payBuckets[q] * 0.05);
        const ageJitter = Math.round((seededRandom() - 0.5) * 3);
        employees.push({
          name: `NHCE-Q${q + 1}-${j + 1}`,
          age: Math.max(21, Math.min(64, ageBuckets[q] + ageJitter)),
          pay: Math.round(Math.max(15000, payBuckets[q] + payJitter)),
          type: 'NHCE',
        });
      }
    }
  }
  if (hceNonOwnerCount > 0 && hceAvgPay > 0) {
    for (let i = 0; i < hceNonOwnerCount; i++) {
      const ageJitter = Math.round((seededRandom() - 0.5) * 4);
      const payJitter = (seededRandom() - 0.5) * (hceAvgPay * 0.08);
      employees.push({
        name: `HCE-${i + 1}`,
        age: Math.max(25, Math.min(64, (hceAvgAge || 45) + ageJitter)),
        pay: Math.round(Math.max(hceAvgPay * 0.9, hceAvgPay + payJitter)),
        type: 'HCE',
      });
    }
  }
  return employees;
}

/**
 * Cross-test the Optimized design exactly as this builder prints it.
 * The _computed.crossTestPassed flag from an advisor-panel export is never
 * treated as a pass; it can only downgrade the result to a failure.
 * Returns a frozen { status: 'pass' | 'fail' | 'none', failingGroups, reason }.
 */
function crossTestIllustratedDesign(input, D) {
  const result = (status, failingGroups, reason) =>
    Object.freeze({ status, failingGroups: Object.freeze(failingGroups || []), reason: reason || '' });

  if (!(D.ownerComp > 0)) return result('none');

  const year = parseInt(D.year, 10);
  const limits = D.limits;
  const fallbackAge = input.nhceAvgAge || 38;
  let employees = parseCensusText(input.censusText, limits.hceThreshold, fallbackAge, year);
  if (!employees) {
    employees = generateSyntheticCensus(
      D.nhceCount, D.nhceCount > 0 ? D.nhceTotalComp / D.nhceCount : 0, fallbackAge,
      input.nhcePayLow || 0, input.nhcePayHigh || 0,
      input.hceNonOwnerCount || 0, input.hceAvgPay || 0, input.hceAvgAge || 45
    );
  }

  const excludable = input.excludableNhces || 0;
  let excludedCount = 0;
  const eligibleNhces = [];
  const nonOwnerHces = [];
  for (const e of employees) {
    const pay = Math.min(e.pay, limits.compCap401a17);
    if (e.type === 'HCE') { nonOwnerHces.push({ ...e, pay }); continue; }
    if (excludedCount < excludable) { excludedCount++; continue; }
    eligibleNhces.push({ ...e, pay });
  }

  const nhceRate = D.optNhceRate;
  const hceRate = (input.hceAllocRate !== null && input.hceAllocRate !== undefined)
    ? input.hceAllocRate
    : ((input.planDesignMode || 'maximize') === 'maximize' ? 0 : nhceRate);

  const participant = (p, allocation, isOwner) => ({
    name: p.name, age: p.age, pay: p.pay, isOwner,
    type: isOwner ? 'HCE' : p.type,
    allocRate: p.pay > 0 ? allocation / p.pay * 100 : 0,
    ebar: computeAdjEAR(allocation, p.pay, p.age),
  });

  const owners = [
    participant({ name: D.owner, age: D.ownerAge, pay: D.ownerComp }, D.optOwnerAlloc, true),
    ...D.additionalOwners.map((ao, i) =>
      participant({ name: ao.name, age: ao.age, pay: ao.comp }, D.optAdditionalAllocs[i] || 0, true)),
  ];
  const nhces = eligibleNhces.map(e => participant(e, Math.round(e.pay * nhceRate / 100), false));
  const hces = nonOwnerHces.map(e => participant(e, Math.round(e.pay * hceRate / 100), false));
  const all = [...owners, ...nhces, ...hces];
  const hceGroup = [...owners, ...hces];

  const totalHCEs = hceGroup.length;
  const totalNHCEs = nhces.length;

  let abPasses = true;
  if (totalHCEs > 0 && totalNHCEs > 0) {
    const avgHce = hceGroup.reduce((s, p) => s + p.allocRate, 0) / totalHCEs;
    const avgNhce = nhces.reduce((s, p) => s + p.allocRate, 0) / totalNHCEs;
    abPasses = (avgHce > 0 ? avgNhce / avgHce : 1.0) >= 0.70;
  }

  const failingGroups = [];
  for (const hce of hceGroup) {
    const rateGroup = all.filter(p => p.ebar >= hce.ebar - 0.001);
    let rpPasses = true;
    if (totalHCEs > 0 && totalNHCEs > 0) {
      const hcePct = rateGroup.filter(p => p.type === 'HCE' || p.isOwner).length / totalHCEs * 100;
      const nhcePct = rateGroup.filter(p => p.type === 'NHCE').length / totalNHCEs * 100;
      const ratio = hcePct > 0 ? nhcePct / hcePct : (nhcePct > 0 ? Infinity : 1.0);
      rpPasses = ratio >= 0.70;
    }
    if (!(rpPasses || abPasses)) failingGroups.push(String(hce.name || '').trim() || 'HCE');
  }

  // Gateway minimum: below 5%, NHCEs need at least 1/3 of the highest HCE rate.
  const maxHceRate = Math.max(0, ...hceGroup.map(p => p.allocRate));
  const gatewayMet = totalNHCEs === 0 || nhceRate >= 5.0 || nhceRate * 3 >= maxHceRate - 0.001;

  if (failingGroups.length > 0) return result('fail', failingGroups);
  if (!gatewayMet) return result('fail', [], 'The employee rate does not meet the gateway minimum (one third of the highest owner rate).');
  if (input._computed && input._computed.crossTestPassed === false) {
    return result('fail', [], 'The advisor panel reported a cross-test failure for this design.');
  }
  return result('pass');
}


// ═══════════════════════════════════════════════════════════════════
//  PDF GENERATION — exact V7 layout with dynamic data
// ═══════════════════════════════════════════════════════════════════

function generate(input, outputPath) {
  const D = computePlanData(input);
  const XT = crossTestIllustratedDesign(input, D);

  // Determine output path
  if (!outputPath) {
    const safeName = D.company.replace(/[^a-zA-Z0-9]/g, '_');
    outputPath = path.join(process.cwd(), `${safeName}_${D.year}_Illustration_V8.pdf`);
  }

  const fmt = (n) => {
    if (n < 0) return `-$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
    return `$${Math.round(n).toLocaleString('en-US')}`;
  };
  const fmtPct = (n) => `${n.toFixed(1)}%`;

  const W = 612, H = 792;
  const M = 40;
  const CW = W - 2 * M;

  const doc = new PDFDocument({
    size: 'letter',
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    info: {
      Title: `PlanForge Retirement Plan Illustration — ${D.company} ${D.year}`,
      Author: 'PlanForge Consulting',
    },
  });

  const stream = fs.createWriteStream(outputPath);
  doc.pipe(stream);

  // Register fonts
  Object.entries(FONTS).forEach(([key, fontPath]) => {
    const name = key === 'regular' ? 'Lato' : `Lato-${key.charAt(0).toUpperCase() + key.slice(1)}`;
    try { doc.registerFont(name, fontPath); } catch(e) {}
  });
  doc.registerFont('Lato-Bold', FONTS.bold);
  doc.registerFont('Lato-Light', FONTS.light);
  doc.registerFont('Lato-Medium', FONTS.medium);
  doc.registerFont('Lato-Semibold', FONTS.semibold);
  doc.registerFont('Lato-Black', FONTS.black);
  doc.registerFont('Lato-Heavy', FONTS.heavy);
  doc.registerFont('Lato-Italic', FONTS.italic);

  // ── Helpers (identical to V7) ──
  function rr(x, y, w, h, r, opts = {}) {
    doc.save();
    doc.roundedRect(x, y, w, h, r);
    if (opts.fill && opts.stroke) doc.fillAndStroke(opts.fill, opts.stroke);
    else if (opts.fill) doc.fill(opts.fill);
    else if (opts.stroke) doc.lineWidth(opts.lineWidth || 1).stroke(opts.stroke);
    doc.restore();
  }
  function centerText(text, x, y, w, font, size, color) {
    doc.font(font).fontSize(size).fillColor(color);
    const tw = doc.widthOfString(text);
    doc.text(text, x + (w - tw) / 2, y, { width: w, align: 'left', lineBreak: false });
  }
  function rightText(text, x, y, w, font, size, color) {
    doc.font(font).fontSize(size).fillColor(color);
    doc.text(text, x, y, { width: w, align: 'right', lineBreak: false });
  }


  // Returns the badge height. Only XT (computed once from the printed figures) decides the wording.
  function drawComplianceBadge(y) {
    const circX = M + 16, circY = y + 13;
    if (XT.status === 'pass') {
      rr(M, y, CW * 0.60, 26, 4, { fill: C.greenBg });
      doc.circle(circX, circY, 8).fill(C.green);
      doc.save();
      doc.lineWidth(1.8).lineCap('round').lineJoin('round');
      doc.moveTo(circX - 3.5, circY).lineTo(circX - 0.5, circY + 3).lineTo(circX + 4, circY - 3).stroke(C.white);
      doc.restore();
      doc.font('Lato-Bold').fontSize(9.5).fillColor(C.green);
      doc.text('Both plans pass all IRS nondiscrimination requirements.', M + 30, y + 7, { lineBreak: false });
      return 26;
    }

    const failed = XT.status === 'fail';
    const headline = failed
      ? 'Cross-test FAILED: the Optimized plan as illustrated does not satisfy IRS nondiscrimination requirements.'
      : 'Nondiscrimination testing was not run for this design.';
    const detail = failed
      ? [
          XT.failingGroups.length ? `Failing rate groups: ${XT.failingGroups.join(', ')}.` : '',
          XT.reason,
          'The design must be revised and retested before adoption.',
        ].filter(Boolean).join(' ')
      : 'Compliance must be confirmed before the plan is adopted.';
    const accent = failed ? C.red : C.gold;
    const textW = CW - 40;

    doc.font('Lato').fontSize(8);
    const detailH = doc.heightOfString(detail, { width: textW });
    const h = Math.max(26, 7 + 12 + detailH + 6);
    rr(M, y, CW, h, 4, { fill: failed ? '#FDECEA' : C.goldBg, stroke: accent, lineWidth: 0.8 });
    doc.circle(circX, circY, 8).fill(accent);
    doc.save();
    doc.lineWidth(1.8).lineCap('round');
    if (failed) {
      doc.moveTo(circX - 3, circY - 3).lineTo(circX + 3, circY + 3).stroke(C.white);
      doc.moveTo(circX + 3, circY - 3).lineTo(circX - 3, circY + 3).stroke(C.white);
    } else {
      doc.moveTo(circX, circY - 4).lineTo(circX, circY + 1).stroke(C.white);
      doc.circle(circX, circY + 4, 0.9).fill(C.white);
    }
    doc.restore();
    doc.font('Lato-Bold').fontSize(9).fillColor(accent);
    doc.text(headline, M + 30, y + 7, { width: textW, lineBreak: false });
    doc.font('Lato').fontSize(8).fillColor(C.darkGray);
    doc.text(detail, M + 30, y + 19, { width: textW, lineGap: 0 });
    return h;
  }

  // ═══════════════════════════════════════════════════════════════════
  //  PAGE 1 — THE MONEY PAGE (identical layout to V7)
  // ═══════════════════════════════════════════════════════════════════
  function drawPage1() {
    const colW = (CW - 20) / 2;
    const leftX = M;
    const rightX = M + colW + 20;

    // ── HEADER BAR ──
    const headerH = 68;
    doc.rect(0, 0, W, headerH).fill(C.navy);
    doc.rect(0, headerH, W, 4).fill(C.gold);

    doc.font('Lato-Bold').fontSize(11).fillColor(C.gold);
    doc.text('PLANFORGE CONSULTING', M, 14, { lineBreak: false });
    doc.font('Lato-Bold').fontSize(22).fillColor(C.white);
    doc.text('Retirement Plan Illustration', M, 32, { lineBreak: false });

    rightText(D.company, M, 18, CW, 'Lato-Bold', 16, C.white);
    rightText(`${D.year} Plan Year`, M, 40, CW, 'Lato', 11, C.white);

    // ── OWNER INFO STRIP ──
    const stripY = headerH + 4 + 10;
    rr(M, stripY, CW, 44, 4, { fill: C.lightGray, stroke: C.borderGray, lineWidth: 0.8 });
    doc.rect(M, stripY, 4, 44).fill(C.gold);

    doc.font('Lato-Semibold').fontSize(11).fillColor(C.darkGray);
    doc.text(`Owner: ${D.owner} (age ${D.ownerAge})`, M + 14, stripY + 8, { lineBreak: false });
    doc.font('Lato').fontSize(10);
    doc.text(`${D.eligible} eligible employees  |  ${D.nhceCount} non-owner employees`, M + 14, stripY + 24, { lineBreak: false });
    doc.font('Lato-Semibold').fontSize(11).fillColor(C.darkGray);
    doc.text(`Compensation: $${D.ownerComp.toLocaleString()}`, CW / 2 + M, stripY + 8, { lineBreak: false });

    // ── VOLUNTARY NOTE ──
    const volY = stripY + 50;
    rr(M, volY, CW, 22, 4, { fill: '#F0F4FA' });
    centerText('All employer contributions shown are voluntary and discretionary — there is no required contribution under this strategy.',
      M, volY + 5, CW, 'Lato-Italic', 8.5, C.navy);

    // ── COLUMN CARDS ──
    const cardTop = volY + 30;
    const cardH = 388;

    // ── STANDARD CARD (left) ──
    rr(leftX, cardTop, colW, cardH, 6, { fill: C.white, stroke: C.borderGray, lineWidth: 1.2 });
    doc.save();
    doc.roundedRect(leftX, cardTop, colW, 38, 6).clip();
    doc.rect(leftX, cardTop, colW, 38).fill(C.navy);
    doc.restore();
    doc.rect(leftX, cardTop + 26, colW, 12).fill(C.navy);
    centerText('PLANFORGE STANDARD', leftX, cardTop + 11, colW, 'Lato-Bold', 13, C.white);

    let cy = cardTop + 46;
    centerText('Reward Your Team, Not the IRS', leftX, cy, colW, 'Lato-Italic', 9, C.medGray);
    cy += 20;
    centerText(fmt(D.stdTotalTaxSavings), leftX, cy, colW, 'Lato-Black', 34, C.green);
    cy += 36;
    centerText('in tax savings', leftX, cy, colW, 'Lato-Semibold', 9.5, C.green);

    cy += 16;
    doc.moveTo(leftX + 16, cy).lineTo(leftX + colW - 16, cy).lineWidth(0.5).stroke(C.borderGray);

    cy += 8;
    const lx = leftX + 16;
    const rx = leftX + colW - 16;
    const lineH = 17;
    const stdItems = [
      [`Total Profit Share (${D.stdRate}% flat)`, fmt(D.stdTotalPS), C.darkGray],
      ["Owner's Retained Share", `(${fmt(D.stdOwnersRetained)})`, C.navy],
      ['Tax Deductions (30%)', `(${fmt(D.stdTaxSavings)})`, C.darkGray],
      ['SECURE 2.0 Credits', `(${fmt(D.stdSecureCredits)})`, C.green],
      [D.forfeitures > 0 ? 'Forfeitures (actual)' : 'Forfeitures', D.forfeitures > 0 ? `(${fmt(D.forfeitures)})` : '$0', C.darkGray],
    ];
    for (const [label, val, valColor] of stdItems) {
      doc.font('Lato').fontSize(9).fillColor(C.darkGray);
      doc.text(label, lx, cy, { lineBreak: false });
      rightText(val, lx, cy, rx - lx, 'Lato-Semibold', 9, valColor);
      cy += lineH;
    }

    cy += 6;
    rr(lx - 4, cy - 2, colW - 24, 24, 3, { fill: C.greenBg });
    doc.font('Lato-Bold').fontSize(10).fillColor(C.darkGray);
    doc.text('Net Cost to Business', lx, cy + 4, { lineBreak: false });
    rightText(fmt(D.stdNetCost), lx, cy + 1, rx - lx, 'Lato-Bold', 14, C.green);

    cy += 34;
    doc.moveTo(leftX + 16, cy).lineTo(leftX + colW - 16, cy).lineWidth(0.5).stroke(C.borderGray);
    cy += 8;
    centerText('vs 3% Safe Harbor (Typical Strategy)', leftX, cy, colW, 'Lato', 8, C.medGray);
    cy += 16;
    centerText(`Save ${fmt(D.stdSavings)}`, leftX, cy, colW, 'Lato-Bold', 20, C.green);
    cy += 24;
    centerText(`${D.stdSavPct}% less than a typical plan`, leftX, cy, colW, 'Lato-Semibold', 9.5, C.green);

    // ── OPTIMIZED CARD (right) ──
    rr(rightX, cardTop, colW, cardH, 6, { fill: C.white, stroke: C.gold, lineWidth: 1.8 });
    doc.save();
    doc.roundedRect(rightX, cardTop, colW, 38, 6).clip();
    doc.rect(rightX, cardTop, colW, 38).fill(C.gold);
    doc.restore();
    doc.rect(rightX, cardTop + 26, colW, 12).fill(C.gold);
    centerText('PLANFORGE OPTIMIZED', rightX, cardTop + 11, colW, 'Lato-Bold', 13, C.white);

    cy = cardTop + 46;
    centerText('More for You. Less for Uncle Sam.', rightX, cy, colW, 'Lato-Italic', 9, C.medGray);
    cy += 20;
    centerText(fmt(D.optTotalTaxSavings), rightX, cy, colW, 'Lato-Black', 34, C.green);
    cy += 36;
    centerText('in tax savings', rightX, cy, colW, 'Lato-Semibold', 9.5, C.green);

    cy += 16;
    doc.moveTo(rightX + 16, cy).lineTo(rightX + colW - 16, cy).lineWidth(0.5).stroke(C.borderGray);

    cy += 8;
    const lx2 = rightX + 16;
    const rx2 = rightX + colW - 16;
    const optItems = [
      ['Total Profit Share', fmt(D.optTotalPS), C.darkGray],
      ["Owner's Retained Share", `(${fmt(D.optOwnersRetained)})`, C.gold],
      ['Tax Deductions (30%)', `(${fmt(D.optTaxSavings)})`, C.darkGray],
      ['SECURE 2.0 Credits', `(${fmt(D.optSecureCredits)})`, C.green],
      [D.forfeitures > 0 ? 'Forfeitures (actual)' : 'Forfeitures', D.forfeitures > 0 ? `(${fmt(D.forfeitures)})` : '$0', C.darkGray],
    ];
    for (const [label, val, valColor] of optItems) {
      doc.font('Lato').fontSize(9).fillColor(C.darkGray);
      doc.text(label, lx2, cy, { lineBreak: false });
      rightText(val, lx2, cy, rx2 - lx2, 'Lato-Semibold', 9, valColor);
      cy += lineH;
    }

    cy += 6;
    rr(lx2 - 4, cy - 2, colW - 24, 24, 3, { fill: C.greenBg });
    doc.font('Lato-Bold').fontSize(10).fillColor(C.darkGray);
    doc.text('Net Cost to Business', lx2, cy + 4, { lineBreak: false });
    rightText(fmt(D.optNetCost), lx2, cy + 1, rx2 - lx2, 'Lato-Bold', 14, C.green);

    cy += 34;
    doc.moveTo(rightX + 16, cy).lineTo(rightX + colW - 16, cy).lineWidth(0.5).stroke(C.borderGray);
    cy += 8;
    centerText(`vs ${D.optNhceRate}% Safe Harbor (Typical Strategy)`, rightX, cy, colW, 'Lato', 8, C.medGray);
    cy += 16;
    centerText(`Save ${fmt(D.optSavings)}`, rightX, cy, colW, 'Lato-Bold', 20, C.green);
    cy += 22;
    centerText(`${D.optSavPct}% less than a typical plan`, rightX, cy, colW, 'Lato-Semibold', 9.5, C.green);
    cy += 14;
    centerText(`+ ${fmt(D.optOwnersRetained)} to Owner's retirement`, rightX, cy, colW, 'Lato-Semibold', 9.5, C.gold);

    // ── UPGRADE CALLOUT BANNER ──
    const bannerY = cardTop + cardH + 14;
    const bannerH = 48;
    rr(M, bannerY, CW, bannerH, 6, { fill: C.navy });

    if (D.optNetCost <= D.stdNetCost) {
      centerText('LOWER COST + MORE RETIREMENT SAVINGS', M, bannerY + 9, CW, 'Lato-Semibold', 10, C.lightNavy);
      centerText(`Save ${fmt(Math.abs(D.upgradeCostDiff))} more AND get +${fmt(D.upgradeAllocDiff)} in owner retirement`, M, bannerY + 27, CW, 'Lato-Bold', 14, C.gold);
    } else {
      centerText(`FOR JUST ${fmt(D.upgradeCostDiff)} MORE IN NET COST`, M, bannerY + 9, CW, 'Lato-Semibold', 10, C.lightNavy);
      centerText(`Owners get +${fmt(D.upgradeAllocDiff)} more in retirement savings`, M, bannerY + 27, CW, 'Lato-Bold', 16, C.gold);
    }

    // ── IRS COMPLIANCE BADGE ──
    const compY = bannerY + bannerH + 10;
    const compH = drawComplianceBadge(compY);

    // ── TYPICAL STRATEGY EXPLAINER ──
    const noteY = compY + compH + 8;
    doc.font('Lato-Semibold').fontSize(8.5).fillColor(C.darkGray);
    doc.text('What is the "Typical Strategy"?', M, noteY, { lineBreak: false });
    doc.font('Lato').fontSize(7.5).fillColor(C.medGray);
    doc.text('A 3% safe harbor plan is the most common retirement plan strategy. All contributions are immediately 100% vested, with no forfeitures and no SECURE 2.0 credit optimization.', M, noteY + 12, { width: CW, lineGap: 1.5 });
    doc.text('PlanForge uses the same contribution rate but leverages SECURE 2.0 tax credits, vesting schedules, and strategic plan design to dramatically lower your tax bill.', M, noteY + 32, { width: CW, lineGap: 1.5 });
    doc.text('The Optimized plan goes further — cross-testing allows ownership to receive significantly higher allocations while employees still receive a competitive contribution.', M, noteY + 52, { width: CW, lineGap: 1.5 });

    // ── FOOTER ──
    doc.font('Lato-Italic').fontSize(7.5).fillColor(C.medGray);
    doc.text('PlanForge Consulting  |  Illustration Only, Not Tax or Legal Advice', M, H - 26, { lineBreak: false });
    rightText('Page 1 of 2', M, H - 26, CW, 'Lato-Italic', 7.5, C.medGray);
  }


  // ═══════════════════════════════════════════════════════════════════
  //  PAGE 2 — PLAN DETAILS (identical layout to V7)
  // ═══════════════════════════════════════════════════════════════════
  function drawPage2() {
    const headerH = 54;
    doc.rect(0, 0, W, headerH).fill(C.navy);
    doc.rect(0, headerH, W, 4).fill(C.gold);

    doc.font('Lato-Bold').fontSize(10).fillColor(C.gold);
    doc.text('PLANFORGE CONSULTING', M, 8, { lineBreak: false });
    doc.font('Lato-Bold').fontSize(17).fillColor(C.white);
    doc.text(`${D.company} — Plan Details`, M, 26, { lineBreak: false });
    rightText(`${D.year} Plan Year`, M, 22, CW, 'Lato', 10, C.white);

    let cy = headerH + 4 + 14;

    // ── HOW IT WORKS ──
    doc.font('Lato-Bold').fontSize(11).fillColor(C.navy);
    doc.text('HOW IT WORKS', M, cy, { lineBreak: false });
    doc.moveTo(M, cy + 14).lineTo(M + doc.widthOfString('HOW IT WORKS'), cy + 14).lineWidth(1.5).stroke(C.navy);
    cy += 20;

    doc.font('Lato-Bold').fontSize(9.5).fillColor(C.darkGray);
    doc.text('PlanForge Standard', M, cy, { lineBreak: false });
    cy += 13;
    doc.font('Lato').fontSize(8.5).fillColor(C.medGray);
    doc.text(`A voluntary ${D.stdRate}% flat profit sharing plan — the same rate as a safe harbor, but designed to maximize SECURE 2.0 tax credits and vesting-based forfeitures. The result: your plan pays for itself while lowering your tax bill. No contribution is ever required.`, M + 10, cy, { width: CW - 20, lineGap: 1.5 });
    cy += 36;

    doc.font('Lato-Bold').fontSize(9.5).fillColor(C.darkGray);
    doc.text('PlanForge Optimized', M, cy, { lineBreak: false });
    cy += 13;
    doc.font('Lato').fontSize(8.5).fillColor(C.medGray);
    doc.text(`A voluntary cross-tested profit sharing plan. ${D.ownerFirst} receives up to the IRS maximum ($${D.limits.additions415c.toLocaleString()} in ${D.year}) while employees receive a competitive ${D.optNhceRate}% contribution. The owner's retained share goes directly into their retirement account — it is not a business expense.`, M + 10, cy, { width: CW - 20, lineGap: 1.5 });
    cy += 34;

    // ── FINANCIAL IMPACT COMPARISON ──
    doc.font('Lato-Bold').fontSize(11).fillColor(C.navy);
    doc.text('FINANCIAL IMPACT COMPARISON', M, cy, { lineBreak: false });
    doc.moveTo(M, cy + 14).lineTo(M + doc.widthOfString('FINANCIAL IMPACT COMPARISON'), cy + 14).lineWidth(1.5).stroke(C.navy);
    cy += 20;

    const tc1 = M + 8;
    const tc2 = M + CW * 0.36;
    const tc3 = M + CW * 0.56;
    const tc4 = M + CW * 0.78;
    const tcW = CW * 0.20;

    rr(M, cy - 4, CW, 20, 3, { fill: C.navy });
    centerText('TYPICAL', tc2, cy, tcW, 'Lato-Bold', 8, C.white);
    centerText('STANDARD', tc3, cy, tcW, 'Lato-Bold', 8, C.white);
    centerText('OPTIMIZED', tc4, cy, tcW, 'Lato-Bold', 8, C.white);

    cy += 20;
    rr(M, cy - 3, CW, 16, 0, { fill: '#FAFAFA' });
    centerText(`${D.stdRate}% Safe Harbor`, tc2, cy - 1, tcW, 'Lato-Italic', 7, C.medGray);
    centerText(`${D.stdRate}% Flat PS`, tc3, cy - 1, tcW, 'Lato-Italic', 7, C.medGray);
    centerText('Cross-Tested', tc4, cy - 1, tcW, 'Lato-Italic', 7, C.medGray);
    cy += 16;

    const rowH = 17;
    const vsRows = [
      ['Total Profit Share', fmt(D.typTotalPS), fmt(D.stdTotalPS), fmt(D.optTotalPS)],
      ["Less: Owner's Retained", `(${fmt(D.typOwnersRetained)})`, `(${fmt(D.stdOwnersRetained)})`, `(${fmt(D.optOwnersRetained)})`],
      ['Less: Tax Deductions (30%)', `(${fmt(D.typTaxSavings)})`, `(${fmt(D.stdTaxSavings)})`, `(${fmt(D.optTaxSavings)})`],
      ['Less: SECURE 2.0 Credits', '$0', `(${fmt(D.stdSecureCredits)})`, `(${fmt(D.optSecureCredits)})`],
      ['Less: Forfeitures', '$0', D.forfeitures > 0 ? `(${fmt(D.forfeitures)})` : '$0', D.forfeitures > 0 ? `(${fmt(D.forfeitures)})` : '$0'],
      ['Net Cost', fmt(D.typNetCost), fmt(D.stdNetCost), fmt(D.optNetCost)],
    ];

    vsRows.forEach(([label, tv, sv, ov], i) => {
      const isNetCost = label === 'Net Cost';
      if (i % 2 === 1 && !isNetCost) rr(M, cy - 3, CW, rowH, 0, { fill: '#FAFAFA' });
      if (isNetCost) { cy += 2; rr(M, cy - 4, CW, 20, 3, { fill: C.lightGray }); }

      doc.font(isNetCost ? 'Lato-Bold' : 'Lato').fontSize(isNetCost ? 9 : 8.5).fillColor(C.darkGray);
      doc.text(label, tc1, cy, { lineBreak: false });

      const vf = isNetCost ? 'Lato-Bold' : 'Lato-Semibold';
      const vs = isNetCost ? 9.5 : 8.5;
      centerText(tv, tc2, cy, tcW, vf, vs, isNetCost ? C.red : C.darkGray);
      centerText(sv, tc3, cy, tcW, vf, vs, isNetCost ? C.green : C.darkGray);
      centerText(ov, tc4, cy, tcW, vf, vs, isNetCost ? C.green : C.darkGray);
      cy += isNetCost ? 20 : rowH;
    });

    // Savings row
    cy += 2;
    rr(M, cy - 4, CW, 22, 3, { fill: C.greenBg });
    doc.font('Lato-Bold').fontSize(9).fillColor(C.green);
    doc.text('Your Savings vs Typical', tc1, cy, { lineBreak: false });
    centerText('—', tc2, cy - 1, tcW, 'Lato-Bold', 9.5, C.medGray);
    centerText(fmt(D.stdSavings), tc3, cy - 1, tcW, 'Lato-Bold', 10, C.green);
    centerText(fmt(D.optSavings), tc4, cy - 1, tcW, 'Lato-Bold', 10, C.green);

    // ── OWNER'S RETIREMENT SNAPSHOT ──
    cy += 32;
    doc.font('Lato-Bold').fontSize(11).fillColor(C.navy);
    doc.text("OWNER'S RETIREMENT SNAPSHOT", M, cy, { lineBreak: false });
    doc.moveTo(M, cy + 14).lineTo(M + doc.widthOfString("OWNER'S RETIREMENT SNAPSHOT"), cy + 14).lineWidth(1.5).stroke(C.navy);
    cy += 22;

    const snapCards = [
      { label: 'Typical', sub: `${D.stdRate}% Safe Harbor`, amount: D.typOwnersRetained, color: C.red, bgColor: '#FFF0F0', borderColor: '#FFCCCC' },
      { label: 'Standard', sub: `${D.stdRate}% Flat PS`, amount: D.stdOwnersRetained, color: C.navy, bgColor: '#F0F4FA', borderColor: '#C0D0E8' },
      { label: 'Optimized', sub: 'Cross-Tested', amount: D.optOwnersRetained, color: C.gold, bgColor: C.goldBg, borderColor: C.goldBorder },
    ];

    const snapW = (CW - 2 * 14) / 3;
    const snapH = 62;
    const multiplier = D.typOwnersRetained > 0 ? (D.optOwnersRetained / D.typOwnersRetained).toFixed(1) : '—';

    snapCards.forEach((card, i) => {
      const sx = M + i * (snapW + 14);
      const isOpt = card.label === 'Optimized';
      rr(sx, cy, snapW, snapH, 5, { fill: card.bgColor, stroke: card.borderColor, lineWidth: isOpt ? 2 : 1 });
      centerText(card.label, sx, cy + 8, snapW, 'Lato-Bold', 9, card.color);
      centerText(card.sub, sx, cy + 19, snapW, 'Lato-Italic', 7, C.medGray);
      centerText(fmt(card.amount), sx, cy + 33, snapW, 'Lato-Bold', 16, card.color);
      if (isOpt && multiplier !== '—') {
        const badgeW = 52, badgeH = 14;
        const badgeX = sx + snapW - badgeW - 6;
        const badgeY = cy + 4;
        rr(badgeX, badgeY, badgeW, badgeH, 7, { fill: C.gold });
        centerText(`${multiplier}x MORE`, badgeX, badgeY + 3, badgeW, 'Lato-Bold', 7, C.white);
      }
    });

    cy += snapH + 8;
    // Use gender-neutral language since we don't know the owner's pronouns
    const pronoun = 'their';
    rr(M, cy, CW, 22, 4, { fill: C.goldBg, stroke: C.goldBorder, lineWidth: 0.8 });
    const snapNote = `With PlanForge Optimized, ${D.ownerFirst} receives ${fmt(D.optOwnersRetained)} — that's ${fmt(D.optOwnersRetained - D.typOwnersRetained)} more than a typical plan, deposited directly into ${pronoun} retirement account.`;
    doc.font('Lato-Semibold').fontSize(8).fillColor(C.darkGray);
    doc.text(snapNote, M + 10, cy + 6, { width: CW - 20, lineBreak: true });

    // ── RATE SENSITIVITY ──
    cy += 30;
    doc.font('Lato-Bold').fontSize(11).fillColor(C.navy);
    doc.text('WHAT IF WE ADJUST THE EMPLOYEE RATE?', M, cy, { lineBreak: false });
    doc.moveTo(M, cy + 14).lineTo(M + doc.widthOfString('WHAT IF WE ADJUST THE EMPLOYEE RATE?'), cy + 14).lineWidth(1.5).stroke(C.navy);
    cy += 22;

    doc.font('Lato').fontSize(8.5).fillColor(C.medGray);
    doc.text('Changing the employee rate adjusts the owner\'s allocation and net cost. Below 5%, the gateway test caps the owner at 3x the employee rate.', M, cy, { width: CW, lineGap: 1.5 });
    cy += 20;

    const rates = [1.0, 2.0, 3.0, 4.0, 5.0];
    const boxW = (CW - 4 * 10) / 5;

    rates.forEach((rate, i) => {
      const bx = M + i * (boxW + 10);
      const calc = D.calcAtRate(rate);
      const typ = D.calcTypicalAtRate(rate);
      const savings = typ.net - calc.net;
      const fee = Math.round(savings * D.FEE_PCT);
      const isCurrent = rate === D.optNhceRate;
      const boxH = 88;

      if (isCurrent) {
        rr(bx, cy, boxW, boxH, 4, { fill: C.goldBg, stroke: C.gold, lineWidth: 1.5 });
      } else {
        rr(bx, cy, boxW, boxH, 4, { fill: C.lightGray, stroke: C.borderGray });
      }

      centerText(`${fmtPct(rate)} NHCE`, bx, cy + 5, boxW, 'Lato-Bold', 9, C.darkGray);
      centerText(`Owner: ${fmt(calc.ownerAllocation)}`, bx, cy + 18, boxW, 'Lato', 7.5, C.medGray);

      const netY = cy + 33;
      centerText('Net Cost', bx, netY, boxW, 'Lato', 7, C.medGray);
      centerText(fmt(calc.net), bx, netY + 10, boxW, 'Lato-Bold', 11, isCurrent ? C.gold : C.darkGray);
      centerText(`Optimized Fee: ${fmt(fee)}`, bx, netY + 24, boxW, 'Lato', 6.5, C.medGray);
      centerText(`Saves ${fmt(savings - fee)}`, bx, netY + 34, boxW, 'Lato-Bold', 7, C.green);

      if (isCurrent) {
        const labelY = cy + boxH + 4;
        const barW = 30;
        doc.moveTo(bx + (boxW - barW) / 2, labelY).lineTo(bx + (boxW + barW) / 2, labelY).lineWidth(2).stroke(C.gold);
        centerText('CURRENT', bx, labelY + 4, boxW, 'Lato-Bold', 7.5, C.gold);
      }
    });

    // ── FORFEITURE BENEFIT ──
    cy += 110;
    doc.font('Lato-Bold').fontSize(11).fillColor(C.navy);
    doc.text('FORFEITURE BENEFIT', M, cy, { lineBreak: false });
    doc.moveTo(M, cy + 14).lineTo(M + doc.widthOfString('FORFEITURE BENEFIT'), cy + 14).lineWidth(1.5).stroke(C.navy);
    cy += 20;

    rr(M, cy, CW, 30, 4, { fill: C.lightGray });
    doc.rect(M, cy, 4, 30).fill(C.gold);
    doc.font('Lato').fontSize(8.5).fillColor(C.darkGray);

    if (D.forfeitures > 0) {
      doc.text('Employees who leave before fully vested forfeit their unvested balance, reducing future costs.', M + 14, cy + 4, { lineBreak: false });
      doc.text('Actual forfeitures from departed employees:', M + 14, cy + 17, { lineBreak: false });
      doc.font('Lato-Bold').fontSize(9.5).fillColor(C.gold);
      doc.text(fmt(D.forfeitures), M + 226, cy + 16, { lineBreak: false });
      doc.font('Lato').fontSize(8).fillColor(C.medGray);
      doc.text('(already included in Net Cost)', M + 280, cy + 17, { lineBreak: false });
    } else {
      doc.text('Employees who leave before fully vested forfeit their unvested balance, reducing future plan costs.', M + 14, cy + 4, { lineBreak: false });
      doc.text('Forfeiture estimates will be available after the first plan year based on actual turnover.', M + 14, cy + 17, { lineBreak: false });
    }

    // ── DISCLAIMER ──
    const discY = H - 68;
    doc.font('Lato-Italic').fontSize(6).fillColor(C.medGray);
    const discLines = [
      'This illustration is based on current census data and IRS limits for the plan year shown. Actual results may vary based on final compensation, employee changes, and plan amendments.',
      'This is not tax or legal advice. Consult your tax advisor and ERISA counsel. All contributions are voluntary and discretionary. SECURE 2.0 credits subject to eligibility requirements.',
      `Forfeitures reflect ${D.forfeitures > 0 ? 'actual departed employees' : 'estimated turnover'}. "Typical Strategy" assumes a ${D.stdRate}% safe harbor with immediate vesting, no forfeitures, no SECURE credits. Tax rate: ${Math.round(D.taxRate * 100)}%.`,
      "Owner's retained share is not a business expense — it goes directly into the owner's retirement account and is deducted from net cost.",
    ];
    discLines.forEach((line, i) => {
      doc.text(line, M, discY + i * 10, { width: CW, lineGap: 0 });
    });

    // ── FOOTER ──
    doc.font('Lato-Italic').fontSize(7.5).fillColor(C.medGray);
    doc.text('PlanForge Consulting  |  Illustration Only, Not Tax or Legal Advice', M, H - 22, { lineBreak: false });
    rightText('Page 2 of 2', M, H - 22, CW, 'Lato-Italic', 7.5, C.medGray);
  }

  // ── Build ──
  drawPage1();
  doc.addPage();
  drawPage2();
  doc.end();

  return new Promise((resolve, reject) => {
    stream.on('finish', () => {
      console.log(`PDF saved to: ${outputPath}`);
      console.log(`\n=== V8 KEY FIGURES (${D.company} ${D.year}) ===`);
      console.log(`  Owner: ${D.owner} (age ${D.ownerAge}), Comp: ${fmt(D.ownerComp)}`);
      console.log(`  ${D.eligible} eligible, ${D.nhceCount} NHCEs`);
      console.log(`\n  STANDARD (${D.stdRate}% flat):`);
      console.log(`    Total PS: ${fmt(D.stdTotalPS)} | Owners: ${fmt(D.stdOwnersRetained)}`);
      console.log(`    Tax Savings: ${fmt(D.stdTotalTaxSavings)} | Net: ${fmt(D.stdNetCost)}`);
      console.log(`\n  OPTIMIZED (cross-tested, ${D.optNhceRate}% NHCE):`);
      console.log(`    Total PS: ${fmt(D.optTotalPS)} | Owners: ${fmt(D.optOwnersRetained)}`);
      console.log(`    Tax Savings: ${fmt(D.optTotalTaxSavings)} | Net: ${fmt(D.optNetCost)}`);
      console.log(`\n  Savings vs Typical: Std ${fmt(D.stdSavings)} | Opt ${fmt(D.optSavings)}`);
      resolve(outputPath);
    });
    stream.on('error', reject);
  });
}


// ═══════════════════════════════════════════════════════════════════
//  CLI ENTRY POINT
// ═══════════════════════════════════════════════════════════════════

if (require.main === module) {
  const inputFile = process.argv[2];
  const outputFile = process.argv[3];

  if (!inputFile) {
    console.error('Usage: node build_illustration_v8.js <input.json> [output.pdf]');
    console.error('');
    console.error('Input JSON should match the advisor panel export format:');
    console.error('  {');
    console.error('    "bizName": "Company Name",');
    console.error('    "firstName": "Owner", "lastName": "Name",');
    console.error('    "ownerAge": 55, "ownerSalary": 275000, "ownerK1": 0,');
    console.error('    "nhceCount": 20, "nhceAvgPay": 55000,');
    console.error('    "secureYear": 2, "forfeitures": 15000,');
    console.error('    "year": "2026", "taxRate": 0.30,');
    console.error('    "entityType": "S-Corp",');
    console.error('    "optOwnerAlloc": 70000, "optNhceRate": 5,');
    console.error('    "secureCredits": 19000');
    console.error('  }');
    process.exit(1);
  }

  const input = JSON.parse(fs.readFileSync(inputFile, 'utf-8'));
  generate(input, outputFile)
    .then(() => process.exit(0))
    .catch(err => { console.error(err); process.exit(1); });
}


// ── Module Export ──────────────────────────────────────────────────
module.exports = { generate, computePlanData };
