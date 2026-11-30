import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountManager } from '../src/main/services/account/AccountManager';

type Handler = (event: IpcMainInvokeEvent, action: unknown, value: unknown) => Promise<unknown>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => { handlers.set(channel, handler); } } }));
import { registerAccountIpc } from '../src/main/ipc/account.ipc';

const signInWithGoogle = vi.fn<AccountManager['signInWithGoogle']>();
const signOut = vi.fn<AccountManager['signOut']>();
let sender: WebContents, event: IpcMainInvokeEvent;

beforeEach(() => {
  handlers.clear();
  signInWithGoogle.mockReset();
  signInWithGoogle.mockResolvedValue({ configured: true, googleEnabled: true, account: null, recovery: false });
  signOut.mockReset();
  signOut.mockResolvedValue(undefined);
  sender = { id: 7, mainFrame: {} } as WebContents;
  event = { sender, senderFrame: sender.mainFrame } as IpcMainInvokeEvent;
  registerAccountIpc({ signInWithGoogle, signOut } as unknown as AccountManager, () => ({ webContents: sender }) as BrowserWindow);
});

describe('Account IPC boundary', () => {
  it('starts Google sign-in only from the trusted desktop frame', async () => {
    const accountAction = handlers.get('account:action')!;
    await expect(accountAction({ ...event, senderFrame: {} } as IpcMainInvokeEvent, 'signInWithGoogle', undefined)).rejects.toThrow('untrusted frame');
    expect(signInWithGoogle).not.toHaveBeenCalled();
    await expect(accountAction(event, 'signInWithGoogle', undefined)).resolves.toMatchObject({ googleEnabled: true });
    expect(signInWithGoogle).toHaveBeenCalledOnce();
  });

  it('does not register any collaboration IPC handler', () => {
    expect(handlers.has('collaboration:action')).toBe(false);
  });
});
