# Yamato Interface

[![Buid & Test](https://circleci.com/gh/DeFiGeek-Community/yamato-interface.svg?style=svg)](https://circleci.com/gh/DeFiGeek-Community/yamato-interface)
[![E2E visiting and wallet connection tests.](https://github.com/DeFiGeek-Community/yamato-interface/actions/workflows/e2e-commit.yaml/badge.svg)](https://github.com/DeFiGeek-Community/yamato-interface/actions/workflows/e2e-commit.yaml)
[![codecov](https://codecov.io/gh/DeFiGeek-Community/yamato-interface/branch/main/graph/badge.svg)](https://codecov.io/gh/DeFiGeek-Community/yamato-interface)

A user interface for Yamato Protocol.
This project was bootstrapped with [Create React App](https://github.com/facebook/create-react-app) and was helped a lot by [Uniswap Interface](https://github.com/Uniswap/uniswap-interface).

## Quick overview

- This repository consists of three main functions.
  1. react components
  1. react hooks
  1. redux
- Ethereum part is mostly handled by ethers.js and web3-react.
  - [ethers.js](https://docs.ethers.io/v5/) deals with ethereum-node-api in general.
  - [web3-react](https://github.com/NoahZinsmeister/web3-react) is responsible for the Wallet.
  - [The Graph](https://thegraph.com/) communicates the data.
- The mapping of directories/files in `/src` is below:

![Top directories mapping](/doc/images/overview_architecture.png)

## Questions

For questions and support please use [community chat](https://discord.com/invite/FQYXqVBEnh) or the [official forum](https://gov.defigeek.xyz/).

## Contribution

For steps on local development and code contribution, please see the [contributing guide](./CONTRIBUTING.md).

Thank you to all the people who already contributed!

<a href="https://github.com/DeFiGeek-Community/yamato-interface/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=DeFiGeek-Community/yamato-interface" />
</a>

Made with [contrib.rocks](https://contrib.rocks).

## License

[GPL-3.0 License](https://opensource.org/licenses/GPL-3.0)

## Optional Arbitrum funding for ETH pledges

The pledge form uses the existing injected wallet. The optional funding module uses
Spice Flow with Spicenet's Privy app. Build it separately to keep its React 18
dependencies out of the React 17 application. Spicenet must enable the frontend
origin before use.

With Node 22.13+ and Bun 1.3, run the following from the repository root.

```sh
cd funding
bun install --frozen-lockfile --ignore-scripts
bun run test
bun run build
```

Return to the root, use the project's Node 16 and Yarn 1 environment, and run
`yarn install --frozen-lockfile`. Set the usual app environment variables and
`REACT_APP_ENABLE_PLEDGE_FUNDING=true` before `yarn start` or `yarn build`.
Ship the generated public module with the app. Leave the flag unset for the
original ETH-only form.

Open **My Pledge** with the Ethereum account that owns the pledge. Select
**Fund from Arbitrum**, sign in with Spicenet, enter the ETH amount and select
a source balance. Review the maximum payment, fees and gas. The wallet needs
native gas on the source network and enough ETH on Ethereum for both calls.
The destination RPC must support gas estimates with state overrides.

Funding delivers WETH on Ethereum to the same wallet. Confirm its withdrawal,
then confirm the ETH deposit separately. Closing after withdrawal leaves ETH
in the wallet for the original deposit form. If interrupted earlier, reopen
the funding form with the same account to check the pending action. Check any
unconfirmed deposit in the wallet before starting another one.
