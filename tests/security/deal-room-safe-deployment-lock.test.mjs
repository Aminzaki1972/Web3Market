import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../../js/deal-room.js', import.meta.url), 'utf8');
const start = source.indexOf(' async function ensureSafeDeployment(manual=false){');
assert.notEqual(start, -1, 'ensureSafeDeployment() must remain present');
const end = source.indexOf('\n async function renderSafe(){', start);
assert.notEqual(end, -1, 'ensureSafeDeployment() boundary must remain identifiable');
const functionSource = source.slice(start, end).trim();

function createHarness(deal, initiallyBusy = false) {
  const button = { disabled: false, textContent: 'Create / Retry Safe' };
  const logs = [];
  const context = {
    deal,
    safeDeploymentBusy: initiallyBusy,
    safeDeploymentLog: [],
    safeDeploymentError: '',
    canonicalWalletAddress: '',
    addSafeLog: (message) => logs.push(String(message)),
    document: {
      querySelector(selector) {
        return selector === '#createSafeBtn' ? button : null;
      },
    },
    console: { error() {}, warn() {} },
  };
  const ensureSafeDeployment = vm.runInNewContext(
    functionSource + '\n; ensureSafeDeployment',
    context,
    { timeout: 1000 },
  );
  return { ensureSafeDeployment, context, button, logs };
}

test('non-accepted deal releases the deployment lock and restores the button', async () => {
  const h = createHarness({ id: 'deal-pending', status: 'pending' });
  const result = await h.ensureSafeDeployment(true);

  assert.equal(result, false);
  assert.equal(h.context.safeDeploymentBusy, false);
  assert.equal(h.button.disabled, false);
  assert.equal(h.button.textContent, 'Create / Retry Safe');
  assert.ok(h.logs.some((line) => line.includes('deal is not in accepted status')));
});

test('already-deployed Safe returns success and releases the deployment lock', async () => {
  const h = createHarness({
    id: 'deal-deployed',
    status: 'accepted',
    safe_deployment_status: 'deployed',
    safe_address: '0x' + 'a'.repeat(40),
  });
  const result = await h.ensureSafeDeployment();

  assert.equal(result, true);
  assert.equal(h.context.safeDeploymentBusy, false);
  assert.equal(h.button.disabled, false);
  assert.equal(h.button.textContent, 'Create / Retry Safe');
  assert.ok(h.logs.some((line) => line.includes('Safe is already deployed')));
});

test('a concurrent invocation exits without changing the active lock or button', async () => {
  const h = createHarness({ id: 'deal-accepted', status: 'accepted' }, true);
  const result = await h.ensureSafeDeployment();

  assert.equal(result, false);
  assert.equal(h.context.safeDeploymentBusy, true);
  assert.equal(h.button.disabled, false);
  assert.equal(h.button.textContent, 'Create / Retry Safe');
  assert.equal(h.logs.length, 0);
});
