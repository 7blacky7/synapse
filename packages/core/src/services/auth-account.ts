import { AsyncLocalStorage } from 'node:async_hooks';
import process from 'node:process';
import { getPool } from '../db/client.js';

/** Identität der bisherigen Ein-Account-Installation, ausschließlich für ihre Migration und Anmeldung. */
export const BESTANDS_ACCOUNT_ID = '00000000-0000-4000-8000-000000000001';

export type AccountRolle = 'instanz_admin' | 'account_nutzer';
export type Berechtigungsklasse = 'account' | 'gemeinsam' | 'instanz';

export interface AccountZugang {
  accountId: string;
  rolle: AccountRolle;
}

const accountAnfrage = new AsyncLocalStorage<AccountZugang>();

export function accountsErzwungen(): boolean {
  return process.env.SYNAPSE_ACCOUNTS_ENABLED === '1';
}

export function mitAccountZugang<T>(zugang: AccountZugang, arbeit: () => T): T {
  return accountAnfrage.run(zugang, arbeit);
}

export function aktuellerAccountZugang(): AccountZugang | undefined {
  return accountAnfrage.getStore();
}

/** Der Account des Handelnden gilt auch bei Aufträgen in einem freigegebenen Projekt. */
export function instanzJevErlaubt(): boolean {
  if (!accountsErzwungen()) return true;
  return aktuellerAccountZugang()?.accountId === BESTANDS_ACCOUNT_ID;
}

/** Gilt vor Anmeldung, Laufablösung oder Ausführung. Ein Ausweis ändert den Bearer-Account nicht. */
export async function ausweisPasstZumAccount(ausweis: string): Promise<boolean> {
  if (!accountsErzwungen()) return true;
  const zugang = aktuellerAccountZugang();
  if (!zugang) return false;
  const r = await getPool().query(
    `SELECT 1 FROM agent_identitaeten i
       JOIN agent_identitaet_tokens t ON t.identity_id = i.id
       JOIN auth_accounts a ON a.id = i.account_id AND NOT a.gesperrt
      WHERE i.account_id = $1 AND i.status = 'aktiv' AND t.token_offen = $2
        AND t.widerrufen_am IS NULL AND (t.gueltig_bis IS NULL OR t.gueltig_bis > NOW())
      LIMIT 1`,
    [zugang.accountId, ausweis],
  );
  return r.rows.length === 1;
}
