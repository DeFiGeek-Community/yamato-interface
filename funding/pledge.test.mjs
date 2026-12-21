import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeAbiParameters,
  encodeEventTopics,
  parseAbi,
  parseEther,
} from 'viem';
import {
  checkPledge,
  confirmCredit,
  pendingWithdrawal,
  recoveryKey,
  pledgeAmount,
  readWithdrawal,
  unwrap,
} from './pledge.ts';

const owner = '0x0000000000000000000000000000000000000001';
const proxy = '0x0000000000000000000000000000000000000002';
const token = '0x0000000000000000000000000000000000000003';
const hash = '0x' + '1'.repeat(64);
const amount = parseEther('0.1');
const position = { coll: amount, owner, debt: 0n, isCreated: true };
const fixture = (overrides = {}) => ({
  owner,
  proxy,
  token,
  client: {
    getChainId: async () => 1,
    getBalance: async () => 300n,
    estimateFeesPerGas: async () => ({ maxFeePerGas: 1n }),
    estimateGas: async () => 100n,
    readContract: async ({ functionName }) =>
      ({
        getPledge: position,
        collFloor: amount,
        paused: false,
      }[functionName]),
    ...overrides,
  },
});

function receipt(to, eventName, value = amount) {
  const topics = encodeEventTopics({
    abi: parseAbi([`event ${eventName}(address indexed sender,uint256 value)`]),
    eventName,
    args: { sender: owner },
  });
  return {
    status: 'success',
    to,
    from: owner,
    transactionHash: hash,
    blockNumber: 42n,
    logs: [
      {
        address: to,
        topics,
        data: encodeAbiParameters([{ type: 'uint256' }], [value]),
      },
    ],
  };
}

test('positive exact-output WETH only, preserving wei', () => {
  for (const bad of ['0', '-1', '1e3', '0.1234567890123456789', '1.2.3', '']) {
    assert.equal(pledgeAmount(bad), 0n);
  }
  assert.throws(() => unwrap(fixture(), 0n));
  const value = pledgeAmount('0.100000000000000001');
  assert.equal(value, amount + 1n);
  assert.deepEqual(unwrap(fixture(), value), {
    to: token,
    value: 0n,
    data: '0x2e1a7d4d' + value.toString(16).padStart(64, '0'),
  });
});

test('simulate exact calls, reserve both fees before funding, reject a one-wei deficit', async () => {
  const calls = [];
  const pledge = fixture({
    estimateGas: async (tx) => {
      calls.push(tx);
      return 100n;
    },
  });
  assert.equal((await checkPledge(pledge, amount, true)).reserve, 300n);
  assert.equal(calls[0].to, token);
  assert.equal(calls[1].to, proxy);
  assert.equal(calls[1].value, amount);
  assert.equal(calls[1].stateOverride[0].balance, amount + 300n);
  assert.equal(calls[1].data, '0xd0e30db0');
  await assert.rejects(
    checkPledge(fixture({ getBalance: async () => 299n }), amount, true),
    /Insufficient/
  );
  await assert.rejects(checkPledge(pledge, amount, false), /Insufficient/);
  await assert.rejects(
    checkPledge(fixture({ getChainId: async () => 42161 }), amount, true)
  );
  await assert.rejects(
    checkPledge(
      fixture({
        readContract: async ({ functionName }) =>
          functionName === 'getPledge'
            ? { ...position, coll: 0n }
            : functionName === 'collFloor'
            ? amount
            : false,
      }),
      amount - 1n,
      true
    ),
    /Minimum/
  );
});

test('recover only the original wallet withdrawal, never report this as collateral', async () => {
  const withdrawal = receipt(token, 'Withdrawal');
  const pledge = fixture({ getTransactionReceipt: async () => withdrawal });
  assert.equal(await readWithdrawal(pledge, hash, amount), amount);
  await assert.rejects(readWithdrawal(pledge, hash, amount + 1n));
  await assert.rejects(
    readWithdrawal({ ...pledge, owner: proxy }, hash, amount)
  );
  await assert.rejects(
    confirmCredit(
      fixture({ waitForTransactionReceipt: async () => withdrawal }),
      hash,
      0n,
      amount
    )
  );
});

test('require a successful matching Yamato event and exact pledge delta at the receipt block', async () => {
  const result = receipt(proxy, 'Deposited');
  const pledge = fixture({
    waitForTransactionReceipt: async () => result,
    readContract: async ({ args, blockNumber }) => {
      assert.equal(args[0], owner);
      assert.equal(blockNumber, 42n);
      return position;
    },
  });
  assert.equal(await confirmCredit(pledge, hash, 0n, amount), amount);
  await assert.rejects(confirmCredit(pledge, hash, 1n, amount));
  await assert.rejects(confirmCredit(pledge, hash, 0n, amount - 1n));
  result.status = 'reverted';
  await assert.rejects(confirmCredit(pledge, hash, 0n, amount));
});

test('only a matching pending withdrawal can resume without funding again', () => {
  const pledge = fixture();
  const call = { ...unwrap(pledge, amount), value: '0' };
  const action = {
    chainId: 1,
    recoveryKey,
    executor: owner,
    inputToken: token,
    inputAmount: String(amount),
    calls: [call],
  };
  const status = (changes = {}) => ({
    pending: true,
    actionId: 'original',
    activity: {
      actions: [
        { actionId: 'original', externalExecution: { ...action, ...changes } },
      ],
    },
  });
  assert.equal(pendingWithdrawal(pledge, status()), amount);
  assert.equal(
    pendingWithdrawal(
      pledge,
      status({ calls: [{ ...call, data: call.data.toUpperCase() }] })
    ),
    amount
  );
  assert.equal(
    pendingWithdrawal(pledge, { ...status(), actionId: 'another' }),
    undefined
  );
  for (const changes of [
    { executor: proxy },
    { inputToken: proxy },
    { inputAmount: String(amount + 1n) },
    { chainId: 42161 },
    { recoveryKey: 'different' },
    { calls: [] },
    { calls: [call, call] },
    { calls: [{ ...call, to: proxy }] },
    { calls: [{ ...call, value: '1' }] },
    { calls: [{ ...call, data: '0xd0e30db0' }] },
  ])
    assert.equal(pendingWithdrawal(pledge, status(changes)), undefined);
});
