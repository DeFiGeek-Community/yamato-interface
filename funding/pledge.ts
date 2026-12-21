import type { UseSpiceSupplyResult } from '@spicenet-io/spiceflow-ui';
import type { Address, Hash, PublicClient } from 'viem';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  toHex,
} from 'viem';

const yamato = parseAbi([
  'function deposit() payable',
  'function getPledge(address) view returns ((uint256 coll, uint256 debt, bool isCreated, address owner, uint256 priority))',
  'function collFloor() view returns (uint256)',
  'function paused() view returns (bool)',
  'event Deposited(address indexed sender, uint256 ethAmount)',
]);
const weth = parseAbi([
  'function withdraw(uint256 wad)',
  'event Withdrawal(address indexed src, uint256 wad)',
]);

export type Pledge = {
  client: PublicClient;
  owner: Address;
  proxy: Address;
  token: Address;
};

export function pledgeAmount(text: string) {
  if (!/^\d{1,60}(\.\d{1,18})?$/.test(text)) return 0n;
  const amount = parseEther(text);
  return amount < 2n ** 256n ? amount : 0n;
}

export function unwrap(pledge: Pledge, amount: bigint) {
  if (amount <= 0n) throw new Error('Enter a positive amount.');
  return {
    to: pledge.token,
    value: 0n,
    data: encodeFunctionData({
      abi: weth,
      functionName: 'withdraw',
      args: [amount],
    }),
  };
}

export const recoveryKey = 'yamato.pledge.mainnet.unwrap.v1';

// A pending action is eligible for this screen only if it is a single
// withdrawal of its own delivered WETH. The SDK owns replay and receipts.
export function pendingWithdrawal(
  { owner, token }: Pledge,
  status: UseSpiceSupplyResult['status']
) {
  if (!status.pending || !status.actionId) return;
  const original = status.activity.actions.find(
    (action) => action.actionId === status.actionId
  )?.externalExecution;
  if (
    !original ||
    original.recoveryKey !== recoveryKey ||
    original.chainId !== 1 ||
    original.executor.toLowerCase() !== owner.toLowerCase() ||
    original.inputToken.toLowerCase() !== token.toLowerCase() ||
    original.calls.length !== 1 ||
    !/^[1-9]\d{0,77}$/.test(original.inputAmount)
  )
    return;
  const [call] = original.calls;
  if (
    call.to.toLowerCase() !== token.toLowerCase() ||
    call.value !== '0' ||
    !/^0x2e1a7d4d[a-f0-9]{64}$/i.test(call.data)
  )
    return;
  const { args } = decodeFunctionData({
    abi: weth,
    data: call.data.toLowerCase() as Hash,
  });
  if (args[0].toString() === original.inputAmount) return args[0];
}

const depositData = encodeFunctionData({
  abi: yamato,
  functionName: 'deposit',
});

function position({ client, proxy, owner }: Pledge, blockNumber?: bigint) {
  return client.readContract({
    address: proxy,
    abi: yamato,
    functionName: 'getPledge',
    args: [owner],
    blockNumber,
  });
}

export async function checkPledge(
  pledge: Pledge,
  value: bigint,
  beforeFunding: boolean
) {
  const { client, owner, proxy, token } = pledge;
  const contract = { address: proxy, abi: yamato };
  const [chain, current, floor, paused, balance, fees] = await Promise.all([
    client.getChainId(),
    position(pledge),
    client.readContract({ ...contract, functionName: 'collFloor' }),
    client.readContract({ ...contract, functionName: 'paused' }),
    client.getBalance({ address: owner }),
    client.estimateFeesPerGas(),
  ]);
  if (
    chain !== 1 ||
    paused ||
    (current.isCreated && !isAddressEqual(current.owner, owner))
  )
    throw new Error('This Ethereum pledge is unavailable.');
  if (value <= 0n || current.coll + value < floor)
    throw new Error(`Minimum total collateral is ${formatEther(floor)} ETH.`);

  // Simulate only the incoming WETH and its 1:1 withdrawal. Ethereum WETH9
  // stores balanceOf at mapping slot 3. Existing ETH must cover both gas fees.
  const slot = keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [owner, 3n])
  );
  const [withdrawGas, depositGas] = await Promise.all([
    beforeFunding
      ? client.estimateGas({
          account: owner,
          ...unwrap(pledge, value),
          stateOverride: [
            {
              address: token,
              stateDiff: [{ slot, value: toHex(value, { size: 32 }) }],
            },
          ],
        })
      : 0n,
    client.estimateGas({
      account: owner,
      to: proxy,
      data: depositData,
      value,
      ...(beforeFunding
        ? { stateOverride: [{ address: owner, balance: balance + value }] }
        : {}),
    }),
  ]);
  const reserve = (((withdrawGas + depositGas) * 3n) / 2n) * fees.maxFeePerGas;
  if (
    !depositGas ||
    (beforeFunding && !withdrawGas) ||
    reserve <= 0n ||
    balance < reserve + (beforeFunding ? 0n : value)
  )
    throw new Error('Insufficient ETH on Ethereum for the deposit and gas.');
  return { collateral: current.coll, reserve };
}

export async function readWithdrawal(
  pledge: Pledge,
  hash: Hash,
  expected: bigint
) {
  const { client, owner, token } = pledge;
  const receipt = await client.getTransactionReceipt({ hash });
  const events = parseEventLogs({
    abi: weth,
    eventName: 'Withdrawal',
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, token)),
  });
  if (
    receipt.status !== 'success' ||
    receipt.transactionHash !== hash ||
    !receipt.to ||
    !isAddressEqual(receipt.to, token) ||
    !isAddressEqual(receipt.from, owner) ||
    events.length !== 1 ||
    !isAddressEqual(events[0].args.src, owner) ||
    expected <= 0n ||
    events[0].args.wad !== expected
  )
    throw new Error('Could not verify the WETH withdrawal for this wallet.');
  return events[0].args.wad;
}

export async function confirmCredit(
  pledge: Pledge,
  hash: Hash,
  before: bigint,
  amount: bigint
) {
  const { client, owner, proxy } = pledge;
  const receipt = await client.waitForTransactionReceipt({
    hash,
    timeout: 180000,
  });
  const events = parseEventLogs({
    abi: yamato,
    eventName: 'Deposited',
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, proxy)),
  });
  if (
    receipt.status !== 'success' ||
    receipt.transactionHash !== hash ||
    !receipt.to ||
    !isAddressEqual(receipt.to, proxy) ||
    !isAddressEqual(receipt.from, owner) ||
    events.length !== 1 ||
    !isAddressEqual(events[0].args.sender, owner) ||
    events[0].args.ethAmount !== amount
  )
    throw new Error('The Yamato deposit receipt could not be verified.');
  const after = await position(pledge, receipt.blockNumber);
  if (
    !after.isCreated ||
    !isAddressEqual(after.owner, owner) ||
    after.coll !== before + amount
  )
    throw new Error('Could not verify the collateral increase on this pledge.');
  return after.coll;
}
