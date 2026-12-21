import { Button, Text, VStack } from '@chakra-ui/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  WRAPPED_ETHER_ADDRESS,
  YAMATO_MAIN_ADDRESSES,
} from '../../../constants/addresses';
import { useActiveWeb3React } from '../../../hooks/web3';
import { useDepositCallback } from '../../../hooks/yamato/useDepositCallback';

export default function FundedDeposit({ close }: { close: () => void }) {
  const { t, i18n } = useTranslation();
  const { account, chainId } = useActiveWeb3React();
  const { callback } = useDepositCallback();
  const deposit = useRef(callback);
  deposit.current = chainId === 1 ? callback : null;
  const container = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!account) return;
    let active = true;
    let unmount: (() => void) | undefined;
    // Keep React 18 and the SDK out of the React 17 application bundle.
    const url = `${process.env.PUBLIC_URL}/pledge-funding.js`;
    import(/* webpackIgnore: true */ url)
      .then(({ mount }) => {
        if (!active || !container.current) return;
        unmount = mount(container.current, {
          owner: account,
          proxy: YAMATO_MAIN_ADDRESSES[1],
          token: WRAPPED_ETHER_ADDRESS[1],
          japanese: i18n.language === 'ja',
          setBusy,
          deposit: (amount: string) => {
            if (!active || !deposit.current) {
              throw new Error('Return to the original wallet on Ethereum.');
            }
            return deposit.current(amount);
          },
        });
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      unmount?.();
    };
  }, [account, i18n]);

  return (
    <VStack align="start">
      <div ref={container} style={{ width: '100%' }} />
      {failed && (
        <Text role="alert">{t('pledge.collateral.fundingUnavailable')}</Text>
      )}
      <Button variant="link" isDisabled={busy} onClick={close}>
        {t('pledge.collateral.useEthereum')}
      </Button>
    </VStack>
  );
}
