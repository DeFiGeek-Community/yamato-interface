import { useMemo } from 'react';
import { REVERT_REASON_DESCRIPTION } from '../../constants/yamato';
import { TransactionType } from '../../state/transactions/actions';
import { useTransactionAdder } from '../../state/transactions/hooks';
import { BIGNUMBER_ZERO } from '../../utils/web3';
import { parseEther } from '../../utils/web3';
import { useYamatoMainContract } from '../useContract';
import { useActiveWeb3React } from '../web3';
import {
  CallbackState,
  getErrorMessage,
  estimateGas,
  InvalidCallback,
} from './helper';

export function useDepositCallback(): {
  // signatureData: SignatureData | undefined | null  FIXME: EIP-2612
  state: CallbackState;
  callback: null | ((eth: number | string) => Promise<string>);
  error: string | null;
} {
  const { account, chainId, library } = useActiveWeb3React();

  const yamatoMainContract = useYamatoMainContract();
  const addTransaction = useTransactionAdder();

  return useMemo(() => {
    if (!library || !account || !chainId || !yamatoMainContract) {
      return InvalidCallback;
    }

    return {
      state: CallbackState.VALID,
      callback: async function onDeposit(
        eth: number | string
      ): Promise<string> {
        // payload
        const value = parseEther(eth.toString());
        if (value.eq(BIGNUMBER_ZERO)) {
          throw new Error(REVERT_REASON_DESCRIPTION.zeroInput);
        }
        const tx = {
          from: account,
          value,
        };

        const signer = yamatoMainContract.connect(
          typeof eth === 'string'
            ? library.getSigner(account)
            : library.getSigner()
        );

        // estimate gas
        const call = await estimateGas('deposit', parseEther('0'), tx, signer);
        if ('error' in call) {
          throw new Error(call.error);
        }

        let walletRequested = false;
        try {
          // send tx
          const params = { ...tx, gasLimit: call.gasEstimate };
          if (typeof eth === 'string') {
            const [chain, addresses] = await Promise.all([
              library.send('eth_chainId', []),
              library.listAccounts(),
            ]);
            if (
              Number(chain) !== 1 ||
              addresses[0]?.toLowerCase() !== account.toLowerCase()
            ) {
              throw new Error('Return to the original wallet on Ethereum.');
            }
          }
          walletRequested = true;
          const response = await signer.deposit(params);

          // regist pending tx
          addTransaction(response, {
            type: TransactionType.DEPOSIT,
            value: Number(eth),
          });

          return response.hash;
        } catch (error: any) {
          if (
            typeof eth === 'string' &&
            walletRequested &&
            error?.code !== 4001 &&
            error?.code !== 'ACTION_REJECTED'
          ) {
            if (/^0x[0-9a-f]{64}$/i.test(error?.transactionHash))
              return error.transactionHash;
            throw Object.assign(
              new Error(
                'Deposit status unknown. Check your wallet activity before depositing again.'
              ),
              { uncertain: true }
            );
          }
          throw new Error(getErrorMessage('deposit', error));
        }
      },
      error: null,
    };
  }, [library, account, chainId, yamatoMainContract, addTransaction]);
}
