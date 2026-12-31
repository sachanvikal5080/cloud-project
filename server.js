const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const MONTH_HOURS = 720;
const TARGET_UTILIZATION = 0.70;
const MIN_INSTANCES = 1;
const SCALE_UP_DELAY_HOURS = 1;
const TIERS = [
  { name: 'Small', vcpu: 2, memoryGb: 4, ratePerHour: 4, capacityRps: 100 },
  { name: 'Medium', vcpu: 4, memoryGb: 8, ratePerHour: 8, capacityRps: 200 },
  { name: 'Large', vcpu: 8, memoryGb: 16, ratePerHour: 16, capacityRps: 400 }
];
const RATES = Object.freeze({
  targetUtilization: TARGET_UTILIZATION,
  minimumInstances: MIN_INSTANCES,
  scaleUpDelayHours: SCALE_UP_DELAY_HOURS,
  monthHours: MONTH_HOURS,
  reservedDiscount: 0.40,
  paas: { ratePerHour: 6, capacityRps: 150 },
  saasPerUserMonth: 150,
  onPremise: { upfront: 240000, amortizationMonths: 36, monthlyPowerAndUpkeep: 3000, capacityRps: 400 },
  storagePerGbMonth: 2,
  dataOutPerGb: 5,
  iaasTiers: TIERS
});

const TEMPLATES = {
  'college-erp': [12, 8, 5, 4, 5, 9, 22, 42, 61, 68, 72, 70, 52, 66, 74, 69, 57, 49, 43, 35, 27, 20, 16, 13],
  'food-delivery': [18, 12, 8, 5, 4, 5, 8, 12, 18, 25, 37, 49, 61, 56, 43, 38, 45, 61, 78, 91, 85, 66, 43, 28]
};

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon' };
const localScenarios = new Map();
const supabaseSecret = () => process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const usingSupabase = Boolean(process.env.SUPABASE_URL && supabaseSecret());

function sendJson(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

function parseBody(req, maxBytes = 128 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > maxBytes) reject(new Error('Request body is too large.'));
    });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); }
      catch { reject(new Error('Request body must be valid JSON.')); }
    });
    req.on('error', reject);
  });
}

function clampNumber(value, name, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new Error(`${name} must be between ${min} and ${max}.`);
  }
  return number;
}

function normalizeWorkload(raw = {}) {
  const users = clampNumber(raw.users ?? 40, 'Users', 1, 1000000);
  const storageGb = clampNumber(raw.storageGb ?? 100, 'Storage', 0, 10000000);
  const dataOutGb = clampNumber(raw.dataOutGb ?? 250, 'Data out', 0, 10000000);
  let traffic;
  let template = raw.template || 'college-erp';
  if (Array.isArray(raw.traffic)) {
    if (raw.traffic.length !== 24) throw new Error('Traffic must contain exactly 24 hourly requests-per-second values.');
    traffic = raw.traffic.map((value, index) => clampNumber(value, `Hour ${index}`, 0, 10000000));
    template = 'custom';
  } else if (TEMPLATES[template]) {
    traffic = [...TEMPLATES[template]];
  } else {
    throw new Error('Choose a supported traffic template or provide 24 traffic values.');
  }
  return {
    users, traffic, template, storageGb, dataOutGb,
    osControl: Boolean(raw.osControl),
    onCampus: Boolean(raw.onCampus),
    sharedRequirements: Boolean(raw.sharedRequirements)
  };
}

function simulateScaling(traffic, capacityRps, initialInstances = MIN_INSTANCES) {
  const perInstanceTargetRps = capacityRps * TARGET_UTILIZATION;
  let active = Math.max(MIN_INSTANCES, initialInstances);
  const hours = [];
  for (let hour = 0; hour < traffic.length; hour += 1) {
    const requestsPerSecond = traffic[hour];
    const desired = Math.max(MIN_INSTANCES, Math.ceil(requestsPerSecond / perInstanceTargetRps));
    const serving = active;
    const breached = requestsPerSecond > serving * perInstanceTargetRps;
    hours.push({ hour, requestsPerSecond, neededInstances: desired, provisionedInstances: serving, breached });
    if (desired > serving) active = desired;
    else active = desired;
  }
  const peakNeeded = Math.max(MIN_INSTANCES, ...hours.map(item => item.neededInstances));
  const instanceHours = hours.reduce((sum, item) => sum + item.provisionedInstances, 0);
  const fixedPeakInstanceHours = peakNeeded * traffic.length;
  const wastePercent = fixedPeakInstanceHours ? Math.round((1 - instanceHours / fixedPeakInstanceHours) * 100) : 0;
  return {
    hours, peakNeeded, instanceHours,
    wastePercent: Math.max(0, wastePercent),
    fixedPeakInstanceHours,
    breachHours: hours.filter(item => item.breached).map(item => item.hour)
  };
}

function moneyParts(compute, storage, transfer) {
  return { compute: roundMoney(compute), storage: roundMoney(storage), transfer: roundMoney(transfer), total: roundMoney(compute + storage + transfer) };
}
function roundMoney(value) { return Math.round(value * 100) / 100; }

function estimateWorkload(raw) {
  const workload = normalizeWorkload(raw);
  const maxRequests = Math.max(...workload.traffic);
  const storageCost = workload.storageGb * 2;
  const transferCost = workload.dataOutGb * 5;
  const iaasOptions = TIERS.map(tier => {
    const simulation = simulateScaling(workload.traffic, tier.capacityRps);
    const compute = simulation.instanceHours * tier.ratePerHour * 30;
    return { tier, simulation, compute, monthly: compute + storageCost + transferCost };
  });
  const bestIaas = [...iaasOptions].sort((a, b) => a.monthly - b.monthly)[0];
  const selectedTier = bestIaas.tier;
  const selectedScaling = bestIaas.simulation;
  const reservedPeakCount = Math.max(MIN_INSTANCES, Math.ceil(maxRequests / (selectedTier.capacityRps * TARGET_UTILIZATION)));
  const reservedCompute = reservedPeakCount * selectedTier.ratePerHour * MONTH_HOURS * (1 - RATES.reservedDiscount);
  const paasScaling = simulateScaling(workload.traffic, RATES.paas.capacityRps);
  const paasCompute = paasScaling.instanceHours * RATES.paas.ratePerHour * 30;
  const onPremMonthly = RATES.onPremise.upfront / RATES.onPremise.amortizationMonths + RATES.onPremise.monthlyPowerAndUpkeep;
  const onPremBreaches = workload.traffic.map((requestsPerSecond, hour) => requestsPerSecond > RATES.onPremise.capacityRps * TARGET_UTILIZATION ? hour : null).filter(hour => hour !== null);

  const costs = {
    'IaaS on-demand': { ...moneyParts(bestIaas.compute, storageCost, transferCost), details: `Elastic ${selectedTier.name} VMs (${selectedTier.vcpu} vCPU, ${selectedTier.memoryGb} GB); ${selectedScaling.instanceHours * 30} monthly provisioned instance-hours at ₹${selectedTier.ratePerHour}/hour.` },
    'Reserved IaaS': { ...moneyParts(reservedCompute, storageCost, transferCost), details: `${reservedPeakCount} reserved ${selectedTier.name} VM(s), billed for all 720 hours at 40% off.` },
    PaaS: { ...moneyParts(paasCompute, storageCost, transferCost), details: `Elastic app instances at ₹6/hour, 150 req/s capacity each.` },
    SaaS: { ...moneyParts(workload.users * RATES.saasPerUserMonth, storageCost, transferCost), details: `${workload.users} users at ₹150 per user-month; unlimited SaaS capacity.` },
    'On-premise': { ...moneyParts(onPremMonthly, storageCost, transferCost), details: `₹2,40,000 spread over 36 months, plus ₹3,000 monthly power and upkeep; one VM Large equivalent.` }
  };
  const fixedPeakCompute = selectedScaling.peakNeeded * selectedTier.ratePerHour * 24 * 30;
  const elasticMoneySaved = Math.max(0, fixedPeakCompute - bestIaas.compute);
  const monthlyCloud = costs['IaaS on-demand'].total;
  const onPremRecurring = RATES.onPremise.monthlyPowerAndUpkeep + storageCost + transferCost;
  const denominator = monthlyCloud - onPremRecurring;
  const breakEvenMonth = denominator > 0 ? Math.ceil(RATES.onPremise.upfront / denominator) : null;
  const breakEven = {
    month: breakEvenMonth && breakEvenMonth <= 120 ? breakEvenMonth : null,
    cloudMonthlyCost: monthlyCloud,
    months: Array.from({ length: 36 }, (_, index) => {
      const month = index + 1;
      return { month, cloud: roundMoney(monthlyCloud * month), onPremise: roundMoney(RATES.onPremise.upfront + onPremRecurring * month) };
    })
  };
  const mixedPlan = optimizeMixedPlan(selectedTier, workload.traffic, storageCost, transferCost);
  const recommendations = recommend(workload);
  return {
    workload,
    parameters: { targetUtilization: TARGET_UTILIZATION, minimumInstances: MIN_INSTANCES, scaleUpDelayHours: SCALE_UP_DELAY_HOURS, monthHours: MONTH_HOURS },
    recommendation: recommendations,
    selectedIaasTier: { name: selectedTier.name, vcpu: selectedTier.vcpu, memoryGb: selectedTier.memoryGb, capacityRps: selectedTier.capacityRps, ratePerHour: selectedTier.ratePerHour },
    costs,
    elasticity: {
      hours: selectedScaling.hours,
      peakInstances: selectedScaling.peakNeeded,
      provisionedInstanceHours: selectedScaling.instanceHours,
      fixedPeakInstanceHours: selectedScaling.fixedPeakInstanceHours,
      overProvisioningWastePercent: selectedScaling.wastePercent,
      moneySavedVsFixedPeak: roundMoney(elasticMoneySaved),
      slaBreachHours: selectedScaling.breachHours,
      paasBreachHours: paasScaling.breachHours,
      onPremiseBreachHours: onPremBreaches
    },
    breakEven,
    mixedPlan,
    rateCard: RATES,
    note: 'Fictional ABES Cloud teaching rates. Monthly cloud capacity uses 720 hours; template traffic values are requests per second.'
  };
}

function optimizeMixedPlan(tier, traffic, storageCost, transferCost) {
  const maxDemand = Math.max(...traffic);
  const peakCount = Math.max(1, Math.ceil(maxDemand / (tier.capacityRps * TARGET_UTILIZATION)));
  const choices = [];
  for (let reserved = 0; reserved <= peakCount; reserved += 1) {
    let activeOnDemand = 0;
    let onDemandHours = 0;
    let breached = false;
    for (const rps of traffic) {
      const totalNeeded = Math.max(1, Math.ceil(rps / (tier.capacityRps * TARGET_UTILIZATION)));
      const extraNeeded = Math.max(0, totalNeeded - reserved);
      const servingOnDemand = activeOnDemand;
      if (rps > (reserved + servingOnDemand) * tier.capacityRps * TARGET_UTILIZATION) breached = true;
      onDemandHours += servingOnDemand;
      activeOnDemand = extraNeeded;
    }
    const reservedCompute = reserved * tier.ratePerHour * MONTH_HOURS * (1 - RATES.reservedDiscount);
    const onDemandCompute = onDemandHours * tier.ratePerHour * 30;
    choices.push({ reservedInstances: reserved, onDemandInstanceHours: onDemandHours, compute: reservedCompute + onDemandCompute, breached });
  }
  choices.sort((a, b) => a.compute - b.compute);
  const best = choices[0];
  return {
    reservedInstances: best.reservedInstances,
    onDemandInstanceHours: best.onDemandInstanceHours,
    monthly: moneyParts(best.compute, storageCost, transferCost),
    comparedOptions: choices.map(choice => ({ ...choice, compute: roundMoney(choice.compute) }))
  };
}

function recommend(workload) {
  let serviceModel;
  let serviceReason;
  if (workload.osControl) {
    serviceModel = 'IaaS';
    serviceReason = 'OS-level control is required, so virtual machines provide the needed access.';
  } else if (workload.users >= 1000 && workload.traffic.every(value => value <= 105)) {
    serviceModel = 'SaaS';
    serviceReason = 'A predictable workload with many users can keep operations simple with a ready-made SaaS service.';
  } else {
    serviceModel = 'PaaS';
    serviceReason = 'Without an OS-control requirement, a managed platform leaves more time for the application.';
  }
  let deploymentModel = 'Public cloud';
  let deploymentReason = 'Public cloud offers flexible capacity for the selected traffic pattern.';
  if (workload.onCampus && workload.traffic.some(value => value > 0)) {
    deploymentModel = 'Hybrid cloud';
    deploymentReason = 'Keep the on-campus data requirement in a private environment and use public capacity for elastic traffic.';
  } else if (workload.onCampus) {
    deploymentModel = 'Private cloud';
    deploymentReason = 'The on-campus data requirement calls for a private deployment.';
  } else if (workload.sharedRequirements) {
    deploymentModel = 'Community cloud';
    deploymentReason = 'Shared requirements across organizations suit a community cloud.';
  }
  return { serviceModel, serviceReason, deploymentModel, deploymentReason };
}

async function supabaseRequest(endpoint, options = {}) {
  const base = process.env.SUPABASE_URL.replace(/\/$/, '');
  const key = supabaseSecret();
  const authHeaders = key && key.startsWith('eyJ') ? { authorization: `Bearer ${key}` } : {};
  const response = await fetch(`${base}/rest/v1/${endpoint}`, {
    ...options,
    headers: {
      apikey: key,
      ...authHeaders,
      'content-type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (!response.ok) throw new Error(`Database request failed (${response.status}).`);
  if (response.status === 204) return null;
  return response.json();
}

async function createScenario(payload) {
  const scenario = { id: randomUUID(), slug: randomBytes(6).toString('hex'), name: payload.name, payload: payload.workload, result: payload.result };
  if (usingSupabase) {
    const rows = await supabaseRequest('scenarios', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(scenario) });
    return rows[0];
  }
  const localScenario = { ...scenario, created_at: new Date().toISOString() };
  localScenarios.set(localScenario.slug, localScenario);
  return localScenario;
}

async function getScenario(slug) {
  if (usingSupabase) {
    const params = new URLSearchParams({ select: 'slug,name,payload,result,created_at', slug: `eq.${slug}`, limit: '1' });
    const rows = await supabaseRequest(`scenarios?${params}`);
    return rows[0] || null;
  }
  return localScenarios.get(slug) || null;
}

async function listScenarios() {
  if (usingSupabase) {
    const params = new URLSearchParams({ select: 'slug,name,result,created_at', order: 'created_at.desc', limit: '30' });
    return supabaseRequest(`scenarios?${params}`);
  }
  return [...localScenarios.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 30);
}

async function handleApi(req, res, requestUrl) {
  if (requestUrl.pathname === '/health' && req.method === 'GET') {
    return sendJson(res, 200, { status: 'ok', service: 'cloudwise', roll_no: process.env.ROLL_NO || 'ending-16', problem: 2, commit: process.env.COMMIT_SHA || process.env.RENDER_GIT_COMMIT || 'local', database: usingSupabase ? 'supabase' : 'local-demo' });
  }
  if (requestUrl.pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, { variant: '16', templates: Object.keys(TEMPLATES), parameters: { targetUtilization: TARGET_UTILIZATION, minimumInstances: MIN_INSTANCES, scaleUpDelayHours: SCALE_UP_DELAY_HOURS, monthHours: MONTH_HOURS }, rateCard: RATES, database: usingSupabase ? 'supabase' : 'local-demo' });
  }
  if (requestUrl.pathname === '/api/estimate' && req.method === 'POST') {
    try { return sendJson(res, 200, estimateWorkload(await parseBody(req))); }
    catch (error) { return sendJson(res, 400, { error: error.message }); }
  }
  if (requestUrl.pathname === '/api/scenarios' && req.method === 'GET') {
    try { return sendJson(res, 200, { scenarios: await listScenarios(), persistent: usingSupabase }); }
    catch (error) { return sendJson(res, 503, { error: error.message }); }
  }
  if (requestUrl.pathname === '/api/scenarios' && req.method === 'POST') {
    try {
      const payload = await parseBody(req);
      const workload = normalizeWorkload(payload.workload || {});
      const result = estimateWorkload(workload);
      const scenarioName = String(payload.name || 'Untitled scenario').trim().slice(0, 80) || 'Untitled scenario';
      const scenario = await createScenario({ name: scenarioName, workload, result });
      return sendJson(res, 201, { scenario, persistent: usingSupabase, shareUrl: `/scenario/${scenario.slug}` });
    } catch (error) { return sendJson(res, error.message.startsWith('Database request') ? 503 : 400, { error: error.message }); }
  }
  const scenarioMatch = requestUrl.pathname.match(/^\/api\/scenarios\/([a-f0-9]{12})$/);
  if (scenarioMatch && req.method === 'GET') {
    try {
      const scenario = await getScenario(scenarioMatch[1]);
      return scenario ? sendJson(res, 200, { scenario }) : sendJson(res, 404, { error: 'Scenario not found.' });
    } catch (error) { return sendJson(res, 503, { error: error.message }); }
  }
  if (requestUrl.pathname === '/api/scenarios/compare' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const [first, second] = await Promise.all([getScenario(body.first), getScenario(body.second)]);
      if (!first || !second) return sendJson(res, 404, { error: 'Save both scenarios before comparing them.' });
      return sendJson(res, 200, { scenarios: [first, second] });
    } catch (error) { return sendJson(res, 400, { error: error.message }); }
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (requestUrl.pathname.startsWith('/api/') || requestUrl.pathname === '/health') {
    const handled = await handleApi(req, res, requestUrl);
    if (handled !== false) return;
  }
  let pathname = decodeURIComponent(requestUrl.pathname);
  if (pathname === '/' || /^\/scenario\/[a-f0-9]{12}$/.test(pathname)) pathname = '/index.html';
  const filePath = path.resolve(PUBLIC_DIR, `.${pathname}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(filePath, (error, content) => {
    if (error) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': mime[path.extname(filePath)] || 'application/octet-stream' });
    res.end(content);
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`CloudWise listening on ${PORT}`));
