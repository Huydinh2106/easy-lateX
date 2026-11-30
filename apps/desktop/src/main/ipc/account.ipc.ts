import { ipcMain, type BrowserWindow } from 'electron';
import { z } from 'zod';
import type { AccountManager } from '../services/account/AccountManager';
import { assertTrustedSender } from './validation';

export function registerAccountIpc(accounts:AccountManager,getWindow:()=>BrowserWindow|null,configure?:(url:string)=>Promise<void>):void {
  ipcMain.handle('account:action',async(event,action:unknown,value:unknown)=>{
    assertTrustedSender(event,getWindow()?.webContents??null);
    switch(action) {
      case 'state': return accounts.state();
      case 'configure': {if(!configure)throw new Error('Server configuration unavailable');await configure(z.string().max(2048).parse(value));return accounts.state();}
      case 'signIn': return accounts.signIn(z.object({email:z.email().max(254),password:z.string().min(1).max(1024)}).parse(value));
      case 'signInWithGoogle': return accounts.signInWithGoogle();
      case 'signUp': return accounts.signUp(z.object({email:z.email().max(254),password:z.string().min(8).max(1024),displayName:z.string().trim().min(1).max(80)}).parse(value));
      case 'resetPassword': return accounts.resetPassword(z.email().max(254).parse(value));
      case 'updatePassword': return accounts.updatePassword(z.string().min(8).max(1024).parse(value));
      case 'cancel': return accounts.cancel();
      case 'signOut': return accounts.signOut();
      default: throw new Error('Unknown account operation');
    }
  });
}
