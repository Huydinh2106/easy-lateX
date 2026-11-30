import { useEffect, useRef, useState } from "react";
import type { AccountState } from "@easy-latex/shared-types";
import { errorMessage } from "../features/account/errorMessage";

export function useAccountController() {
  const [account, setAccount] = useState<AccountState>({
    configured: false,
    googleEnabled: false,
    account: null,
    recovery: false
  });
  const [authOpen, setAuthOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    let live = true;
    void window.desktop.auth.state()
      .then((state) => {
        if (live) setAccount(state);
      })
      .catch((caught: unknown) => {
        if (live) setError(errorMessage(caught));
      });
    return () => { live = false; };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (caught: unknown) {
      setError(errorMessage(caught));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const requireAccount = (action?: () => Promise<void>) => {
    if (account.account && !account.recovery) {
      if (action) void run(action);
      return;
    }
    pending.current = action ?? null;
    setError(null);
    setAuthOpen(true);
  };

  const changed = (state: AccountState) => {
    setAccount(state);
    if (!state.account || state.recovery) return;
    setAuthOpen(false);
    const action = pending.current;
    pending.current = null;
    if (action) void run(action);
  };

  const closeAuth = () => {
    pending.current = null;
    setAuthOpen(false);
    void window.desktop.auth.cancel().catch((caught: unknown) => setError(errorMessage(caught)));
  };

  const signOut = () => run(async () => {
    await window.desktop.auth.signOut();
    setAccount(await window.desktop.auth.state());
  });

  return {
    account,
    authOpen,
    busy,
    error,
    requireAccount,
    changed,
    closeAuth,
    signOut,
    clearError: () => setError(null)
  };
}
