import { BigNumber } from '@ethersproject/bignumber';
import { render } from '@testing-library/react';
import { TransactionType } from '../../state/transactions/actions';
import { useDepositCallback } from './useDepositCallback';

const mockOwner = '0x0000000000000000000000000000000000000001';
const mockWallet = {
  getSigner: jest.fn(),
  send: jest.fn(),
  listAccounts: jest.fn(),
};
const mockGasEstimate = BigNumber.from(200000);
const mockDeposit = jest.fn();
const mockRecord = jest.fn();
jest.mock('../web3', () => ({
  useActiveWeb3React: () => ({
    account: mockOwner,
    library: mockWallet,
    chainId: 1,
  }),
}));
jest.mock('../useContract', () => ({
  useYamatoMainContract: () => ({
    connect: () => ({
      deposit: mockDeposit,
      estimateGas: { deposit: async () => mockGasEstimate },
    }),
  }),
}));
jest.mock('../../state/transactions/hooks', () => ({
  useTransactionAdder: () => mockRecord,
}));

let deposit: NonNullable<ReturnType<typeof useDepositCallback>['callback']>;
function Deposit() {
  const { callback } = useDepositCallback();
  if (callback) deposit = callback;
  return null;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockWallet.send.mockResolvedValue('0x1');
  mockWallet.listAccounts.mockResolvedValue([mockOwner]);
  mockDeposit.mockResolvedValue({ hash: '0x1234' });
  render(<Deposit />);
});

test('direct ETH keeps its original signer and transaction history', async () => {
  expect(await deposit(0.1)).toBe('0x1234');
  expect(mockWallet.getSigner).toHaveBeenCalledWith();
  expect(mockRecord).toHaveBeenCalledWith(
    { hash: '0x1234' },
    { type: TransactionType.DEPOSIT, value: 0.1 }
  );
});

test('funded ETH retains the last wei and the original owner', async () => {
  await deposit('0.100000000000000001');
  expect(mockWallet.getSigner).toHaveBeenCalledWith(mockOwner);
  expect(mockDeposit).toHaveBeenCalledTimes(1);
  expect(mockDeposit).toHaveBeenCalledWith({
    from: mockOwner,
    gasLimit: BigNumber.from(300000),
    value: BigNumber.from('100000000000000001'),
  });
});

test('a wallet or chain change before confirmation stops the deposit', async () => {
  mockWallet.send.mockResolvedValueOnce('0xa4b1');
  await expect(deposit('0.1')).rejects.toThrow();
  mockWallet.listAccounts.mockResolvedValueOnce([]);
  await expect(deposit('0.1')).rejects.toThrow();
  expect(mockDeposit).not.toHaveBeenCalled();
});

test('an unknown wallet outcome is not a retryable rejection', async () => {
  mockDeposit.mockRejectedValueOnce(new Error('No response'));
  await expect(deposit('0.1')).rejects.toMatchObject({ uncertain: true });
  expect(mockDeposit).toHaveBeenCalledTimes(1);
  expect(mockRecord).not.toHaveBeenCalled();
});
