const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
const code = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));

test('configuração do projeto define cliente e isola dados locais por banco', () => {
  const createClient = (url, key) => ({ url, key });
  const ctx = { window: { SUPABASE_CONFIG: { url: 'https://project.supabase.co', key: 'public-key' }, supabase: { createClient } } };
  vm.createContext(ctx);
  vm.runInContext(code('/* ===================== CONFIGURAÇÃO', 'let pendingOrder = null;') +
    '\nresult = { sb, BRIDGE, SESSION_KEY, CART_KEY, PENDING_KEY };', ctx);
  assert.equal(ctx.result.sb.url, 'https://project.supabase.co');
  assert.equal(ctx.result.sb.key, 'public-key');
  assert.equal(ctx.result.BRIDGE, 'https://project.supabase.co/functions/v1/order-bridge');
  for (const key of [ctx.result.SESSION_KEY, ctx.result.CART_KEY, ctx.result.PENDING_KEY]) {
    assert.ok(key.includes('https://project.supabase.co'));
  }
});

test('configuração ausente informa o erro sem iniciar a conexão', async () => {
  const view = {};
  const ctx = { SB_URL: undefined, SB_KEY: undefined, $: () => view };
  vm.createContext(ctx);
  await vm.runInContext(code('(async function boot()', '</script>'), ctx);
  assert.match(view.innerHTML, /Configure a conexão com o Supabase/);
});

function orderContext(responses, refreshed = { _tableOrderVersion: 1, _revision: 2, menu: 'menu', orders: [] }) {
  const calls = [], events = [], storage = new Map();
  const ctx = {
    cartMesa: 3, cart: [{ name: 'Pizza' }], cartMenuSig: 'menu', svcOn: true,
    S: { _tableOrderVersion: 1, _revision: 1, menu: 'menu', orders: [] },
    user: { id: '1', pin: '1234' }, pendingOrder: null, PENDING_KEY: 'pending',
    window: { crypto: { getRandomValues: b => b, randomUUID: () => 'request-1' } },
    localStorage: { setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    sb: { rpc: async (_name, params) => { calls.push(params); events.push('rpc'); return responses.shift(); } },
    UserErr: class UserErr extends Error {},
    mesaOrdersIn: (state, n) => state.orders.filter(o => o.mesa === n),
    menuSignature: menu => menu, clone: value => JSON.parse(JSON.stringify(value)),
    loadState: async () => { events.push('load'); ctx.S = refreshed; },
    pingPdv: () => events.push('ping'), persistCart() {}, toast() {}, go() {}, console,
    run: async fn => { try { return await fn(); } catch (e) { ctx.failure = e; } }
  };
  vm.createContext(ctx);
  vm.runInContext(code('async function sendOrder()', '/* ===================== EVENTOS'), ctx);
  return { ctx, calls, events, storage };
}

test('pedido atualizado é enviado sem consulta prévia e avisa o caixa antes de recarregar', async () => {
  const { ctx, calls, events } = orderContext([{ data: { id: 7 }, error: null }]);
  await ctx.sendOrder();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].p_revision, 1);
  assert.deepEqual(events, ['rpc', 'ping', 'load']);
});

test('conflito de revisão atualiza o estado e tenta novamente com o mesmo identificador', async () => {
  const { ctx, calls, events } = orderContext([
    { error: { code: '40001' } }, { data: { id: 7 }, error: null }
  ]);
  await ctx.sendOrder();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].p_request_id, calls[1].p_request_id);
  assert.equal(calls[1].p_revision, 2);
  assert.deepEqual(events, ['rpc', 'load', 'rpc', 'ping', 'load']);
});

test('conflito não reenvia se cardápio mudou ou a conta foi pedida', async () => {
  for (const refreshed of [
    { _tableOrderVersion: 1, _revision: 2, menu: 'novo', orders: [] },
    { _tableOrderVersion: 1, _revision: 2, menu: 'menu', orders: [{ mesa: 3, closeRequestedAt: 1 }] }
  ]) {
    const { ctx, calls, events, storage } = orderContext([{ error: { code: '40001' } }], refreshed);
    await ctx.sendOrder();
    assert.ok(ctx.failure instanceof ctx.UserErr);
    assert.equal(calls.length, 1);
    assert.deepEqual(events, ['rpc', 'load']);
    assert.equal(storage.has('pending'), false);
  }
});

test('envio sem confirmação mantém a solicitação para recuperação e não avisa impressão', async () => {
  const { ctx, calls, events, storage } = orderContext([{ error: { code: 'NETWORK', message: 'offline' } }]);
  await ctx.sendOrder();
  assert.ok(ctx.failure);
  assert.equal(JSON.parse(storage.get('pending')).params.p_request_id, calls[0].p_request_id);
  assert.deepEqual(events, ['rpc']);
});

test('aviso usa HTTP quando canal está indisponível, falha ou demora', async () => {
  for (const status of ['unavailable', 'error', 'timeout', 'ok']) {
    const requests = [];
    const ctx = {
      SB_URL: 'https://example.test', SB_KEY: 'key',
      presenceReady: status !== 'unavailable',
      presenceCh: { send: () => status === 'timeout' ? new Promise(() => {}) : Promise.resolve(status) },
      fetch: async (url, options) => { requests.push({ url, options }); return { ok: true }; },
      setTimeout, clearTimeout, console: { warn() {} }
    };
    vm.createContext(ctx);
    vm.runInContext(code('async function pingPdv()', 'const warmBridge'), ctx);
    await ctx.pingPdv();
    assert.equal(requests.length, status === 'ok' ? 0 : 1);
    if (requests.length) {
      assert.equal(requests[0].url, 'https://example.test/realtime/v1/api/broadcast');
      assert.equal(JSON.parse(requests[0].options.body).messages[0].event, 'table-order-committed');
    }
  }
});
