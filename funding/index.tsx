import { usePrivy } from '@privy-io/react-auth';
import {
  Asset,
  SpiceFlowProvider,
  assetPositionId,
  isExternalSource,
  useSpiceSupply,
} from '@spicenet-io/spiceflow-ui';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Address,
  Hash,
  createPublicClient,
  formatEther,
  formatUnits,
  http,
  isAddressEqual,
} from 'viem';
import { arbitrum, mainnet } from 'viem/chains';
import { WagmiProvider, createConfig, injected, useAccount } from 'wagmi';
import {
  Pledge,
  checkPledge,
  confirmCredit,
  pendingWithdrawal,
  pledgeAmount,
  recoveryKey,
  readWithdrawal,
  unwrap,
} from './pledge';

const rpcOverrides = {
  1: 'https://eth.drpc.org',
  42161: 'https://arbitrum.drpc.org',
};
const chains = [1, 42161];
const sourceChains = [42161];
const client = createPublicClient({
  chain: mainnet,
  transport: http(rpcOverrides[1], { retryCount: 1, timeout: 12000 }),
});

type Host = {
  owner: Address;
  proxy: Address;
  token: Address;
  deposit: (amount: string) => Promise<Hash>;
  setBusy: (busy: boolean) => void;
  japanese: boolean;
};

const field = {
  fontSize: '1.4rem',
  border: '1px solid #F9AEA5',
  background: '#FCFAF2',
  padding: 6,
  width: '100%',
};
const button = {
  ...field,
  background: '#267761',
  color: 'white',
  cursor: 'pointer',
};

function Funding(host: Host) {
  const { owner, proxy, token, setBusy } = host;
  const label = (en: string, ja: string) => (host.japanese ? ja : en);
  const { address, chainId, status: connection } = useAccount();
  const { ready, authenticated, login } = usePrivy();
  const [amount, setAmount] = useState('');
  const [asset, setAsset] = useState<Asset | null>(null);
  const [funded, setFunded] = useState<bigint>();
  const [credited, setCredited] = useState<bigint>();
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const submitting = useRef(false);
  const [sent, setSent] = useState<{ hash: Hash; before: bigint }>();
  const pledge: Pledge = { client, owner, proxy, token };
  const value = pledgeAmount(amount);
  const sameOwner = !!address && isAddressEqual(owner, address);
  const flow = useSpiceSupply({
    enabled: sameOwner && authenticated && !funded,
    sourceChains,
    sourceWallet: 'external',
    balances: { external: true, embedded: false },
    selectedAsset: asset ? { asset, amount: '' } : null,
    recipient: owner,
    actionExecution: {
      wallet: 'external',
      recoveryKey,
    },
    destinationToken: { chainId: 1, address: token },
    amountDirection: 'output',
    paymentAmount: value ? formatEther(value) : '',
    buildActionCalls(delivered, context) {
      if (
        !context.beneficiary ||
        !context.executorAddress ||
        delivered !== value ||
        !isAddressEqual(context.executorAddress, owner) ||
        !isAddressEqual(context.beneficiary, owner)
      )
        throw new Error('The quoted WETH or pledge owner changed.');
      return [unwrap(pledge, delivered)];
    },
    async beforeSubmit({ feeQuote, selectedAsset }) {
      const reserve = feeQuote?.externalGasReserve;
      if (
        !selectedAsset ||
        !isExternalSource(selectedAsset.asset) ||
        selectedAsset.asset.chainId !== 42161 ||
        !selectedAsset.asset.owner ||
        !isAddressEqual(selectedAsset.asset.owner, owner) ||
        !feeQuote?.sourceSpendCap ||
        feeQuote.destinationAmount !== value ||
        feeQuote.externalGasUnavailable ||
        !reserve ||
        reserve.chainId !== 1 ||
        !isAddressEqual(reserve.recipient, owner) ||
        reserve.fundingSource ||
        reserve.currentTransactions !== 1 ||
        reserve.currentValue !== 0n
      )
        throw new Error(
          'Check the funding wallet, fees and Ethereum gas reserve.'
        );
      await checkPledge(pledge, value, true);
    },
    async onSuccess(hash) {
      // A recovered action can have a different amount from the draft on screen.
      const received = await readWithdrawal(pledge, hash as Hash, value);
      setFunded(received);
    },
  });
  const { fees, status, assets } = flow;
  const original = pendingWithdrawal(pledge, status);
  useEffect(() => {
    if (original) setAmount(formatEther(original));
  }, [original]);
  const busy = waiting || status.isExecuting || status.finalizing;
  const locked =
    busy || status.pending || status.canRetry || !!status.finalizationError;
  useEffect(() => setBusy(busy), [busy, setBusy]);
  const options = assets.selectable.filter(
    (a) =>
      a.chainId === 42161 &&
      isExternalSource(a) &&
      a.owner &&
      isAddressEqual(a.owner, owner) &&
      a.balance > 0n
  );
  const selection =
    asset && options.find((a) => assetPositionId(a) === assetPositionId(asset));
  const preview = fees.preview;
  const reserve = fees.externalGasReserve;
  const canPay =
    !!value &&
    selection &&
    !selection.balanceError &&
    selection.balanceStatus !== 'stale' &&
    fees.ready &&
    !fees.isLoading &&
    !flow.quote.isQuoting &&
    !flow.quote.quoteError &&
    !fees.error &&
    !!preview &&
    fees.destinationAmount === value &&
    !!fees.sourceSpendCap &&
    fees.sourceSpendCap <= selection.balance &&
    !fees.externalGasUnavailable &&
    reserve &&
    !reserve.fundingSource;

  const canSubmit =
    flow.canExecute &&
    (status.canRetry
      ? !!original && original === value
      : !status.pending && canPay);

  async function submit() {
    if (uncertain || submitting.current || !sameOwner || busy || credited)
      return;
    submitting.current = true;
    setWaiting(true);
    setError('');
    try {
      if (!funded) {
        if (status.finalizationError) return flow.retryFinalization();
        if (canSubmit) await flow.submit();
        return;
      }
      if (chainId !== 1) throw new Error('Switch back to Ethereum.');
      let pending = sent;
      if (!pending) {
        const { collateral } = await checkPledge(pledge, funded, false);
        const hash = await host.deposit(formatEther(funded)).catch((cause) => {
          if (cause?.uncertain) setUncertain(true);
          throw cause;
        });
        pending = { hash, before: collateral };
        setSent(pending);
      }
      setCredited(
        await confirmCredit(pledge, pending.hash, pending.before, funded)
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Check the transaction in your wallet.'
      );
    } finally {
      submitting.current = false;
      setWaiting(false);
    }
  }

  if (connection === 'disconnected' || (address && !sameOwner))
    return (
      <p role="alert">
        {label(
          'Reconnect the original wallet.',
          '元のウォレットに再接続してください。'
        )}
      </p>
    );
  if (!ready || !sameOwner)
    return (
      <p role="status">
        {label(
          'Checking the connected wallet…',
          '接続中のウォレットを確認しています…'
        )}
      </p>
    );
  if (!authenticated)
    return (
      <button type="button" style={button} onClick={() => login()}>
        {label('Continue with Spicenet', 'Spicenet で続ける')}
      </button>
    );
  if (credited)
    return (
      <p role="status">
        {label('Collateral confirmed', '担保を確認しました')} ·{' '}
        {formatEther(credited)} ETH
      </p>
    );

  const feedback =
    error ||
    (status.canRetry &&
      !original &&
      label(
        'Checking the original WETH withdrawal…',
        '元の WETH の変換を確認しています…'
      )) ||
    (funded
      ? ''
      : status.finalizationError ||
        status.recoveryError ||
        (status.pending && status.statusMsg) ||
        (value > 0n && status.error) ||
        fees.error ||
        flow.quote.quoteError ||
        (busy && status.statusMsg) ||
        (!options.length &&
          !assets.loading &&
          (assets.error ||
            label(
              'No available Arbitrum balance.',
              'Arbitrum の残高がありません。'
            ))));
  return (
    <div
      style={{
        display: 'grid',
        gap: 8,
        fontSize: '1.4rem',
        overflowWrap: 'anywhere',
      }}
    >
      <p>
        {label('Pledge owner', '担保所有者')} · {owner.slice(0, 6)}…
        {owner.slice(-4)}
      </p>
      {funded ? (
        <>
          <p>
            {formatEther(funded)} ETH ·{' '}
            {label(
              'Unwrapped in your wallet. Confirm the deposit to increase collateral.',
              'ETH に変換しました。預入を確定すると担保が増えます。'
            )}
          </p>
          {chainId !== 1 && (
            <p>
              {label('Switch to Ethereum.', 'Ethereum に切り替えてください。')}
            </p>
          )}
        </>
      ) : (
        <>
          <label>
            {label('Deposit amount (ETH)', '預入量 (ETH)')}
            <input
              style={field}
              inputMode="decimal"
              value={amount}
              disabled={locked}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <label>
            {label('Pay from Arbitrum', 'Arbitrum から支払う')}
            <select
              style={field}
              disabled={locked}
              value={selection ? assetPositionId(selection) : ''}
              onChange={(event) =>
                setAsset(
                  options.find(
                    (a) => assetPositionId(a) === event.target.value
                  ) ?? null
                )
              }
            >
              <option value="">
                {assets.loading ? '…' : label('Choose asset', '資産を選択')}
              </option>
              {options.map((a) => (
                <option key={assetPositionId(a)} value={assetPositionId(a)}>
                  {formatUnits(a.balance, a.decimals)} {a.symbol} ·{' '}
                  {a.isNative ? 'ETH' : a.address.slice(-6)}
                </option>
              ))}
            </select>
          </label>
          {amount && !value && (
            <p role="alert">
              {label(
                'Enter a positive amount with up to 18 decimals.',
                '正の数を小数点以下18桁以内で入力してください。'
              )}
            </p>
          )}
          {flow.amount.isInsufficientBalance && (
            <p>
              {label(
                'Insufficient balance including fees.',
                '手数料を含む残高が不足しています。'
              )}
            </p>
          )}
          {fees.isLoading || flow.quote.isQuoting ? (
            <p>{label('Getting quote…', '見積もり中…')}</p>
          ) : fees.ready &&
            !status.canRetry &&
            preview &&
            selection &&
            fees.sourceSpendCap &&
            reserve ? (
            <>
              <p>
                {label('Maximum payment', '最大支払額')} ·{' '}
                {formatUnits(fees.sourceSpendCap, selection.decimals)}{' '}
                {selection.symbol}
              </p>
              <p>
                {label('Included fees', '手数料込み')} ·{' '}
                {formatUnits(
                  preview.totalFee ??
                    preview.gasFee +
                      preview.spicenetFee +
                      (preview.bridgeFee ?? 0n),
                  preview.decimals
                )}{' '}
                {preview.symbol}
              </p>
              <p>
                {label('Ethereum gas top-up', 'Ethereum ガス補充')} ·{' '}
                {formatEther(reserve.nativeAmount)} ETH
              </p>
              <p>
                {formatEther(value)} WETH → {formatEther(value)} ETH ·{' '}
                {label(
                  'Sign the withdrawal and deposit separately. Wallet gas is extra.',
                  '変換と預入は別々に署名します。ガス代は別途必要です。'
                )}
              </p>
            </>
          ) : null}
        </>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {sent && (
        <a
          href={`https://etherscan.io/tx/${sent.hash}`}
          target="_blank"
          rel="noreferrer"
        >
          {label('View deposit', '預入を確認')}
        </a>
      )}
      <button
        type="button"
        style={button}
        onClick={submit}
        disabled={
          busy ||
          uncertain ||
          (funded ? chainId !== 1 : !status.finalizationError && !canSubmit)
        }
      >
        {busy
          ? label('Confirming…', '確認中…')
          : sent
          ? label('Check deposit', '預入を確認')
          : funded
          ? label('Confirm ETH deposit', 'ETH 預入を確定')
          : status.finalizationError
          ? label('Check withdrawal', '変換を確認')
          : status.canRetry
          ? label('Continue withdrawal', '変換を続ける')
          : label('Fund and unwrap', '入金して ETH に変換')}
      </button>
    </div>
  );
}

// Yamato uses the single injected provider selected by web3-react. Naming
// that exact provider lets wagmi restore it without asking for access again.
const config = createConfig({
  chains: [mainnet, arbitrum],
  connectors: [
    injected({
      shimDisconnect: false,
      target: {
        id: 'yamato-injected',
        name: 'Yamato',
        provider: (browser) => browser?.ethereum,
      },
    }),
  ],
  multiInjectedProviderDiscovery: false,
  storage: null,
  transports: { 1: http(rpcOverrides[1]), 42161: http(rpcOverrides[42161]) },
});

export function mount(container: HTMLElement, host: Host) {
  const root = createRoot(container);
  root.render(
    <WagmiProvider config={config}>
      <SpiceFlowProvider
        network="mainnet"
        privy="spicenet"
        mode="7702"
        supportedChainIds={chains}
        rpcOverrides={rpcOverrides}
      >
        <Funding {...host} />
      </SpiceFlowProvider>
    </WagmiProvider>
  );
  return () => root.unmount();
}
