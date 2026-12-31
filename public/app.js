const form = document.querySelector('#workload-form');
const money = value => `₹ ${Math.round(value).toLocaleString('en-IN')}`;
const toast = document.querySelector('#toast');
let toastTimer;
let currentWorkload;
let currentEstimate;
let scenarioCache = [];

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  let payload;
  try { payload = await response.json(); } catch { payload = {}; }
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

function postJson(url, body) {
  return requestJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

function getWorkloadFromForm() {
  const raw = Object.fromEntries(new FormData(form).entries());
  const workload = {
    template: raw.template,
    users: Number(raw.users),
    storageGb: Number(raw.storageGb),
    dataOutGb: Number(raw.dataOutGb),
    osControl: form.elements.osControl.checked,
    onCampus: form.elements.onCampus.checked,
    sharedRequirements: form.elements.sharedRequirements.checked
  };
  if (workload.template === 'custom') {
    const tokens = raw.trafficText.split(',').map(value => value.trim());
    const values = tokens.map(value => Number(value));
    if (values.length !== 24 || tokens.some(value => value === '') || values.some(value => !Number.isFinite(value) || value < 0)) {
      throw new Error('Enter exactly 24 non-negative hourly requests-per-second values.');
    }
    workload.traffic = values;
  }
  return workload;
}

function numberWithUnit(value, unit) { return `${Number(value).toLocaleString('en-IN')}${unit}`; }

function renderRecommendation(recommendation) {
  document.querySelector('#recommendation-model').innerHTML = `${recommendation.serviceModel} <span>+</span> <b>${recommendation.deploymentModel}</b>`;
  document.querySelector('#metric-model').textContent = recommendation.serviceModel;
  document.querySelector('#metric-deploy').textContent = recommendation.deploymentModel;
  document.querySelector('#service-reason').textContent = recommendation.serviceReason;
  document.querySelector('#deployment-reason').textContent = recommendation.deploymentReason;
  const serviceTitles = { IaaS: 'OS control when you need it', PaaS: 'Less server work, more app focus', SaaS: 'Ready to use, easier to maintain' };
  const deployTitles = { 'Public cloud': 'Flexible capacity on demand', 'Private cloud': 'Keep the data environment controlled', 'Hybrid cloud': 'Keep campus data, flex cloud capacity', 'Community cloud': 'Share a purpose-built environment' };
  document.querySelector('#service-reason-title').textContent = serviceTitles[recommendation.serviceModel];
  document.querySelector('#deployment-reason-title').textContent = deployTitles[recommendation.deploymentModel];
  document.querySelector('#recommendation-intro').textContent = `${recommendation.serviceReason} ${recommendation.deploymentReason}`;
}

function renderCostTable(estimate) {
  const body = document.querySelector('#cost-table-body');
  body.replaceChildren();
  const entries = Object.entries(estimate.costs);
  const lowest = Math.min(...entries.map(([, value]) => value.total));
  for (const [name, cost] of entries) {
    const row = document.createElement('tr');
    if (cost.total === lowest) row.classList.add('lowest-cost-row');
    const values = [name, money(cost.compute), money(cost.storage), money(cost.transfer), money(cost.total)];
    for (let index = 0; index < values.length; index += 1) {
      const cell = document.createElement(index === 0 ? 'th' : 'td');
      if (index === 0) cell.scope = 'row';
      cell.textContent = values[index];
      if (index === 4) cell.title = cost.details;
      row.append(cell);
    }
    body.append(row);
  }
  const cheapest = entries.sort((a, b) => a[1].total - b[1].total)[0];
  document.querySelector('#metric-cost').textContent = money(cheapest[1].total);
  document.querySelector('#cost-takeaway').textContent = `${cheapest[0]} has the lowest estimate`;
  document.querySelector('#cost-takeaway-copy').textContent = `Totals include compute, ${estimate.workload.storageGb} GB storage, and ${estimate.workload.dataOutGb} GB data transfer.`;
  document.querySelector('#tier-caption').textContent = `IaaS comparison uses the ${estimate.selectedIaasTier.name} tier (${estimate.selectedIaasTier.vcpu} vCPU, ${estimate.selectedIaasTier.memoryGb} GB, ${estimate.selectedIaasTier.capacityRps} req/s), selected by lowest modeled on-demand total.`;
}

function renderBreakEven(breakEven) {
  const svg = document.querySelector('#break-even-chart');
  const ns = 'http://www.w3.org/2000/svg';
  svg.replaceChildren();
  const left = 31, top = 8, width = 320, height = 72;
  const allValues = breakEven.months.flatMap(point => [point.cloud, point.onPremise]);
  const max = Math.max(1, ...allValues);
  const add = (tag, attrs) => {
    const el = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
    svg.append(el);
    return el;
  };
  for (let index = 0; index <= 2; index += 1) {
    const y = top + height * index / 2;
    add('line', { x1: left, x2: left + width, y1: y, y2: y, class: 'chart-grid' });
  }
  const makePath = key => breakEven.months.map((point, index) => {
    const x = left + index / (breakEven.months.length - 1) * width;
    const y = top + height - point[key] / max * height;
    return `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(' ');
  add('path', { d: makePath('cloud'), class: 'chart-line' });
  add('path', { d: makePath('onPremise'), class: 'instance-line' });
  const label = add('text', { x: left, y: 96, class: 'chart-y-label' }); label.textContent = 'Month 1';
  const endLabel = add('text', { x: left + width - 28, y: 96, class: 'chart-y-label' }); endLabel.textContent = '36';
  document.querySelector('#break-even-label').textContent = breakEven.month ? `Month ${breakEven.month}` : 'No break-even in range';
}

function renderEconomics(estimate) {
  const elastic = estimate.elasticity;
  document.querySelector('#provisioned-hours').textContent = `${elastic.provisionedInstanceHours} instance-hours`;
  document.querySelector('#fixed-hours').textContent = `${elastic.fixedPeakInstanceHours} instance-hours`;
  document.querySelector('#waste-value').textContent = `${elastic.overProvisioningWastePercent}%`;
  document.querySelector('#saved-money').textContent = money(elastic.moneySavedVsFixedPeak);
  document.querySelector('#mixed-detail').textContent = `${estimate.mixedPlan.reservedInstances} reserved + ${estimate.mixedPlan.onDemandInstanceHours} on-demand instance-hours/day`;
  document.querySelector('#mixed-cost').textContent = money(estimate.mixedPlan.monthly.total);
  renderBreakEven(estimate.breakEven);
}

function renderScaling(estimate) {
  const hours = estimate.elasticity.hours;
  const svg = document.querySelector('#scaling-chart');
  const ns = 'http://www.w3.org/2000/svg';
  svg.replaceChildren();
  const left = 39, top = 10, width = 842, height = 164;
  const add = (tag, attrs) => {
    const el = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
    svg.append(el);
    return el;
  };
  const maxLoad = Math.max(100, ...hours.map(point => point.requestsPerSecond / (estimate.selectedIaasTier.capacityRps * estimate.parameters.targetUtilization) * 100));
  const maxInstances = Math.max(1, ...hours.map(point => Math.max(point.neededInstances, point.provisionedInstances)));
  const chartMaximum = Math.max(maxLoad, maxInstances * 25);
  for (let index = 0; index <= 4; index += 1) {
    const y = top + height * index / 4;
    add('line', { x1: left, x2: left + width, y1: y, y2: y, class: 'chart-grid' });
    const label = add('text', { x: 0, y: y + 3, class: 'chart-y-label' }); label.textContent = `${Math.round(chartMaximum * (4 - index) / 4)}%`;
  }
  const trafficPoints = hours.map((point, index) => ({ x: left + index / 23 * width, y: top + height - (point.requestsPerSecond / (estimate.selectedIaasTier.capacityRps * estimate.parameters.targetUtilization)) / (chartMaximum / 100) * height }));
  const trafficPath = trafficPoints.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ');
  const areaPath = `${trafficPath} L${left + width} ${top + height} L${left} ${top + height} Z`;
  add('path', { d: areaPath, class: 'chart-area' });
  add('path', { d: trafficPath, class: 'chart-line' });
  const scaleY = count => top + height - count / maxInstances * height;
  let stepPath = `M${left} ${scaleY(hours[0].provisionedInstances)}`;
  hours.forEach((point, index) => {
    const nextX = left + (index + 1) / 23 * width;
    stepPath += ` H${nextX.toFixed(1)}`;
    if (hours[index + 1]) stepPath += ` V${scaleY(hours[index + 1].provisionedInstances).toFixed(1)}`;
  });
  add('path', { d: stepPath, class: 'instance-line' });
  hours.forEach((point, index) => {
    const x = left + index / 23 * width;
    if (point.breached) add('circle', { cx: x, cy: scaleY(point.provisionedInstances), r: 3.5, class: 'breach-point' });
  });
  const peak = Math.max(...hours.map(point => point.neededInstances));
  document.querySelector('#peak-instances').innerHTML = `${peak} <small>instances</small>`;
  document.querySelector('#compute-hours').innerHTML = `${estimate.elasticity.provisionedInstanceHours} <small>instance-hours</small>`;
  document.querySelector('#savings').innerHTML = `${estimate.elasticity.overProvisioningWastePercent}% <small>waste avoided</small>`;
  document.querySelector('#breach-hours').innerHTML = `${estimate.elasticity.slaBreachHours.length} <small>hours</small>`;
  document.querySelector('#metric-waste').textContent = `${estimate.elasticity.overProvisioningWastePercent}%`;
  document.querySelector('#metric-breaches').textContent = `${estimate.elasticity.slaBreachHours.length} SLA breach hours`;
  const body = document.querySelector('#hour-table-body');
  body.replaceChildren();
  for (const point of hours) {
    const row = document.createElement('tr');
    const values = [`${String(point.hour).padStart(2, '0')}:00`, numberWithUnit(point.requestsPerSecond, ' req/s'), point.neededInstances, point.provisionedInstances, point.breached ? 'Breach' : 'OK'];
    values.forEach((value, index) => {
      const cell = document.createElement(index === 0 ? 'th' : 'td');
      cell.textContent = value;
      if (index === 4 && point.breached) cell.className = 'breach-text';
      row.append(cell);
    });
    body.append(row);
  }
}

function renderEstimate(estimate, workload) {
  currentEstimate = estimate;
  currentWorkload = workload;
  renderRecommendation(estimate.recommendation);
  renderCostTable(estimate);
  renderEconomics(estimate);
  renderScaling(estimate);
}

async function runEstimate({ announce = true } = {}) {
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  document.querySelector('#save-status').innerHTML = '<i></i> Calculating…';
  try {
    const workload = getWorkloadFromForm();
    const estimate = await postJson('/api/estimate', workload);
    renderEstimate(estimate, workload);
    document.querySelector('#save-status').innerHTML = '<i></i> Estimate ready';
    if (announce) showToast('Workload estimate updated.');
  } catch (error) {
    document.querySelector('#save-status').innerHTML = '<i></i> Check inputs';
    showToast(error.message);
  } finally { submit.disabled = false; }
}

form.addEventListener('submit', event => { event.preventDefault(); runEstimate(); });
document.querySelector('#run-simulation').addEventListener('click', () => runEstimate());
document.querySelector('#reset-workload').addEventListener('click', () => {
  form.reset();
  document.querySelector('#traffic-template').value = 'college-erp';
  document.querySelector('#traffic-input-wrap').hidden = true;
  form.elements.trafficText.required = false;
  runEstimate();
});
document.querySelector('#traffic-template').addEventListener('change', event => {
  const custom = event.target.value === 'custom';
  document.querySelector('#traffic-input-wrap').hidden = !custom;
  form.elements.trafficText.required = custom;
  if (custom) form.elements.trafficText.focus();
});

async function refreshScenarios() {
  const result = await requestJson('/api/scenarios');
  scenarioCache = result.scenarios;
  document.querySelector('#database-status').textContent = result.persistent ? 'Supabase · saved scenarios persist' : 'Local demo mode · add Supabase for persistent saves';
  const list = document.querySelector('#scenario-list');
  list.replaceChildren();
  const selects = [document.querySelector('#compare-first'), document.querySelector('#compare-second')];
  for (const select of selects) {
    select.replaceChildren(new Option('Choose a scenario', ''));
    for (const scenario of scenarioCache) select.add(new Option(scenario.name, scenario.slug));
  }
  if (!scenarioCache.length) {
    const empty = document.createElement('div'); empty.className = 'empty-state'; empty.textContent = 'No saved scenarios yet. Save the current estimate to start your library.'; list.append(empty); return;
  }
  for (const scenario of scenarioCache) {
    const item = document.createElement('div'); item.className = 'scenario-item';
    const title = document.createElement('strong'); title.textContent = scenario.name;
    const sub = document.createElement('span');
    const total = scenario.result?.costs?.['IaaS on-demand']?.total;
    sub.textContent = `${scenario.result?.recommendation?.serviceModel || 'Scenario'} · ${total === undefined ? '' : money(total) + ' IaaS'} · ${new Date(scenario.created_at).toLocaleDateString()}`;
    const link = document.createElement('a'); link.href = `/scenario/${scenario.slug}`; link.textContent = 'Open ↗';
    item.append(title, sub, link); list.append(item);
  }
}

document.querySelector('#save-scenario-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!currentEstimate) { showToast('Run an estimate before saving a scenario.'); return; }
  const button = event.currentTarget.querySelector('button'); button.disabled = true;
  try {
    const name = new FormData(event.currentTarget).get('name');
    const saved = await postJson('/api/scenarios', { name, workload: currentWorkload, result: currentEstimate });
    const fullUrl = new URL(saved.shareUrl, window.location.origin).href;
    const anchor = document.querySelector('#share-link'); anchor.href = fullUrl; anchor.textContent = fullUrl;
    document.querySelector('#share-result').hidden = false;
    await refreshScenarios();
    showToast(saved.persistent ? 'Scenario saved to the database.' : 'Saved in local demo mode; connect Supabase to persist it.');
  } catch (error) { showToast(error.message); }
  finally { button.disabled = false; }
});

document.querySelector('#refresh-scenarios').addEventListener('click', () => refreshScenarios().catch(error => showToast(error.message)));
document.querySelector('#copy-link').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(document.querySelector('#share-link').href); showToast('Share link copied.'); }
  catch { showToast('Select and copy the share link.'); }
});

function renderScenarioComparison(scenarios) {
  const root = document.querySelector('#compare-result');
  root.replaceChildren();
  const costs = Object.keys(scenarios[0].result.costs);
  const table = document.createElement('table'); table.className = 'cost-table compare-table';
  const head = document.createElement('thead');
  const header = document.createElement('tr');
  ['Monthly model', scenarios[0].name, scenarios[1].name].forEach(value => { const cell = document.createElement('th'); cell.textContent = value; header.append(cell); });
  head.append(header); table.append(head);
  const body = document.createElement('tbody');
  for (const model of costs) {
    const row = document.createElement('tr');
    [model, ...scenarios.map(scenario => money(scenario.result.costs[model].total))].forEach((value, index) => { const cell = document.createElement(index === 0 ? 'th' : 'td'); cell.textContent = value; row.append(cell); });
    body.append(row);
  }
  const capacityRow = document.createElement('tr');
  ['Peak instances', ...scenarios.map(scenario => `${scenario.result.elasticity.peakInstances} needed`)].forEach((value, index) => { const cell = document.createElement(index === 0 ? 'th' : 'td'); cell.textContent = value; capacityRow.append(cell); });
  body.append(capacityRow); table.append(body); root.append(table);
}

document.querySelector('#compare-scenarios').addEventListener('click', async () => {
  const first = document.querySelector('#compare-first').value;
  const second = document.querySelector('#compare-second').value;
  if (!first || !second || first === second) { showToast('Choose two different saved scenarios.'); return; }
  try {
    const result = await postJson('/api/scenarios/compare', { first, second });
    renderScenarioComparison(result.scenarios);
  } catch (error) { showToast(error.message); }
});

async function loadSharedScenario() {
  const match = window.location.pathname.match(/^\/scenario\/([a-f0-9]{12})$/);
  if (!match) return;
  try {
    const { scenario } = await requestJson(`/api/scenarios/${match[1]}`);
    const workload = scenario.payload;
    form.elements.template.value = workload.template || 'custom';
    form.elements.users.value = workload.users;
    form.elements.storageGb.value = workload.storageGb;
    form.elements.dataOutGb.value = workload.dataOutGb;
    form.elements.osControl.checked = workload.osControl;
    form.elements.onCampus.checked = workload.onCampus;
    form.elements.sharedRequirements.checked = workload.sharedRequirements;
    document.querySelector('#traffic-template').dispatchEvent(new Event('change'));
    if (workload.template === 'custom') form.elements.trafficText.value = workload.traffic.join(', ');
    renderEstimate(scenario.result, workload);
    document.querySelector('#save-scenario-form').elements.name.value = scenario.name;
    showToast(`Opened “${scenario.name}”.`);
  } catch (error) { showToast(error.message); }
}

document.querySelector('#explain-recommendation').addEventListener('click', () => document.querySelector('#explain-dialog').showModal());
document.querySelector('#close-dialog').addEventListener('click', () => document.querySelector('#explain-dialog').close());
document.querySelector('#dialog-done').addEventListener('click', () => document.querySelector('#explain-dialog').close());
document.querySelector('#explain-dialog').addEventListener('click', event => { if (event.target === event.currentTarget) event.currentTarget.close(); });
for (const link of document.querySelectorAll('.nav-item')) link.addEventListener('click', () => { document.querySelectorAll('.nav-item').forEach(item => item.classList.remove('active')); link.classList.add('active'); });

async function initialize() {
  try {
    await runEstimate({ announce: false });
    await Promise.all([refreshScenarios(), loadSharedScenario()]);
  } catch (error) { showToast(error.message); }
}
initialize();
