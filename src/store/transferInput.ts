import type { PayloadAction } from '@reduxjs/toolkit';
import { createSlice } from '@reduxjs/toolkit';
import config from 'config';
import type { TokenTuple } from 'config/tokens';
import { TransferWallet, walletAcceptedChains } from 'utils/wallet';
import type { WalletData } from './wallet';
import { clearWallet, setWalletError } from './wallet';
import type { DataWrapper } from './helpers';
import {
  errorDataWrapper,
  fetchDataWrapper,
  getEmptyDataWrapper,
  receiveDataWrapper,
} from './helpers';
import type { Chain } from '@wormhole-foundation/sdk';
import { amount } from '@wormhole-foundation/sdk';

export type ValidationErr = string;

export type TransferValidations = {
  sendingWallet: ValidationErr;
  receivingWallet: ValidationErr;
  fromChain: ValidationErr;
  toChain: ValidationErr;
  amount: ValidationErr;
  toNativeToken: ValidationErr;
  relayerFee: ValidationErr;
  receiveAmount: ValidationErr;
};

export interface TransferInputState {
  showValidationState: boolean;
  validations: TransferValidations;
  fromChain: Chain | undefined;
  toChain: Chain | undefined;
  token: TokenTuple | undefined;
  destToken: TokenTuple | undefined;
  amount?: amount.Amount;
  receiveAmount: DataWrapper<string>;
  route?: string;
  preferredRouteName?: string | undefined;
  foreignAsset: string;
  associatedTokenAddress: string;
  gasEst: {
    send: string;
    claim: string;
  };
  isTransactionInProgress: boolean;
  receiverNativeBalance: string | undefined;
}

const LAST_CHAIN_KEYS = {
  fromChain: 'last-from-chain',
  toChain: 'last-to-chain',
} as const;

function readLastChain(key: keyof typeof LAST_CHAIN_KEYS): Chain | undefined {
  try {
    const saved = localStorage.getItem(config.cacheKey(LAST_CHAIN_KEYS[key]));
    return saved && config.chains[saved as Chain]
      ? (saved as Chain)
      : undefined;
  } catch {
    return undefined;
  }
}

// A chain pair the form would accept without a validation error
function isValidChainPair(
  fromChain: Chain | undefined,
  toChain: Chain | undefined,
): fromChain is Chain {
  if (!fromChain || !toChain || fromChain === toChain) return false;
  const required = config.ui.defaultInputs?.requiredChain;
  return !required || fromChain === required || toChain === required;
}

// Persists the selected chains so they survive a page reload
export function saveLastChains(
  prev: Pick<TransferInputState, 'fromChain' | 'toChain'>,
  next: Pick<TransferInputState, 'fromChain' | 'toChain'>,
) {
  if (next.fromChain === prev.fromChain && next.toChain === prev.toChain) {
    return;
  }
  if (!isValidChainPair(next.fromChain, next.toChain)) return;
  try {
    localStorage.setItem(
      config.cacheKey(LAST_CHAIN_KEYS.fromChain),
      next.fromChain!,
    );
    localStorage.setItem(
      config.cacheKey(LAST_CHAIN_KEYS.toChain),
      next.toChain!,
    );
  } catch {
    // storage unavailable, nothing to persist
  }
}

// This is a function because config might have changed since we last cleared this store
function getInitialState(): TransferInputState {
  const { source, destination } = config.ui.defaultInputs || {};
  // Restore the saved pair only if both chains are valid together
  const savedFrom = readLastChain('fromChain');
  const savedTo = readLastChain('toChain');
  const useSaved = isValidChainPair(savedFrom, savedTo);
  const fromChain = useSaved ? savedFrom : source?.chain;
  const fromToken = source?.token;
  const toChain = useSaved ? savedTo : destination?.chain;
  const toToken = destination?.token;
  // Default tokens belong to the default chains. If a saved chain replaced the
  // default one, fall back to the default token's symbol on the saved chain.
  const resolveToken = (
    chain: Chain | undefined,
    defaultChain: Chain | undefined,
    addressOrSymbol: string | undefined,
  ) => {
    if (!chain || !addressOrSymbol) return undefined;
    const direct = config.tokens.findByAddressOrSymbol(chain, addressOrSymbol);
    if (direct) return direct.tuple;
    if (!defaultChain || defaultChain === chain) return undefined;
    const original = config.tokens.findByAddressOrSymbol(
      defaultChain,
      addressOrSymbol,
    );
    return original
      ? config.tokens.findBySymbol(chain, original.symbol, {
          preferBuiltin: true,
        })?.tuple
      : undefined;
  };
  const fromTokenTuple = resolveToken(fromChain, source?.chain, fromToken);
  const toTokenTuple = resolveToken(toChain, destination?.chain, toToken);

  return {
    showValidationState: false,
    validations: {
      fromChain: '',
      toChain: '',
      amount: '',
      toNativeToken: '',
      sendingWallet: '',
      receivingWallet: '',
      relayerFee: '',
      receiveAmount: '',
    },
    fromChain,
    toChain,
    token: fromTokenTuple,
    destToken: toTokenTuple,
    amount: undefined,
    receiveAmount: getEmptyDataWrapper(),
    preferredRouteName: config.ui.defaultInputs?.preferredRouteName,
    route: undefined,
    foreignAsset: '',
    associatedTokenAddress: '',
    gasEst: {
      send: '',
      claim: '',
    },
    isTransactionInProgress: false,
    receiverNativeBalance: '',
  };
}

const performModificationsIfFromChainChanged = (state: TransferInputState) => {
  const { fromChain } = state;

  if (state.token) {
    const token = config.tokens.get(state.token);
    if (token && fromChain) {
      if (token.chain !== fromChain && token.symbol) {
        const withSameSymbol = config.tokens.findBySymbol(
          fromChain,
          token.symbol,
        );

        if (withSameSymbol) {
          state.token = withSameSymbol.tuple;
        }
      }
    }
  }
};

const performModificationsIfToChainChanged = (state: TransferInputState) => {
  const { toChain } = state;

  if (state.destToken) {
    const destToken = config.tokens.get(state.destToken);
    if (destToken && toChain) {
      if (destToken.chain !== toChain && destToken.symbol) {
        const withSameSymbol = config.tokens.findBySymbol(
          toChain,
          destToken.symbol,
        );

        if (withSameSymbol) {
          state.destToken = withSameSymbol.tuple;
        }
      }
    }
  }
};

export const transferInputSlice = createSlice({
  name: 'transfer',
  initialState: getInitialState(),
  reducers: {
    // validations
    setValidations: (
      state: TransferInputState,
      {
        payload: { showValidationState, validations },
      }: PayloadAction<{
        showValidationState: boolean;
        validations: TransferValidations;
      }>,
    ) => {
      Object.keys(validations).forEach((key) => {
        // @ts-ignore
        state.validations[key] = validations[key];
      });
      state.showValidationState = showValidationState;
    },
    // user input
    setToken: (
      state: TransferInputState,
      { payload }: PayloadAction<TokenTuple>,
    ) => {
      state.token = payload;
    },
    clearToken: (state: TransferInputState) => {
      state.token = undefined;
    },
    setDestToken: (
      state: TransferInputState,
      { payload }: PayloadAction<TokenTuple>,
    ) => {
      state.destToken = payload;
    },
    clearDestToken: (state: TransferInputState) => {
      state.destToken = undefined;
    },
    setFromChain: (
      state: TransferInputState,
      { payload }: PayloadAction<Chain>,
    ) => {
      state.fromChain = payload;
      performModificationsIfFromChainChanged(state);
    },
    setToChain: (
      state: TransferInputState,
      { payload }: PayloadAction<Chain>,
    ) => {
      state.toChain = payload;
      performModificationsIfToChainChanged(state);
    },
    setAmount: (
      state: TransferInputState,
      { payload }: PayloadAction<string>,
    ) => {
      if (state.token && state.fromChain) {
        const token = config.tokens.get(state.token);
        if (token) {
          const { decimals } = token;
          const parsed = amount.parse(payload, decimals);
          if (amount.units(parsed) === 0n) {
            state.amount = undefined;
          } else {
            state.amount = parsed;
          }
        }
      } else {
        console.warn(`Can't call setAmount without a fromChain and token`);
      }
    },
    setReceiveAmount: (
      state: TransferInputState,
      { payload }: PayloadAction<string>,
    ) => {
      state.receiveAmount = receiveDataWrapper(payload);
    },
    setFetchingReceiveAmount: (state: TransferInputState) => {
      state.receiveAmount = fetchDataWrapper();
    },
    setReceiveAmountError: (
      state: TransferInputState,
      { payload }: PayloadAction<string>,
    ) => {
      state.receiveAmount = errorDataWrapper(payload);
    },
    setTransferRoute: (
      state: TransferInputState,
      { payload }: PayloadAction<string | undefined>,
    ) => {
      if (!payload) {
        state.route = undefined;
        return;
      }
      state.route = payload;
    },
    // clear inputs
    clearTransfer: (state: TransferInputState) => {
      const initialState = getInitialState();
      Object.keys(state).forEach((key) => {
        // @ts-ignore
        state[key] = initialState[key];
      });
    },
    setIsTransactionInProgress: (
      state: TransferInputState,
      { payload }: PayloadAction<boolean>,
    ) => {
      state.isTransactionInProgress = payload;
    },
    swapInputs: (state: TransferInputState) => {
      const tmpChain = state.fromChain;
      state.fromChain = state.toChain;
      state.toChain = tmpChain;
      const tmpToken = state.token;
      state.token = state.destToken;
      state.destToken = tmpToken;
      performModificationsIfFromChainChanged(state);
      performModificationsIfToChainChanged(state);
    },
  },
});

export const isDisabledChain = (chain: Chain, wallet: WalletData) => {
  // Check if the wallet type (i.e. Metamask, Phantom...) is supported for the given chain
  {
    return !walletAcceptedChains(wallet.type).includes(chain);
  }
};

export const selectFromChain = async (
  dispatch: any,
  chain: Chain,
  wallet: WalletData,
) => {
  selectChain(TransferWallet.SENDING, dispatch, chain, wallet);
};

export const selectToChain = async (
  dispatch: any,
  chain: Chain,
  wallet: WalletData,
) => {
  selectChain(TransferWallet.RECEIVING, dispatch, chain, wallet);
};

export const selectChain = async (
  type: TransferWallet,
  dispatch: any,
  chain: Chain,
  wallet: WalletData,
) => {
  if (isDisabledChain(chain, wallet)) {
    dispatch(clearWallet(type));
    const payload = {
      type,
      error: 'Wallet disconnected, please connect a supported wallet',
    };
    dispatch(setWalletError(payload));
  }

  // Call wallet switchChain if the new chain is of the same type
  // and a cosmos chain (while the wallet is the same the address will
  // vary depending on the chain)
  const chainConfig = config.chains[chain];
  if (!chainConfig) return;

  dispatch(
    type === TransferWallet.SENDING ? setFromChain(chain) : setToChain(chain),
  );
};

export const {
  setValidations,
  setToken,
  clearToken,
  setDestToken,
  clearDestToken,
  setFromChain,
  setToChain,
  setAmount,
  setTransferRoute,
  clearTransfer,
  setIsTransactionInProgress,
  swapInputs,
} = transferInputSlice.actions;

export default transferInputSlice.reducer;
